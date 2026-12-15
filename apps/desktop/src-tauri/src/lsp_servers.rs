//! The language servers AVA knows: which one serves a file, where it is found (the project's own, the PATH, then
//! AVA's `servers/` folder in the app data), and how AVA installs a missing one there, never globally: npm packages
//! with the Mac's Node, binaries from GitHub releases (checked against the sha256 GitHub publishes), `go install` or
//! `dotnet tool install` when those exist. settings.json's `languageServers.<language>: false` turns one off.

use crate::wsl::Command;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, SystemTime};

use serde::Serialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::agents::{find_program, program_path};
use crate::lint::node_bin;

type Result<T> = std::result::Result<T, String>;

/// How AVA gets a server.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) enum Install {
    /// npm packages, installed under `servers/npm`.
    Npm(&'static [&'static str]),
    /// A gzipped binary from a GitHub release (rust-analyzer).
    GitHubGz(&'static str),
    /// A zip from a GitHub release, unpacked under `servers/<name>` (clangd and its headers).
    GitHubZip(&'static str),
    /// `go install <module>@latest`, into `servers/bin`.
    Go(&'static str),
    /// `dotnet tool install <tool>`, into `servers/bin`.
    Dotnet(&'static str),
    /// A tarball from a URL, unpacked under `servers/<name>` (jdtls); needs the program named.
    TarGz { url: &'static str, needs: &'static str },
}

/// A language server.
#[derive(Debug)]
pub(crate) struct Spec {
    /// Its name, as shown.
    pub name: &'static str,
    /// The programs that serve the language, in order of preference.
    pub bins: &'static [&'static str],
    pub args: &'static [&'static str],
    /// Places outside the PATH where the Mac may already have it (the Command Line Tools' clangd).
    pub known: &'static [&'static str],
    /// It has to run (`--version`) to count: rustup's proxy is there even without its component.
    pub must_run: bool,
    pub install: Install,
}

const TYPESCRIPT: Spec = Spec {
    name: "typescript-language-server",
    bins: &["typescript-language-server", "vtsls"],
    args: &["--stdio"],
    known: &[],
    must_run: false,
    install: Install::Npm(&["typescript-language-server", "typescript"]),
};
const RUST: Spec = Spec {
    name: "rust-analyzer",
    bins: &["rust-analyzer"],
    args: &[],
    known: &[],
    must_run: true,
    install: Install::GitHubGz("rust-lang/rust-analyzer"),
};
const PYTHON: Spec = Spec {
    name: "pyright",
    bins: &["basedpyright-langserver", "pyright-langserver"],
    args: &["--stdio"],
    known: &[],
    must_run: false,
    install: Install::Npm(&["pyright"]),
};
const GO: Spec = Spec {
    name: "gopls",
    bins: &["gopls"],
    args: &[],
    known: &[],
    must_run: false,
    install: Install::Go("golang.org/x/tools/gopls"),
};
const EXTRACTED: Install = Install::Npm(&["vscode-langservers-extracted"]);
const HTML: Spec = Spec {
    name: "vscode-html-language-server",
    bins: &["vscode-html-language-server"],
    args: &["--stdio"],
    known: &[],
    must_run: false,
    install: EXTRACTED,
};
const CSS: Spec = Spec {
    name: "vscode-css-language-server",
    bins: &["vscode-css-language-server"],
    args: &["--stdio"],
    known: &[],
    must_run: false,
    install: EXTRACTED,
};
const JSON: Spec = Spec {
    name: "vscode-json-language-server",
    bins: &["vscode-json-language-server"],
    args: &["--stdio"],
    known: &[],
    must_run: false,
    install: EXTRACTED,
};
const YAML: Spec = Spec {
    name: "yaml-language-server",
    bins: &["yaml-language-server"],
    args: &["--stdio"],
    known: &[],
    must_run: false,
    install: Install::Npm(&["yaml-language-server"]),
};
const PHP: Spec = Spec {
    name: "intelephense",
    bins: &["intelephense"],
    args: &["--stdio"],
    known: &[],
    must_run: false,
    install: Install::Npm(&["intelephense"]),
};
const CLANGD: Spec = Spec {
    name: "clangd",
    bins: &["clangd"],
    args: &["--background-index"],
    known: &[
        "/Library/Developer/CommandLineTools/usr/bin/clangd",
        "/Applications/Xcode.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin/clangd",
        "/opt/homebrew/opt/llvm/bin/clangd",
        "/usr/local/opt/llvm/bin/clangd",
    ],
    must_run: false,
    install: Install::GitHubZip("clangd/clangd"),
};
const JAVA: Spec = Spec {
    name: "jdtls",
    bins: &["jdtls"],
    args: &[],
    known: &[],
    must_run: false,
    install: Install::TarGz {
        url: "https://download.eclipse.org/jdtls/snapshots/jdt-language-server-latest.tar.gz",
        needs: "java",
    },
};
const CSHARP: Spec = Spec {
    name: "csharp-ls",
    bins: &["csharp-ls"],
    args: &[],
    known: &[],
    must_run: false,
    install: Install::Dotnet("csharp-ls"),
};

