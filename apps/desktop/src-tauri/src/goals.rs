//! A goal on a session: what the agent works toward until it is met. Claude Code has its own `/goal` (a stop check
//! that keeps it working until an evaluator says the condition holds): when the installed CLI knows it, AVA sends
//! `/goal <text>` and only counts the turns. Otherwise (Codex, an older Claude Code) AVA does it: at each turn's end
//! (the `idle` event of Claude Code's Stop hook or Codex's `notify`) it re-prompts "continue toward the goal…" until the
//! agent says GOAL MET, up to a cap. The UI delivers the prompt to the session's terminal or chat (`session-goal`).

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::SystemTime;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::agents::AgentKind;
use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

pub const EVENT: &str = "session-goal";
/// What the agent says when it is done; AVA stops re-prompting.
pub const MET: &str = "GOAL MET";
const DEFAULT_TURNS: u32 = 8;
const MAX_TURNS: u32 = 50;
/// What Claude Code's binary says of `/goal` when it has it.
const CLAUDE_GOAL_MARK: &[u8] = b"Set a goal Claude checks before stopping";

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum GoalStatus {
    #[default]
    Active,
    /// The agent said so (AVA's loop), or Claude Code's check passed.
    Met,
    /// AVA's loop stopped at the cap.
    Capped,
    /// Paused by the user.
    Paused,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionGoal {
    pub text: String,
    /// Claude Code's own `/goal` checks it; AVA only follows.
    #[serde(default)]
    pub native: bool,
    #[serde(default)]
    pub agent: Option<AgentKind>,
    pub set_at: u64,
    /// Turns ended since it was set.
    #[serde(default)]
    pub turns: u32,
    /// AVA's re-prompts stop here.
    #[serde(default = "default_turns")]
    pub max_turns: u32,
    #[serde(default)]
    pub status: GoalStatus,
    /// The agent's last words, short.
    #[serde(default)]
    pub last: Option<String>,
    #[serde(default)]
    pub updated_at: u64,
}

fn default_turns() -> u32 {
    DEFAULT_TURNS
}

/// What the UI sends to the agent when a goal is set, and the goal.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GoalStart {
    pub goal: SessionGoal,
    pub prompt: String,
}

/// After a turn: the goal as it is now, and the prompt to send, if the loop goes on.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GoalStep {
    pub project_id: String,
    pub path: String,
    pub goal: SessionGoal,
    pub prompt: Option<String>,
}

fn now() -> u64 {
    crate::projects::now()
}

/// One line: a terminal sends it with Enter.
fn one_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The first message: Claude Code's own command, or AVA's brief.
pub(crate) fn first_prompt(text: &str, native: bool) -> String {
    if native {
        format!("/goal {}", one_line(text))
    } else {
        format!(
            "Goal for this session: {}. Work toward it until it is fully met. When it is, end your reply with {MET}.",
            one_line(text).trim_end_matches('.')
        )
    }
}

pub(crate) fn continue_prompt(text: &str) -> String {
    format!(
        "Continue toward the goal: {}. If it is fully met, say {MET}; if something only I can do blocks it, say what.",
        one_line(text).trim_end_matches('.')
    )
}

fn excerpt(said: &str) -> String {
    let line = one_line(said);
    if line.chars().count() > 160 {
        let cut: String = line.chars().take(159).collect();
        format!("{cut}…")
    } else {
        line
    }
}

/// A turn ended with `said` (the agent's last message, when known): the goal counts it, and says what to send next.
pub(crate) fn step(goal: &mut SessionGoal, said: Option<&str>, at: u64) -> Option<String> {
    if goal.status != GoalStatus::Active {
        return None;
    }
    goal.turns += 1;
    goal.updated_at = at;
    if let Some(said) = said.filter(|s| !s.trim().is_empty()) {
        goal.last = Some(excerpt(said));
    }
    let met = said.is_some_and(|s| s.to_ascii_uppercase().contains(MET));
    if goal.native {
        // Claude Code's own check decides; its Stop hook fires at each try to stop, met or not. AVA follows what the
        // agent says of it.
        let lower = said.map(str::to_ascii_lowercase).unwrap_or_default();
        if lower.contains("goal paused") {
            goal.status = GoalStatus::Paused;
        } else if met
            || ["goal met", "goal is met", "goal achieved", "condition is met"]
                .iter()
                .any(|w| lower.contains(w))
        {
            goal.status = GoalStatus::Met;
        }
        return None;
    }
    if met {
        goal.status = GoalStatus::Met;
        return None;
    }
    if goal.turns >= goal.max_turns {
        goal.status = GoalStatus::Capped;
        return None;
    }
    Some(continue_prompt(&goal.text))
}

// ---------------------------------------------------------------------------------------------------------------
// Whether the installed Claude Code has `/goal`

