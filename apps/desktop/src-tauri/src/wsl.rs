//! Windows: AVA runs on Windows, the work runs in WSL, as Orca does it. Projects live in a distro (settings.json's
//! `wsl.distro`, WSL's default one when unset) and are
//! opened through its share (`\\wsl.localhost\Ubuntu\home\me\project`); git, gh, the agents, terminals and every other
//! developer tool run inside the distro through `wsl.exe`.
//!
//! The rest of the backend stays written for one Unix: it imports [`Command`] from here instead of
//! `std::process`. On macOS and Linux that is `std::process::Command` itself. On Windows it is a stand-in with the same
//! methods that, when spawned, runs the program in WSL (`wsl.exe --cd <dir> --exec env K=V <program> <args>`) and
//! turns every Windows path among its directory, arguments and environment into its Linux form. A Windows program
//! (`*.exe`, `*.cmd`) stays on Windows: Explorer, `cmd.exe`.
//!
//! At launch, [`setup`] reads the distro (its name, the user's home and shell) once and sets `HOME` to the home's
//! Windows path and `SHELL` to the shell, so the code that reads `~/.claude` or launches the login shell works as is.
//! Choosing another distro therefore takes effect at the next launch.

use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};

#[cfg(windows)]
#[allow(unused_imports)]
pub use process::{Child, ChildStderr, ChildStdin, ChildStdout, Stdio};
#[cfg(not(windows))]
pub use std::process::Command;
#[cfg(not(windows))]
#[allow(unused_imports)]
pub use std::process::{Child, ChildStderr, ChildStdin, ChildStdout, Stdio};
#[cfg(windows)]
pub use windows::Command;

/// The Windows path of a path a program in WSL printed (`/home/me/x` → `\\wsl.localhost\Ubuntu\home\me\x`); the path
/// itself elsewhere, or when it is not an absolute Linux path.
pub fn native_path(path: &str) -> PathBuf {
    #[cfg(windows)]
    if path.starts_with('/')
        && !path.starts_with("//")
        && let Some(distro) = windows::distro()
    {
        return PathBuf::from(to_windows(path, &distro.name));
    }
    PathBuf::from(path)
}

/// The form a program in WSL understands of a path AVA holds: its Linux path on Windows, the path itself elsewhere.
pub fn linux_path(path: &Path) -> OsString {
    #[cfg(windows)]
    if let Some(linux) = path.to_str().and_then(to_linux) {
        return linux.into();
    }
    path.as_os_str().to_owned()
}

/// The name of the distro AVA runs its tools in (the chosen one, else WSL's default), on Windows once WSL answered.
#[allow(dead_code)]
pub fn default_distro() -> Option<String> {
    #[cfg(windows)]
    return windows::distro().map(|d| d.name.clone());
    #[cfg(not(windows))]
    None
}

/// The PATH the user's login shell sets up in WSL (`:`-separated Linux folders), read once; `None` off Windows.
#[allow(dead_code)]
pub fn login_path() -> Option<&'static str> {
    #[cfg(windows)]
    return windows::login_path();
    #[cfg(not(windows))]
    None
}

/// Whether AVA runs its tools in WSL, i.e. it runs on Windows.
#[allow(dead_code)]
pub const ACTIVE: bool = cfg!(windows);

/// `\\wsl.localhost\Ubuntu\home\me` (or `\\wsl$\...`, either slash): the distro and the Linux path.
pub fn parse_unc(path: &str) -> Option<(String, String)> {
    // What `canonicalize` gives: `\\?\UNC\wsl.localhost\...`.
    let unc;
    let path = match path.strip_prefix(r"\\?\UNC\") {
        Some(rest) => {
            unc = format!(r"\\{rest}");
            unc.as_str()
        }
        None => path,
    };
    let mut chars = path.chars();
    if !matches!(chars.next(), Some('\\' | '/')) || !matches!(chars.next(), Some('\\' | '/')) {
        return None;
    }
    let normalized = path[2..].replace('\\', "/");
    let mut parts = normalized.splitn(3, '/');
    let host = parts.next()?;
    if !host.eq_ignore_ascii_case("wsl.localhost") && !host.eq_ignore_ascii_case("wsl$") {
        return None;
    }
    let distro = parts.next().filter(|d| !d.is_empty())?;
    let tail = parts.next().unwrap_or("");
    let linux = format!("/{}", from_windows_name_chars(tail.trim_end_matches('/')));
    Some((distro.to_owned(), linux))
}

