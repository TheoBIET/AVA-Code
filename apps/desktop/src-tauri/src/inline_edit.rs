//! Ctrl+K in the Code tab: the selected code rewritten, or new code written at the cursor, by an agent, from an
//! instruction.

use tauri::State;

use crate::agents::{self, AgentKind};
use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

/// How much of the file around the selection the agent reads.
const CONTEXT: usize = 6_000;

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn inline_edit(
    store: State<'_, Store>,
    project_id: String,
    agent: AgentKind,
    model: Option<String>,
    path: String,
    before: String,
    selection: String,
    after: String,
    instruction: String,
) -> Result<String> {
    if instruction.trim().is_empty() {
        return Err("Say what to change.".into());
    }
    let dir = crate::files::root(&store, &project_id)?;
    let (program, env) = agents::launch_for(&store, agent, Some(&project_id))?;
    let tail = |text: &str| {
        let cut = text.len().saturating_sub(CONTEXT);
        let cut = (cut..text.len())
            .find(|&i| text.is_char_boundary(i))
            .unwrap_or(text.len());
        text[cut..].to_owned()
    };
    let head = |text: &str| {
        let cut = (0..=CONTEXT.min(text.len()))
            .rev()
            .find(|&i| text.is_char_boundary(i))
            .unwrap_or(0);
        text[..cut].to_owned()
    };
    let task = if selection.is_empty() {
        "Write the code to insert at <cursor/>."
    } else {
        "Rewrite the code in <selection>."
    };
    let prompt = format!(
        "You edit code inline in {path}. {task} Instruction: {instruction}\n\nReply with the code only, as it goes \
         in the file: no explanation, no code fence, same indentation as around it. Do not run commands or edit \
         files.\n\n<before>\n{}\n</before>\n{}\n<after>\n{}\n</after>\n",
        tail(&before),
        if selection.is_empty() {
            "<cursor/>".to_owned()
        } else {
            format!("<selection>\n{selection}\n</selection>")
        },
        head(&after),
    );
    crate::github::blocking(move || {
        crate::commit::ask(agent, &program, &env, &dir, model.as_deref(), &prompt)
            .map(|code| keep_trailing_newline(&selection, code))
    })
    .await
}

/// A rewritten selection that ended a line keeps ending it.
fn keep_trailing_newline(selection: &str, mut code: String) -> String {
    if selection.ends_with('\n') && !code.ends_with('\n') {
        code.push('\n');
    }
    code
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_the_line_ending() {
        assert_eq!(keep_trailing_newline("a\n", "b".into()), "b\n");
        assert_eq!(keep_trailing_newline("a", "b".into()), "b");
    }
}
