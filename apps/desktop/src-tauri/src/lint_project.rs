//! Problems in the whole open folder, for the Problems view: the linters of `lint.rs` (oxlint or ESLint, the
//! TypeScript compiler, Ruff) run over it instead of one file. A monorepo has each tool where it is installed, at the
//! root or in a package, and every `tsconfig.json`. The files are the ones git shows, so dependencies and build output
//! never count.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet, VecDeque};
use std::fs;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::Value;
use tauri::State;

use crate::files::root;
use crate::lint::{Diagnostic, Found, found, node_bin, parse_eslint, parse_oxlint, parse_ruff, parse_tsc};
use crate::store::Store;
use crate::wsl::Command;

type Result<T> = std::result::Result<T, String>;

/// The problems sent to the view at most, errors first.
const MAX_PROBLEMS: usize = 1000;
/// The processes at once: tsc and type-aware rules each take a core and a gigabyte.
const WORKERS: usize = 3;
/// A linter still going after this is stopped.
const TIMEOUT: Duration = Duration::from_secs(5 * 60);

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FileProblems {
    /// From the open folder, with `/`.
    path: String,
    diagnostics: Vec<Diagnostic>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ProjectProblems {
    /// The linters that ran.
    linters: Vec<String>,
    files: Vec<FileProblems>,
    /// How many there are, when the list stops at `MAX_PROBLEMS`.
    total: usize,
    /// The linters that could not run, and why.
    failures: Vec<String>,
    /// How long it took.
    ms: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
enum Tool {
    Oxlint,
    Eslint,
    TypeScript,
    Ruff,
}

impl Tool {
    fn name(self) -> &'static str {
        match self {
            Tool::Oxlint => "oxlint",
            Tool::Eslint => "ESLint",
            Tool::TypeScript => "TypeScript",
            Tool::Ruff => "Ruff",
        }
    }
}

/// One process: a linter, in one folder.
#[derive(Debug)]
struct Job {
    tool: Tool,
    program: PathBuf,
    args: Vec<String>,
    /// From the open folder, with `/`; empty for the folder itself.
    dir: String,
    /// The files whose problems it reports. One outside is another job's (a package with its own tool or
    /// tsconfig.json), or is not the project's (generated, ignored by git).
    files: HashSet<String>,
}

const JS: [&str; 10] = ["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs", "vue", "svelte"];
const TS: [&str; 4] = ["ts", "tsx", "mts", "cts"];
const ESLINT_CONFIGS: [&str; 12] = [
    "eslint.config.js",
    "eslint.config.mjs",
    "eslint.config.cjs",
    "eslint.config.ts",
    "eslint.config.mts",
    "eslint.config.cts",
    ".eslintrc.js",
    ".eslintrc.cjs",
    ".eslintrc.json",
    ".eslintrc.yml",
    ".eslintrc.yaml",
    ".eslintrc",
];

fn extension(path: &str) -> &str {
    let name = path.rsplit('/').next().unwrap_or(path);
    name.rsplit_once('.').map_or("", |(_, extension)| extension)
}

fn parent(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(dir, _)| dir)
}

/// A folder and the ones above it, up to the open folder (empty).
fn upward(dir: &str) -> impl Iterator<Item = &str> {
    std::iter::successors(Some(dir), |dir| (!dir.is_empty()).then(|| parent(dir)))
}

/// `path`, written from `dir`, as a path from the open folder: `..` and `.` resolved; `None` when it climbs out.
fn resolve(dir: &str, path: &str) -> Option<String> {
    let mut parts: Vec<&str> = dir.split('/').filter(|p| !p.is_empty()).collect();
    for part in path.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            part => parts.push(part),
        }
    }
    Some(parts.join("/"))
}

/// A path as a linter that ran in `dir` writes it, from the open folder. `roots`: the folder, as AVA has it and as the
/// system resolves it (a linter may print either).
fn from_root(roots: &[PathBuf], dir: &str, path: &str) -> Option<String> {
    let native = crate::wsl::native_path(path);
    if native.is_absolute() {
        let relative = roots.iter().find_map(|root| native.strip_prefix(root).ok())?;
        return Some(relative.to_string_lossy().replace('\\', "/"));
    }
    resolve(dir, path)
}

