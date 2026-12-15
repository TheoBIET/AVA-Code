//! Cursor as an AI provider, through its official CLI, `cursor-agent`: sign-in (`login`, `status`, `logout`) and
//! Ctrl+K edits (`-p --mode ask`, streamed). Cursor publishes no API for its Tab completions, so AVA offers none from
//! Cursor: it never calls Cursor's private endpoints. The CLI keeps the sign-in; AVA never sees a token.

use crate::wsl::Command;
use std::io::{BufRead, BufReader, Read};
use std::path::PathBuf;
use std::process::Stdio;

use serde::Serialize;
use serde_json::Value;

use crate::agents::{self, AgentKind, EnvChange};
use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

fn command(program: &PathBuf, env: &[EnvChange]) -> Command {
    let mut command = Command::new(program);
    command.env("PATH", agents::program_path());
    for (key, value) in env {
        match value {
            Some(v) => command.env(key, v),
            None => command.env_remove(key),
        };
    }
    command
}

/// The CLI's output without its colours.
fn plain(text: &str) -> String {
    let mut out = String::new();
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' {
            if chars.peek() == Some(&'[') {
                chars.next();
                for c in chars.by_ref() {
                    if c.is_ascii_alphabetic() {
                        break;
                    }
                }
            }
            continue;
        }
        out.push(c);
    }
    out
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub installed: bool,
    /// The account signed in, as `cursor-agent status` says it; None when signed out.
    pub user: Option<String>,
    pub error: Option<String>,
}

/// The signed-in account, read from `status` output such as "✓ Logged in as a@b.c".
fn signed_in_user(output: &str) -> Option<String> {
    let output = plain(output);
    let line = output.lines().find(|l| l.contains("Logged in as"))?;
    let user = line.split("Logged in as").nth(1)?.trim();
    (!user.is_empty()).then(|| user.to_owned())
}

/// Blocking: runs `cursor-agent status`.
pub fn status(store: &Store) -> Status {
    let Ok((program, env)) = agents::launch_for(store, AgentKind::Cursor, None) else {
        return Status {
            installed: false,
            user: None,
            error: None,
        };
    };
    match command(&program, &env).arg("status").stdin(Stdio::null()).output() {
        Ok(output) => {
            let text = format!(
                "{}\n{}",
                String::from_utf8_lossy(&output.stdout),
                String::from_utf8_lossy(&output.stderr)
            );
            Status {
                installed: true,
                user: signed_in_user(&text),
                error: None,
            }
        }
        Err(e) => Status {
            installed: true,
            user: None,
            error: Some(e.to_string()),
        },
    }
}

/// Starts `cursor-agent login`, which opens Cursor's sign-in page in the browser and waits for it.
pub fn sign_in(store: &Store) -> Result<()> {
    let (program, env) = agents::launch_for(store, AgentKind::Cursor, None)?;
    let mut child = command(&program, &env)
        .arg("login")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("Cursor did not start: {e}"))?;
    std::thread::spawn(move || child.wait());
    Ok(())
}

pub fn sign_out(store: &Store) -> Result<()> {
    let (program, env) = agents::launch_for(store, AgentKind::Cursor, None)?;
    let output = command(&program, &env)
        .arg("logout")
        .stdin(Stdio::null())
        .output()
        .map_err(|e| e.to_string())?;
    if output.status.success() {
        Ok(())
    } else {
        Err(plain(&String::from_utf8_lossy(&output.stderr)).trim().to_owned())
    }
}

/// Cursor's errors, said as what to do.
fn explain(error: &str) -> String {
    let error = plain(error);
    let lower = error.to_lowercase();
    if lower.contains("usage limit") {
        "Cursor: this account has hit its usage limit. Pick GitHub Copilot in Settings → AI, or turn on the fallback."
            .into()
    } else if lower.contains("not logged in") || lower.contains("authentication required") || lower.contains("login") {
        "Sign in to Cursor in Settings → AI.".into()
    } else {
        let line = error
            .lines()
            .map(str::trim)
            .rfind(|l| !l.is_empty() && !l.starts_with("Error: command failed"))
            .unwrap_or("Cursor gave no answer.");
        format!("Cursor: {line}")
    }
}

