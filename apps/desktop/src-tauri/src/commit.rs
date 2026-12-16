//! Commits from the Changes view: the message, written by an agent following the commit skill (gitmoji by default,
//! from `TheoBIET/skills/gitmoji`), and the commit itself.

use crate::wsl::Command;
use std::io::Write;
use std::path::Path;
use std::process::Stdio;

use tauri::State;

use crate::agents::{self, AgentKind};
use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

/// The skill AVA ships with, for when GitHub cannot be reached.
const BUNDLED_SKILL: &str = include_str!("../resources/gitmoji-skill.md");
/// Most of a diff an agent reads: past this, the file list says the rest.
const MAX_DIFF: usize = 60_000;

/// The commit skill's rules: `owner/repo/skill` read from GitHub through `gh`, else the copy AVA ships with.
#[tauri::command]
pub async fn commit_skill(source: String) -> Result<String> {
    crate::github::blocking(move || Ok(fetch_skill(&source).unwrap_or_else(|| BUNDLED_SKILL.to_owned()))).await
}

fn fetch_skill(source: &str) -> Option<String> {
    let mut parts = source.trim().splitn(3, '/');
    let (owner, repo, skill) = (parts.next()?, parts.next()?, parts.next()?);
    let gh = agents::find_program("gh")?;
    let output = agents::run(
        Command::new(gh).args([
            "api",
            "-H",
            "Accept: application/vnd.github.raw",
            &format!("repos/{owner}/{repo}/contents/skills/{skill}/SKILL.md"),
        ]),
        std::time::Duration::from_secs(10),
    )?;
    output
        .status
        .success()
        .then(|| String::from_utf8_lossy(&output.stdout).into_owned())
}

/// The skill without its frontmatter.
fn body(skill: &str) -> &str {
    skill
        .strip_prefix("---")
        .and_then(|rest| rest.split_once("\n---").map(|(_, body)| body))
        .unwrap_or(skill)
        .trim()
}

/// What the commit holds: the staged changes, or every change when none is staged.
fn changes(dir: &Path) -> Result<(String, bool)> {
    let staged = git(dir, &["diff", "--staged", "--stat"])?;
    let all = staged.trim().is_empty();
    let mut text = if all {
        let mut t = git(dir, &["diff", "HEAD", "--stat"]).unwrap_or_default();
        t.push_str(&git(dir, &["diff", "HEAD"]).unwrap_or_default());
        let new = git(dir, &["ls-files", "--others", "--exclude-standard"])?;
        if !new.trim().is_empty() {
            t.push_str("\nNew files:\n");
            t.push_str(&new);
        }
        t
    } else {
        staged + &git(dir, &["diff", "--staged"])?
    };
    if text.trim().is_empty() {
        return Err("There is nothing to commit.".into());
    }
    if text.len() > MAX_DIFF {
        let cut = (0..=MAX_DIFF).rev().find(|&i| text.is_char_boundary(i)).unwrap_or(0);
        text.truncate(cut);
        text.push_str("\n[diff cut here]");
    }
    Ok((text, all))
}

/// Asks the agent for the commit message. `instructions` is the prompt from settings; the skill's rules and the diff
/// follow it.
#[tauri::command]
pub async fn generate_commit_message(
    store: State<'_, Store>,
    project_id: String,
    agent: AgentKind,
    model: Option<String>,
    instructions: String,
    skill: String,
) -> Result<String> {
    if !matches!(agent, AgentKind::Claude | AgentKind::Codex | AgentKind::Cursor) && !agent.opencode_family() {
        return Err(format!("{} cannot write commit messages.", agent.name()));
    }
    let dir = crate::repos::focus(&store, &project_id)?.root;
    let (program, env) = agents::launch_for(&store, agent, Some(&project_id))?;
    crate::github::blocking(move || {
        let (diff, _) = changes(&dir)?;
        let prompt = format!(
            "{}\n\n<rules>\n{}\n</rules>\n\nReply with the commit message only: no code fence, no comment, no \
             command run.\n\n<diff>\n{diff}\n</diff>\n",
            instructions.trim(),
            body(&skill)
        );
        let message = ask(agent, &program, &env, &dir, model.as_deref(), &prompt)?;
        Ok(message)
    })
    .await
}