/// oxlint, or ESLint, where each JavaScript or TypeScript file finds it: one job per folder it is installed in (or,
/// for ESLint, per folder that configures it).
fn script_jobs(root: &Path, files: &[String]) -> Vec<Job> {
    let mut of_dir: HashMap<&str, Option<(Tool, PathBuf, String)>> = HashMap::new();
    let mut jobs: BTreeMap<(Tool, String), Job> = BTreeMap::new();
    let known: HashSet<&str> = files.iter().map(String::as_str).collect();
    let eslint_config = |dir: &str| {
        upward(dir).find_map(|up| {
            let config = ESLINT_CONFIGS.into_iter().find(|name| {
                let path = resolve(up, name).unwrap_or_default();
                known.contains(path.as_str())
            })?;
            Some((up.to_string(), config))
        })
    };
    let relative = |dir: &Path| {
        let dir = dir.strip_prefix(root).unwrap_or(Path::new(""));
        dir.to_string_lossy().replace('\\', "/")
    };
    for file in files.iter().filter(|f| JS.contains(&extension(f))) {
        let tool = of_dir.entry(parent(file)).or_insert_with(|| {
            let path = root.join(file);
            if let Some((program, dir)) = node_bin(root, &path, "oxlint") {
                return Some((Tool::Oxlint, program, relative(&dir)));
            }
            let (program, dir) = node_bin(root, &path, "eslint")?;
            let dir = eslint_config(parent(file)).map_or_else(|| relative(&dir), |(dir, _)| dir);
            Some((Tool::Eslint, program, dir))
        });
        let Some((tool, program, dir)) = tool else { continue };
        let job = jobs.entry((*tool, dir.clone())).or_insert_with(|| {
            let mut args: Vec<String> = match tool {
                Tool::Oxlint => vec!["--format=json".into()],
                _ => vec!["-f".into(), "json".into()],
            };
            // ESLint's older configuration reads .js files alone unless told.
            let flat = eslint_config(dir).is_some_and(|(_, name)| name.starts_with("eslint.config"));
            if *tool == Tool::Eslint && !flat {
                args.extend(["--ext".into(), JS.map(|e| format!(".{e}")).join(",")]);
            }
            args.push(".".into());
            Job {
                tool: *tool,
                program: program.clone(),
                args,
                dir: dir.clone(),
                files: HashSet::new(),
            }
        });
        job.files.insert(file.clone());
    }
    jobs.into_values().collect()
}

/// The TypeScript projects: every `tsconfig.json`, and the ones they reference (Vite's `tsconfig.app.json`). Whether
/// each has files of its own to check, or only references.
fn tsconfigs(root: &Path, files: &[String]) -> BTreeMap<String, bool> {
    let mut configs = BTreeMap::new();
    let mut queue: VecDeque<String> = files
        .iter()
        .filter(|f| f.rsplit('/').next() == Some("tsconfig.json"))
        .cloned()
        .collect();
    while let Some(config) = queue.pop_front() {
        if configs.contains_key(&config) {
            continue;
        }
        let Ok(text) = fs::read_to_string(root.join(&config)) else {
            continue;
        };
        let json: Value = serde_json::from_str(&crate::user_settings::strip_jsonc(&text)).unwrap_or_default();
        for reference in json["references"].as_array().into_iter().flatten() {
            let path = reference["path"].as_str().unwrap_or_default();
            let Some(path) = resolve(parent(&config), path) else {
                continue;
            };
            if root.join(&path).is_dir() {
                queue.extend(resolve(&path, "tsconfig.json"));
            } else {
                queue.push_back(path);
            }
        }
        let none = json["files"].as_array().is_some_and(Vec::is_empty) && json["include"].is_null();
        configs.insert(config, !none);
    }
    configs
}