/// The Linux form of a Windows path: a WSL share's path, or a drive's (`C:\x` → `/mnt/c/x`). `None` for anything else.
pub fn to_linux(path: &str) -> Option<String> {
    if let Some((_, linux)) = parse_unc(path) {
        return Some(linux);
    }
    let path = path.strip_prefix(r"\\?\").unwrap_or(path);
    let bytes = path.as_bytes();
    if bytes.len() >= 3 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && matches!(bytes[2], b'\\' | b'/') {
        let rest = from_windows_name_chars(&path[3..].replace('\\', "/"));
        let rest = rest.trim_end_matches('/');
        let drive = (bytes[0] as char).to_ascii_lowercase();
        return Some(if rest.is_empty() {
            format!("/mnt/{drive}")
        } else {
            format!("/mnt/{drive}/{rest}")
        });
    }
    None
}

#[cfg_attr(not(windows), allow(dead_code))]
/// The Windows path of a Linux path in `distro`: a drive's own path for `/mnt/c/...`, the distro's share otherwise.
pub fn to_windows(linux: &str, distro: &str) -> String {
    let mut parts = linux.trim_start_matches('/').splitn(3, '/');
    if parts.next() == Some("mnt")
        && let Some(drive) = parts.next()
        && drive.len() == 1
        && drive.as_bytes()[0].is_ascii_alphabetic()
    {
        let rest = parts.next().unwrap_or("");
        return format!(
            "{}:\\{}",
            drive.to_ascii_uppercase(),
            to_windows_name_chars(rest).replace('/', "\\")
        );
    }
    if linux == "/" {
        return format!("\\\\wsl.localhost\\{distro}\\");
    }
    format!(
        "\\\\wsl.localhost\\{distro}{}",
        to_windows_name_chars(linux).replace('/', "\\")
    )
}

/// WSL shows the Linux name characters a Windows path cannot hold as U+F000 plus the character; this undoes it.
fn from_windows_name_chars(text: &str) -> String {
    text.chars()
        .map(|c| match c as u32 {
            0xF05C | 0xF03A | 0xF02A | 0xF03F | 0xF022 | 0xF03C | 0xF03E | 0xF07C => {
                char::from_u32(c as u32 - 0xF000).unwrap_or(c)
            }
            _ => c,
        })
        .collect()
}

#[cfg_attr(not(windows), allow(dead_code))]
fn to_windows_name_chars(text: &str) -> String {
    text.chars()
        .map(|c| match c {
            '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => char::from_u32(0xF000 + c as u32).unwrap_or(c),
            _ => c,
        })
        .collect()
}

/// An argument, an environment value or a directory as a program in WSL needs it: Windows paths in Linux form.
#[cfg_attr(not(windows), allow(dead_code))]
fn translate(value: &OsStr) -> OsString {
    let Some(text) = value.to_str() else {
        return value.to_owned();
    };
    to_linux(text).map_or_else(|| value.to_owned(), OsString::from)
}

/// `PATH` given to a program in WSL: Windows separators and paths in Linux form.
#[cfg_attr(not(windows), allow(dead_code))]
fn translate_path_list(value: &OsStr) -> OsString {
    let Some(text) = value.to_str() else {
        return value.to_owned();
    };
    if !text.contains(';') && !text.contains('\\') {
        return value.to_owned();
    }
    text.split(';')
        .filter(|dir| !dir.is_empty())
        .map(|dir| to_linux(dir).unwrap_or_else(|| dir.to_owned()))
        .collect::<Vec<_>>()
        .join(":")
        .into()
}

/// Whether a program stays on Windows rather than running in WSL: a Windows program, which a Linux one never is, by its
/// extension. `C:\...\bin\code` (VS Code's shell script, on WSL's PATH) runs in WSL, as `/mnt/c/.../bin/code`.
#[cfg_attr(not(windows), allow(dead_code))]
fn is_native(program: &OsStr) -> bool {
    let lower = program.to_string_lossy().to_ascii_lowercase();
    [".exe", ".cmd", ".bat", ".com"].iter().any(|ext| lower.ends_with(ext))
}

/// The `wsl.exe` arguments that run `program` with `args` in `dir`, with `env` set (`None` removes a variable).
#[cfg_attr(not(windows), allow(dead_code))]
pub fn wsl_args(
    distro: Option<&str>,
    program: &OsStr,
    args: &[OsString],
    dir: Option<&Path>,
    env: &[(OsString, Option<OsString>)],
) -> Vec<OsString> {
    let mut out: Vec<OsString> = Vec::new();
    // The distro of the directory when it is a share's path, so a project stays in the distro it lives in; AVA's one
    // (the chosen one, else WSL's default) otherwise.
    let dir_distro = dir.and_then(|d| d.to_str()).and_then(parse_unc).map(|(d, _)| d);
    if let Some(distro) = dir_distro.as_deref().or(distro) {
        out.push("-d".into());
        out.push(distro.into());
    }
    if let Some(dir) = dir {
        out.push("--cd".into());
        out.push(translate(dir.as_os_str()));
    }
    // `--exec` passes the arguments as they are; WSL expands `$name` in what follows `--` even without a shell.
    out.push("--exec".into());
    if !env.is_empty() {
        out.push("env".into());
        for (key, value) in env {
            if value.is_none() {
                out.push("-u".into());
                out.push(key.clone());
            }
        }
        for (key, value) in env {
            if let Some(value) = value {
                let value = if key == "PATH" {
                    translate_path_list(value)
                } else {
                    translate(value)
                };
                let mut pair = key.clone();
                pair.push("=");
                pair.push(value);
                out.push(pair);
            }
        }
    }
    out.push(translate(program));
    out.extend(args.iter().map(|a| translate(a)));
    out
}

/// A Windows program's arguments with AVA's distro given to each `wsl.exe` among them that names none, so a WSL shell
/// opened through Windows Terminal or `cmd /c start` runs in the chosen distro rather than WSL's default one.
#[cfg_attr(not(windows), allow(dead_code))]
fn with_distro(args: &[OsString], distro: &str) -> Vec<OsString> {
    let is_wsl = |arg: &OsString| {
        let lower = arg.to_string_lossy().to_ascii_lowercase();
        lower == "wsl.exe" || lower.ends_with("\\wsl.exe")
    };
    let mut out = Vec::with_capacity(args.len() + 2);
    for (i, arg) in args.iter().enumerate() {
        out.push(arg.clone());
        let named = args
            .get(i + 1)
            .is_some_and(|next| next == "-d" || next == "--distribution");
        if is_wsl(arg) && !named {
            out.push("-d".into());
            out.push(distro.into());
        }
    }
    out
}

/// Windows: ends a process and the ones it started (`wsl.exe` and the program it runs in WSL), as a Unix process
/// group's kill does.
#[cfg(windows)]
pub fn kill_tree(pid: u32) {
    use std::os::windows::process::CommandExt;
    // One AVA's server in WSL runs: its whole process group ends there.
    if process::kill_remote(pid) {
        return;
    }
    let _ = std::process::Command::new("taskkill.exe")
        .args(["/T", "/F", "/PID", &pid.to_string()])
        .creation_flags(0x0800_0000)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status();
}

/// Reads the distro once (settings.json's `wsl.distro`, found from the app's `identifier` since Tauri does not run
/// yet; WSL's default one when unset or gone) and points `HOME` and `SHELL` at its user's. Call it first thing at
/// launch, before any thread starts. Nothing to do off Windows.
pub fn setup(identifier: &str) {
    #[cfg(windows)]
    windows::setup(identifier);
    #[cfg(not(windows))]
    let _ = identifier;
}

/// The distros installed in WSL, for the setting that picks one.
#[derive(serde::Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct WslDistros {
    pub names: Vec<String>,
    /// WSL's default distro, the one used when the setting is empty.
    pub default: Option<String>,
}

