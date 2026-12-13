//! Asks: typed questions an agent puts to the user, from the model to the inbox.

/// What every agent AVA launches in a project is told, with the placement rule (`sessions::agent_rules`).
pub const ASK_RULE: &str = "When you would ask the user to choose (brainstorming, grilling, a plan's open questions, which \
                            variant to build), call ask_user on the ava-boards MCP server instead of asking in chat or \
                            with your own question tool: the user answers from AVA's inbox, wherever they are. Give 2–4 \
                            options per question; they can always write their own. If it answers status pending, end \
                            your turn: AVA types the answer into this terminal when it comes.";

pub mod mcp;
pub mod model;
pub mod wait;