/// A file's language, as far as servers go.
#[derive(Debug)]
pub(crate) struct Language {
    /// Its key in settings.json (`languageServers.<key>`) and for installs.
    pub key: &'static str,
    /// Its name, as shown.
    pub label: &'static str,
    /// The LSP language id of the file.
    pub language_id: &'static str,
    pub spec: &'static Spec,
}

/// The language of a file, from its name; None when no server serves it.
pub(crate) fn language(file: &Path) -> Option<Language> {
    let ext = file.extension()?.to_string_lossy().to_lowercase();
    let (key, label, language_id, spec) = match ext.as_str() {
        "ts" | "mts" | "cts" => ("typescript", "TypeScript", "typescript", &TYPESCRIPT),
        "tsx" => ("typescript", "TypeScript", "typescriptreact", &TYPESCRIPT),
        "jsx" => ("typescript", "TypeScript", "javascriptreact", &TYPESCRIPT),
        "js" | "mjs" | "cjs" => ("typescript", "TypeScript", "javascript", &TYPESCRIPT),
        "rs" => ("rust", "Rust", "rust", &RUST),
        "py" | "pyi" => ("python", "Python", "python", &PYTHON),
        "go" => ("go", "Go", "go", &GO),
        "html" | "htm" => ("html", "HTML", "html", &HTML),
        "css" => ("css", "CSS", "css", &CSS),
        "scss" => ("css", "CSS", "scss", &CSS),
        "less" => ("css", "CSS", "less", &CSS),
        "json" => ("json", "JSON", "json", &JSON),
        "jsonc" | "json5" => ("json", "JSON", "jsonc", &JSON),
        "yaml" | "yml" => ("yaml", "YAML", "yaml", &YAML),
        "php" => ("php", "PHP", "php", &PHP),
        "c" => ("cpp", "C/C++", "c", &CLANGD),
        "h" | "hpp" | "hh" | "hxx" | "cpp" | "cc" | "cxx" | "c++" => ("cpp", "C/C++", "cpp", &CLANGD),
        "m" => ("cpp", "C/C++", "objective-c", &CLANGD),
        "mm" => ("cpp", "C/C++", "objective-cpp", &CLANGD),
        "java" => ("java", "Java", "java", &JAVA),
        "cs" => ("csharp", "C#", "csharp", &CSHARP),
        _ => return None,
    };
    Some(Language {
        key,
        label,
        language_id,
        spec,
    })
}

/// The language behind a settings key, for an install asked by key.
pub(crate) fn by_key(key: &str) -> Option<Language> {
    let sample = match key {
        "typescript" => "a.ts",
        "rust" => "a.rs",
        "python" => "a.py",
        "go" => "a.go",
        "html" => "a.html",
        "css" => "a.css",
        "json" => "a.json",
        "yaml" => "a.yaml",
        "php" => "a.php",
        "cpp" => "a.cpp",
        "java" => "a.java",
        "csharp" => "a.cs",
        _ => return None,
    };
    language(Path::new(sample))
}

// ---- Finding a server ---------------------------------------------------------------------------------------------

/// Where AVA installs servers: its own folder in the app data.
pub(crate) fn servers_dir(data: &Path) -> PathBuf {
    data.join("servers")
}