/// The TypeScript compiler, once per project. A file's problems are its nearest configuration's, as in an editor: a
/// configuration at the root often takes in the packages too, with options that are not theirs.
fn type_jobs(root: &Path, files: &[String]) -> Vec<Job> {
    let configs = tsconfigs(root, files);
    let dirs: HashSet<&str> = configs.keys().map(|c| parent(c)).collect();
    let mut owned: HashMap<&str, HashSet<String>> = HashMap::new();
    for file in files {
        if !JS.contains(&extension(file)) && extension(file) != "json" {
            continue;
        }
        if let Some(dir) = upward(parent(file)).find(|dir| dirs.contains(dir)) {
            owned.entry(dir).or_default().insert(file.clone());
        }
    }
    configs
        .iter()
        .filter(|(_, checks)| **checks)
        .filter_map(|(config, _)| {
            let dir = parent(config);
            let files = owned.get(dir)?;
            if !files.iter().any(|f| TS.contains(&extension(f))) {
                return None;
            }
            let (program, _) = node_bin(root, &root.join(config), "tsc")?;
            // What tsc found stays for the next run, out of the project: a run after a save then takes a moment.
            let mut hasher = DefaultHasher::new();
            root.join(config).hash(&mut hasher);
            let cache = std::env::temp_dir().join(format!("ava-problems/{:x}.tsbuildinfo", hasher.finish()));
            let cache = crate::wsl::linux_path(&cache);
            let args = [
                "--noEmit",
                "--pretty",
                "false",
                "--incremental",
                "--tsBuildInfoFile",
                &cache.to_string_lossy(),
                "-p",
                config.rsplit('/').next()?,
            ];
            Some(Job {
                tool: Tool::TypeScript,
                program,
                args: args.map(str::to_string).to_vec(),
                dir: dir.to_string(),
                files: files.clone(),
            })
        })
        .collect()
}

fn plan(root: &Path, files: &[String]) -> Vec<Job> {
    let mut jobs = script_jobs(root, files);
    jobs.extend(type_jobs(root, files));
    let python: HashSet<String> = files
        .iter()
        .filter(|f| matches!(extension(f), "py" | "pyi"))
        .cloned()
        .collect();
    if !python.is_empty()
        && let Some(program) = found("ruff")
    {
        jobs.push(Job {
            tool: Tool::Ruff,
            program,
            args: ["check", "--output-format=json", "."].map(str::to_string).to_vec(),
            dir: String::new(),
            files: python,
        });
    }
    jobs
}

/// What the process wrote, stdout then stderr; an error when it did not start or was stopped.
fn output(job: &Job, cwd: &Path) -> Result<(String, String)> {
    let mut child = Command::new(&job.program)
        .args(&job.args)
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| e.to_string())?;
    let (out, err) = (child.stdout.take(), child.stderr.take());
    std::thread::scope(|scope| {
        // Both read meanwhile, so a chatty linter never blocks on a full pipe.
        let read = |pipe: Option<Box<dyn Read + Send>>| {
            scope.spawn(move || {
                let mut bytes = vec![];
                if let Some(mut pipe) = pipe {
                    let _ = pipe.read_to_end(&mut bytes);
                }
                String::from_utf8_lossy(&bytes).into_owned()
            })
        };
        let out = read(out.map(|p| Box::new(p) as Box<dyn Read + Send>));
        let err = read(err.map(|p| Box::new(p) as Box<dyn Read + Send>));
        let deadline = Instant::now() + TIMEOUT;
        while let Ok(None) = child.try_wait() {
            if Instant::now() > deadline {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("it was stopped after {} minutes", TIMEOUT.as_secs() / 60));
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        Ok((out.join().unwrap_or_default(), err.join().unwrap_or_default()))
    })
}

/// The first line a linter that failed says something on.
fn reason(text: &str) -> Option<String> {
    let line = text.lines().map(str::trim).find(|l| !l.is_empty())?;
    Some(line.chars().take(200).collect())
}