/// The installed distros; none off Windows.
#[tauri::command]
pub async fn wsl_distros() -> WslDistros {
    #[cfg(windows)]
    return tauri::async_runtime::spawn_blocking(windows::distros)
        .await
        .unwrap_or_default();
    #[cfg(not(windows))]
    WslDistros::default()
}

/// What `wsl.exe` prints about its distros, as text: UTF-16LE (a BOM at times), or UTF-8 when `WSL_UTF8=1` is set,
/// which a NUL byte tells apart.
#[cfg_attr(not(windows), allow(dead_code))]
fn decode_wsl_output(bytes: &[u8]) -> String {
    let text = if bytes.starts_with(&[0xFF, 0xFE]) || bytes.contains(&0) {
        let units: Vec<u16> = bytes
            .as_chunks::<2>()
            .0
            .iter()
            .map(|&pair| u16::from_le_bytes(pair))
            .collect();
        String::from_utf16_lossy(&units)
    } else {
        String::from_utf8_lossy(bytes).into_owned()
    };
    text.trim_start_matches('\u{feff}').to_owned()
}

/// The names `wsl.exe -l -q` lists, one a line.
#[cfg_attr(not(windows), allow(dead_code))]
fn distro_names(text: &str) -> Vec<String> {
    text.lines()
        .map(|line| line.trim_matches(|c: char| c.is_whitespace() || c == '\0'))
        .filter(|line| !line.is_empty())
        .map(str::to_owned)
        .collect()
}

/// The default distro in `wsl.exe -l -v`'s table, the row marked `*`: the longest of the installed `names` it starts
/// with, as a name may hold a space and the state column is translated (and may hold one too).
#[cfg_attr(not(windows), allow(dead_code))]
fn default_in_table(text: &str, names: &[String]) -> Option<String> {
    let row = text
        .lines()
        .find_map(|line| line.trim_start().strip_prefix('*'))?
        .trim();
    names
        .iter()
        .filter(|name| {
            row.strip_prefix(name.as_str())
                .is_some_and(|rest| rest.is_empty() || rest.starts_with(char::is_whitespace))
        })
        .max_by_key(|name| name.len())
        .cloned()
}