/// Where AVA's own install of a server would be.
fn installed(spec: &Spec, dir: &Path, bin: &str) -> Option<PathBuf> {
    let path = match spec.install {
        Install::Npm(_) => dir.join("npm/node_modules/.bin").join(bin),
        Install::GitHubGz(_) | Install::Go(_) | Install::Dotnet(_) => dir.join("bin").join(bin),
        // The archive's own folder (`clangd_19.1.2/bin/clangd`), whatever its version.
        Install::GitHubZip(_) => std::fs::read_dir(dir.join(spec.name))
            .ok()?
            .flatten()
            .map(|entry| entry.path().join("bin").join(bin))
            .find(|path| path.is_file())?,
        Install::TarGz { .. } => dir.join(spec.name).join("bin").join(bin),
    };
    path.is_file().then_some(path)
}

/// The program for the language: the project's own (`node_modules/.bin`), the PATH's, the Mac's, then AVA's.
pub(crate) fn locate(
    spec: &Spec,
    root: &Path,
    file: &Path,
    dir: &Path,
    on_path: &dyn Fn(&str) -> Option<PathBuf>,
    runs: &dyn Fn(&Path) -> bool,
) -> Option<PathBuf> {
    let project = |bin: &str| match spec.install {
        Install::Npm(_) => node_bin(root, file, bin).map(|(path, _)| path),
        _ => None,
    };
    let known = spec.known.iter().map(PathBuf::from).find(|p| p.is_file());
    spec.bins
        .iter()
        .find_map(|bin| project(bin).or_else(|| on_path(bin).filter(|p| !spec.must_run || runs(p))))
        .or(known)
        .or_else(|| spec.bins.iter().find_map(|bin| installed(spec, dir, bin)))
}

/// Whether the program runs (`--version`).
pub(crate) fn runs(path: &Path) -> bool {
    Command::new(path)
        .arg("--version")
        .env("PATH", program_path())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|s| s.success())
}

// ---- Installing ---------------------------------------------------------------------------------------------------

/// The tools an install may need, found on this Mac.
#[derive(Debug, Default, Clone)]
pub(crate) struct Tools {
    pub npm: Option<PathBuf>,
    pub go: Option<PathBuf>,
    pub dotnet: Option<PathBuf>,
    pub java: Option<PathBuf>,
}

impl Tools {
    pub fn find() -> Self {
        Self {
            npm: find_program("npm"),
            go: find_program("go"),
            dotnet: find_program("dotnet"),
            java: find_program("java").filter(|java| {
                // macOS's /usr/bin/java is a stub that asks to install a JDK.
                Command::new(java)
                    .arg("-version")
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status()
                    .is_ok_and(|s| s.success())
            }),
        }
    }
}

/// How AVA would install a server, or why it cannot.
#[derive(Debug, Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    /// What runs, in a few words ("npm: yaml-language-server").
    pub how: String,
    /// Why AVA cannot install it here; None when it can.
    pub blocked: Option<String>,
}

pub(crate) fn plan(spec: &Spec, tools: &Tools) -> Plan {
    let (how, blocked) = match spec.install {
        Install::Npm(packages) => (
            format!("npm: {}", packages.join(", ")),
            tools
                .npm
                .is_none()
                .then(|| "Install Node.js first: npm installs it.".to_owned()),
        ),
        Install::GitHubGz(repo) | Install::GitHubZip(repo) => (format!("GitHub release of {repo}"), None),
        Install::Go(module) => (
            format!("go install {module}"),
            tools
                .go
                .is_none()
                .then(|| "Install Go first: go installs gopls.".to_owned()),
        ),
        Install::Dotnet(tool) => (
            format!("dotnet tool install {tool}"),
            tools
                .dotnet
                .is_none()
                .then(|| "Install the .NET SDK first: dotnet installs it.".to_owned()),
        ),
        Install::TarGz { needs, .. } => (
            format!("Eclipse's {}", spec.name),
            (needs == "java" && tools.java.is_none()).then(|| "Install a JDK (21 or later) first.".to_owned()),
        ),
    };
    Plan { how, blocked }
}

