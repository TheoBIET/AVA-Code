//! Ctrl+K in the Code tab: the selected code rewritten, or new code written at the cursor, from an instruction, by the
//! AI provider chosen in Settings → AI (`ai.rs`). The answer streams to the page as it is written; the page previews it
//! and applies it, undoable, only once accepted.

use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State};

use crate::ai::{self, COPILOT, CURSOR};
use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

/// How much of the file around the selection the provider reads.
const CONTEXT: usize = 6_000;

fn tail(text: &str) -> &str {
    let cut = text.len().saturating_sub(CONTEXT);
    let cut = (cut..text.len())
        .find(|&i| text.is_char_boundary(i))
        .unwrap_or(text.len());
    &text[cut..]
}

fn head(text: &str) -> &str {
    let cut = (0..=CONTEXT.min(text.len()))
        .rev()
        .find(|&i| text.is_char_boundary(i))
        .unwrap_or(0);
    &text[..cut]
}

fn prompt(path: &str, before: &str, selection: &str, after: &str, instruction: &str) -> String {
    let task = if selection.is_empty() {
        "Write the code to insert at <cursor/>."
    } else {
        "Rewrite the code in <selection>."
    };
    format!(
        "You edit code inline in {path}. {task} Instruction: {instruction}\n\nReply with the code only, as it goes \
         in the file: no explanation, no code fence, same indentation as around it. Do not run commands or edit \
         files.\n\n<before>\n{}\n</before>\n{}\n<after>\n{}\n</after>\n",
        tail(before),
        if selection.is_empty() {
            "<cursor/>".to_owned()
        } else {
            format!("<selection>\n{selection}\n</selection>")
        },
        head(after),
    )
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn inline_edit(
    app: AppHandle,
    store: State<'_, Store>,
    project_id: String,
    provider: String,
    model: Option<String>,
    path: String,
    before: String,
    selection: String,
    after: String,
    instruction: String,
    on_chunk: Channel<String>,
) -> Result<String> {
    if instruction.trim().is_empty() {
        return Err("Say what to change.".into());
    }
    let dir = crate::files::root(&store, &project_id)?;
    let prompt = prompt(&path, &before, &selection, &after, &instruction);
    let code = match provider.as_str() {
        COPILOT => crate::copilot::edit(app, prompt, on_chunk).await?,
        CURSOR => {
            crate::github::blocking(move || {
                crate::cursor::edit(&app.state::<Store>(), &project_id, model.as_deref(), &prompt, &|text| {
                    let _ = on_chunk.send(text.to_owned());
                })
            })
            .await?
        }
        other => {
            let agent = ai::agent(other)?;
            let (program, env) = crate::agents::launch_for(&store, agent, Some(&project_id))?;
            crate::github::blocking(move || crate::commit::ask(agent, &program, &env, &dir, model.as_deref(), &prompt))
                .await?
        }
    };
    let code = unfenced(&code);
    if code.trim().is_empty() {
        return Err("The provider wrote no code.".into());
    }
    Ok(keep_trailing_newline(&selection, code))
}

/// The code without the fence a model may wrap it in, its indentation kept.
fn unfenced(text: &str) -> String {
    let mut lines: Vec<&str> = text.lines().collect();
    while lines.first().is_some_and(|l| l.trim().is_empty()) {
        lines.remove(0);
    }
    while lines.last().is_some_and(|l| l.trim().is_empty()) {
        lines.pop();
    }
    if lines.len() >= 2 && lines[0].trim_start().starts_with("```") && lines[lines.len() - 1].trim() == "```" {
        lines.remove(0);
        lines.pop();
    }
    lines.join("\n")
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

    #[test]
    fn drops_fences_and_keeps_indentation() {
        assert_eq!(unfenced("```ts\n  return a;\n```\n"), "  return a;");
        assert_eq!(unfenced("\n    let x = 1;\n"), "    let x = 1;");
    }

    #[test]
    fn marks_the_cursor_or_the_selection() {
        assert!(prompt("a.ts", "x", "", "y", "do").contains("<cursor/>"));
        assert!(prompt("a.ts", "x", "sel", "y", "do").contains("<selection>\nsel\n</selection>"));
    }
}
