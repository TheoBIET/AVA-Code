# Design v2, phase 2: the inbox asks Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Agents ask the user typed questions through an `ask_user` MCP tool (a questionnaire, or a review of canvas
sections); the user answers in the inbox or the Design view, and the answer reaches the agent in its call, typed into
its AVA terminal, or through `ask_answer`.

**Architecture:** A new Rust module `asks/` owns the model (`Data::asks` in `ava.json`), its rules and the answers'
shapes (`model.rs`), the blocking wait (`wait.rs`: a condvar, ticks that watch the client's socket), the MCP tools
routed from `board.rs` by the `ask_` prefix (`mcp.rs`), and the late delivery (`deliver.rs`: a bracketed paste into the
asking PTY, named by `AVA_TERMINAL_ID` / `X-Ava-Terminal`, on the first `idle` event after the call returned). The
inbox derives a new kind `ask` from `Data::asks`; the UI answers a questionnaire inline (`AskCard`) and a review on the
canvas (`ReviewBar`, focused through `lib/design/review.ts`), both through `asks_reply` / `asks_skip`. The boards'
client configs gain a one-hour timeout and the headers that tell the server so; every agent AVA launches is told to use
`ask_user` (`ASK_RULE`, beside the placement rule).

**Tech Stack:** Rust (std::net, std::sync::Condvar, serde, uuid: all present; no new crate), React 19 + TypeScript +
Tailwind 4, `@getnothing/icons`, Tiptap `MarkdownEditor`, vitest (Node, no DOM).

**Spec:** `docs/superpowers/specs/2026-12-13-design-v2-phase2-asks-design.md`. Phase 1's spec and plan
(`2026-12-13-design-v2-code-canvas-design.md`, `plans/2026-12-13-design-v2-phase1.md`) for the canvas model it reuses.

## Global Constraints

- Branch `task/design-asks` (off `origin/experimental`, phase 1 merged), worktree
  `~/ava/sessions/ava-agent/design-asks`. Nothing new in `~/Development`. The user's running `tauri dev` is never
  touched: Rust checks use `CARGO_TARGET_DIR=target/check`.
- Done means (every task): `pnpm format:check`, `pnpm lint`, `pnpm check-types`,
  `CARGO_TARGET_DIR=target/check cargo clippy --workspace -- -D warnings`, `CARGO_TARGET_DIR=target/check cargo test
  --workspace`, `pnpm --filter @ava/desktop test`.
- Asks live in `Data::asks` (`#[serde(default)]`); every new field of `Ask` that may be absent is
  `#[serde(default, skip_serializing_if = "Option::is_none")]`. The Rust backend owns them; the UI only calls commands.
- Values: `wait_seconds` default **600**, range **0..=3600**; a client without `X-Ava-Ask-Wait` waits at most **50 s**;
  configured clients send `X-Ava-Ask-Wait: 3600` and time out at **3660 s** (Claude Code `"timeout": 3660000`, Codex
  `tool_timeout_sec = 3660`); 1..=6 questions, 2..=4 options, label 1..=80 chars (unique per question), description
  ≤ 200, question ≤ 500, header ≤ 24, title ≤ 120, context ≤ 4000, review prompt ≤ 2000, other ≤ 2000, note ≤ 10 000;
  review sections 1..=6, on one page; at most **20** open asks per project; settled asks pruned **7 days** after they
  settle and beyond **200**; delivery text ≤ **1500** chars; ≤ **6** capture images per answer; the wait ticks every
  **1 s**; the Enter after a paste follows it by **150 ms**.
- Headers and variables: `X-Ava-Terminal` ← `AVA_TERMINAL_ID` = `<run nonce: 8 hex>-<pty id>`; `X-Ava-Ask-Wait`
  (static `3600` in configs AVA writes). Tools: `ask_user`, `ask_answer`, `ask_cancel` (prefix `ask_`, no other tool
  starts with it). Commands: `asks_reply`, `asks_skip`. Inbox kind `ask`, item id `ask:<ask id>`, ask id
  `ask-<8 hex>`.
- A late answer is typed only into the terminal that asked (its tag), only when the folder's newest agent event is
  `idle` and came after the call returned. Never into a chat, never "some agent in the folder".
- Every multi-line text field is a `MarkdownEditor` (the note, in the card and the review bar). The "Other…" answer is a
  single-line `Input`. No `<textarea>`.
- Look per `DESIGN.md`: plates for the inbox, glass only for what floats (the review bar, its popovers), one accent
  (Send), states with a word or an icon, 13 px UI. Icons from `@getnothing/icons` only (`ListChecksIcon`, `StarIcon`,
  `CheckSquareIcon`, `SquareIcon`, `PaperPlaneTiltIcon`, `ArrowSquareOutIcon` are known to exist), never `lucide-react`.
- `lib/design/asks.ts` (the user → agent "Ask an agent" queue) is not changed.
- `pnpm dev:web` keeps working without Rust, with Halden's demo asks.
- English for code, comments, docs, commits; commits follow the `gitmoji` skill, **no Co-Authored-By trailer**.

## Review Focus

1. **The client leaves while `ask_user` waits** (Esc in Claude Code, the agent restarted, the terminal closed).
   Expected: the server stops waiting within about a second, the ask stays in the inbox with `returnedAt` set, and the
   late path takes over; no thread waits out the hour. Pinned by `client_gone_sees_a_closed_peer` (Task 2) and
   `a_call_whose_client_left_stops_waiting_and_marks_returned` (Task 2).
2. **A client AVA did not configure** (Claude Code or Codex started elsewhere, an old `.claude.json`) asks with the
   default 600 s. Expected: the call answers `pending` after 50 s, before the client's own 60 s limit, never an MCP
   timeout error. Pinned by `effective_wait_caps_unknown_clients_at_50_seconds` (Task 2) and
   `claude_needs_update_when_the_timeout_or_headers_are_missing` (Task 3).
3. **The answer arrives while the agent works or shows a permission prompt**, or Codex's last `idle` predates the call.
   Expected: nothing is typed until an `idle` newer than `returnedAt`; then once. Pinned by
   `due_needs_an_idle_after_the_call_returned` and `due_needs_a_settled_undelivered_ask_with_a_terminal` (Task 4).
4. **AVA restarts with asks open or answered-undelivered.** Expected: they are still there; open ones count as returned;
   a terminal tag from the previous run never names a new terminal. Pinned by `open_asks_survive_a_restart_as_returned`
   (Task 4) and `a_tag_names_a_terminal_of_this_run_only` (Task 3).
5. **The canvas changed under a review** (a section removed, the worktree gone) or the ask was already answered (two
   clicks, two windows). Expected: Send refuses with a sentence that names the section or says "already answered";
   nothing is half-written. Pinned by `a_review_reply_names_a_section_that_is_gone` and `an_ask_settles_once` (Task 1),
   and the "session is gone" toast step of Task 7.

Also covered in their tasks: malformed questions from an agent (Task 1, each refusal says how to fix it), an agent of
another project reading an ask (Task 2), the 21st open ask (Task 1), Dismiss on an ask (Task 4, refused: Skip it).

---

### Task 1: The ask model, its rules and its answers (Rust, pure)

**Files:**

- Create: `apps/desktop/src-tauri/src/asks/mod.rs` (`pub mod model;` for now), `apps/desktop/src-tauri/src/asks/model.rs`
- Modify: `apps/desktop/src-tauri/src/lib.rs` (`mod asks;`), `apps/desktop/src-tauri/src/store.rs` (`Data::asks`)
- Test: inline `#[cfg(test)] mod tests` in `model.rs`

**Interfaces:**

- Consumes: `design::canvas::{Canvas, Anchor, Comment, Frame, Section}`; `agents::AgentKind`.
- Produces (all `#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]`, `#[serde(rename_all = "camelCase")]`;
  enums with data `#[serde(tag = "kind", rename_all = "camelCase")]`):
  - `pub struct Ask { id, project_id, folder: String, branch, member_id: Option<String>, agent: Option<AgentKind>,
    terminal, task_id: Option<String>, at: u64, title: String, context: Option<String>, body: AskBody, status:
    AskStatus, settled_at: Option<u64>, answer: Option<Answer>, returned_at: Option<u64>, delivered:
    Option<Delivery> }`.
  - `pub enum AskBody { Questionnaire { questions: Vec<Question> }, Review { page: String, sections: Vec<String>,
    prompt: Option<String> } }`; `pub struct Question { id, header: Option<String>, text: String, options:
    Vec<Choice>, multiple: bool }`; `pub struct Choice { label, description: Option<String>, recommended: bool }`.
  - `#[serde(rename_all = "camelCase")] pub enum AskStatus { Open, Answered, Skipped, Cancelled }`.
  - `pub enum Answer { Questionnaire { answers: Vec<QuestionAnswer>, note: Option<String> }, Review { picks:
    Vec<ReviewPick>, comments: Vec<ReviewComment>, note: Option<String> }, Skipped { note: Option<String> } }`;
    `pub struct QuestionAnswer { question: String, choices: Vec<String>, other: Option<String> }`;
    `pub struct ReviewPick { section: NamedRef, frame: Option<PickedFrame> }`; `pub struct NamedRef { id, name }`;
    `pub struct PickedFrame { id, name, url: String, variant: Option<String> }`;
    `pub struct ReviewComment { id, frame: NamedRef, anchor: Option<Anchor>, body: String, capture: Option<String> /*
    absolute */ }`.
  - `pub struct Delivery { by: DeliveredBy, at: u64 }`; `#[serde(rename_all = "camelCase")] pub enum DeliveredBy {
    Call, Tool, Terminal }`.
  - `pub enum Reply { Questionnaire { answers: Vec<QuestionAnswer>, note: Option<String> }, Review { comments:
    Vec<String>, note: Option<String> } }` (what the UI sends).
  - `pub struct Origin { project_id, folder: String, branch, member_id: Option<String>, agent: Option<AgentKind>,
    terminal, task_id: Option<String> }`.
  - Constants: `MAX_QUESTIONS = 6`, `OPTIONS = 2..=4`, `MAX_OPEN = 20`, `KEEP_SETTLED_MS = 7 * 24 * 3600 * 1000`,
    `MAX_SETTLED = 200`, `DELIVERY_CHARS = 1500`, and the length caps of Global Constraints.
  - `pub fn new_ask(id: String, args: &Value, origin: Origin, canvas: Option<&Canvas>, open_in_project: usize, now:
    u64) -> Result<Ask, String>` (args as `ask_user` gets them: `kind`, `title`, `context`, `questions`, `review`;
    a review needs `canvas`).
  - `pub fn settle(ask: &mut Ask, reply: Reply, canvas: Option<&Canvas>, root: &Path, now: u64) -> Result<(), String>`;
    `pub fn skip(ask: &mut Ask, note: Option<String>, now: u64) -> Result<(), String>`;
    `pub fn cancel(ask: &mut Ask, now: u64) -> Result<(), String>`.
  - `pub fn answer_json(ask: &Ask) -> Value` (`{ status, id, … }` for answered, skipped, cancelled, and open as
    `{ status: "pending", id }`); `pub fn pending_json(ask: &Ask) -> Value` (adds `delivery: "terminal" |
    "ask_answer"` from `ask.terminal`, and `next`); `pub fn capture_files(ask: &Ask) -> Vec<String>` (absolute paths,
    at most 6); `pub fn delivery_text(ask: &Ask) -> String`; `pub fn summary(ask: &Ask) -> String`;
    `pub fn prune(asks: &mut Vec<Ask>, now: u64)`; `pub fn open_in(asks: &[Ask], project_id: &str) -> usize`.

Rules `new_ask` enforces, each refusal saying what to change: `kind` is `questionnaire` or `review`; a questionnaire
has 1..=6 questions, each with `question` text and 2..=4 options of unique labels, ids given unique or made `q1`, `q2`…;
lengths per Global Constraints; a review resolves `sections` (ids or names) on one page of `canvas` (`page` by id or
name, else the page of the first section), refusing "Sections … are on different pages: ask one review per page.",
"There is no section "<x>" on the canvas: design_frames lists them." and "Section "<name>" has no frames: place the
variants first (design_frame_add)."; `open_in_project >= 20` → "You have 20 open asks in <project>: wait for the
answers, or ask_cancel some."; `title` defaults to the first question (cut to 120) or `Review <section names joined " ·
">`.

`settle` rules: only an `Open` ask ("This ask was already answered." / "…skipped." / "…withdrawn by the agent."); a
questionnaire reply names existing questions, choices among their labels, one choice and no `other` together on a
single-choice question, at least one answer or a non-empty note; a review reply reads `canvas` (required, else "The
canvas of <folder> couldn't be read.") and snapshots, per asked section in order, `canvas.picks[section]` as a
`PickedFrame` (or `None`), and the given comment ids as `ReviewComment` with `capture` made absolute under `root`; a
section no longer on the canvas → "The section "<name>" isn't on the canvas anymore: skip this review, or ask the agent
for a new one."; an unknown comment id → "A comment of this review was deleted: reopen the review." Sets `status`,
`answer`, `settled_at`.

`delivery_text`: first line `[AVA] The user answered your ask "<title>" (<id>):` (or `skipped`); a questionnaire, one
line per question `<header or text>: <choices joined ", ">` plus `; other: "<text>"`, or `no preference: your call`;
then `Note: <note>`; a review, `<section>: <frame name>` or `<section>: no pick`, `<n> comments`, and `Call ask_answer
with id <id> for the comments and their captures.`; cut to 1500 chars with `…`.

- [ ] **Step 1: Write the failing tests**

```rust
#[test] fn a_questionnaire_gets_ids_a_title_and_validates() {
    let ask = new_ask("ask-1".into(), &json!({ "kind": "questionnaire", "questions": [
        { "question": "Where does a partial refund go?", "options": [{ "label": "Original card" }, { "label": "Store credit" }] },
        { "id": "ship", "question": "Refund shipping?", "options": [{ "label": "Never" }, { "label": "Pro rata" }], "multiple": true },
    ]}), origin(), None, 0, 1000).unwrap();
    let AskBody::Questionnaire { questions } = &ask.body else { panic!() };
    assert_eq!((questions[0].id.as_str(), questions[1].id.as_str()), ("q1", "ship"));
    assert_eq!(ask.title, "Where does a partial refund go?");
    assert_eq!(ask.status, AskStatus::Open);
}
#[test] fn malformed_questions_are_refused_with_the_fix() {
    // one option → error contains "2 to 4 options"; five → same; duplicate labels → contains the label;
    // seven questions → contains "6"; kind "poll" → contains "questionnaire or review"; label of 81 chars → contains "80"
}
#[test] fn the_twenty_first_open_ask_is_refused() { /* open_in_project 20 → Err containing "20 open asks" */ }
#[test] fn a_review_resolves_sections_by_name_on_one_page() {
    // sample canvas: sections "Checkout · 3 variants" (frames) and "Empty" (none) on page p1, "Other" on page p2
    // by name → ids; mixed pages → Err "different pages"; "Empty" → Err "has no frames"; unknown → Err "design_frames"
    // title "Review Checkout · 3 variants"
}
#[test] fn a_single_choice_takes_one_option_or_other_and_multiple_takes_several() {}
#[test] fn a_reply_needs_one_answer_or_a_note() {}
#[test] fn an_ask_settles_once() {
    let mut ask = questionnaire();
    settle(&mut ask, reply_q1("Store credit"), None, Path::new("/r"), 5).unwrap();
    assert!(settle(&mut ask, reply_q1("Store credit"), None, Path::new("/r"), 6).unwrap_err().contains("already answered"));
    assert!(skip(&mut ask, None, 7).is_err());
}
#[test] fn a_review_reply_snapshots_picks_and_the_given_comments() {
    // picks { sec-a: "f-b" } → picks[0].frame = Some(PickedFrame { id: "f-b", name: "B · Steps", url: "/variants/b", variant: Some("B") })
    // a section without pick → frame None; comment c1 capture ".ava/design/captures/c1.png" → "/r/.ava/design/captures/c1.png"
}
#[test] fn a_review_reply_names_a_section_that_is_gone() { /* section removed from the canvas → Err containing its name */ }
#[test] fn answer_json_reads_back_each_status() {
    // open → {"status":"pending","id":…}; answered questionnaire → answers with "question","choices","other";
    // skipped → {"status":"skipped","note":…}; cancelled → {"status":"cancelled"}
}
#[test] fn pending_json_says_how_the_answer_will_come() { /* terminal Some → "terminal"; None → "ask_answer" and next mentions ask_answer */ }
#[test] fn delivery_text_lists_answers_and_stays_short() {
    // contains `"Where does a partial refund go?": Store credit` style line and "no preference: your call" for an
    // unanswered question; 6 questions with 2000-char others → len ≤ 1500 and ends with "…"
}
#[test] fn prune_keeps_open_asks_and_recent_settled_ones() {
    // open from 30 days ago kept; settled 8 days ago dropped; 250 settled recent → 200 newest kept
}
#[test] fn an_old_file_without_asks_loads() { let d: Data = serde_json::from_str("{}").unwrap(); assert!(d.asks.is_empty()); }
```

- [ ] **Step 2: Run them to see them fail** — `CARGO_TARGET_DIR=target/check cargo test -p ava asks::model` —
      Expected: FAIL (module missing).

- [ ] **Step 3: Implement `model.rs`, `asks/mod.rs`, `Data::asks`.** Parse `args` field by field (not one
      `serde_json::from_value` of the whole object), so each refusal can name the field and the fix.

- [ ] **Step 4: Run them to see them pass**, then every check of "Done means".

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src-tauri/src/asks apps/desktop/src-tauri/src/lib.rs apps/desktop/src-tauri/src/store.rs
git commit -m "✨ asks: the ask model, its rules and its answers"
```

---

### Task 2: `ask_user`, `ask_answer` and `ask_cancel` on the MCP server

**Files:**

- Create: `apps/desktop/src-tauri/src/asks/wait.rs`, `apps/desktop/src-tauri/src/asks/mcp.rs`
- Modify: `apps/desktop/src-tauri/src/asks/mod.rs` (`pub mod wait; pub mod mcp;`),
  `apps/desktop/src-tauri/src/board.rs` (`Caller`, `read_head`, `serve`, `answer`, `listed`, `initialize`
  instructions, tests), `apps/desktop/src-tauri/src/lib.rs` (`.manage(asks::wait::AskWaits::default())`)

**Interfaces:**

- Consumes: Task 1's `model::*`; `design::open::{Canvases, root_for}`; `board::{check_member, may_write, position}`;
  `design::mcp`'s way of reading a capture into an image block (extract it as `pub(crate) fn image_block(path:
  &Path) -> Option<Value>` in `design/mcp.rs` if it is private).
- Produces:
  - `board.rs`: `Caller` gains `pub terminal: Option<String>` (header `X-Ava-Terminal`, kept only when it matches
    `^[0-9a-f]{8}-[0-9]{1,9}$`) and `pub ask_wait: Option<u64>` (header `X-Ava-Ask-Wait`, a whole number);
    `pub const TERMINAL_HEADER: &str = "X-Ava-Terminal"`, `ASK_WAIT_HEADER: &str = "X-Ava-Ask-Wait"`,
    `TERMINAL_VARIABLE: &str = "AVA_TERMINAL_ID"`, `CLIENT_WAIT_SECS: u64 = 3600`, `CLIENT_TIMEOUT_SECS: u64 = 3660`,
    `const ASK_PREFIX: &str = "ask_"`; `fn client_gone(stream: &TcpStream) -> bool` (a non-blocking `peek` on a
    clone: `Ok(0)` or an error other than `WouldBlock` is gone); `answer(request, app, caller, gone: &dyn Fn() ->
    bool)` routes `ask_*` to `crate::asks::mcp::call`; `listed` adds `crate::asks::mcp::tools()` for every caller;
    the `initialize` instructions gain: "When you would ask the user to choose, call ask_user: they answer from
    AVA's inbox."
  - `wait.rs`: `#[derive(Default)] pub struct AskWaits { generation: Mutex<u64>, changed: Condvar }`;
    `pub fn notify(&self)`; `pub enum WaitEnd { Done, Timeout, Gone }`; `pub fn wait_for(&self, limit: Duration,
    tick: Duration, done: &mut dyn FnMut() -> bool, gone: &dyn Fn() -> bool) -> WaitEnd` (checks `done` first, then
    waits on the condvar at most `tick` at a time, checking `gone` each tick).
  - `mcp.rs`: `pub const DEFAULT_WAIT: u64 = 600`, `MAX_WAIT: u64 = 3600`, `UNKNOWN_CLIENT_WAIT: u64 = 50`,
    `TICK: Duration = 1 s`; `pub fn effective_wait(requested: Option<&Value>, client_max: Option<u64>) ->
    Result<Duration, String>`; `pub struct Ctx<'a> { pub store: &'a Store, pub caller: &'a Caller, pub waits: &'a
    AskWaits, pub canvas: &'a dyn Fn(&Path) -> Result<Canvas, String>, pub gone: &'a dyn Fn() -> bool, pub now: &'a
    dyn Fn() -> u64, pub tick: Duration, pub app: Option<&'a AppHandle> }`; `pub fn tools() -> Vec<Value>`;
    `pub fn run(name: &str, args: &Value, ctx: &Ctx) -> Result<Vec<Value>, String>`; `pub fn call(name: &str, args:
    &Value, app: &AppHandle, caller: &Caller, gone: &dyn Fn() -> bool) -> Result<Vec<Value>, String>`.

Behaviour: the project from `project` or the caller (the design tools' `Target::of` message when neither); the folder
`root_for(store, project, caller.branch)` as the design tools do; `ask_user` checks `check_member` and `may_write`
(the design tools' refusal texts, "asks" for "designs"), builds the ask with `new_ask` (id `ask-` + 8 hex of a v4
uuid, `Origin` from the caller: `agent` parsed from `X-Ava-Agent` like `inbox::actor_runtime`, `terminal`,
`member_id`, `task_id` from `task` through `board::position`-style lookup of the project's tasks), prunes, stores it,
emits `inbox-changed`, then waits `effective_wait`: `Done` → `answer_json` (plus image blocks of `capture_files` for a
review) and `delivered = Call`; `Timeout` or `Gone` → sets `returned_at = now`, answers `pending_json`. `ask_answer`
(`id`, `wait_seconds` default 0) finds the ask in the caller's project (else "There is no ask <id> in your project."),
waits the same way when it is open, marks a settled one `delivered = Tool` unless already delivered, answers
`answer_json` (+ images). `ask_cancel` (`id`, `reason`) cancels an open one (Task 1's `cancel`), emits
`inbox-changed`, answers "Withdrawn.". Every store write and settle calls `waits.notify()`. The tool descriptions and
arguments are the spec's "The tools" section, verbatim.

- [ ] **Step 1: Write the failing tests** (`mcp.rs`, with the design tools' test store: project `p1`, a session on
      `feat/x`; `canvas` a stub; `tick` 10 ms; `now` a counter; `gone` a flag)

```rust
#[test] fn effective_wait_caps_unknown_clients_at_50_seconds() {
    assert_eq!(effective_wait(None, None).unwrap(), Duration::from_secs(50));
    assert_eq!(effective_wait(None, Some(3600)).unwrap(), Duration::from_secs(600));
    assert_eq!(effective_wait(Some(&json!(3600)), None).unwrap(), Duration::from_secs(50));
    assert_eq!(effective_wait(Some(&json!(0)), Some(3600)).unwrap(), Duration::ZERO);
    assert_eq!(effective_wait(Some(&json!(1200)), Some(99999)).unwrap(), Duration::from_secs(1200));
    assert!(effective_wait(Some(&json!(4000)), Some(3600)).unwrap_err().contains("3600"));
    assert!(effective_wait(Some(&json!(-1)), None).is_err());
}
#[test] fn a_call_returns_the_answer_given_while_it_waits() {
    // a thread settles the ask (Task 1 `settle` through the store) and notifies after 50 ms; ask_user with
    // wait_seconds 5 and X-Ava-Ask-Wait 3600 answers status "answered" and the ask is delivered by Call
}
#[test] fn a_call_that_times_out_is_pending_and_marked_returned() {
    // wait_seconds 0 → status "pending", delivery "ask_answer", returned_at Some; with caller.terminal set → "terminal"
}
#[test] fn a_call_whose_client_left_stops_waiting_and_marks_returned() {
    // gone → true; wait_seconds 600 with a 3600 client: returns in < 1 s (tick 10 ms), pending, returned_at Some
}
#[test] fn ask_answer_reads_a_late_answer_once_and_marks_it_delivered() {}
#[test] fn ask_answer_refuses_an_ask_of_another_project() {}
#[test] fn ask_cancel_takes_it_out_of_the_open_asks() {}
#[test] fn a_review_answer_carries_its_captures_as_images() { /* 2 comments with capture files on disk → 2 image blocks */ }
#[test] fn ask_user_follows_board_access() { /* a disabled member and an outside agent of another project are refused */ }
```

```rust
// board.rs
#[test] fn lists_the_ask_tools_and_routes_them_by_prefix() {
    // listed(&member_caller) contains ask_user, ask_answer, ask_cancel; no other tool name starts with "ask_"
}
#[test] fn reads_the_terminal_and_the_wait_headers() {
    // "X-Ava-Terminal: 0a1b2c3d-7" → Some; "X-Ava-Terminal: ../x" → None; "X-Ava-Ask-Wait: 3600" → Some(3600)
}
#[test] fn client_gone_sees_a_closed_peer() {
    // a loopback listener; connect; accepted side: client_gone == false; drop the client; within 1 s → true
}
```

- [ ] **Step 2: Run them to see them fail** — `CARGO_TARGET_DIR=target/check cargo test -p ava asks::mcp board::` —
      Expected: FAIL.

- [ ] **Step 3: Implement `wait.rs`, `mcp.rs`, the `board.rs` changes.** `serve` builds `gone` from its `stream`
      before calling `answer`; the other paths (`/ide`, `/events`) are unchanged.

- [ ] **Step 4: Run them to see them pass**, then every check of "Done means".

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src-tauri/src
git commit -m "✨ asks: ask_user, ask_answer and ask_cancel on the MCP server"
```

---

### Task 3: Terminals name themselves, the boards' clients wait an hour, agents are told

**Files:**

- Modify: `apps/desktop/src-tauri/src/terminal.rs` (nonce, tag, env, `Terminals::{by_tag, write}`, the rule),
  `apps/desktop/src-tauri/src/board.rs` (`claude_add_args`, `install`, `migrate`, `claude_needs_token` →
  `claude_needs_update`, `codex_with_token`, `board_args`, tests),
  `apps/desktop/src-tauri/src/sessions.rs` (`agent_rules`), `apps/desktop/src-tauri/src/asks/mod.rs` (`ASK_RULE`)

**Interfaces:**

- Consumes: Task 2's header and variable constants.
- Produces:
  - `terminal.rs`: `pub(crate) fn run_nonce() -> &'static str` (8 lowercase hex from a v4 uuid, once per run,
    `OnceLock`); `pub(crate) fn parse_tag(tag: &str, nonce: &str) -> Option<u32>`; `impl Terminals { pub(crate) fn
    by_tag(&self, tag: &str) -> Option<u32> /* parse_tag + open */; pub(crate) fn write(&self, id: u32, bytes:
    &[u8]) -> Result<()> }`. `terminal_open` takes the id from `next` **before** spawning and, for an agent terminal,
    sets `AVA_TERMINAL_ID=<nonce>-<id>`.
  - `board.rs`: `claude_add_args` adds `X-Ava-Terminal: ${AVA_TERMINAL_ID:-}` and `X-Ava-Ask-Wait: 3600`;
    `pub(crate) fn claude_with_timeout(config: &Value) -> Option<Value>` (sets `/mcpServers/ava-boards/timeout` to
    `CLIENT_TIMEOUT_SECS * 1000`; `None` when there is no entry or it is already at least that); `install` for Claude
    writes it after `claude mcp add` (read, change, write the account's `.claude.json`, as `memory::trust_folder`
    does); `claude_needs_update(config: &Value, token: &str) -> bool` (token missing or other, `timeout` below
    3 660 000, or a header among `X-Ava-Terminal`, `X-Ava-Ask-Wait` missing); `codex_with_token` also puts
    `"X-Ava-Ask-Wait" = "3600"` in `http_headers` and a `tool_timeout_sec = 3660` line in the table (replacing an
    older one), and returns `None` only when all three are there; `board_args` adds `-c
    mcp_servers.ava-boards.tool_timeout_sec=3660` and `"X-Ava-Terminal" = "AVA_TERMINAL_ID"` to `env_http_headers`.
  - `asks/mod.rs`: `pub const ASK_RULE: &str` = the spec's text ("When you would ask the user to choose
    (brainstorming, grilling, a plan's open questions, which variant to build), call ask_user on the ava-boards MCP
    server instead of asking in chat or with your own question tool: the user answers from AVA's inbox, wherever they
    are. Give 2–4 options per question; they can always write their own. If it answers status pending, end your
    turn: AVA types the answer into this terminal when it comes.").
  - `sessions.rs`: `pub(crate) fn agent_rules(project_path: Option<&str>, project_name: &str) -> String` =
    `placement_rule(..)` + `"\n\n"` + `ASK_RULE`; `terminal.rs` uses it where it used `placement_rule`.

- [ ] **Step 1: Write the failing tests**

```rust
#[test] fn a_tag_names_a_terminal_of_this_run_only() {
    assert_eq!(parse_tag("0a1b2c3d-7", "0a1b2c3d"), Some(7));
    assert_eq!(parse_tag("ffffffff-7", "0a1b2c3d"), None);
    assert_eq!(parse_tag("0a1b2c3d-x", "0a1b2c3d"), None);
    assert_eq!(parse_tag("", "0a1b2c3d"), None);
}
#[test] fn claude_add_args_send_the_terminal_and_the_wait() {
    // windows of (--header, value) contain "X-Ava-Terminal: ${AVA_TERMINAL_ID:-}" and "X-Ava-Ask-Wait: 3600"
}
#[test] fn claude_entry_gets_the_timeout_and_keeps_the_rest() {
    let c = json!({ "mcpServers": { "ava-boards": { "type": "http", "url": "u", "headers": { "X-Mine": "1" } }, "other": {} } });
    let out = claude_with_timeout(&c).unwrap();
    assert_eq!(out.pointer("/mcpServers/ava-boards/timeout"), Some(&json!(3_660_000)));
    assert_eq!(out.pointer("/mcpServers/ava-boards/headers/X-Mine"), Some(&json!("1")));
    assert!(claude_with_timeout(&out).is_none());
}
#[test] fn claude_needs_update_when_the_timeout_or_headers_are_missing() {}
#[test] fn codex_config_gets_the_wait_header_and_the_tool_timeout() {
    // output contains "tool_timeout_sec = 3660" and "\"X-Ava-Ask-Wait\" = \"3600\"" and keeps "X-Mine"; a second pass → None
}
#[test] fn codex_launched_by_ava_sends_its_terminal_and_waits_long() {
    // board_args with a config.toml that has the boards: contains "mcp_servers.ava-boards.tool_timeout_sec=3660"
    // and an env_http_headers value containing "\"X-Ava-Terminal\" = \"AVA_TERMINAL_ID\""
}
#[test] fn agent_rules_carry_the_placement_and_the_ask_rule() {
    let r = agent_rules(Some("/Users/x/Development/shop"), "Shop");
    assert!(r.contains("~/ava/sessions/shop") && r.contains("ask_user"));
}
```

Update the existing `codex_config_gets_the_token_and_keeps_the_rest` and `claude_code_gets_the_token_as_it_is`
assertions to the new header lines; their intent (token kept, other headers kept) stays.

- [ ] **Step 2: Run them to see them fail** — `CARGO_TARGET_DIR=target/check cargo test -p ava board:: terminal::
      sessions::` — Expected: FAIL.

- [ ] **Step 3: Implement.**

- [ ] **Step 4: Run them to see them pass**, then every check of "Done means".

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src-tauri/src
git commit -m "✨ asks: terminals name themselves, the boards' clients wait an hour, agents are told"
```

---

### Task 4: Open asks in the inbox, the answer commands, late delivery

**Files:**

- Create: `apps/desktop/src-tauri/src/asks/deliver.rs`
- Modify: `apps/desktop/src-tauri/src/asks/mod.rs` (`pub mod deliver;`, commands),
  `apps/desktop/src-tauri/src/inbox.rs` (`Kind::Ask`, `Item::ask`, source `asks`, `read` → `pub(crate)`, dismiss
  refusal, tests), `apps/desktop/src-tauri/src/events.rs` (`posted`: on `idle`, `crate::asks::deliver::on_turn_end`),
  `apps/desktop/src-tauri/src/lib.rs` (register `asks::asks_reply`, `asks::asks_skip`; call `deliver::on_start` after
  the store loads)

**Interfaces:**

- Consumes: Tasks 1–3 (`model::*`, `AskWaits`, `Terminals::{by_tag, write}`), `events::{AgentEvent, Events}`,
  `design::open::Canvases`.
- Produces:
  - `inbox.rs`: `Kind::Ask` (serialised `"ask"`); `Item` gains `#[serde(skip_serializing_if = "Option::is_none")]
    pub ask: Option<Box<Ask>>`; source `asks`: one item per `Open` ask, id `ask:<id>`, `at` = `ask.at`, `summary` =
    `model::summary` ("3 questions", "Review · Checkout · 3 variants"), `who` from `member_id`/`agent` through
    `who()`, `folder`, task through `task_of`; `inbox_dismiss` on an `ask:` id → `Err("An agent waits on this ask:
    skip it instead.")`.
  - `asks/mod.rs`: `#[tauri::command] pub fn asks_reply(app, store, events, canvases: State<Canvases>, waits:
    State<AskWaits>, id: String, reply: Reply) -> Result<Inbox>`; `#[tauri::command] pub fn asks_skip(app, store,
    events, waits, id: String, note: Option<String>) -> Result<Inbox>`. Both settle in one `store.write`, notify
    `waits`, emit `inbox-changed`, then `deliver::try_deliver(&app, &id)` when `returned_at` is set, and answer the
    inbox read again.
  - `deliver.rs`: `pub fn due(ask: &Ask, events: &[AgentEvent]) -> bool` (settled, not delivered, `terminal` and
    `returned_at` set, and the newest event whose `cwd` is the folder or inside it is `idle` with `at >=
    returned_at`); `pub fn paste_bytes(text: &str) -> Vec<u8>` (`ESC[200~` + text with `\r\n` and `\n` as `\r` +
    `ESC[201~`); `pub fn try_deliver(app: &AppHandle, id: &str)` (if `due` and `by_tag` finds the PTY: write the
    paste, on a spawned thread wait 150 ms and write `\r`, mark `delivered = Terminal`, emit `inbox-changed`;
    otherwise nothing); `pub fn on_turn_end(app: &AppHandle, cwd: &str)` (`try_deliver` for every settled
    undelivered ask whose folder holds `cwd`); `pub fn on_start(store: &Store)` (open asks without `returned_at` get
    it, `now`).

- [ ] **Step 1: Write the failing tests**

```rust
// inbox.rs
#[test] fn an_open_ask_is_an_item_until_it_is_answered() {
    // Data with project p1 and an open questionnaire from agent codex in folder /s/p1/x →
    // one item { id: "ask:ask-1", kind: Ask, summary: "3 questions", folder: Some("/s/p1/x"), who.runtime: Codex,
    // ask: Some(..) }; after settle → no item
}
#[test] fn dismissing_an_ask_is_refused() {}
// deliver.rs
#[test] fn due_needs_an_idle_after_the_call_returned() {
    // returned_at 150: newest event in the folder idle@100 → false; idle@200 → true; then editing@250 → false;
    // an idle@300 in another folder does not count; an idle@300 in "<folder>/apps/web" counts
}
#[test] fn due_needs_a_settled_undelivered_ask_with_a_terminal() { /* open → false; delivered → false; terminal None → false */ }
#[test] fn paste_bytes_brackets_and_turns_newlines_into_returns() {
    assert_eq!(paste_bytes("a\nb\r\nc"), b"\x1b[200~a\rb\rc\x1b[201~".to_vec());
}
#[test] fn open_asks_survive_a_restart_as_returned() {
    // a store saved with an open ask (returned_at None) and an answered undelivered one; reload + on_start →
    // both there, the open one has returned_at Some, the answered one untouched
}
```

- [ ] **Step 2: Run them to see them fail** — `CARGO_TARGET_DIR=target/check cargo test -p ava inbox:: asks::` —
      Expected: FAIL.

- [ ] **Step 3: Implement.** `try_deliver` reads the events through `app.state::<Events>().list()` and never holds the
      store lock while it writes to the PTY.

- [ ] **Step 4: Run them to see them pass**, then every check of "Done means".

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src-tauri/src
git commit -m "✨ asks: open asks in the inbox, answers typed into the asking terminal"
```

---

### Task 5: The UI's ask data, and Halden's demo asks

**Files:**

- Create: `apps/desktop/src/lib/asks.ts`, `apps/desktop/src/lib/asks.test.ts`
- Modify: `apps/desktop/src/lib/api.ts` (types, `InboxKind`, `InboxItem.ask`, `askReply`, `askSkip`),
  `apps/desktop/src/lib/inboxItems.ts` (+test), `apps/desktop/src/components/InboxView.tsx` (the three kind maps
  only), `apps/desktop/src/lib/browserBackend.ts`, `apps/desktop/src/lib/sampleData.ts`

**Interfaces:**

- Consumes: Task 4's command names and `Item` shape.
- Produces:
  - `api.ts`: `AskChoice = { label: string; description?: string; recommended?: boolean }`; `AskQuestion = { id:
    string; header?: string; text: string; options: AskChoice[]; multiple?: boolean }`; `AskBody = { kind:
    'questionnaire'; questions: AskQuestion[] } | { kind: 'review'; page: string; sections: string[]; prompt?: string
    }`; `AskStatus = 'open' | 'answered' | 'skipped' | 'cancelled'`; `AskAnswer` (the three variants, camelCase as
    Rust serialises them); `Ask = { id; projectId; folder; branch?; memberId?; agent?: AgentKind; terminal?;
    taskId?; at; title; context?; body: AskBody; status: AskStatus; settledAt?; answer?: AskAnswer; returnedAt?:
    number; delivered?: { by: 'call' | 'tool' | 'terminal'; at: number } }`; `AskReply = { kind: 'questionnaire';
    answers: { question: string; choices: string[]; other?: string }[]; note?: string } | { kind: 'review';
    comments: string[]; note?: string }`; `InboxKind` gains `'ask'`; `InboxItem.ask?: Ask | null`;
    `askReply(id: string, reply: AskReply): Promise<Inbox>` (`asks_reply`), `askSkip(id: string, note: string |
    null): Promise<Inbox>` (`asks_skip`).
  - `lib/asks.ts`: `type AskDraft = { choices: Record<string, string[]>; other: Record<string, string>; note: string
    }`; `emptyDraft(): AskDraft`; `toggleChoice(draft: AskDraft, q: AskQuestion, label: string): AskDraft` (single:
    picks it and clears `other`, a second click clears it; multiple: toggles); `setOther(draft, q, text): AskDraft`
    (single: clears the choice when text is non-blank); `setNote(draft, note): AskDraft`; `isAnswered(draft, q):
    boolean`; `canSend(ask: Ask, draft: AskDraft): boolean`; `replyOf(ask: Ask, draft: AskDraft): AskReply` (every
    question, unanswered ones `choices: []`, `other` trimmed and left out when blank, `note` left out when blank);
    `askSummary(ask: Ask, sectionName?: (id: string) => string): string`; `deliveryNote(ask: Ask, agent: string):
    string`.
  - `inboxItems.ts`: `KINDS` starts with `'ask'`; `KIND_LABELS.ask = 'Asks'`; `DECIDE.ask = { label: 'Answer',
    detail: 'Answer the agent’s questions' }`; `decisionOf(item: InboxItem): { label: string; detail: string }`
    (an ask whose body is a review → `{ label: 'Open review', detail: 'Review the sections in the Design view' }`,
    else `DECIDE[item.kind]`); `headline` of an ask: `<who> asks: <title>`.
  - `InboxView.tsx`: `KIND_ICONS.ask = ListChecksIcon`, `KIND_TONE.ask = 'text-danger'`, `MARK_STATE.ask =
    'waiting'` (the card is Task 6).
  - `sampleData.ts`: `sampleAsks(): Ask[]` and two items in `sampleInbox()` carrying them:
    1. Questionnaire `ask-refunds`, Halden Store, Codex in `${SESSIONS}/halden-store/partial-refunds` (task `t3`), 20
       minutes ago, title "Partial refunds: three calls before I write the migration", context one short paragraph;
       questions: `to` "Refund to" / "Where does a partial refund go?" — "Original card" (recommended, "Stripe refunds
       the charge; 5–10 days for the customer"), "Store credit", "Customer chooses at checkout"; `shipping`
       "Shipping" / "Refund the shipping fee on a partial refund?" — "Never", "Only when every item comes back"
       (recommended), "Pro rata"; `notify` "Notify", multiple / "Who hears about a partial refund?" — "Customer, by
       email", "Support, in Slack", "Finance, in the weekly report".
    2. Review `ask-checkout`, Halden Store, Claude in `${SESSIONS}/halden-store/stripe-elements` (task `t1`), 5 minutes
       ago, page `page-checkout`, sections `['sec-checkout-variants']`, title "Checkout: pick a variant", prompt "Three
       checkouts around the Payment Element. A puts Apple Pay first, B splits it into steps, C shows the summary
       first. Star one, and comment on what to keep from the others."
  - `browserBackend.ts`: `askReply` and `askSkip` settle the sample ask in memory (it leaves the inbox and does not come
    back) and return `sampleInboxNow()`.

- [ ] **Step 1: Write the failing tests**

```ts
test('a single-choice question takes one option or other, a multiple one several and other', () => {
  const single = q('to', ['Original card', 'Store credit']);
  let d = toggleChoice(emptyDraft(), single, 'Store credit');
  d = setOther(d, single, 'Half and half');
  expect(d.choices.to).toEqual([]);
  expect(toggleChoice(d, single, 'Original card').other.to ?? '').toBe('');
  const multi = q('notify', ['Customer', 'Support'], true);
  d = toggleChoice(toggleChoice(emptyDraft(), multi, 'Customer'), multi, 'Support');
  expect(d.choices.notify).toEqual(['Customer', 'Support']);
});
test('canSend needs one answer or a note', () => {});
test('replyOf sends every question, unanswered ones empty, blanks left out', () => {});
test('askSummary counts the questions or names the review sections', () => {
  expect(askSummary(sampleAsks()[0])).toBe('3 questions');
  expect(askSummary(sampleAsks()[1], () => 'Checkout · 3 variants')).toBe('Review · Checkout · 3 variants');
});
test('deliveryNote says where the answer goes', () => {
  // returnedAt undefined → "Claude Code has it."; returnedAt + terminal → "…types it into Claude Code’s terminal when its turn ends.";
  // returnedAt, no terminal → "Claude Code reads it when it asks AVA."
});
// inboxItems.test.ts
test('asks come first and a review decides by opening it', () => {
  expect(KINDS[0]).toBe('ask');
  expect(decisionOf(reviewItem).label).toBe('Open review');
  expect(headline(questionnaireItem)).toBe('Codex asks: Partial refunds: three calls before I write the migration');
});
```

- [ ] **Step 2: Run them to see them fail** — `pnpm --filter @ava/desktop test -- asks inboxItems` — Expected: FAIL.

- [ ] **Step 3: Implement.**

- [ ] **Step 4: Run them to see them pass**, then every check of "Done means"; `pnpm dev:web`: Home › Inbox shows
      both asks (rows only), the count includes them.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src
git commit -m "✨ asks: the UI's ask data and Halden's demo asks"
```

---

### Task 6: Answer an agent's questions inline in the inbox

**Files:**

- Create: `apps/desktop/src/components/AskCard.tsx`
- Modify: `apps/desktop/src/components/InboxView.tsx` (`Row` uses `decisionOf`; an ask's row expands into its card
  when selected; `decide` and `dismiss` for asks), `apps/desktop/src/lib/inboxItems.ts` (+test, if a helper moves)

**Interfaces:**

- Consumes: Task 5's `lib/asks.ts`, `api.askReply`, `api.askSkip`, `setInbox`, `MarkdownEditor`,
  `MarkdownPreview`, `Button`, `Input`, `notify`.
- Produces: `export function AskCard({ ask, who, onDone }: { ask: Ask; who: string; onDone: () => void })` for a
  questionnaire: the context (`MarkdownPreview`, clamped to two lines, "More"/"Less"); per question its header chip
  (`rounded-chip`, faint), its text, the options as buttons in a wrap (`aria-pressed`; a pressed one in accent tint;
  `CheckSquareIcon`/`SquareIcon` before the label when `multiple`; the description as a faint second line and the
  `title`; "Recommended" as a quiet tag), then an "Other…" `Input`; "Add a note" reveals a `MarkdownEditor`; footer:
  "<n> of <m> answered" (faint, `num`), **Skip**, **Send** (`variant="primary"`, `PaperPlaneTiltIcon`, disabled until
  `canSend`, ⌘↵ inside the card). Send → `setInbox(await api.askReply(ask.id, replyOf(ask, draft)))`, then
  `notify.success('Sent', deliveryNote(ask, who))`, `onDone()`; Skip the same with `askSkip(ask.id, note || null)`
  and "Skipped". Errors: `notify.error('Couldn’t send the answer', e)`, the draft kept.
  In `InboxView`: the row's Decide uses `decisionOf(item)`; for a questionnaire, Decide (button or `d`) selects the
  row and focuses its first option; the card renders under the selected ask row, inside the same `li`, on the list's
  plate (`plate-2` for the nested area, no extra border); `dismiss(item)` on an ask calls `askSkip`; the Redirect
  button stays (it re-briefs the agent's terminal as for other items). A review row's Decide is Task 7.

- [ ] **Step 1: Write the failing test** — the card's keyboard and send gating are `lib/asks.ts`'s (Task 5); this task
      adds `decisionOf`'s use in `Row` and one more pure case:

```ts
test('an ask item dismisses as a skip', () => {
  expect(dismissAction(questionnaireItem)).toBe('skip');
  expect(dismissAction(mentionItem)).toBe('dismiss');
  expect(dismissAction(chatItem)).toBe('none');
});
```

(`dismissAction(item: InboxItem): 'skip' | 'dismiss' | 'none'` in `inboxItems.ts`, replacing `InboxView`'s inline
`chat:` check.)

- [ ] **Step 2: Run it to see it fail** — `pnpm --filter @ava/desktop test -- inboxItems` — Expected: FAIL.

- [ ] **Step 3: Implement `AskCard` and the `InboxView` changes.**

- [ ] **Step 4: Verify** — tests pass; every check of "Done means"; in `pnpm dev:web`, Home › Inbox: select the refunds
      ask, answer "Store credit", "Only when every item comes back", tick two notify options, type an "Other…" on the
      first (the choice clears), add a note, ⌘↵ sends, the toast reads "Codex reads it when it asks AVA." (no
      terminal in the demo), the item leaves and the count drops; `j`/`k` still move, `d` focuses the first option.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src
git commit -m "✨ inbox: answer an agent's questions inline"
```

---

### Task 7: Review an agent's ask on the canvas

**Files:**

- Create: `apps/desktop/src/lib/design/review.ts`, `apps/desktop/src/lib/design/review.test.ts`,
  `apps/desktop/src/components/design/ReviewBar.tsx`
- Modify: `apps/desktop/src/components/design/Canvas.tsx` (consume a focus: page, selection, fit; mount the bar),
  `apps/desktop/src/components/design/DesignView.tsx` (the open review asks of this root, the "Review asked" pill),
  `apps/desktop/src/components/InboxView.tsx` (Open review)

**Interfaces:**

- Consumes: Task 5's `Ask`, `api.askReply`, `api.askSkip`, `deliveryNote`, `useInbox`; phase 1's `Canvas`,
  `Comment`, `Frame`, `Section`, `selectionBounds`, the canvas's `setPageId`, selection state and `zoom('selection')`,
  the comment thread opener (`useReview`), `AgentMark`, `MarkdownEditor`, `MarkdownPreview`, `Popover`.
- Produces:
  - `review.ts`: `type ReviewFocus = { askId: string; projectId: string; root: string; page: string; sections:
    string[] }`; `openReview(focus: ReviewFocus): void` (one focus per root, the last wins); `closeReview(askId:
    string): void`; `focusedReview(root: string): ReviewFocus | null`; `useReviewFocus(root: string): ReviewFocus |
    null` (`useSyncExternalStore`); `reviewComments(canvas: Canvas, sections: string[], since: number): Comment[]`
    (author `'you'`, `at > since`, on a frame whose `section` is one of them; oldest first);
    `reviewPicks(canvas: Canvas, sections: string[]): { section: Section; frame: Frame | null }[]` (asked order; a
    section no longer on the canvas is left out); `canSendReview(picks: { frame: Frame | null }[], note: string):
    boolean` (one pick, or a non-blank note).
  - `ReviewBar({ ask, canvas, onFitSection, onOpenComment, onClose })`: glass (`glass rounded-glass`), top centre of
    the canvas area, max 720 px wide: the asker's `AgentMark` (20 px) and "<who> asks for a review" + title; the prompt
    (`MarkdownPreview`, two lines, "More"); a chip per `reviewPicks` entry (section name, then `StarIcon` + the picked
    frame's name, or amber "Pick one"; click → `onFitSection(id)`); "<n> comments" (`reviewComments(canvas,
    sections, ask.at)`; popover list: frame name, first line of the body; click → `onOpenComment(id)`); **Note**
    (popover, `MarkdownEditor`); **Skip**; **Send review** (primary, disabled until `canSendReview`). Send →
    `api.askReply(ask.id, { kind: 'review', comments: ids, note })`, `setInbox`, `closeReview`, toast
    `deliveryNote`; a refusal (section gone, already answered) shows its message with `notify.error`.
  - `Canvas`: when `useReviewFocus(root)` names a page of this canvas: `setPageId(page)`, select the sections, then
    fit them once the viewport is known (`zoom('selection')`); the bar shows while the focus lasts and its ask is still
    open in the inbox; Escape on the canvas does not close it (its own ✕ does: `closeReview`).
  - `DesignView`: open review asks whose `folder === state.root` (from `useInbox([project])`); with none focused, a
    small pill "Review asked · <title>" at the top centre; a click calls `openReview`.
  - `InboxView`: a review ask's Decide (button or `d`): `openSession`-like: `actions.setWorkspace(project.id, folder
    === project.path ? null : folder)` (a missing session → `notify.error('The session is gone', 'Skip this review,
    or ask the agent for a new one.')` and stop), `onOpen(project.id, 'design')`, `openReview({ askId, projectId,
    root: folder, page, sections })`.

- [ ] **Step 1: Write the failing tests**

```ts
test('reviewComments keeps your comments made after the ask on frames of its sections', () => {
  // canvas: frames a (section s1), a-phone (twin, section s1), c (section s2);
  // comments: you@5 on a, you@20 on a-phone, Claude@25 on a, you@30 on c → since 10, ['s1'] → [you@20 on a-phone]
});
test('reviewPicks gives each asked section its picked frame or null, in the asked order', () => {});
test('canSendReview needs a pick or a note', () => {
  expect(canSendReview([{ frame: null }], '')).toBe(false);
  expect(canSendReview([{ frame: null }], 'None of them: see comments')).toBe(true);
});
test('openReview keeps one focus per root and closeReview lets it go', () => {
  openReview(focus('ask-1', '/r'));
  openReview(focus('ask-2', '/r'));
  expect(focusedReview('/r')?.askId).toBe('ask-2');
  closeReview('ask-1');
  expect(focusedReview('/r')?.askId).toBe('ask-2');
  closeReview('ask-2');
  expect(focusedReview('/r')).toBeNull();
});
```

- [ ] **Step 2: Run them to see them fail** — `pnpm --filter @ava/desktop test -- review` — Expected: FAIL.

- [ ] **Step 3: Implement.**

- [ ] **Step 4: Verify** — tests pass; every check of "Done means"; in `pnpm dev:web`: Inbox › "Checkout: pick a
      variant" › Open review lands on Halden Store › Design, session stripe-elements, page Checkout, the variants
      section fitted and selected; the bar shows "Checkout · 3 variants ★ B · Steps"; star C → the chip follows;
      comment A's phone pay button → "1 comment", its click opens the thread; a note; Send review → toast, the bar and
      the inbox item go; Design without a focus shows the pill while a review is open.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src
git commit -m "✨ design: review an agent's ask on the canvas"
```

---

### Task 8: `ava-design` asks for reviews, and the docs

**Files:**

- Modify: `skills/ava-design/SKILL.md` (step 5, step 6's "ask for a new pick", the rules), `AGENTS.md` ("Where things
  are": `asks/`), `docs/HANDOFF.md` ("Latest": phase 2, what to try in the real app)

**Interfaces:**

- Consumes: Task 2's tool names and arguments, Task 3's `ASK_RULE`.
- Produces: step 5 becomes **Ask for a review.** "`ask_user` with `kind: "review"`, `review.sections` = the sections
  that are ready (ids or names), `review.prompt` = what to compare and what you need from them, `task` = the board
  task. The answer gives the pick per section (`frame: null` = none), the comments made during the review with their
  element and capture, and a note. On `pending`, end your turn: the answer is typed into your terminal when it comes,
  or read it with `ask_answer`. Never pick for the user; `design_picks` still reads the stars between reviews." Step 6
  ends "…ask for a new review when the variants changed a lot." The rules section gains "Ask the user to choose with
  `ask_user`, never in chat." `AGENTS.md`: after `board.rs`'s entry, "`asks/`: the agents' typed asks to the user
  (`ask_user`, `ask_answer`, `ask_cancel` on the boards' server; questionnaires and canvas reviews answered in the
  inbox; late answers typed into the asking terminal, `AVA_TERMINAL_ID`)". HANDOFF lists to try live: a blocking
  `ask_user` in Claude Code and in Codex past 60 s and past 5 min (the timeouts AVA writes), Esc during the wait, the
  bracketed paste reaching each CLI's prompt, the `Stop` / `agent-turn-complete` timing, an agent outside AVA (50 s
  cap, `ask_answer`).

- [ ] **Step 1: Write the skill and docs.**

- [ ] **Step 2: Verify** — `rg -o 'ask_[a-z]+|design_[a-z_]+' skills/ava-design/SKILL.md | sort -u` ⊆ the tools of
      `asks::mcp::tools()` and `design::mcp::tools()`; `grep -n "review in the inbox comes later" skills/ava-design`
      finds nothing; `ava_skills.rs` still embeds the skill (`cargo test -p ava ava_skills`); `pnpm format:check`.

- [ ] **Step 3: Commit**

```bash
git add skills/ava-design AGENTS.md docs/HANDOFF.md
git commit -m "📝 asks: ava-design asks for reviews, and the docs"
```

---

### Task 9: Polish pass on the ask card and the review bar

**Files:**

- Modify: `apps/desktop/src/components/AskCard.tsx`, `apps/desktop/src/components/InboxView.tsx`,
  `apps/desktop/src/components/design/ReviewBar.tsx`, `apps/desktop/src/components/design/DesignView.tsx` (whatever
  the pass finds), `packages/theme/theme.css` only if a token is missing (per `DESIGN.md`)

**Interfaces:**

- Consumes: Tasks 6 and 7's UI.
- Produces: no new behaviour; fixes only.

- [ ] **Step 1: Screenshots before** — `pnpm dev:web`, light and dark: (1) Home › Inbox with the refunds card expanded,
      nothing chosen; (2) the same with answers, "Other…" and the note open; (3) the review ask's row; (4) the canvas
      with the review bar and a section to pick; (5) the bar's comments popover; (6) the "Review asked" pill. Saved as
      `~/ava/var/ava-agent/asks-before-<light|dark>-<n>.png`.

- [ ] **Step 2: Invoke the `impeccable` skill** on the card and the bar against `DESIGN.md`: plates in the inbox and
      glass only for the floating bar and its popovers, one accent (Send), quiet at rest, 13 px UI and the chip/control
      radii, option buttons' hit targets and pressed state readable without colour, focus rings, the "Recommended" tag
      and the coral kind icon not shouting, the bar over the canvas's Light/Dark/custom backgrounds, truncation of long
      titles and labels, the empty "0 comments" and "Pick one" states. Apply its findings.

- [ ] **Step 3: Screenshots after**, the same shots, `asks-after-…png`; compare each pair; every finding fixed or
      written down in `docs/HANDOFF.md` with why.

- [ ] **Step 4: Run every check of "Done means".**

- [ ] **Step 5: Commit**

```bash
git add apps/desktop packages/theme docs/HANDOFF.md
git commit -m "💄 asks: polish pass on the ask card and the review bar"
```