/// What the page shows about WSL: whether AVA found a distro, and which.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WslStatus {
    /// Whether AVA runs its tools in WSL (on Windows).
    pub active: bool,
    pub distro: Option<String>,
    pub home: Option<String>,
    /// Whether WSL shares Windows' network (`networkingMode=mirrored` in `%USERPROFILE%\.wslconfig`): agents in WSL
    /// reach AVA's boards and IDE server on `127.0.0.1` only then.
    pub mirrored: bool,
}

#[tauri::command]
pub fn wsl_status() -> WslStatus {
    #[cfg(windows)]
    {
        let distro = windows::distro();
        let config = std::env::var_os("USERPROFILE")
            .and_then(|dir| std::fs::read_to_string(PathBuf::from(dir).join(".wslconfig")).ok())
            .unwrap_or_default();
        WslStatus {
            active: true,
            distro: distro.map(|d| d.name.clone()),
            home: distro.map(|d| d.home.clone()),
            mirrored: mirrored(&config),
        }
    }
    #[cfg(not(windows))]
    WslStatus {
        active: false,
        distro: None,
        home: None,
        mirrored: false,
    }
}

/// Whether a `.wslconfig` turns on mirrored networking (`[wsl2]` `networkingMode=mirrored`).
#[cfg_attr(not(windows), allow(dead_code))]
fn mirrored(config: &str) -> bool {
    config.lines().any(|line| {
        let line = line.trim();
        let Some((key, value)) = line.split_once('=') else {
            return false;
        };
        key.trim().eq_ignore_ascii_case("networkingMode")
            && value
                .split('#')
                .next()
                .unwrap_or("")
                .trim()
                .eq_ignore_ascii_case("mirrored")
    })
}

#[cfg(windows)]
mod windows {
    use std::ffi::{OsStr, OsString};
    use std::io;
    use std::os::windows::process::CommandExt;
    use std::path::{Path, PathBuf};
    use std::process::{ExitStatus, Output};

    use super::{Child, Stdio};
    use std::sync::OnceLock;
    use std::time::{Duration, Instant};

    /// No console window flashes for each program AVA runs.
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    pub struct Distro {
        pub name: String,
        /// The user's home, as a Linux path.
        pub home: String,
        /// The user's login shell, as a Linux path.
        pub shell: String,
    }

    static DISTRO: OnceLock<Option<Distro>> = OnceLock::new();
    /// The distro settings.json names (`wsl.distro`), set by `setup`; `None` for WSL's default one.
    static CHOSEN: OnceLock<Option<String>> = OnceLock::new();