static CLAUDE_GOAL: LazyLock<Mutex<HashMap<PathBuf, (SystemTime, bool)>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// Whether the Claude Code at `program` knows `/goal`: its binary (or its npm package's script) says so. Read once per
/// version.
pub(crate) fn claude_has_goal(program: &Path) -> bool {
    let program = std::fs::canonicalize(program).unwrap_or_else(|_| program.to_path_buf());
    let Ok(modified) = std::fs::metadata(&program).and_then(|m| m.modified()) else {
        return false;
    };
    if let Some((at, known)) = CLAUDE_GOAL.lock().unwrap_or_else(|e| e.into_inner()).get(&program)
        && *at == modified
    {
        return *known;
    }
    // A Node install runs `cli.js` next to the package's `bin`.
    let script = program.parent().map(|dir| dir.join("cli.js")).filter(|p| p.is_file());
    let known = [Some(program.clone()), script]
        .into_iter()
        .flatten()
        .any(|file| std::fs::read(file).is_ok_and(|bytes| memchr::memmem::find(&bytes, CLAUDE_GOAL_MARK).is_some()));
    CLAUDE_GOAL
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(program, (modified, known));
    known
}

// ---------------------------------------------------------------------------------------------------------------
// Commands

fn with_session<T>(
    store: &Store,
    project_id: &str,
    path: &str,
    f: impl FnOnce(&mut crate::sessions::Session) -> Result<T>,
) -> Result<T> {
    store.write(|d| {
        let project = crate::projects::find(d, project_id)?;
        // A multi-repo session keeps its goal on the group.
        if let Some(group) = project.session_groups.iter_mut().find(|g| g.path == path) {
            let mut session = group.as_session();
            let out = f(&mut session)?;
            group.goal = session.goal;
            group.agent = session.agent;
            return Ok(out);
        }
        let session = project
            .sessions
            .iter_mut()
            .find(|s| s.path == path)
            .ok_or("This session is not one AVA keeps.")?;
        f(session)
    })
}

/// Sets the session's goal. Answers what to send to its agent: `/goal …` for a Claude Code that has it, else AVA's
/// brief.
#[tauri::command]
pub async fn set_session_goal(
    store: State<'_, Store>,
    project_id: String,
    path: String,
    text: String,
    agent: Option<AgentKind>,
    max_turns: Option<u32>,
) -> Result<GoalStart> {
    let text = text.trim().to_owned();
    if text.is_empty() {
        return Err("Say what the goal is.".into());
    }
    if text.chars().count() > 500 {
        return Err("Keep the goal under 500 characters.".into());
    }
    let agent = agent.or_else(|| {
        store.read(|d| {
            d.projects
                .iter()
                .find(|p| p.id == project_id)
                .and_then(|p| crate::session_groups::places(p).into_iter().find(|s| s.path == path))
                .and_then(|s| s.agent)
        })
    });
    let native = agent == Some(AgentKind::Claude)
        && crate::github::blocking(|| {
            Ok(crate::agents::find_command(AgentKind::Claude).is_some_and(|p| claude_has_goal(&p)))
        })
        .await
        .unwrap_or(false);
    let goal = SessionGoal {
        text: text.clone(),
        native,
        agent,
        set_at: now(),
        turns: 0,
        max_turns: max_turns.unwrap_or(DEFAULT_TURNS).clamp(1, MAX_TURNS),
        status: GoalStatus::Active,
        last: None,
        updated_at: now(),
    };
    let saved = goal.clone();
    with_session(&store, &project_id, &path, move |s| {
        s.goal = Some(saved);
        Ok(())
    })?;
    Ok(GoalStart {
        prompt: first_prompt(&text, native),
        goal,
    })
}

/// Takes the goal off the session. Answers what to tell the agent (`/goal clear` for Claude Code's own), if anything.
#[tauri::command]
pub fn clear_session_goal(store: State<'_, Store>, project_id: String, path: String) -> Result<Option<String>> {
    let was = with_session(&store, &project_id, &path, |s| Ok(s.goal.take()))?;
    Ok(was
        .filter(|g| g.native && g.status == GoalStatus::Active)
        .map(|_| "/goal clear".to_owned()))
}

/// A turn of the session's agent ended (a chat's turn, when no hook said so): counted, and the next prompt if any.
#[tauri::command]
pub fn session_goal_turn(
    store: State<'_, Store>,
    project_id: String,
    path: String,
    said: Option<String>,
) -> Result<Option<GoalStep>> {
    turn(&store, &project_id, &path, said.as_deref())
}

fn turn(store: &Store, project_id: &str, path: &str, said: Option<&str>) -> Result<Option<GoalStep>> {
    // The turn ended on a usage limit: the next prompt would only meet it again (limit_resume.rs).
    if crate::limit_resume::just_stopped(store, path) {
        return Ok(None);
    }
    with_session(store, project_id, path, |s| {
        let Some(goal) = s.goal.as_mut().filter(|g| g.status == GoalStatus::Active) else {
            return Ok(None);
        };
        let prompt = step(goal, said, now());
        Ok(Some(GoalStep {
            project_id: project_id.to_owned(),
            path: path.to_owned(),
            goal: goal.clone(),
            prompt,
        }))
    })
}