/// Runs the agent headless in `dir` on `prompt` (sent on stdin), and returns its answer without fences.
pub(crate) fn ask(
    agent: AgentKind,
    program: &Path,
    env: &[agents::EnvChange],
    dir: &Path,
    model: Option<&str>,
    prompt: &str,
) -> Result<String> {
    let mut command = Command::new(program);
    command.current_dir(dir);
    // Cursor's `-p` may write files and run tools: it answers from an empty folder, with the prompt as an argument.
    let scratch = std::env::temp_dir().join(format!("ava-ask-{}", uuid::Uuid::new_v4()));
    if agent == AgentKind::Cursor {
        std::fs::create_dir_all(&scratch).map_err(|e| e.to_string())?;
        command.current_dir(&scratch);
    }
    // Billed to the subscription, not to an API key found in the environment (runs.rs); OpenCode and Kilo bill the
    // provider their config names.
    let mut env = env.to_vec();
    if !agent.opencode_family() {
        crate::runs::billing_env(&mut env, crate::runs::use_api_key());
    }
    for (key, value) in &env {
        match value {
            Some(v) => command.env(key, v),
            None => command.env_remove(key),
        };
    }
    let file = std::env::temp_dir().join(format!("ava-ask-{}.txt", uuid::Uuid::new_v4()));
    match agent {
        AgentKind::Claude => {
            command.args(headless(agent, model).args());
        }
        AgentKind::Cursor => {
            // `--trust` trusts the empty folder only: without it, a headless run stops to ask.
            command.args(["-p", "--trust", "--output-format", "text"]);
            if let Some(m) = model.filter(|m| !m.trim().is_empty()) {
                command.args(["--model", m.trim()]);
            }
            command.arg(prompt);
        }
        AgentKind::Antigravity => {
            return Err(format!("{} cannot answer headless here.", agent.name()));
        }
        // JSON events on stdout, the answer their last text; the prompt on stdin.
        AgentKind::Kilo | AgentKind::Opencode => {
            command.args(headless(agent, model).args());
        }
        _ => {
            command.args(headless(agent, model).args());
            command.arg("--output-last-message").arg(&file).arg("-");
        }
    }
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("{} did not start: {e}", agent.name()))?;
    if let Some(mut stdin) = child.stdin.take()
        && agent != AgentKind::Cursor
    {
        stdin.write_all(prompt.as_bytes()).map_err(|e| e.to_string())?;
    }
    let output = child.wait_with_output().map_err(|e| e.to_string())?;
    let text = match agent {
        AgentKind::Claude | AgentKind::Cursor => String::from_utf8_lossy(&output.stdout).into_owned(),
        AgentKind::Kilo | AgentKind::Opencode => {
            let mut tally = crate::runs::Tally::default();
            for line in String::from_utf8_lossy(&output.stdout).lines() {
                crate::opencode::read_line(line, &mut tally);
            }
            tally.result.unwrap_or_default()
        }
        _ => std::fs::read_to_string(&file).unwrap_or_default(),
    };
    let _ = std::fs::remove_file(&file);
    let _ = std::fs::remove_dir_all(&scratch);
    let message = clean(&text);
    if !output.status.success() || message.is_empty() {
        let error = String::from_utf8_lossy(&output.stderr);
        return Err(format!(
            "{} gave no answer. {}",
            agent.name(),
            error.lines().last().unwrap_or_default()
        ));
    }
    Ok(message)
}

/// The one-shot answer's command line: read only, the answer alone on stdout (Claude Code) or in a file (Codex).
fn headless(agent: AgentKind, model: Option<&str>) -> crate::runs::Headless<'_> {
    crate::runs::Headless {
        agent,
        model,
        effort: None,
        access: crate::runs::Access::ReadOnly,
        stream: false,
        max_turns: None,
        max_budget_usd: None,
    }
}

/// The message without fences or quotes an agent may wrap it in.
fn clean(text: &str) -> String {
    let lines: Vec<&str> = text
        .trim()
        .lines()
        .filter(|l| !l.trim_start().starts_with("```"))
        .collect();
    lines.join("\n").trim().trim_matches('`').trim().to_owned()
}

fn git(dir: &Path, args: &[&str]) -> Result<String> {
    let program = agents::find_program("git").unwrap_or_else(|| "/usr/bin/git".into());
    let output = Command::new(program)
        .arg("-C")
        .arg(dir)
        .args(args)
        .output()
        .map_err(|e| format!("git did not run: {e}"))?;
    if output.status.success() {
        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
    } else {
        Err(String::from_utf8_lossy(&output.stderr).trim().to_owned())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_skill_body_and_cleans_messages() {
        assert!(body(BUNDLED_SKILL).starts_with("# Gitmoji"));
        assert_eq!(clean("```\n✨ add a picker\n```"), "✨ add a picker");
        assert_eq!(clean("`🐛 fix totals`"), "🐛 fix totals");
    }
}
