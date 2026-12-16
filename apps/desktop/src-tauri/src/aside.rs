//! `/btw`: a side chat on a session. A question asked aside starts a headless run (runs.rs) of the session's agent,
//! read-only, in the session's worktree, while the session's own agent keeps working. It starts with what the session
//! knows: its task, branch, what changed against its base, its last commits, what its agent did and said lately, and
//! the asides asked before. It never writes files (Claude Code's default mode refuses edits nobody approves; Codex
//! runs in its read-only sandbox).

use std::path::{Path, PathBuf};

use tauri::{AppHandle, Emitter, Manager, State};

use crate::agents::AgentKind;
use crate::runs::{Access, NewRun, Place, Run, RunSpec};
use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

/// What each part of the context may weigh.
const PART_CAP: usize = 3_000;
const MESSAGES: usize = 8;
const EVENTS: usize = 20;
const EARLIER: usize = 3;

/// What the session knows, gathered for the side chat's first prompt.
#[derive(Debug, Default, Clone, PartialEq)]
pub(crate) struct Context {
    pub session: String,
    pub branch: String,
    pub base: String,
    pub task: Option<(String, String)>,
    pub goal: Option<String>,
    pub diff_stat: String,
    pub status: String,
    pub commits: String,
    /// What its agent did lately (events), oldest first.
    pub activity: Vec<String>,
    /// The conversation's last messages: (who, text), oldest first.
    pub messages: Vec<(String, String)>,
    /// Asides asked before: (question, answer).
    pub earlier: Vec<(String, String)>,
}

fn cap(text: &str, max: usize) -> String {
    let text = text.trim();
    if text.len() <= max {
        return text.to_owned();
    }
    let mut end = max;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}\n…", &text[..end])
}

/// The prompt of a side chat: the session's context, then the question, with the rules.
pub(crate) fn prompt(context: &Context, question: &str) -> String {
    let mut out = String::from(
        "You are answering a side question about a coding session while its own agent keeps working in this folder. \
         Do not change anything: no file edits, no commits, no commands that write. Read files if you need to. \
         Answer briefly.\n\n",
    );
    out.push_str(&format!(
        "## The session\n{} on branch `{}`, from `{}`.\n",
        context.session, context.branch, context.base
    ));
    if let Some((title, description)) = &context.task {
        out.push_str(&format!("\n## Its task\n{title}\n{}\n", cap(description, PART_CAP)));
    }
    if let Some(goal) = &context.goal {
        out.push_str(&format!("\n## Its goal\n{goal}\n"));
    }
    let block = |title: &str, body: &str| {
        if body.trim().is_empty() {
            String::new()
        } else {
            format!("\n## {title}\n```\n{}\n```\n", cap(body, PART_CAP))
        }
    };
    out.push_str(&block("Changed against its base (diff --stat)", &context.diff_stat));
    out.push_str(&block("Uncommitted (git status)", &context.status));
    out.push_str(&block("Its commits", &context.commits));
    if !context.activity.is_empty() {
        out.push_str("\n## What its agent did lately\n");
        for line in &context.activity {
            out.push_str(&format!("- {line}\n"));
        }
    }
    if !context.messages.is_empty() {
        out.push_str("\n## The conversation's last messages\n");
        for (who, text) in &context.messages {
            out.push_str(&format!("**{who}:** {}\n\n", cap(text, 800)));
        }
    }
    if !context.earlier.is_empty() {
        out.push_str("\n## Asked aside before\n");
        for (question, answer) in &context.earlier {
            out.push_str(&format!("Q: {}\nA: {}\n\n", cap(question, 400), cap(answer, 1200)));
        }
    }
    out.push_str(&format!("\n## The question\n{}\n", question.trim()));
    out
}

/// `/Users/me/ava/sessions/x` → `-Users-me-ava-sessions-x`: Claude Code's folder for a working folder's logs.
pub(crate) fn claude_dir_name(cwd: &str) -> String {
    cwd.chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect()
}

/// The last messages of the newest Claude Code conversation in `cwd`, oldest first.
pub(crate) fn claude_messages(config_dirs: &[PathBuf], cwd: &str, count: usize) -> Vec<(String, String)> {
    let name = claude_dir_name(cwd);
    let newest = config_dirs
        .iter()
        .filter_map(|dir| std::fs::read_dir(dir.join("projects").join(&name)).ok())
        .flat_map(|entries| entries.flatten())
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|e| e == "jsonl"))
        .max_by_key(|p| std::fs::metadata(p).and_then(|m| m.modified()).ok());
    let Some(file) = newest else { return Vec::new() };
    let text = std::fs::read_to_string(file).unwrap_or_default();
    messages_of(&text, count)
}

