//! The debug adapters AVA runs, installed on demand into the app data's `servers/` like the language servers
//! (`lsp_servers.rs`): js-debug for Node (its `dapDebugServer` from the GitHub release, run with the Mac's node, over
//! TCP), CodeLLDB for Rust, C and C++ (the release's vsix for this Mac, its `codelldb` over stdio) and debugpy for
//! Python (pip, in a venv of its own, `python -m debugpy.adapter` over stdio).

use crate::wsl::Command;
use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::json;
use tauri::State;
use tauri::ipc::Channel;

use crate::agents::find_program;
use crate::lsp_servers::{Plan, check_digest, download, http, latest_release, make_executable, run, servers_dir};
use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Adapter {
    Node,
    Lldb,
    Python,
}

pub(crate) const ALL: [Adapter; 3] = [Adapter::Node, Adapter::Lldb, Adapter::Python];

impl Adapter {
    /// The adapter for a launch configuration's `type`.
    pub fn of(kind: &str) -> Option<Self> {
        match kind {
            "pwa-node" | "node" => Some(Self::Node),
            "lldb" | "codelldb" => Some(Self::Lldb),
            "python" | "debugpy" => Some(Self::Python),
            _ => None,
        }
    }

    pub fn by_id(id: &str) -> Option<Self> {
        ALL.into_iter().find(|a| a.id() == id)
    }

    pub fn id(self) -> &'static str {
        match self {
            Self::Node => "node",
            Self::Lldb => "lldb",
            Self::Python => "python",
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Node => "js-debug",
            Self::Lldb => "CodeLLDB",
            Self::Python => "debugpy",
        }
    }

    /// Its folder in `servers/`.
    fn folder(self) -> &'static str {
        match self {
            Self::Node => "js-debug",
            Self::Lldb => "codelldb",
            Self::Python => "debugpy",
        }
    }

    fn repo(self) -> Option<&'static str> {
        match self {
            Self::Node => Some("microsoft/vscode-js-debug"),
            Self::Lldb => Some("vadimcn/codelldb"),
            Self::Python => None,
        }
    }
}

/// How an adapter is reached once started.
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Transport {
    /// It reads and writes DAP on its standard input and output.
    Stdio,
    /// It listens on a TCP port, given on its command line (`{port}` in `args`).
    Tcp,
}

/// The command that starts an adapter.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Launcher {
    pub program: PathBuf,
    pub args: Vec<String>,
    pub transport: Transport,
}

fn text(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

/// The adapter installed in `dir` (`servers/`), ready to start; None when it is not.
pub(crate) fn launcher(adapter: Adapter, dir: &Path, node: Option<PathBuf>) -> Option<Launcher> {
    let base = dir.join(adapter.folder());
    match adapter {
        Adapter::Node => {
            let script = base.join("js-debug/src/dapDebugServer.js");
            script.is_file().then_some(())?;
            Some(Launcher {
                program: node?,
                args: vec![text(&script), "{port}".into(), "127.0.0.1".into()],
                transport: Transport::Tcp,
            })
        }
        Adapter::Lldb => {
            let program = base.join("extension/adapter/codelldb");
            program.is_file().then_some(())?;
            let lib = ["liblldb.dylib", "liblldb.so"]
                .iter()
                .map(|l| base.join("extension/lldb/lib").join(l))
                .find(|l| l.is_file());
            let mut args = vec![];
            if let Some(lib) = lib {
                args = vec!["--liblldb".into(), text(&lib)];
            }
            Some(Launcher {
                program,
                args,
                transport: Transport::Stdio,
            })
        }
        Adapter::Python => {
            let python = base.join("bin/python");
            let has_debugpy = std::fs::read_dir(base.join("lib"))
                .ok()?
                .flatten()
                .any(|entry| entry.path().join("site-packages/debugpy").is_dir());
            (python.is_file() && has_debugpy).then(|| Launcher {
                program: python,
                args: vec!["-m".into(), "debugpy.adapter".into()],
                transport: Transport::Stdio,
            })
        }
    }
}

/// How AVA would install the adapter, or why it cannot here.
pub(crate) fn plan(adapter: Adapter, node: bool, python: bool) -> Plan {
    let (how, blocked) = match adapter {
        Adapter::Node => (
            "GitHub release of microsoft/vscode-js-debug".to_owned(),
            (!node).then(|| "Install Node.js first: js-debug runs on it.".to_owned()),
        ),
        Adapter::Lldb => ("GitHub release of vadimcn/codelldb".to_owned(), None),
        Adapter::Python => (
            "pip: debugpy, in a venv of its own".to_owned(),
            (!python).then(|| "Install Python 3 first: pip installs debugpy.".to_owned()),
        ),
    };
    Plan { how, blocked }
}

/// The release asset for this machine.
pub(crate) fn pick_asset<'a>(adapter: Adapter, os: &str, arch: &str, names: &'a [String]) -> Option<&'a String> {
    match adapter {
        Adapter::Node => names
            .iter()
            .find(|n| n.starts_with("js-debug-dap-") && n.ends_with(".tar.gz")),
        Adapter::Lldb => {
            let os = if os == "macos" { "darwin" } else { "linux" };
            let arch = if arch == "aarch64" { "arm64" } else { "x64" };
            let want = format!("codelldb-{os}-{arch}.vsix");
            names.iter().find(|n| **n == want)
        }
        Adapter::Python => None,
    }
}

