//! Debugging a test: the launch configuration that runs it alone under its debugger. Vitest and Jest under js-debug
//! (which follows their worker processes), pytest under debugpy, and cargo's test binary, built without running it,
//! under CodeLLDB with the test's exact name. `dap.rs` starts it as any other configuration.

use std::path::Path;

use serde_json::{Value, json};
use tauri::State;

use crate::store::Store;
use crate::testing::{TestTarget, name_pattern, node_bin, python_of, runner_of};

type Result<T> = std::result::Result<T, String>;

/// A test's timeout while one reads its variables: the longest a timer takes (about 24 days).
const NO_TIMEOUT: &str = "--testTimeout=2147483647";

#[tauri::command]
pub async fn test_debug_config(
    store: State<'_, Store>,
    project_id: String,
    runner_id: String,
    target: TestTarget,
) -> Result<Value> {
    let root = crate::files::root(&store, &project_id)?;
    crate::github::blocking(move || {
        let (kind, dir) = runner_of(&root, &runner_id).ok_or("This test runner is gone: refresh the tests.")?;
        debug_config(&root, kind, &dir, &target)
    })
    .await
}

/// The launch configuration that debugs a test, a suite or a file (`target`) with a runner.
pub(crate) fn debug_config(root: &Path, kind: &str, dir: &str, target: &TestTarget) -> Result<Value> {
    let folder = root.join(dir);
    let file = target.file.as_deref().map(|f| root.join(f));
    let name = target.name.as_deref().filter(|n| !n.is_empty());
    let what = name
        .or(target.file.as_deref())
        .map(|n| n.rsplit("::").next().unwrap_or(n))
        .unwrap_or(kind);
    let title = format!("Debug test: {what}");
    let cwd = folder.to_string_lossy();
    match kind {
        "vitest" | "jest" => {
            let runner = if kind == "vitest" { "Vitest" } else { "Jest" };
            let bin = node_bin(root, &folder, kind).ok_or(format!(
                "{runner} is not installed here: run your package manager's install first."
            ))?;
            let mut args: Vec<String> = match kind {
                "vitest" => vec!["run".into(), "--hookTimeout=2147483647".into()],
                // In Jest's own process: its workers would be one more session each.
                _ => vec![
                    "--runInBand".into(),
                    "--watchAll=false".into(),
                    "--coverage=false".into(),
                ],
            };
            args.push(NO_TIMEOUT.into());
            if let Some(file) = &file {
                let file = file.strip_prefix(&folder).unwrap_or(file);
                args.push(file.to_string_lossy().into_owned());
            }
            if let Some(name) = name {
                args.extend(["-t".into(), name_pattern(name, target.exact)]);
            }
            Ok(json!({
                "name": title,
                "type": "pwa-node",
                "request": "launch",
                // The package manager's link, a script or a shell one: js-debug follows the Node it starts.
                "runtimeExecutable": bin.to_string_lossy(),
                "runtimeArgs": args,
                "cwd": cwd,
                "skipFiles": ["<node_internals>/**", "**/node_modules/**"],
                "smartStep": true,
                // The runner writes its report to stdout and stderr, not through `console`.
                "outputCapture": "std",
            }))
        }
        "pytest" => {
            let mut args = vec!["--color=no".to_owned()];
            match (name, &file) {
                (Some(name), _) => args.push(name.to_owned()),
                (None, Some(file)) => {
                    let file = file.strip_prefix(&folder).unwrap_or(file);
                    args.push(file.to_string_lossy().into_owned());
                }
                _ => {}
            }
            Ok(json!({
                "name": title,
                "type": "debugpy",
                "request": "launch",
                "module": "pytest",
                "args": args,
                "cwd": cwd,
                "python": python_of(root, &folder).to_string_lossy(),
            }))
        }
        "cargo" => {
            let mut build = vec!["test".to_owned(), "--no-run".to_owned()];
            let (package, unit) = target
                .group
                .as_deref()
                .and_then(|g| g.split_once('|'))
                .ok_or("AVA does not know which crate this test is in: refresh the tests.")?;
            build.push(format!("--package={package}"));
            match unit.split_once(':') {
                Some((kind, name)) => build.extend([format!("--{kind}"), name.to_owned()]),
                None => build.push(format!("--{unit}")),
            }
            let mut args: Vec<String> = name.map(str::to_owned).into_iter().collect();
            if name.is_some() && target.exact {
                args.push("--exact".into());
            }
            // One at a time, so a breakpoint does not stop several threads; its prints in the console.
            args.extend(["--test-threads=1".into(), "--nocapture".into()]);
            // As cargo does: a test runs in its package's folder.
            let package_dir = file
                .as_deref()
                .and_then(|f| f.ancestors().skip(1).find(|d| d.join("Cargo.toml").is_file()))
                .unwrap_or(&folder);
            Ok(json!({
                "name": title,
                "type": "lldb",
                "request": "launch",
                "cargo": { "args": build, "cwd": cwd },
                "args": args,
                "cwd": package_dir.to_string_lossy(),
                "env": { "CARGO_MANIFEST_DIR": package_dir.to_string_lossy() },
            }))
        }
        _ => Err(format!("No runner {kind}.")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn target(file: &str, name: Option<&str>, exact: bool, group: Option<&str>) -> TestTarget {
        TestTarget {
            file: Some(file.into()),
            name: name.map(str::to_owned),
            exact,
            group: group.map(str::to_owned),
        }
    }

    #[test]
    fn debugs_one_test_with_each_runner() {
        let root = std::env::temp_dir().join(format!("ava-test-debug-{}", uuid::Uuid::new_v4()));
        for dir in ["web/node_modules/.bin", "crates/pay/src", "api/.venv/bin"] {
            std::fs::create_dir_all(root.join(dir)).unwrap();
        }
        for file in [
            "web/node_modules/.bin/vitest",
            "web/node_modules/.bin/jest",
            "crates/pay/Cargo.toml",
            "api/.venv/bin/python",
        ] {
            std::fs::write(root.join(file), "").unwrap();
        }
        let at = |path: &str| root.join(path).to_string_lossy().into_owned();

        let test = target("web/src/pay.test.ts", Some("pay adds (tax)"), true, None);
        let vitest = debug_config(&root, "vitest", "web", &test).unwrap();
        assert_eq!(vitest["runtimeExecutable"], at("web/node_modules/.bin/vitest"));
        assert_eq!(
            vitest["runtimeArgs"],
            json!([
                "run",
                "--hookTimeout=2147483647",
                NO_TIMEOUT,
                "src/pay.test.ts",
                "-t",
                "^pay adds \\(tax\\)$"
            ])
        );
        assert_eq!(vitest["name"], "Debug test: pay adds (tax)");
        let jest = debug_config(&root, "jest", "web", &target("web/a.test.js", None, false, None)).unwrap();
        assert_eq!(
            jest["runtimeArgs"],
            json!([
                "--runInBand",
                "--watchAll=false",
                "--coverage=false",
                NO_TIMEOUT,
                "a.test.js"
            ])
        );

        let test = target(
            "api/tests/test_pay.py",
            Some("tests/test_pay.py::test_tax[eur]"),
            true,
            None,
        );
        let pytest = debug_config(&root, "pytest", "api", &test).unwrap();
        assert_eq!(
            pytest["args"],
            json!(["--color=no", "tests/test_pay.py::test_tax[eur]"])
        );
        assert_eq!(pytest["python"], at("api/.venv/bin/python"));
        assert_eq!(pytest["cwd"], at("api"));

        let test = target("crates/pay/src/lib.rs", Some("tests::adds"), true, Some("pay|lib"));
        let cargo = debug_config(&root, "cargo", "", &test).unwrap();
        assert_eq!(
            cargo["cargo"]["args"],
            json!(["test", "--no-run", "--package=pay", "--lib"])
        );
        assert_eq!(
            cargo["args"],
            json!(["tests::adds", "--exact", "--test-threads=1", "--nocapture"])
        );
        assert_eq!(cargo["cwd"], at("crates/pay"));
        let suite = target(
            "crates/pay/tests/sync.rs",
            Some("retries"),
            false,
            Some("pay|test:sync"),
        );
        let cargo = debug_config(&root, "cargo", "", &suite).unwrap();
        assert_eq!(
            cargo["cargo"]["args"],
            json!(["test", "--no-run", "--package=pay", "--test", "sync"])
        );
        assert_eq!(cargo["args"], json!(["retries", "--test-threads=1", "--nocapture"]));
        assert!(debug_config(&root, "vitest", "", &target("x.test.ts", None, false, None)).is_err());
        let _ = std::fs::remove_dir_all(root);
    }
}