/// The asset of a GitHub release for this Mac (or Linux machine).
pub(crate) fn pick_asset<'a>(install: Install, os: &str, arch: &str, names: &'a [String]) -> Option<&'a String> {
    match install {
        Install::GitHubGz(_) => {
            let triple = match os {
                "macos" => "apple-darwin",
                _ => "unknown-linux-gnu",
            };
            let want = format!("rust-analyzer-{arch}-{triple}.gz");
            names.iter().find(|n| **n == want)
        }
        Install::GitHubZip(_) => {
            let prefix = if os == "macos" { "clangd-mac-" } else { "clangd-linux-" };
            names.iter().find(|n| n.starts_with(prefix) && n.ends_with(".zip"))
        }
        _ => None,
    }
}

/// The sha256 of the bytes, in hex.
pub(crate) fn sha256(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

/// Checks the bytes against GitHub's `digest` (`sha256:<hex>`); no digest published passes.
pub(crate) fn check_digest(bytes: &[u8], digest: Option<&str>) -> Result<()> {
    let Some(want) = digest.and_then(|d| d.strip_prefix("sha256:")) else {
        return Ok(());
    };
    if sha256(bytes).eq_ignore_ascii_case(want.trim()) {
        Ok(())
    } else {
        Err("The download does not match the sha256 GitHub publishes: not installed.".into())
    }
}

pub(crate) fn http() -> Result<reqwest::blocking::Client> {
    reqwest::blocking::Client::builder()
        .user_agent("AVA Code")
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(600))
        .build()
        .map_err(|e| e.to_string())
}

pub(crate) fn download(client: &reqwest::blocking::Client, url: &str) -> Result<Vec<u8>> {
    let response = client
        .get(url)
        .send()
        .map_err(|e| format!("Could not download {url}: {e}"))?;
    if !response.status().is_success() {
        return Err(format!("Could not download {url} ({}).", response.status()));
    }
    response.bytes().map(|b| b.to_vec()).map_err(|e| e.to_string())
}

pub(crate) fn run(command: &mut Command, what: &str) -> Result<()> {
    let output = command
        .env("PATH", program_path())
        .output()
        .map_err(|e| format!("{what}: {e}"))?;
    if output.status.success() {
        return Ok(());
    }
    let error = String::from_utf8_lossy(&output.stderr);
    let last = error.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("failed");
    Err(format!("{what}: {last}"))
}

pub(crate) fn make_executable(path: &Path) -> Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).map_err(|e| e.to_string())?;
    }
    let _ = path;
    Ok(())
}

/// Installs the server into `dir`; `step` says what it is doing.
pub(crate) fn install(spec: &Spec, dir: &Path, tools: &Tools, step: &dyn Fn(&str)) -> Result<()> {
    if let Some(blocked) = plan(spec, tools).blocked {
        return Err(blocked);
    }
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    match spec.install {
        Install::Npm(packages) => {
            step(&format!("Installing {} with npm…", packages.join(", ")));
            let npm = tools.npm.as_ref().ok_or("No npm")?;
            let prefix = dir.join("npm");
            std::fs::create_dir_all(&prefix).map_err(|e| e.to_string())?;
            run(
                Command::new(npm)
                    .args(["install", "--no-audit", "--no-fund", "--prefix"])
                    .arg(&prefix)
                    .args(packages.iter().map(|p| format!("{p}@latest"))),
                "npm install failed",
            )
        }
        Install::Go(module) => {
            step("Installing with go install…");
            let go = tools.go.as_ref().ok_or("No go")?;
            run(
                Command::new(go)
                    .arg("install")
                    .arg(format!("{module}@latest"))
                    .env("GOBIN", dir.join("bin")),
                "go install failed",
            )
        }
        Install::Dotnet(tool) => {
            step("Installing with dotnet…");
            let dotnet = tools.dotnet.as_ref().ok_or("No dotnet")?;
            let bin = dir.join("bin");
            // `install` fails when it is there already: update it then.
            let installed = bin.join(tool).is_file();
            run(
                Command::new(dotnet)
                    .args([
                        "tool",
                        if installed { "update" } else { "install" },
                        tool,
                        "--tool-path",
                    ])
                    .arg(&bin),
                "dotnet tool install failed",
            )
        }
        Install::GitHubGz(repo) | Install::GitHubZip(repo) => install_release(spec, repo, dir, step),
        Install::TarGz { url, .. } => {
            step(&format!("Downloading {}…", spec.name));
            let client = http()?;
            let bytes = download(&client, url)?;
            // Eclipse publishes the sha256 next to the tarball.
            if let Ok(sum) = download(&client, &format!("{url}.sha256")) {
                let want = String::from_utf8_lossy(&sum);
                let want = want.split_whitespace().next().unwrap_or_default();
                if !want.is_empty() && !sha256(&bytes).eq_ignore_ascii_case(want) {
                    return Err("The download does not match its published sha256: not installed.".into());
                }
            }
            step("Unpacking…");
            let target = dir.join(spec.name);
            let _ = std::fs::remove_dir_all(&target);
            std::fs::create_dir_all(&target).map_err(|e| e.to_string())?;
            let archive = dir.join(format!("{}.tar.gz", spec.name));
            std::fs::write(&archive, &bytes).map_err(|e| e.to_string())?;
            let unpacked = run(
                Command::new("tar").arg("-xzf").arg(&archive).arg("-C").arg(&target),
                "Could not unpack it",
            );
            let _ = std::fs::remove_file(&archive);
            unpacked
        }
    }
}