/// The last thing Claude Code said, from the transcript its Stop hook names: the last assistant text.
pub(crate) fn last_claude_message(transcript: &Path) -> Option<String> {
    let text = std::fs::read_to_string(transcript).ok()?;
    text.lines().rev().take(200).find_map(|line| {
        let value: serde_json::Value = serde_json::from_str(line).ok()?;
        if value.get("type").and_then(serde_json::Value::as_str) != Some("assistant") {
            return None;
        }
        let said: Vec<&str> = value
            .pointer("/message/content")?
            .as_array()?
            .iter()
            .filter(|c| c.get("type").and_then(serde_json::Value::as_str) == Some("text"))
            .filter_map(|c| c.get("text").and_then(serde_json::Value::as_str))
            .collect();
        (!said.is_empty()).then(|| said.join("\n"))
    })
}

/// An agent's turn ended in `cwd` (an `idle` event): the goal of the session there takes its step, and the UI is told.
pub(crate) fn on_turn_end(app: &AppHandle, project_id: Option<&str>, cwd: &str, said: Option<&str>) {
    let store = app.state::<Store>();
    let found = store.read(|d| {
        d.projects
            .iter()
            .filter(|p| project_id.is_none_or(|id| p.id == id))
            .find_map(|p| {
                crate::session_groups::places(p)
                    .into_iter()
                    .find(|s| {
                        s.goal.as_ref().is_some_and(|g| g.status == GoalStatus::Active)
                            && Path::new(cwd).starts_with(&s.path)
                    })
                    .map(|s| (p.id.clone(), s.path.clone()))
            })
    });
    let Some((project, path)) = found else { return };
    if let Ok(Some(step)) = turn(&store, &project, &path, said) {
        let _ = app.emit(EVENT, &step);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn goal(native: bool, max: u32) -> SessionGoal {
        SessionGoal {
            text: "the checkout tests pass".into(),
            native,
            agent: None,
            set_at: 0,
            turns: 0,
            max_turns: max,
            status: GoalStatus::Active,
            last: None,
            updated_at: 0,
        }
    }

    #[test]
    fn re_prompts_until_met_or_capped() {
        let mut g = goal(false, 3);
        let next = step(&mut g, Some("Fixed one test, two left."), 1).unwrap();
        assert!(next.starts_with("Continue toward the goal: the checkout tests pass."));
        assert_eq!((g.turns, g.status), (1, GoalStatus::Active));
        assert!(step(&mut g, Some("All green. GOAL MET"), 2).is_none());
        assert_eq!(g.status, GoalStatus::Met);
        // Met, it stays quiet.
        assert!(step(&mut g, None, 3).is_none());
        assert_eq!(g.turns, 2);

        let mut g = goal(false, 2);
        assert!(step(&mut g, None, 1).is_some());
        assert!(step(&mut g, Some("still failing"), 2).is_none());
        assert_eq!(g.status, GoalStatus::Capped);
        assert_eq!(g.last.as_deref(), Some("still failing"));
    }

    #[test]
    fn follows_claude_codes_own_goal() {
        let mut g = goal(true, 8);
        assert!(step(&mut g, None, 1).is_none());
        assert_eq!(g.status, GoalStatus::Active);
        assert!(step(&mut g, Some("Two tests left."), 2).is_none());
        assert_eq!((g.turns, g.status), (2, GoalStatus::Active));
        assert!(step(&mut g, Some("Every test passes: the goal is met."), 3).is_none());
        assert_eq!((g.turns, g.status), (3, GoalStatus::Met));
        let mut g = goal(true, 8);
        step(&mut g, Some("Goal paused: I need the staging key."), 1);
        assert_eq!(g.status, GoalStatus::Paused);
    }

    #[test]
    fn writes_one_line_prompts() {
        assert_eq!(first_prompt("ship\nthe fix", true), "/goal ship the fix");
        let brief = first_prompt("the build is green.", false);
        assert!(brief.contains("the build is green. Work toward it") && brief.ends_with("GOAL MET."));
        assert!(!continue_prompt("a\nb").contains('\n'));
    }

    #[test]
    fn reads_claudes_last_words() {
        let dir = std::env::temp_dir().join(format!("ava-goal-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("t.jsonl");
        std::fs::write(
            &file,
            "{\"type\":\"user\",\"message\":{\"content\":\"hi\"}}\n{\"type\":\"assistant\",\"message\":{\"content\":[{\"type\":\"text\",\"text\":\"GOAL MET\"}]}}\n{\"type\":\"system\"}\n",
        )
        .unwrap();
        assert_eq!(last_claude_message(&file).as_deref(), Some("GOAL MET"));
        let _ = std::fs::remove_dir_all(dir);
    }
}