/// The user's and the agent's words in a Claude Code log, the last `count`, oldest first.
pub(crate) fn messages_of(log: &str, count: usize) -> Vec<(String, String)> {
    let mut found: Vec<(String, String)> = Vec::new();
    for line in log.lines().rev() {
        if found.len() == count {
            break;
        }
        let Ok(value) = serde_json::from_str::<serde_json::Value>(line) else {
            continue;
        };
        let who = match value.get("type").and_then(serde_json::Value::as_str) {
            Some("user") => "User",
            Some("assistant") => "Agent",
            _ => continue,
        };
        if value.get("isMeta").and_then(serde_json::Value::as_bool) == Some(true) {
            continue;
        }
        let text = match value.pointer("/message/content") {
            Some(serde_json::Value::String(text)) => text.clone(),
            Some(serde_json::Value::Array(blocks)) => blocks
                .iter()
                .filter(|b| b.get("type").and_then(serde_json::Value::as_str) == Some("text"))
                .filter_map(|b| b.get("text").and_then(serde_json::Value::as_str))
                .collect::<Vec<_>>()
                .join("\n"),
            _ => continue,
        };
        let text = text.trim();
        if text.is_empty() || text.starts_with('<') {
            continue;
        }
        found.push((who.to_owned(), text.to_owned()));
    }
    found.reverse();
    found
}

fn git_or_empty(dir: &Path, args: &[&str]) -> String {
    crate::sessions::git(dir, args).unwrap_or_default()
}

/// Gathers what the session knows. Blocking: git and files.
fn gather(app: &AppHandle, project_id: &str, path: &str) -> Result<(Context, AgentKind)> {
    let store = app.state::<Store>();
    let (session, git_dir, task, earlier) = store
        .read(|d| {
            let project = d.projects.iter().find(|p| p.id == project_id)?;
            // A multi-repo session: its task and goal, and git in its member in focus.
            let (session, git_dir) = match project.session_groups.iter().find(|g| g.path == path) {
                Some(group) => {
                    let member = crate::session_groups::focus_member(project, group)?;
                    let mut session = group.as_session();
                    session.base.clone_from(&member.base);
                    (session, PathBuf::from(&member.path))
                }
                None => {
                    let session = project.sessions.iter().find(|s| s.path == path)?.clone();
                    (session, PathBuf::from(path))
                }
            };
            let task = session
                .task_id
                .as_ref()
                .and_then(|id| project.tasks.iter().find(|t| &t.id == id))
                .map(|t| (t.title.clone(), t.description.clone()));
            let mut earlier: Vec<(String, String)> = d
                .runs
                .iter()
                .filter(|r| r.aside.as_deref() == Some(path) && r.status == crate::runs::RunStatus::Done)
                .filter_map(|r| Some((r.title.clone(), r.result.clone()?)))
                .collect();
            let skip = earlier.len().saturating_sub(EARLIER);
            earlier.drain(..skip);
            Some((session, git_dir, task, earlier))
        })
        .ok_or("This session is not one AVA keeps.")?;
    let dir = git_dir.as_path();
    if !Path::new(path).is_dir() || !dir.is_dir() {
        return Err("This session's folder is gone.".into());
    }
    let range = format!("{}...HEAD", session.base);
    let log_range = format!("{}..HEAD", session.base);
    let activity: Vec<String> = app
        .try_state::<crate::events::Events>()
        .map(|events| {
            let mut list: Vec<String> = events
                .list()
                .into_iter()
                .filter(|e| e.cwd.as_deref().is_some_and(|c| Path::new(c).starts_with(path)))
                .filter(|e| !matches!(e.kind.as_str(), "started" | "ended"))
                .map(|e| match e.detail {
                    Some(detail) => format!("{} {detail}", e.kind),
                    None => e.kind,
                })
                .collect();
            let skip = list.len().saturating_sub(EVENTS);
            list.drain(..skip);
            list
        })
        .unwrap_or_default();
    let mut config_dirs = vec![crate::agents::home().join(".claude")];
    if let Ok((_, env)) = crate::agents::launch_for(&store, AgentKind::Claude, Some(project_id))
        && let Some(dir) = env
            .into_iter()
            .find(|(variable, _)| variable == "CLAUDE_CONFIG_DIR")
            .and_then(|(_, value)| value)
    {
        config_dirs.insert(0, PathBuf::from(dir));
    }
    let context = Context {
        session: session.name.clone(),
        branch: session.branch.clone(),
        base: session.base.clone(),
        task,
        goal: session.goal.as_ref().map(|g| g.text.clone()),
        diff_stat: git_or_empty(dir, &["diff", "--stat", &range]),
        status: git_or_empty(dir, &["status", "--short"]),
        commits: git_or_empty(dir, &["log", "--oneline", "-8", &log_range]),
        activity,
        messages: claude_messages(&config_dirs, path, MESSAGES),
        earlier,
    };
    // The session's agent, when it can run headless; else Claude Code.
    let agent = match session.agent {
        Some(kind @ (AgentKind::Claude | AgentKind::Codex)) => kind,
        _ => AgentKind::Claude,
    };
    Ok((context, agent))
}