#[derive(serde::Deserialize)]
pub(crate) struct Release {
    pub tag_name: String,
    pub assets: Vec<Asset>,
}

#[derive(serde::Deserialize)]
pub(crate) struct Asset {
    pub name: String,
    pub browser_download_url: String,
    #[serde(default)]
    pub digest: Option<String>,
}

/// The latest release of a GitHub repository, with its assets.
pub(crate) fn latest_release(client: &reqwest::blocking::Client, repo: &str) -> Result<Release> {
    let mut request = client
        .get(format!("https://api.github.com/repos/{repo}/releases/latest"))
        .header("Accept", "application/vnd.github+json");
    // Signed in to gh: a higher rate limit. Never stored.
    if let Ok(token) = crate::github::gh_token() {
        request = request.bearer_auth(token);
    }
    request
        .send()
        .and_then(reqwest::blocking::Response::error_for_status)
        .and_then(reqwest::blocking::Response::json)
        .map_err(|e| format!("Could not read {repo}'s releases: {e}"))
}

fn install_release(spec: &Spec, repo: &str, dir: &Path, step: &dyn Fn(&str)) -> Result<()> {
    step(&format!("Looking for the latest {}…", spec.name));
    let client = http()?;
    let release = latest_release(&client, repo)?;
    let names: Vec<String> = release.assets.iter().map(|a| a.name.clone()).collect();
    let os = if cfg!(target_os = "macos") { "macos" } else { "linux" };
    let arch = if cfg!(target_arch = "aarch64") {
        "aarch64"
    } else {
        "x86_64"
    };
    let name = pick_asset(spec.install, os, arch, &names)
        .ok_or_else(|| format!("{} {} has no build for this machine.", spec.name, release.tag_name))?;
    let asset = release.assets.iter().find(|a| &a.name == name).ok_or("No asset")?;
    step(&format!("Downloading {} {}…", spec.name, release.tag_name));
    let bytes = download(&client, &asset.browser_download_url)?;
    check_digest(&bytes, asset.digest.as_deref())?;
    step("Unpacking…");
    match spec.install {
        Install::GitHubGz(_) => {
            let bin = dir.join("bin");
            std::fs::create_dir_all(&bin).map_err(|e| e.to_string())?;
            let gz = bin.join(format!("{}.gz", spec.name));
            std::fs::write(&gz, &bytes).map_err(|e| e.to_string())?;
            run(Command::new("gunzip").arg("-f").arg(&gz), "Could not unpack it")?;
            make_executable(&bin.join(spec.name))
        }
        _ => {
            let target = dir.join(spec.name);
            let _ = std::fs::remove_dir_all(&target);
            std::fs::create_dir_all(&target).map_err(|e| e.to_string())?;
            let zip = dir.join(format!("{}.zip", spec.name));
            std::fs::write(&zip, &bytes).map_err(|e| e.to_string())?;
            let unpacked = run(
                Command::new("unzip")
                    .arg("-q")
                    .arg("-o")
                    .arg(&zip)
                    .arg("-d")
                    .arg(&target),
                "Could not unpack it",
            );
            let _ = std::fs::remove_file(&zip);
            unpacked
        }
    }
}