/// Runs one linter: its problems, by path from the open folder.
fn run(job: &Job, roots: &[PathBuf]) -> Result<Vec<Found>> {
    let cwd = roots.first().ok_or("no folder")?.join(&job.dir);
    let (out, err) = output(job, &cwd)?;
    let parsed = match job.tool {
        Tool::Oxlint => parse_oxlint(&out),
        Tool::Eslint => parse_eslint(&out),
        Tool::Ruff => parse_ruff(&out),
        Tool::TypeScript => {
            let list = parse_tsc(&out);
            // `error TS5083: …`, without a file: the configuration itself does not read.
            let broken = out.lines().find(|l| l.starts_with("error TS"));
            match broken {
                Some(line) if list.is_empty() => return Err(line.to_string()),
                _ => Some(list),
            }
        }
    };
    let found = parsed.ok_or_else(|| {
        reason(&err)
            .or_else(|| reason(&out))
            .unwrap_or("it wrote nothing".into())
    })?;
    Ok(found
        .into_iter()
        // A referenced project not built yet: `tsc --build` would make it, the code is not at fault.
        .filter(|(_, d)| d.source != "typescript TS6305")
        .filter_map(|(path, d)| Some((from_root(roots, &job.dir, &path)?, d)))
        .filter(|(path, _)| job.files.contains(path))
        .collect())
}

/// By file, in order, each problem once (two configurations may cover a file); the first `max`, errors before
/// warnings. And how many there were.
fn group(found: Vec<Found>, max: usize) -> (Vec<FileProblems>, usize) {
    let mut files: BTreeMap<String, Vec<Diagnostic>> = BTreeMap::new();
    let mut total = 0;
    for (path, diagnostic) in found {
        let list = files.entry(path).or_default();
        if !list.contains(&diagnostic) {
            list.push(diagnostic);
            total += 1;
        }
    }
    if total > max {
        let mut left = max;
        let mut kept: BTreeMap<String, Vec<Diagnostic>> = BTreeMap::new();
        for severity in ["error", "warning", "info"] {
            for (path, list) in &files {
                let taken: Vec<_> = list
                    .iter()
                    .filter(|d| d.severity == severity)
                    .take(left)
                    .cloned()
                    .collect();
                left -= taken.len();
                if !taken.is_empty() {
                    kept.entry(path.clone()).or_default().extend(taken);
                }
            }
        }
        files = kept;
    }
    let files = files
        .into_iter()
        .map(|(path, mut diagnostics)| {
            diagnostics.sort_by_key(|d| (d.line, d.column));
            FileProblems { path, diagnostics }
        })
        .collect();
    (files, total)
}

fn lint(root: &Path) -> ProjectProblems {
    let start = Instant::now();
    let _ = fs::create_dir_all(std::env::temp_dir().join("ava-problems"));
    let mut roots = vec![root.to_path_buf()];
    roots.extend(root.canonicalize().ok());
    let jobs = plan(root, &crate::code::project_files(root));
    let queue = Mutex::new(jobs.iter());
    let done = Mutex::new((BTreeSet::new(), vec![], vec![]));
    std::thread::scope(|scope| {
        for _ in 0..WORKERS.min(jobs.len()) {
            scope.spawn(|| {
                loop {
                    let next = queue.lock().unwrap_or_else(PoisonError::into_inner).next();
                    let Some(job) = next else { break };
                    let result = run(job, &roots);
                    let mut done = done.lock().unwrap_or_else(PoisonError::into_inner);
                    match result {
                        Ok(found) => {
                            done.0.insert(job.tool);
                            done.1.extend(found);
                        }
                        Err(why) => {
                            let place = if job.dir.is_empty() { "" } else { " in " };
                            done.2.push(format!("{}{place}{}: {why}", job.tool.name(), job.dir));
                        }
                    }
                }
            });
        }
    });
    let (linters, found, mut failures) = done.into_inner().unwrap_or_else(PoisonError::into_inner);
    failures.sort();
    let (files, total) = group(found, MAX_PROBLEMS);
    ProjectProblems {
        linters: linters.into_iter().map(|t| t.name().to_string()).collect(),
        files,
        total,
        failures,
        ms: u64::try_from(start.elapsed().as_millis()).unwrap_or(u64::MAX),
    }
}

/// The folders being read: one run at a time in each.
static RUNNING: Mutex<BTreeSet<PathBuf>> = Mutex::new(BTreeSet::new());

