//! The Design view's backend: design documents (`design/*.design.json` in a project's repository) that agents edit
//! through MCP tools and the user edits by hand.

// Later tasks use these types; remove this once every one of them is wired up.
#![allow(dead_code)]

pub mod change;
pub mod diff;
pub mod model;