// ---- What a server is told ------------------------------------------------------------------------------------------

/// The `initializationOptions` a server gets.
pub(crate) fn initialization_options(spec: &Spec) -> Value {
    match spec.name {
        "vscode-json-language-server" | "vscode-html-language-server" | "vscode-css-language-server" => {
            json!({ "provideFormatter": true })
        }
        _ => Value::Null,
    }
}

/// The settings a server reads (`workspace/configuration`, `didChangeConfiguration`): JSON's schemas from
/// SchemaStore's catalog, YAML's schema store.
pub(crate) fn settings(spec: &Spec, data: &Path) -> Value {
    match spec.name {
        "vscode-json-language-server" => json!({
            "json": {
                "validate": { "enable": true },
                "format": { "enable": true },
                "schemaDownload": { "enable": true },
                "schemas": json_schemas(data),
            }
        }),
        "yaml-language-server" => json!({
            "yaml": {
                "validate": true,
                "hover": true,
                "completion": true,
                "format": { "enable": true },
                "keyOrdering": false,
                "schemaStore": { "enable": true, "url": CATALOG },
            },
            "redhat": { "telemetry": { "enabled": false } },
        }),
        "vscode-css-language-server" => json!({
            "css": { "validate": true }, "scss": { "validate": true }, "less": { "validate": true },
        }),
        "vscode-html-language-server" => json!({
            "html": { "validate": { "scripts": true, "styles": true }, "suggest": { "html5": true } },
        }),
        _ => Value::Null,
    }
}

const CATALOG: &str = "https://www.schemastore.org/api/json/catalog.json";

/// SchemaStore's catalog as the JSON server's `json.schemas`: cached a week in `servers/`, a short list without.
fn json_schemas(data: &Path) -> Value {
    let cache = servers_dir(data).join("schemastore-catalog.json");
    let fresh = std::fs::metadata(&cache)
        .and_then(|m| m.modified())
        .is_ok_and(|t| SystemTime::now().duration_since(t).unwrap_or_default() < Duration::from_secs(7 * 86_400));
    if !fresh {
        let fetched = reqwest::blocking::Client::builder()
            .user_agent("AVA Code")
            .timeout(Duration::from_secs(5))
            .build()
            .ok()
            .and_then(|c| c.get(CATALOG).send().ok())
            .filter(|r| r.status().is_success())
            .and_then(|r| r.text().ok())
            .filter(|t| serde_json::from_str::<Value>(t).is_ok());
        if let Some(text) = fetched {
            let _ = std::fs::create_dir_all(servers_dir(data));
            let _ = std::fs::write(&cache, text);
        }
    }
    let catalog = std::fs::read_to_string(&cache)
        .ok()
        .and_then(|t| serde_json::from_str::<Value>(&t).ok());
    catalog.map_or_else(fallback_schemas, |c| schemas_of(&c))
}

/// The catalog's schemas that say which files they are for.
pub(crate) fn schemas_of(catalog: &Value) -> Value {
    let list = catalog["schemas"].as_array().cloned().unwrap_or_default();
    Value::Array(
        list.into_iter()
            .filter(|s| s["url"].is_string() && s["fileMatch"].as_array().is_some_and(|m| !m.is_empty()))
            .map(|s| json!({ "fileMatch": s["fileMatch"], "url": s["url"] }))
            .collect(),
    )
}