    /// The distro AVA runs its tools in, read once (`None` when WSL is missing or has no distro).
    pub fn distro() -> Option<&'static Distro> {
        DISTRO.get_or_init(read_distro).as_ref()
    }

    /// The chosen distro, or WSL's default one when none is chosen or the chosen one does not answer (removed).
    fn read_distro() -> Option<Distro> {
        let chosen = CHOSEN.get().and_then(Option::as_deref);
        chosen.and_then(|name| read(Some(name))).or_else(|| read(None))
    }

    fn read(name: Option<&str>) -> Option<Distro> {
        const SCRIPT: &str =
            r#"printf '%s\n%s\n%s\n' "$WSL_DISTRO_NAME" "$HOME" "$(getent passwd "$(id -un)" | cut -d: -f7)""#;
        let mut command = std::process::Command::new("wsl.exe");
        if let Some(name) = name {
            command.args(["-d", name]);
        }
        command
            .args(["--exec", "sh", "-c", SCRIPT])
            .creation_flags(CREATE_NO_WINDOW)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        // The first call boots the distro's VM, which takes a few seconds.
        let output = output_within(&mut command, Duration::from_secs(30))?;
        if !output.status.success() {
            return None;
        }
        let text = String::from_utf8_lossy(&output.stdout);
        let mut lines = text.lines().map(str::trim);
        let name = lines.next().filter(|l| !l.is_empty())?.to_owned();
        let home = lines.next().filter(|l| l.starts_with('/'))?.to_owned();
        let shell = lines
            .next()
            .filter(|l| l.starts_with('/'))
            .unwrap_or("/bin/bash")
            .to_owned();
        Some(Distro { name, home, shell })
    }

    fn output_within(command: &mut std::process::Command, timeout: Duration) -> Option<Output> {
        let mut child = command.spawn().ok()?;
        let deadline = Instant::now() + timeout;
        loop {
            match child.try_wait() {
                Ok(Some(_)) => return child.wait_with_output().ok(),
                Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(50)),
                _ => {
                    let _ = child.kill();
                    return None;
                }
            }
        }
    }

    /// What the login shell sets `PATH` to: `wsl.exe --exec` alone gives a bare one, without nvm, Homebrew or
    /// `~/.local/bin`.
    pub fn login_path() -> Option<&'static str> {
        static PATH: OnceLock<Option<String>> = OnceLock::new();
        PATH.get_or_init(|| {
            const MARK: &str = "__AVA_PATH__";
            let distro = distro()?;
            let mut command = std::process::Command::new("wsl.exe");
            command
                .args(["-d", &distro.name, "--exec", &distro.shell, "-ilc"])
                .arg(format!("printf '{MARK}%s{MARK}' \"$PATH\""))
                .creation_flags(CREATE_NO_WINDOW)
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::null());
            let output = output_within(&mut command, Duration::from_secs(15))?;
            let text = String::from_utf8_lossy(&output.stdout);
            text.split(MARK).nth(1).filter(|p| !p.is_empty()).map(str::to_owned)
        })
        .as_deref()
    }

    /// The installed distros (`wsl.exe -l -q`) and WSL's default one (`wsl.exe -l -v`'s row marked `*`).
    pub fn distros() -> super::WslDistros {
        let list = |args: &[&str]| {
            let mut command = std::process::Command::new("wsl.exe");
            command
                .args(args)
                .creation_flags(CREATE_NO_WINDOW)
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::null());
            let output = output_within(&mut command, Duration::from_secs(10))?;
            output
                .status
                .success()
                .then(|| super::decode_wsl_output(&output.stdout))
        };
        let names = list(&["-l", "-q"])
            .map(|text| super::distro_names(&text))
            .unwrap_or_default();
        let default = list(&["-l", "-v"]).and_then(|text| super::default_in_table(&text, &names));
        super::WslDistros { names, default }
    }

    pub fn setup(identifier: &str) {
        let chosen = crate::user_settings::path_before_launch(identifier)
            .and_then(|path| crate::user_settings::value(&path, "wsl.distro"))
            .and_then(|value| value.as_str().map(str::trim).map(str::to_owned))
            .filter(|name| !name.is_empty());
        let _ = CHOSEN.set(chosen);
        let Some(distro) = distro() else {
            eprintln!("ava: WSL: no distro found; tools that run in WSL fail until one is installed");
            return;
        };
        eprintln!(
            "ava: WSL: {} (home {}, shell {})",
            distro.name, distro.home, distro.shell
        );
        // SAFETY: called first thing in `run`, before any other thread exists.
        unsafe {
            std::env::set_var("HOME", super::to_windows(&distro.home, &distro.name));
            std::env::set_var("SHELL", &distro.shell);
        }
    }

    /// `std::process::Command`'s methods AVA uses, run in WSL when spawned (see the module's documentation).
    pub struct Command {
        program: OsString,
        args: Vec<OsString>,
        dir: Option<PathBuf>,
        env: Vec<(OsString, Option<OsString>)>,
        stdin: Option<Stdio>,
        stdout: Option<Stdio>,
        stderr: Option<Stdio>,
    }

    impl Command {
        pub fn new(program: impl AsRef<OsStr>) -> Self {
            Self {
                program: program.as_ref().to_owned(),
                args: Vec::new(),
                dir: None,
                env: Vec::new(),
                stdin: None,
                stdout: None,
                stderr: None,
            }
        }

        pub fn arg(&mut self, arg: impl AsRef<OsStr>) -> &mut Self {
            self.args.push(arg.as_ref().to_owned());
            self
        }

        pub fn args<I, S>(&mut self, args: I) -> &mut Self
        where
            I: IntoIterator<Item = S>,
            S: AsRef<OsStr>,
        {
            self.args.extend(args.into_iter().map(|a| a.as_ref().to_owned()));
            self
        }

        pub fn current_dir(&mut self, dir: impl AsRef<Path>) -> &mut Self {
            self.dir = Some(dir.as_ref().to_owned());
            self
        }

        pub fn env(&mut self, key: impl AsRef<OsStr>, value: impl AsRef<OsStr>) -> &mut Self {
            let key = key.as_ref().to_owned();
            self.env.retain(|(k, _)| *k != key);
            self.env.push((key, Some(value.as_ref().to_owned())));
            self
        }

        pub fn envs<I, K, V>(&mut self, vars: I) -> &mut Self
        where
            I: IntoIterator<Item = (K, V)>,
            K: AsRef<OsStr>,
            V: AsRef<OsStr>,
        {
            for (key, value) in vars {
                self.env(key, value);
            }
            self
        }

        pub fn env_remove(&mut self, key: impl AsRef<OsStr>) -> &mut Self {
            let key = key.as_ref().to_owned();
            self.env.retain(|(k, _)| *k != key);
            self.env.push((key, None));
            self
        }

        pub fn stdin(&mut self, cfg: impl Into<Stdio>) -> &mut Self {
            self.stdin = Some(cfg.into());
            self
        }

        pub fn stdout(&mut self, cfg: impl Into<Stdio>) -> &mut Self {
            self.stdout = Some(cfg.into());
            self
        }

        pub fn stderr(&mut self, cfg: impl Into<Stdio>) -> &mut Self {
            self.stderr = Some(cfg.into());
            self
        }

        #[cfg(test)]
        pub fn get_envs(&self) -> impl Iterator<Item = (&OsStr, Option<&OsStr>)> {
            self.env.iter().map(|(k, v)| (k.as_os_str(), v.as_deref()))
        }

        pub fn spawn(&mut self) -> io::Result<Child> {
            if let Some(child) = self.spawn_on_server(Stdio::Inherit, Stdio::Inherit, Stdio::Inherit) {
                return child;
            }
            self.build().spawn().map(Child::from)
        }

        /// A program of WSL's through AVA's server there (the streams the caller did not set as given); `None` when it
        /// is a Windows program or there is no server: the caller then starts it with its own `wsl.exe`.
        fn spawn_on_server(&mut self, stdin: Stdio, stdout: Stdio, stderr: Stdio) -> Option<io::Result<Child>> {
            if super::is_native(&self.program) {
                return None;
            }
            let (distro, request) = super::process::request_of(&self.wsl_argv())?;
            let connection = super::server::connection(distro.as_deref())?;
            let (stdin, stdout, stderr) = (
                self.stdin.unwrap_or(stdin),
                self.stdout.unwrap_or(stdout),
                self.stderr.unwrap_or(stderr),
            );
            match super::process::spawn_remote(&connection, request, stdin, stdout, stderr) {
                Ok(child) => Some(Ok(child)),
                Err(e) if e.kind() == io::ErrorKind::NotFound => Some(Err(e)),
                Err(e) => {
                    eprintln!("AVA's WSL server could not start {:?}: {e}", self.program);
                    None
                }
            }
        }

        pub fn output(&mut self) -> io::Result<Output> {
            if let Some(child) = self.spawn_on_server(Stdio::Null, Stdio::Piped, Stdio::Piped) {
                return child?.wait_with_output();
            }
            // A program of WSL's whose output is all the caller wants: in one of the loops already running there.
            if !super::is_native(&self.program)
                && self.stdin.is_none()
                && self.stdout.is_none()
                && self.stderr.is_none()
                && let Some(output) = super::command_loop::output(&self.wsl_argv())
            {
                return output;
            }
            self.build().output()
        }

        /// `wsl.exe`'s arguments for a program of WSL's, with the login shell's PATH unless the caller gave one, as a
        /// program started from a shell has it.
        fn wsl_argv(&self) -> Vec<OsString> {
            let mut env = self.env.clone();
            if !env.iter().any(|(k, _)| k == "PATH")
                && let Some(path) = login_path()
            {
                env.insert(0, ("PATH".into(), Some(path.into())));
            }
            super::wsl_args(
                distro().map(|d| d.name.as_str()),
                &self.program,
                &self.args,
                self.dir.as_deref(),
                &env,
            )
        }

        pub fn status(&mut self) -> io::Result<ExitStatus> {
            if let Some(child) = self.spawn_on_server(Stdio::Inherit, Stdio::Inherit, Stdio::Inherit) {
                return child?.wait();
            }
            self.build().status()
        }

        /// The real command: the program itself when it is a Windows one, `wsl.exe` running it otherwise.
        fn build(&mut self) -> std::process::Command {
            let mut command = if super::is_native(&self.program) {
                let mut command = std::process::Command::new(&self.program);
                // `wsl.exe` itself, or Windows Terminal starting it: in AVA's distro.
                match distro() {
                    Some(distro) => {
                        let mut argv = vec![self.program.clone()];
                        argv.extend(self.args.iter().cloned());
                        command.args(&super::with_distro(&argv, &distro.name)[1..]);
                    }
                    None => {
                        command.args(&self.args);
                    }
                }
                if let Some(dir) = &self.dir {
                    command.current_dir(dir);
                }
                for (key, value) in &self.env {
                    match value {
                        Some(value) => command.env(key, value),
                        None => command.env_remove(key),
                    };
                }
                command
            } else {
                let mut command = std::process::Command::new("wsl.exe");
                command.args(self.wsl_argv());
                command
            };
            command.creation_flags(CREATE_NO_WINDOW);
            if let Some(stdin) = self.stdin.take() {
                command.stdin(std::process::Stdio::from(stdin));
            }
            if let Some(stdout) = self.stdout.take() {
                command.stdout(std::process::Stdio::from(stdout));
            }
            if let Some(stderr) = self.stderr.take() {
                command.stderr(std::process::Stdio::from(stderr));
            }
            command
        }
    }
}