struct Running(PathBuf);

impl Running {
    fn start(root: &Path) -> Option<Self> {
        let mut running = RUNNING.lock().unwrap_or_else(PoisonError::into_inner);
        running.insert(root.to_path_buf()).then(|| Self(root.to_path_buf()))
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        RUNNING.lock().unwrap_or_else(PoisonError::into_inner).remove(&self.0);
    }
}

/// Every problem the project's own linters find in the open folder, as saved.
#[tauri::command]
pub async fn lint_project(store: State<'_, Store>, project_id: String) -> Result<ProjectProblems> {
    let root = root(&store, &project_id)?;
    crate::github::blocking(move || {
        let _running = Running::start(&root).ok_or("The problems of this folder are already being read.")?;
        Ok(lint(&root))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn diagnostic(line: u32, severity: &str) -> Diagnostic {
        let text = format!(
            r#"[{{"filePath":"a","messages":[{{"ruleId":"r","severity":{},"message":"m","line":{line},"column":1}}]}}]"#,
            if severity == "error" { 2 } else { 1 }
        );
        parse_eslint(&text).unwrap().remove(0).1
    }

    /// A folder with these files (and an executable for each `.bin` one).
    fn folder(files: &[(&str, &str)]) -> (PathBuf, Vec<String>) {
        let root = std::env::temp_dir().join(format!("ava-lint-{}", uuid::Uuid::new_v4()));
        for (path, text) in files {
            let file = root.join(path);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(&file, text).unwrap();
            #[cfg(unix)]
            if path.contains("/.bin/") {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(&file, fs::Permissions::from_mode(0o755)).unwrap();
            }
        }
        let shown = files.iter().map(|(path, _)| path.to_string());
        (root, shown.filter(|p| !p.contains("node_modules")).collect())
    }

    fn jobs_of(jobs: &[Job]) -> Vec<(Tool, &str, Vec<&str>)> {
        jobs.iter()
            .map(|j| {
                let mut files: Vec<&str> = j.files.iter().map(String::as_str).collect();
                files.sort_unstable();
                (j.tool, j.dir.as_str(), files)
            })
            .collect()
    }

    #[test]
    fn resolves_paths() {
        assert_eq!(resolve("apps/web", "../ui/a.ts").as_deref(), Some("apps/ui/a.ts"));
        assert_eq!(resolve("", "./a.ts").as_deref(), Some("a.ts"));
        assert_eq!(resolve("apps", "../../a.ts"), None);
        assert_eq!(upward("a/b").collect::<Vec<_>>(), ["a/b", "a", ""]);
        let roots = [PathBuf::from("/p"), PathBuf::from("/private/p")];
        assert_eq!(from_root(&roots, "x", "/private/p/a.ts").as_deref(), Some("a.ts"));
        assert_eq!(from_root(&roots, "x", "/else/a.ts"), None);
    }

    #[test]
    fn plans_a_monorepo() {
        let (root, files) = folder(&[
            ("node_modules/.bin/oxlint", ""),
            ("node_modules/.bin/tsc", ""),
            ("tsconfig.json", "{}"),
            ("apps/web/tsconfig.json", "{}"),
            ("apps/web/src/a.ts", ""),
            (
                "apps/vite/tsconfig.json",
                "{ \"files\": [], // none\n \"references\": [{ \"path\": \"./tsconfig.app.json\" }, { \"path\": \"../web\" }], }",
            ),
            ("apps/vite/tsconfig.app.json", "{}"),
            ("apps/vite/b.tsx", ""),
            ("old/node_modules/.bin/oxlint", ""),
            ("old/c.js", ""),
        ]);
        let jobs = plan(&root, &files);
        assert_eq!(
            jobs_of(&jobs),
            [
                (Tool::Oxlint, "", vec!["apps/vite/b.tsx", "apps/web/src/a.ts"]),
                (Tool::Oxlint, "old", vec!["old/c.js"]),
                (
                    Tool::TypeScript,
                    "apps/vite",
                    vec![
                        "apps/vite/b.tsx",
                        "apps/vite/tsconfig.app.json",
                        "apps/vite/tsconfig.json"
                    ]
                ),
                (
                    Tool::TypeScript,
                    "apps/web",
                    vec!["apps/web/src/a.ts", "apps/web/tsconfig.json"]
                ),
            ],
            "the root's tsconfig.json has no file of its own, Vite's only points to another"
        );
        assert_eq!(jobs[2].args.last().unwrap(), "tsconfig.app.json");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn runs_eslint_where_it_is_configured() {
        let (root, files) = folder(&[
            ("node_modules/.bin/eslint", ""),
            ("packages/a/eslint.config.js", ""),
            ("packages/a/src/a.ts", ""),
            ("packages/b/.eslintrc.json", "{}"),
            ("packages/b/b.ts", ""),
        ]);
        let jobs = plan(&root, &files);
        assert_eq!(
            jobs_of(&jobs),
            [
                (
                    Tool::Eslint,
                    "packages/a",
                    vec!["packages/a/eslint.config.js", "packages/a/src/a.ts"]
                ),
                (Tool::Eslint, "packages/b", vec!["packages/b/b.ts"]),
            ]
        );
        assert!(!jobs[0].args.contains(&"--ext".to_string()));
        assert!(jobs[1].args.contains(&"--ext".to_string()));
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn keeps_the_folder_s_own_problems() {
        let tsc = "#!/bin/sh\necho 'src/a.ts(2,3): error TS1: bad'\necho 'src/a.ts(2,3): error TS1: bad'\necho '../gen/x.ts(1,1): error TS1: not its own'\n";
        let (root, files) = folder(&[
            (
                "node_modules/.bin/eslint",
                "#!/bin/sh\necho 'No config found' >&2\nexit 2\n",
            ),
            ("node_modules/.bin/tsc", tsc),
            ("web/tsconfig.json", "{}"),
            ("web/src/a.ts", ""),
        ]);
        let result = lint(&root);
        assert_eq!(files.len(), 2);
        assert_eq!(result.linters, ["TypeScript"]);
        assert_eq!(result.failures, ["ESLint: No config found"]);
        assert_eq!(result.total, 1);
        assert_eq!(result.files[0].path, "web/src/a.ts");
        assert_eq!(result.files[0].diagnostics[0].line, 2);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn stops_at_the_most_with_errors_first() {
        let found = vec![
            ("a.ts".to_string(), diagnostic(9, "warning")),
            ("a.ts".to_string(), diagnostic(4, "error")),
            ("b.ts".to_string(), diagnostic(1, "error")),
            ("b.ts".to_string(), diagnostic(1, "error")),
        ];
        let (files, total) = group(found.clone(), 2);
        assert_eq!(total, 3);
        assert_eq!(files.len(), 2);
        assert!(
            files
                .iter()
                .all(|f| f.diagnostics.len() == 1 && f.diagnostics[0].severity == "error")
        );
        let (files, _) = group(found, 10);
        assert_eq!(files[0].diagnostics.iter().map(|d| d.line).collect::<Vec<_>>(), [4, 9]);
    }

    #[test]
    fn one_run_at_a_time_in_a_folder() {
        let root = Path::new("/one-run");
        let first = Running::start(root);
        assert!(first.is_some());
        assert!(Running::start(root).is_none());
        drop(first);
        assert!(Running::start(root).is_some());
    }

    /// On a real folder: `AVA_LINT_ROOT=<folder> cargo test -p <crate> -- --ignored --nocapture lints_for_real`.
    #[test]
    #[ignore = "runs the linters of a real project"]
    fn lints_for_real() {
        let root = PathBuf::from(std::env::var("AVA_LINT_ROOT").unwrap());
        for _ in 0..2 {
            let r = lint(&root);
            println!(
                "{} ms, {:?}, {} problems in {} files, failures {:?}",
                r.ms,
                r.linters,
                r.total,
                r.files.len(),
                r.failures
            );
            for f in r.files.iter().take(5) {
                println!("  {} {:?}", f.path, f.diagnostics.first());
            }
        }
    }
}