/// What one `stream-json` line adds: the text so far, and whether the line was the final result.
fn read_event(line: &str, written: &mut String) -> Option<(String, bool)> {
    let event: Value = serde_json::from_str(line).ok()?;
    match event["type"].as_str()? {
        "assistant" => {
            let text: String = event["message"]["content"]
                .as_array()?
                .iter()
                .filter_map(|c| c["text"].as_str())
                .collect();
            // Partial output sends deltas; a whole message repeats what came before.
            let added = match text.strip_prefix(written.as_str()) {
                Some(rest) if !written.is_empty() => rest.to_owned(),
                _ => text,
            };
            written.push_str(&added);
            Some((added, false))
        }
        "result" => {
            if event["is_error"] == true {
                return None;
            }
            event["result"].as_str().map(|r| (r.to_owned(), true))
        }
        _ => None,
    }
}

/// Ctrl+K through Cursor: the answer to `prompt`, streamed to `chunk`. Read-only (`--mode ask`), from an empty folder,
/// as `commit::ask` runs it. Blocking.
pub fn edit(
    store: &Store,
    project_id: &str,
    model: Option<&str>,
    prompt: &str,
    chunk: &dyn Fn(&str),
) -> Result<String> {
    let (program, env) = agents::launch_for(store, AgentKind::Cursor, Some(project_id))?;
    let scratch = std::env::temp_dir().join(format!("ava-cursor-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&scratch).map_err(|e| e.to_string())?;
    let mut command = command(&program, &env);
    command.current_dir(&scratch).args([
        "-p",
        "--trust",
        "--mode",
        "ask",
        "--output-format",
        "stream-json",
        "--stream-partial-output",
    ]);
    if let Some(m) = model.map(str::trim).filter(|m| !m.is_empty()) {
        command.args(["--model", m]);
    }
    let mut child = command
        .arg(prompt)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Cursor did not start: {e}"))?;
    let mut stderr = child.stderr.take().ok_or("No output")?;
    let errors = std::thread::spawn(move || {
        let mut text = String::new();
        let _ = stderr.read_to_string(&mut text);
        text
    });
    let mut written = String::new();
    let mut result = None;
    let mut other = String::new();
    for line in BufReader::new(child.stdout.take().ok_or("No output")?).lines() {
        let Ok(line) = line else { break };
        match read_event(&line, &mut written) {
            Some((text, true)) => result = Some(text),
            Some((text, false)) => chunk(&text),
            None if !line.trim_start().starts_with('{') => {
                other.push_str(&line);
                other.push('\n');
            }
            None => {}
        }
    }
    let status = child.wait().map_err(|e| e.to_string())?;
    let errors = errors.join().unwrap_or_default();
    let _ = std::fs::remove_dir_all(&scratch);
    match result.or_else(|| (!written.is_empty()).then_some(written)) {
        Some(text) if status.success() => Ok(text),
        _ => Err(explain(&format!("{other}\n{errors}"))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_signed_in_account() {
        assert_eq!(
            signed_in_user("\u{1b}[32m✓\u{1b}[0m Logged in as a@b.c\n").as_deref(),
            Some("a@b.c")
        );
        assert_eq!(signed_in_user("Not logged in"), None);
    }

    #[test]
    fn streams_deltas_and_whole_messages() {
        let mut written = String::new();
        let delta =
            |t: &str| format!(r#"{{"type":"assistant","message":{{"content":[{{"type":"text","text":"{t}"}}]}}}}"#);
        assert_eq!(read_event(&delta("fn a"), &mut written), Some(("fn a".into(), false)));
        assert_eq!(read_event(&delta("() {}"), &mut written), Some(("() {}".into(), false)));
        // A whole message after the deltas adds nothing new.
        assert_eq!(
            read_event(&delta("fn a() {}"), &mut written),
            Some((String::new(), false))
        );
        let result = r#"{"type":"result","subtype":"success","is_error":false,"result":"fn a() {}"}"#;
        assert_eq!(read_event(result, &mut written), Some(("fn a() {}".into(), true)));
    }

    #[test]
    fn explains_the_usage_limit() {
        assert!(explain("ActionRequiredError: You've hit your usage limit Get Cursor Pro").contains("usage limit"));
        assert_eq!(
            explain("Error: boom\nError: command failed unexpectedly."),
            "Cursor: Error: boom"
        );
    }
}