fn fallback_schemas() -> Value {
    let base = "https://json.schemastore.org";
    json!([
        { "fileMatch": ["package.json"], "url": format!("{base}/package.json") },
        { "fileMatch": ["tsconfig.json", "tsconfig.*.json", "tsconfig-*.json"], "url": format!("{base}/tsconfig.json") },
        { "fileMatch": ["jsconfig.json", "jsconfig.*.json"], "url": format!("{base}/jsconfig.json") },
        { "fileMatch": [".eslintrc", ".eslintrc.json"], "url": format!("{base}/eslintrc.json") },
        { "fileMatch": [".prettierrc", ".prettierrc.json"], "url": format!("{base}/prettierrc.json") },
        { "fileMatch": ["turbo.json"], "url": "https://turbo.build/schema.json" },
        { "fileMatch": ["composer.json"], "url": format!("{base}/composer.json") },
        { "fileMatch": [".babelrc", "babel.config.json"], "url": format!("{base}/babelrc.json") },
    ])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("ava-lsp-{name}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn touch(path: &Path) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, "").unwrap();
    }

    #[test]
    fn every_language_has_its_server() {
        let cases = [
            ("a.tsx", "typescript", "typescriptreact", "typescript-language-server"),
            ("a.mjs", "typescript", "javascript", "typescript-language-server"),
            ("a.rs", "rust", "rust", "rust-analyzer"),
            ("a.py", "python", "python", "pyright"),
            ("a.go", "go", "go", "gopls"),
            ("a.htm", "html", "html", "vscode-html-language-server"),
            ("a.scss", "css", "scss", "vscode-css-language-server"),
            ("a.less", "css", "less", "vscode-css-language-server"),
            ("a.jsonc", "json", "jsonc", "vscode-json-language-server"),
            ("a.yml", "yaml", "yaml", "yaml-language-server"),
            ("a.php", "php", "php", "intelephense"),
            ("a.hpp", "cpp", "cpp", "clangd"),
            ("a.c", "cpp", "c", "clangd"),
            ("A.java", "java", "java", "jdtls"),
            ("a.cs", "csharp", "csharp", "csharp-ls"),
        ];
        for (file, key, id, name) in cases {
            let lang = language(Path::new(file)).unwrap_or_else(|| panic!("{file}"));
            assert_eq!((lang.key, lang.language_id, lang.spec.name), (key, id, name), "{file}");
            assert_eq!(by_key(key).map(|l| l.spec.name), Some(name));
        }
        assert!(language(Path::new("README.md")).is_none());
        assert!(by_key("cobol").is_none());
    }

    #[test]
    fn install_plans_follow_the_tools_at_hand() {
        let none = Tools::default();
        let all = Tools {
            npm: Some("/usr/bin/npm".into()),
            go: Some("/usr/bin/go".into()),
            dotnet: Some("/usr/bin/dotnet".into()),
            java: Some("/usr/bin/java".into()),
        };
        // npm packages need Node.
        assert_eq!(plan(&YAML, &all).how, "npm: yaml-language-server");
        assert!(plan(&YAML, &all).blocked.is_none());
        assert!(plan(&YAML, &none).blocked.unwrap().contains("Node.js"));
        assert_eq!(
            plan(&TYPESCRIPT, &all).how,
            "npm: typescript-language-server, typescript"
        );
        assert_eq!(plan(&JSON, &all).how, "npm: vscode-langservers-extracted");
        // Releases need nothing.
        assert!(plan(&RUST, &none).blocked.is_none());
        assert!(plan(&CLANGD, &none).blocked.is_none());
        // Toolchains install their own.
        assert!(plan(&GO, &none).blocked.unwrap().contains("Go"));
        assert!(plan(&GO, &all).blocked.is_none());
        assert!(plan(&CSHARP, &none).blocked.is_some());
        assert!(plan(&JAVA, &none).blocked.unwrap().contains("JDK"));
        assert!(plan(&JAVA, &all).blocked.is_none());
    }

    #[test]
    fn finds_the_project_s_then_the_path_s_then_ava_s() {
        let root = temp("root");
        let data = temp("data");
        let file = root.join("src/a.ts");
        touch(&file);
        let nowhere = |_: &str| None;
        let ok = |_: &Path| true;
        assert_eq!(locate(&TYPESCRIPT, &root, &file, &data, &nowhere, &ok), None);
        // AVA's install.
        let ava = data.join("npm/node_modules/.bin/typescript-language-server");
        touch(&ava);
        assert_eq!(
            locate(&TYPESCRIPT, &root, &file, &data, &nowhere, &ok),
            Some(ava.clone())
        );
        // The PATH's wins over AVA's.
        let global = PathBuf::from("/opt/bin/typescript-language-server");
        let path = |name: &str| (name == "typescript-language-server").then(|| global.clone());
        assert_eq!(
            locate(&TYPESCRIPT, &root, &file, &data, &path, &ok),
            Some(global.clone())
        );
        // The project's wins over all.
        let local = root.join("node_modules/.bin/typescript-language-server");
        touch(&local);
        assert_eq!(locate(&TYPESCRIPT, &root, &file, &data, &path, &ok), Some(local));

        // rust-analyzer on the PATH must run; else AVA's.
        let proxy = |_: &str| Some(PathBuf::from("/x/rust-analyzer"));
        let broken = |_: &Path| false;
        assert_eq!(locate(&RUST, &root, &file, &data, &proxy, &broken), None);
        let ra = data.join("bin/rust-analyzer");
        touch(&ra);
        assert_eq!(locate(&RUST, &root, &file, &data, &proxy, &broken), Some(ra));

        // clangd from its release folder, whatever the version.
        let clangd = data.join("clangd/clangd_19.1.2/bin/clangd");
        touch(&clangd);
        let found = locate(&CLANGD, &root, &file, &data, &nowhere, &ok).unwrap();
        // The Command Line Tools' one wins when this Mac has it.
        assert!(found == clangd || CLANGD.known.iter().any(|k| found == Path::new(k)));
        let _ = std::fs::remove_dir_all(root);
        let _ = std::fs::remove_dir_all(data);
    }

    #[test]
    fn picks_the_release_asset_for_the_machine() {
        let names: Vec<String> = [
            "rust-analyzer-aarch64-apple-darwin.gz",
            "rust-analyzer-x86_64-apple-darwin.gz",
            "rust-analyzer-x86_64-unknown-linux-gnu.gz",
            "rust-analyzer-aarch64-apple-darwin.zip",
            "clangd-mac-19.1.2.zip",
            "clangd-linux-19.1.2.zip",
            "clangd_indexing_tools-mac-19.1.2.zip",
        ]
        .map(String::from)
        .to_vec();
        let gz = Install::GitHubGz("rust-lang/rust-analyzer");
        let zip = Install::GitHubZip("clangd/clangd");
        assert_eq!(
            pick_asset(gz, "macos", "aarch64", &names).map(String::as_str),
            Some("rust-analyzer-aarch64-apple-darwin.gz")
        );
        assert_eq!(
            pick_asset(gz, "linux", "x86_64", &names).map(String::as_str),
            Some("rust-analyzer-x86_64-unknown-linux-gnu.gz")
        );
        assert_eq!(pick_asset(gz, "linux", "aarch64", &names), None);
        assert_eq!(
            pick_asset(zip, "macos", "aarch64", &names).map(String::as_str),
            Some("clangd-mac-19.1.2.zip")
        );
        assert_eq!(
            pick_asset(zip, "linux", "x86_64", &names).map(String::as_str),
            Some("clangd-linux-19.1.2.zip")
        );
    }

    #[test]
    fn checks_github_s_sha256() {
        let bytes = b"hello";
        let sum = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";
        assert_eq!(sha256(bytes), sum);
        assert!(check_digest(bytes, Some(&format!("sha256:{sum}"))).is_ok());
        assert!(check_digest(bytes, Some(&format!("sha256:{}", sum.to_uppercase()))).is_ok());
        assert!(check_digest(b"tampered", Some(&format!("sha256:{sum}"))).is_err());
        // Nothing published: nothing to check against.
        assert!(check_digest(bytes, None).is_ok());
    }

    #[test]
    fn json_schemas_come_from_the_catalog() {
        let catalog = json!({ "schemas": [
            { "name": "package.json", "fileMatch": ["package.json"], "url": "https://json.schemastore.org/package.json" },
            { "name": "no files", "url": "https://example.com/a.json" },
            { "name": "empty", "fileMatch": [], "url": "https://example.com/b.json" },
        ]});
        assert_eq!(
            schemas_of(&catalog),
            json!([{ "fileMatch": ["package.json"], "url": "https://json.schemastore.org/package.json" }])
        );
        assert!(fallback_schemas().as_array().unwrap().len() > 3);
        assert_eq!(settings(&YAML, Path::new("/x"))["yaml"]["schemaStore"]["enable"], true);
        assert_eq!(initialization_options(&JSON)["provideFormatter"], true);
        assert_eq!(initialization_options(&RUST), Value::Null);
    }
}