/// Installs the adapter into `dir`; `step` says what it does.
pub(crate) fn install(adapter: Adapter, dir: &Path, step: &dyn Fn(&str)) -> Result<()> {
    let python = find_program("python3");
    if let Some(blocked) = plan(adapter, find_program("node").is_some(), python.is_some()).blocked {
        return Err(blocked);
    }
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let target = dir.join(adapter.folder());
    if adapter == Adapter::Python {
        let python = python.ok_or("No python3")?;
        step("Making a venv for debugpy…");
        run(
            Command::new(python).args(["-m", "venv"]).arg(&target),
            "Could not make a venv",
        )?;
        step("Installing debugpy with pip…");
        return run(
            Command::new(target.join("bin/python")).args(["-m", "pip", "install", "--quiet", "--upgrade", "debugpy"]),
            "pip install debugpy failed",
        );
    }
    let repo = adapter.repo().ok_or("No release")?;
    step(&format!("Looking for the latest {}…", adapter.name()));
    let client = http()?;
    let release = latest_release(&client, repo)?;
    let names: Vec<String> = release.assets.iter().map(|a| a.name.clone()).collect();
    let os = if cfg!(target_os = "macos") { "macos" } else { "linux" };
    let arch = if cfg!(target_arch = "aarch64") {
        "aarch64"
    } else {
        "x86_64"
    };
    let name = pick_asset(adapter, os, arch, &names)
        .ok_or_else(|| format!("{} {} has no build for this machine.", adapter.name(), release.tag_name))?;
    let asset = release.assets.iter().find(|a| &a.name == name).ok_or("No asset")?;
    step(&format!("Downloading {} {}…", adapter.name(), release.tag_name));
    let bytes = download(&client, &asset.browser_download_url)?;
    check_digest(&bytes, asset.digest.as_deref())?;
    step("Unpacking…");
    let _ = std::fs::remove_dir_all(&target);
    std::fs::create_dir_all(&target).map_err(|e| e.to_string())?;
    let archive = dir.join(name);
    std::fs::write(&archive, &bytes).map_err(|e| e.to_string())?;
    let unpacked = match adapter {
        Adapter::Node => run(
            Command::new("tar").arg("-xzf").arg(&archive).arg("-C").arg(&target),
            "Could not unpack it",
        ),
        _ => run(
            Command::new("unzip")
                .args(["-q", "-o"])
                .arg(&archive)
                .arg("-d")
                .arg(&target),
            "Could not unpack it",
        ),
    };
    let _ = std::fs::remove_file(&archive);
    unpacked?;
    if adapter == Adapter::Lldb {
        // A vsix is a zip: it keeps no execute bit.
        make_executable(&target.join("extension/adapter/codelldb"))?;
        for entry in std::fs::read_dir(target.join("extension/lldb/bin"))
            .into_iter()
            .flatten()
            .flatten()
        {
            make_executable(&entry.path())?;
        }
    }
    Ok(())
}

/// An adapter, installed or not, and how AVA would install it.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdapterStatus {
    id: &'static str,
    name: &'static str,
    installed: bool,
    plan: Plan,
    exception_filters: serde_json::Value,
}

/// What each adapter can stop on, as the versions AVA installs announce it: shown before a session of it runs.
fn exception_filters(adapter: Adapter) -> serde_json::Value {
    let filter =
        |filter: &str, label: &str, default: bool| json!({ "filter": filter, "label": label, "default": default });
    json!(match adapter {
        Adapter::Node => vec![
            filter("all", "Caught Exceptions", false),
            filter("uncaught", "Uncaught Exceptions", false),
        ],
        Adapter::Lldb => vec![
            filter("cpp_throw", "C++: on throw", true),
            filter("cpp_catch", "C++: on catch", false),
        ],
        Adapter::Python => vec![
            filter("raised", "Raised Exceptions", false),
            filter("uncaught", "Uncaught Exceptions", true),
            filter("userUnhandled", "User Uncaught Exceptions", false),
        ],
    })
}