/// Asks a question aside: a read-only headless run in the session's folder, the session's context first.
#[tauri::command]
pub async fn session_aside(
    app: AppHandle,
    project_id: String,
    path: String,
    question: String,
    agent: Option<AgentKind>,
) -> Result<Run> {
    let question = question.trim().to_owned();
    if question.is_empty() {
        return Err("Ask something.".into());
    }
    let handle = app.clone();
    let (project, folder) = (project_id.clone(), path.clone());
    let (context, session_agent) = crate::github::blocking(move || gather(&handle, &project, &folder)).await?;
    let agent = agent
        .filter(|a| matches!(a, AgentKind::Claude | AgentKind::Codex))
        .unwrap_or(session_agent);
    let run = crate::runs::start(
        &app,
        NewRun {
            project_id: Some(project_id),
            automation_id: None,
            task_id: None,
            title: question.lines().next().unwrap_or("Aside").to_owned(),
            spec: RunSpec {
                agent,
                account: None,
                model: None,
                effort: None,
                place: Place::Session,
                access: Access::ReadOnly,
                prompt: prompt(&context, &question),
                timeout_minutes: Some(10),
                retries: 0,
                max_turns: Some(12),
                max_budget_usd: None,
                fallback: false,
                resume_on_reset: false,
            },
            folder: Some(PathBuf::from(&path)),
            branch: Some(context.branch.clone()),
            member_id: None,
            delegation_id: None,
            review: false,
        },
    )?;
    // Marked as an aside of the session: its side panel lists it, the project's runs leave it out.
    let store = app.state::<Store>();
    let marked = store.write(|d| {
        let found = d.runs.iter_mut().find(|r| r.id == run.id).ok_or("The run is gone.")?;
        found.aside = Some(path.clone());
        Ok(found.clone())
    })?;
    let _ = app.emit(crate::runs::EVENT, &marked);
    Ok(marked)
}

/// The asides asked on a session, oldest first.
#[tauri::command]
pub fn session_asides(store: State<'_, Store>, path: String) -> Vec<Run> {
    store.read(|d| {
        d.runs
            .iter()
            .filter(|r| r.aside.as_deref() == Some(path.as_str()))
            .cloned()
            .collect()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn starts_with_what_the_session_knows() {
        let context = Context {
            session: "Offline bookings".into(),
            branch: "offline-bookings".into(),
            base: "main".into(),
            task: Some(("Bookings work offline".into(), "- [ ] queue writes".into())),
            goal: Some("the sync tests pass".into()),
            diff_stat: " src/sync.ts | 40 +++++\n 1 file changed".into(),
            status: String::new(),
            commits: "abc123 ✨ queue writes".into(),
            activity: vec!["editing src/sync.ts".into()],
            messages: vec![
                ("User".into(), "Use IndexedDB".into()),
                ("Agent".into(), "On it.".into()),
            ],
            earlier: vec![("Which store?".into(), "IndexedDB.".into())],
        };
        let text = prompt(&context, "  Why is the retry loop there? ");
        assert!(text.starts_with("You are answering a side question"));
        assert!(text.contains("Do not change anything"));
        assert!(text.contains("branch `offline-bookings`, from `main`"));
        assert!(text.contains("## Its task\nBookings work offline"));
        assert!(text.contains("## Its goal\nthe sync tests pass"));
        assert!(text.contains("src/sync.ts | 40"));
        // An empty part is left out.
        assert!(!text.contains("Uncommitted"));
        assert!(text.contains("**User:** Use IndexedDB"));
        assert!(text.contains("Q: Which store?\nA: IndexedDB."));
        assert!(
            text.trim_end()
                .ends_with("## The question\nWhy is the retry loop there?")
        );
    }

    #[test]
    fn reads_the_conversations_last_words() {
        let log = [
            r#"{"type":"user","message":{"content":"Make bookings work offline"}}"#,
            r#"{"type":"assistant","message":{"content":[{"type":"thinking","thinking":"x"},{"type":"text","text":"Starting with the queue."}]}}"#,
            r#"{"type":"user","message":{"content":[{"type":"tool_result","content":"ok"}]}}"#,
            r#"{"type":"user","isMeta":true,"message":{"content":"<system-reminder>"}}"#,
            r#"{"type":"assistant","message":{"content":[{"type":"text","text":"Queue done."}]}}"#,
        ]
        .join("\n");
        assert_eq!(
            messages_of(&log, 8),
            [
                ("User".to_owned(), "Make bookings work offline".to_owned()),
                ("Agent".to_owned(), "Starting with the queue.".to_owned()),
                ("Agent".to_owned(), "Queue done.".to_owned()),
            ]
        );
        assert_eq!(messages_of(&log, 1), [("Agent".to_owned(), "Queue done.".to_owned())]);
        assert_eq!(
            claude_dir_name("/Users/me/ava/sessions/a.b"),
            "-Users-me-ava-sessions-a-b"
        );
    }
}