/// Against a real distro: Windows only.
#[cfg(all(test, windows))]
mod windows_tests;

#[cfg(any(windows, test))]
mod command_loop;

#[cfg(windows)]
mod process;
#[cfg(windows)]
pub mod pty;
#[cfg(windows)]
pub mod server;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn share_paths_parse_either_spelling_and_slash() {
        assert_eq!(
            parse_unc(r"\\wsl.localhost\Ubuntu\home\me\project"),
            Some(("Ubuntu".into(), "/home/me/project".into()))
        );
        assert_eq!(parse_unc("//wsl$/Debian/"), Some(("Debian".into(), "/".into())));
        assert_eq!(
            parse_unc(r"\\wsl.localhost\Ubuntu"),
            Some(("Ubuntu".into(), "/".into()))
        );
        assert_eq!(parse_unc(r"\\server\share\x"), None);
        assert_eq!(
            parse_unc(r"\\?\UNC\wsl.localhost\Ubuntu\home\me"),
            Some(("Ubuntu".into(), "/home/me".into()))
        );
        assert_eq!(to_linux(r"\\?\C:\Users").as_deref(), Some("/mnt/c/Users"));
        assert_eq!(parse_unc("/home/me"), None);
    }

    #[test]
    fn windows_paths_turn_linux_and_back() {
        assert_eq!(to_linux(r"C:\Users\me\x").as_deref(), Some("/mnt/c/Users/me/x"));
        assert_eq!(to_linux("D:/").as_deref(), Some("/mnt/d"));
        assert_eq!(to_linux("--flag"), None);
        assert_eq!(to_linux("/usr/bin/git"), None);
        assert_eq!(to_windows("/home/me/x", "Ubuntu"), r"\\wsl.localhost\Ubuntu\home\me\x");
        assert_eq!(to_windows("/mnt/c/Users/me", "Ubuntu"), r"C:\Users\me");
        assert_eq!(to_windows("/", "Ubuntu"), r"\\wsl.localhost\Ubuntu\");
        // A Linux name with a character Windows refuses survives the round trip.
        let windows = to_windows("/home/me/a:b", "Ubuntu");
        assert_eq!(parse_unc(&windows).map(|(_, l)| l).as_deref(), Some("/home/me/a:b"));
    }

    #[test]
    fn wsl_arguments_carry_the_folder_the_environment_and_linux_paths() {
        let args = wsl_args(
            Some("Ubuntu"),
            OsStr::new(r"\\wsl.localhost\Ubuntu\usr\bin\git"),
            &["-C".into(), r"\\wsl.localhost\Ubuntu\home\me\p".into(), "status".into()],
            Some(Path::new(r"\\wsl.localhost\Arch\home\me")),
            &[
                ("GIT_TERMINAL_PROMPT".into(), Some("0".into())),
                (
                    "CLAUDE_CONFIG_DIR".into(),
                    Some(r"\\wsl.localhost\Arch\home\me\.claude-2".into()),
                ),
                ("PATH".into(), Some(r"\\wsl.localhost\Arch\usr\bin;C:\tools".into())),
                ("NODE_OPTIONS".into(), None),
            ],
        );
        let args: Vec<String> = args.iter().map(|a| a.to_string_lossy().into_owned()).collect();
        assert_eq!(
            args,
            [
                "-d",
                "Arch",
                "--cd",
                "/home/me",
                "--exec",
                "env",
                "-u",
                "NODE_OPTIONS",
                "GIT_TERMINAL_PROMPT=0",
                "CLAUDE_CONFIG_DIR=/home/me/.claude-2",
                "PATH=/usr/bin:/mnt/c/tools",
                "/usr/bin/git",
                "-C",
                "/home/me/p",
                "status",
            ]
        );
    }

    #[test]
    fn a_project_runs_in_the_distro_it_lives_in() {
        let args = |distro| {
            wsl_args(
                distro,
                OsStr::new("git"),
                &[],
                Some(Path::new(r"\\wsl.localhost\Ubuntu\home\me\p")),
                &[],
            )
            .iter()
            .map(|a| a.to_string_lossy().into_owned())
            .collect::<Vec<_>>()
        };
        // AVA switched to Debian: a project on Ubuntu's share still runs in Ubuntu.
        assert_eq!(
            args(Some("Debian")),
            ["-d", "Ubuntu", "--cd", "/home/me/p", "--exec", "git"]
        );
        assert_eq!(args(None), ["-d", "Ubuntu", "--cd", "/home/me/p", "--exec", "git"]);
        // A folder that is no share's: AVA's distro.
        assert_eq!(
            wsl_args(Some("Debian"), OsStr::new("git"), &[], Some(Path::new("/tmp")), &[])
                .iter()
                .map(|a| a.to_string_lossy().into_owned())
                .collect::<Vec<_>>(),
            ["-d", "Debian", "--cd", "/tmp", "--exec", "git"]
        );
    }

    #[test]
    fn a_wsl_shell_opened_through_windows_gets_the_distro() {
        let strings = |args: Vec<OsString>| {
            args.iter()
                .map(|a| a.to_string_lossy().into_owned())
                .collect::<Vec<_>>()
        };
        let terminal: Vec<OsString> = ["wt.exe", "wsl.exe", "--cd", "/home/me"].map(Into::into).into();
        assert_eq!(
            strings(with_distro(&terminal, "Debian")),
            ["wt.exe", "wsl.exe", "-d", "Debian", "--cd", "/home/me"]
        );
        let named: Vec<OsString> = ["wsl.exe", "-d", "Arch"].map(Into::into).into();
        assert_eq!(strings(with_distro(&named, "Debian")), ["wsl.exe", "-d", "Arch"]);
        let start: Vec<OsString> = ["/c", "start", "", r"C:\Windows\System32\WSL.EXE"]
            .map(Into::into)
            .into();
        assert_eq!(
            strings(with_distro(&start, "Debian")),
            ["/c", "start", "", r"C:\Windows\System32\WSL.EXE", "-d", "Debian"]
        );
    }

    #[test]
    fn mirrored_networking_is_read_from_wslconfig() {
        assert!(mirrored(
            "[wsl2]\nmemory=8GB\nnetworkingMode = Mirrored # shares localhost\n"
        ));
        assert!(!mirrored("[wsl2]\nnetworkingMode=NAT\n"));
        assert!(!mirrored(""));
    }

    fn utf16le(text: &str, bom: bool) -> Vec<u8> {
        let mut bytes = if bom { vec![0xFF, 0xFE] } else { Vec::new() };
        bytes.extend(text.encode_utf16().flat_map(u16::to_le_bytes));
        bytes
    }

    #[test]
    fn distro_lists_decode_from_utf16() {
        let quiet = utf16le("Ubuntu\r\ndocker-desktop\r\nArch-Linux_2\r\n\r\n", true);
        assert_eq!(
            distro_names(&decode_wsl_output(&quiet)),
            ["Ubuntu", "docker-desktop", "Arch-Linux_2"]
        );
        assert_eq!(
            distro_names(&decode_wsl_output(&utf16le("Debian\r\n", false))),
            ["Debian"]
        );
        // `WSL_UTF8=1` makes it print UTF-8.
        assert_eq!(
            distro_names(&decode_wsl_output(b"Ubuntu\nDebian\n")),
            ["Ubuntu", "Debian"]
        );
        assert!(distro_names(&decode_wsl_output(&[])).is_empty());

        let names = |list: &[&str]| list.iter().map(|&n| n.to_owned()).collect::<Vec<_>>();
        let installed = names(&["docker-desktop", "Ubuntu", "Ubuntu-24.04"]);
        let table = "  NAME              STATE           VERSION\r\n  docker-desktop    Stopped         2\r\n* Ubuntu-24.04      Running         2\r\n";
        assert_eq!(
            default_in_table(&decode_wsl_output(&utf16le(table, true)), &installed).as_deref(),
            Some("Ubuntu-24.04")
        );
        assert_eq!(default_in_table("  NAME  STATE  VERSION\r\n", &installed), None);
        // A name with a space keeps it, and a translated state with spaces stays out of it.
        assert_eq!(
            default_in_table(
                "  NOM          ÉTAT              VERSION\r\n* My Ubuntu    En cours d'exécution    2\r\n",
                &names(&["My Ubuntu"])
            )
            .as_deref(),
            Some("My Ubuntu")
        );
        // A row whose distro `-l -q` did not list.
        assert_eq!(default_in_table("* Arch    Stopped    2\r\n", &installed), None);
    }

    #[test]
    fn windows_programs_stay_on_windows() {
        assert!(is_native(OsStr::new("explorer.exe")));
        assert!(is_native(OsStr::new(r"C:\Windows\System32\cmd.exe")));
        assert!(!is_native(OsStr::new("git")));
        assert!(!is_native(OsStr::new(r"\\wsl.localhost\Ubuntu\usr\bin\gh")));
        assert!(!is_native(OsStr::new(r"C:\Program Files\Microsoft VS Code\bin\code")));
    }
}