#[tauri::command]
pub async fn dap_adapters(store: State<'_, Store>) -> Result<Vec<AdapterStatus>> {
    let dir = servers_dir(&store.dir());
    crate::github::blocking(move || {
        let node = find_program("node");
        let python = find_program("python3").is_some();
        Ok(ALL
            .into_iter()
            .map(|a| AdapterStatus {
                id: a.id(),
                name: a.name(),
                installed: launcher(a, &dir, node.clone()).is_some(),
                plan: plan(a, node.is_some(), python),
                exception_filters: exception_filters(a),
            })
            .collect())
    })
    .await
}

/// Installs an adapter; its steps go to `on_progress`.
#[tauri::command]
pub async fn dap_install(store: State<'_, Store>, adapter: String, on_progress: Channel<String>) -> Result<()> {
    let adapter = Adapter::by_id(&adapter).ok_or("AVA has no such debugger.")?;
    let dir = servers_dir(&store.dir());
    crate::github::blocking(move || {
        install(adapter, &dir, &|message| {
            let _ = on_progress.send(message.to_owned());
        })
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn types_map_to_adapters() {
        assert_eq!(Adapter::of("node"), Some(Adapter::Node));
        assert_eq!(Adapter::of("pwa-node"), Some(Adapter::Node));
        assert_eq!(Adapter::of("lldb"), Some(Adapter::Lldb));
        assert_eq!(Adapter::of("debugpy"), Some(Adapter::Python));
        assert_eq!(Adapter::of("cppdbg"), None);
        assert_eq!(Adapter::by_id("lldb"), Some(Adapter::Lldb));
    }

    #[test]
    fn picks_release_assets() {
        let names: Vec<String> = [
            "js-debug-dap-v1.151.0.tar.gz",
            "ms-vscode.js-debug.1.151.0.vsix",
            "codelldb-darwin-arm64.vsix",
            "codelldb-darwin-x64.vsix",
            "codelldb-linux-x64.vsix",
        ]
        .map(String::from)
        .to_vec();
        assert_eq!(
            pick_asset(Adapter::Node, "macos", "aarch64", &names).map(String::as_str),
            Some("js-debug-dap-v1.151.0.tar.gz")
        );
        assert_eq!(
            pick_asset(Adapter::Lldb, "macos", "aarch64", &names).map(String::as_str),
            Some("codelldb-darwin-arm64.vsix")
        );
        assert_eq!(
            pick_asset(Adapter::Lldb, "linux", "x86_64", &names).map(String::as_str),
            Some("codelldb-linux-x64.vsix")
        );
        assert_eq!(pick_asset(Adapter::Lldb, "linux", "aarch64", &names), None);
    }

    #[test]
    fn finds_installed_adapters() {
        let dir = std::env::temp_dir().join(format!("ava-dap-{}", uuid::Uuid::new_v4()));
        let node = Some(PathBuf::from("/usr/local/bin/node"));
        assert_eq!(launcher(Adapter::Node, &dir, node.clone()), None);
        let script = dir.join("js-debug/js-debug/src/dapDebugServer.js");
        std::fs::create_dir_all(script.parent().unwrap()).unwrap();
        std::fs::write(&script, "").unwrap();
        let found = launcher(Adapter::Node, &dir, node).unwrap();
        assert_eq!(found.transport, Transport::Tcp);
        assert_eq!(found.args[1], "{port}");
        assert_eq!(launcher(Adapter::Node, &dir, None), None);
        let lldb = dir.join("codelldb/extension/adapter/codelldb");
        std::fs::create_dir_all(lldb.parent().unwrap()).unwrap();
        std::fs::write(&lldb, "").unwrap();
        assert_eq!(launcher(Adapter::Lldb, &dir, None).unwrap().transport, Transport::Stdio);
        assert!(plan(Adapter::Python, true, false).blocked.is_some());
        let _ = std::fs::remove_dir_all(dir);
    }

    /// Installs every adapter into `AVA_DAP_SERVERS`, for the tests that run the real ones (`dap.rs`).
    #[test]
    #[ignore = "downloads the adapters: AVA_DAP_SERVERS"]
    fn real_install() {
        let dir = PathBuf::from(std::env::var("AVA_DAP_SERVERS").unwrap());
        for adapter in ALL {
            if launcher(adapter, &dir, find_program("node")).is_none() {
                install(adapter, &dir, &|step| eprintln!("{step}")).unwrap();
            }
            assert!(launcher(adapter, &dir, find_program("node")).is_some(), "{adapter:?}");
        }
    }
}
