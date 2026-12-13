# Design v2, phase 2: the inbox asks

Status: written 2026-12-13 from the user's decisions on phase 2 (the "Phases" section of
`2026-12-13-design-v2-code-canvas-design.md`, and the brief that followed it). The calls marked **(my call)** are the
spec writer's, made after reading the code; the rest is the user's.

## Intent

An agent that needs the user to choose stops asking in chat. It calls one MCP tool, `ask_user`, and the question lands
in AVA's inbox as a typed card the user answers in a few clicks, from wherever they are: a **questionnaire** (questions
with 2–4 options and an "other" answer) or a **review** (canvas sections to look at, star a frame per section, comment).
The answer goes back to the agent that asked, while it waits or later. The grilling and brainstorming habits ("ask one
multiple-choice question at a time") and `ava-design`'s "ask the user to pick" all go through it.

## Goals

- `ask_user`, `ask_answer` and `ask_cancel` on AVA's MCP server (`127.0.0.1:9130/mcp`), with the boards' access rules.
  Not design-only: a questionnaire works in any project, from any session.
- Asks are stored and survive a restart, questions and answers both.
- The inbox shows each open ask as a new kind, `ask`, counted in the badge like the others, answered inline:
  option buttons, an "other" field, multi-select when asked, Send, Skip.
- A review opens the Design view on the asking session's canvas, on its page, fitted to its sections, with a review bar:
  what was asked, the pick each section still needs, the comments made during the review, a note, Send review.
- The answer reaches the agent: in the call when it still waits; typed into its AVA terminal when the call has returned
  and the agent is idle; read with `ask_answer` otherwise.
- AVA's agents are told to use it (a standing rule next to the placement rule, and the MCP server's instructions);
  `skills/ava-design` uses the review ask.
- `pnpm dev:web` has one questionnaire and one review on Halden Store, so the UI is built and screenshotted without Rust.

## Non-goals

- Phase 3 (visual edits written back to code).
- Asks from a person, or asks to another agent: an ask is always agent → user.
- Answering from the phone or Telegram (later, through the sync server).
- Editing third-party skills (grilling, brainstorming): the instruction lives in AVA's own context.
- Typing late answers into chats (Home's chat, a session's chat): they have no PTY; their agents read the answer with
  `ask_answer` **(my call; a chat can register for it later)**.
- A free-text-only ask ("tell me about…"): a question without options is chat. Every question has 2–4 options.

## Approaches weighed

1. **The call blocks, then hands over** (chosen). `ask_user` holds the HTTP request until the user answers or the wait
   runs out, then answers `pending` with the ask's id. A late answer is typed into the asking terminal when the agent is
   idle, or read with `ask_answer`. The agent's turn reads naturally (ask, get the answer, go on) in the common case
   where the user is at the Mac, and nothing is lost when they are not.
2. **Fire and poll.** `ask_user` returns the id at once; the agent polls `ask_answer`. Simple, but agents poll badly
   (busy loops or forgetting), and every poll is a turn the user pays for. Kept only as the fallback.
3. **MCP elicitation** (`elicitation/create`). The client draws the form in its own terminal: not AVA's inbox, not
   reachable away from the terminal, no review of a canvas, and Codex support is uncertain. Rejected.
4. **Late answers as team messages** (`send_message`, `get_messages`), as the phase 1 spec hinted. Only team members
   read messages; a plain Claude Code session does not. Replaced by `ask_answer` **(my call)**.

## Timeouts (checked 2026-12-13)

- **Claude Code**, HTTP servers: a request that has not started answering fails after 60 s (`MCP_TIMEOUT`), and a call
  with no response or progress after 5 min (`CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT`); a per-server `timeout` (ms) in the
  server's entry lifts both ("if you set a longer timeout on a server, its calls can stay idle that long"). The total
  cap without it is about 28 h (`MCP_TOOL_TIMEOUT`).
- **Codex**: `tool_timeout_sec`, per server, default 60.

So AVA writes the timeout where it writes the boards' config, and says so to the server **(my call)**:

- Claude Code's `ava-boards` entry (every account's `.claude.json`) gets `"timeout": 3660000` and two headers:
  `X-Ava-Ask-Wait: 3600` and `X-Ava-Terminal: ${AVA_TERMINAL_ID:-}`. `migrate` rewrites an entry that lacks them.
- Codex's `[mcp_servers.ava-boards]` gets `tool_timeout_sec = 3660` and `"X-Ava-Ask-Wait" = "3600"` in its
  `http_headers`; AVA's launches add `-c mcp_servers.ava-boards.tool_timeout_sec=3660` and the terminal header through
  `env_http_headers` (`"X-Ava-Terminal" = "AVA_TERMINAL_ID"`).
- The server waits `min(wait_seconds, X-Ava-Ask-Wait)`, and **50 s** when the header is missing: a client AVA did not
  configure answers before its own 60 s limit. `wait_seconds` defaults to 600, 0..=3600.

## Data model

Asks live in `ava.json`, `Data::asks: Vec<Ask>` (`#[serde(default)]`), top level, not in a project **(my call)**:

- they must survive a restart, and the inbox derives its items from `Data` already (one read, no folder scan);
- a questionnaire has no canvas and may come from the main checkout; a session's `.ava/` would need every worktree
  scanned and would vanish with the worktree;
- top level keeps them out of the sync server's shared projects: an ask is personal.

A review's answer is a **snapshot** (frame names, anchors, absolute capture paths at Send time), so it reads the same
after the canvas changes.

```text
Ask {
  id: "ask-<8 hex>", projectId, folder (the asker's copy: session worktree or main root), branch?, memberId?,
  agent? (claude | codex, from X-Ava-Agent), terminal? ("<run nonce>-<pty id>", from X-Ava-Terminal), taskId?,
  at, title (≤ 120), context? (Markdown ≤ 4000),
  body: { kind: "questionnaire", questions: Question[1..=6] }
      | { kind: "review", page: <page id>, sections: <section ids>[1..=6], prompt? (Markdown ≤ 2000) },
  status: open | answered | skipped | cancelled,
  settledAt?, answer?: Answer,
  returnedAt?   (the blocking call gave up or the client left; absent = a call still holds it),
  delivered?: { by: call | tool | terminal, at }
}
Question { id ("q1"… when not given), header? (≤ 24), text (≤ 500), options: Choice[2..=4], multiple (false) }
Choice { label (1..=80, unique in its question), description? (≤ 200), recommended (false) }
Answer = { kind: "questionnaire", answers: [{ question, choices: [labels], other? (≤ 2000) }], note? (≤ 10000) }
       | { kind: "review", picks: [{ section: {id, name}, frame: {id, name, url, variant?} | null }],
           comments: [{ id, frame: {id, name}, anchor?, body, capture? (absolute) }], note? }
       | { kind: "skipped", note? }
```

Rules: at most 20 open asks per project ("You have 20 open asks…: wait, or ask_cancel some"); a reply may leave
questions unanswered (they come back as "no preference: your call") but needs one answer or a note; a single-choice
question takes one option _or_ "other", a multiple one any options and "other"; settled asks are pruned 7 days after
they settle, and beyond 200 **(all my calls)**. At start, open asks without `returnedAt` get it: no call survives a
restart.

## The tools

Each takes `project` (id or name; the caller's by default) like the design tools. `ask_user` is a write (the boards'
`check_member` and `may_write`); `ask_answer` and `ask_cancel` serve the ask's own project only.

**`ask_user`** — "Ask the user and wait for the answer in AVA's inbox. kind `questionnaire`: 1–6 questions, each with
2–4 options (label, optional description, `recommended`); the user can always write their own answer instead, and
pick several options where `multiple` is true. kind `review`: sections of the Design view's canvas for the user to
review: they star one frame per section, comment on elements and add a note. Waits until the user answers or
`wait_seconds` pass (600 by default, 3600 at most), then answers `status: pending` with the ask's `id`: end your turn,
AVA types the answer into your terminal when it comes; without an AVA terminal, call `ask_answer`. Use it whenever you
would ask the user to choose: brainstorming, grilling, a plan's open questions, which variant to build."
Arguments: `kind` (required, `questionnaire | review`), `title` (one line the inbox shows; default the first
question, or "Review <sections>"), `context` (Markdown: why you ask), `questions` (questionnaire: `[{ id?, header?,
question, options: [{ label, description?, recommended? }], multiple? }]`), `review` (`{ page?, sections: [id or
name], prompt? }`), `task` (a board task: id, key or number), `wait_seconds`.

**`ask_answer`** — "The answer to one of your asks: `answered` with the answers (a review's picks, comments with
their anchors and captures, and note; the captures also as images), `skipped` (decide yourself and say what you
chose), `cancelled`, or `pending`. `wait_seconds` (0 by default) waits for it like ask_user." Arguments: `id`
(required), `wait_seconds`.

**`ask_cancel`** — "Withdraws an open ask you no longer need (you decided, or the question changed); it leaves the
user's inbox." Arguments: `id` (required), `reason`.

Answers are one text block of JSON, `{ status, id, … }` as in the model above; `pending` adds `delivery: "terminal" |
"ask_answer"` and `next`, a sentence saying what to do. A review's answer adds up to 6 image blocks of its comments'
captures, as `design_comments` does.

## Delivering a late answer

- **Which terminal.** Every agent terminal AVA opens gets `AVA_TERMINAL_ID=<run nonce>-<pty id>` (the nonce is random
  per AVA run, so an id from before a restart never names a new terminal) and the configs above send it as
  `X-Ava-Terminal`. The ask keeps it. An ask without it (an agent started outside AVA, a chat, a headless run) is
  never typed anywhere: typing into "some agent in that folder" could answer the wrong one **(my call)**.
- **When.** Only when the agent is idle: the newest agent event in the ask's folder is `idle` (Claude Code's `Stop`
  hook, Codex's `agent-turn-complete`) **and** came after `returnedAt`. Codex posts nothing when a turn starts, so an
  `idle` from before the call does not count. Never while it works or shows a permission prompt: the paste would
  answer the prompt. Checked when the user answers, and on each `idle` event (`events::posted`, where goals take their
  step).
- **How.** The backend writes into that PTY itself **(my call: it works whatever the UI has mounted, popped-out
  windows included)**: a bracketed paste (`ESC[200~ … ESC[201~`, newlines as `\r`, as xterm's `paste` sends) of a
  short text, then `\r` 150 ms later; it marks the ask delivered (`by: terminal`) and emits `inbox-changed`.
  The text, at most 1500 characters: `[AVA] The user answered your ask "<title>" (<id>):` then one line per question
  (`<header or question>: <choices>; other: "<text>"`, or "no preference: your call"), the note; for a review, the
  picks, the count of comments and "Call ask_answer with id <id> for the comments and their captures."
- **Otherwise** it waits for `ask_answer`. Reading it there, or typing it, marks it delivered; nothing is typed twice.
- When the client leaves while the call waits (Esc in Claude Code), the server notices within a second (the socket
  reads as closed), stops waiting and sets `returnedAt`: the ask stays in the inbox and the late path takes over.

## Telling the agents

- `ASK_RULE`, appended where `sessions::placement_rule` goes (Claude Code's `--append-system-prompt`, Codex's developer
  instructions), for every agent AVA launches in a project: "When you would ask the user to choose (brainstorming,
  grilling, a plan's open questions, which variant to build), call ask_user on the ava-boards MCP server instead of
  asking in chat or with your own question tool: the user answers from AVA's inbox, wherever they are. Give 2–4
  options per question; they can always write their own. If it answers status pending, end your turn: AVA types the
  answer into this terminal when it comes."
- The MCP server's `instructions` (sent at `initialize`, shown to Claude Code) gain one sentence saying the same, so an
  agent started outside AVA learns it too.
- No `skills/ava-ask` **(my call)**: a skill loads only when its description matches, and the moment that matters is
  inside another skill (brainstorming's "one question at a time"). The rule and the tool's own description are always
  there.
- `skills/ava-design` step 5 asks for a review with `ask_user` (`kind: review`, the ready sections, what to look at),
  reads the picks and comments from the answer, and never picks for the user.

## UI

- **Inbox.** Kind `ask` (label "Asks", `ListChecksIcon`, coral like a question: an agent waits; the mark `waiting`).
  The row says who asks, the title, and "3 questions" or "Review · Checkout · 3 variants"; its Decide is **Answer**
  (questionnaire) or **Open review**. Selecting a questionnaire's row expands its card under it, on the row's plate:
  the context (Markdown, two lines, "More"), then each question: its header as a chip, the text, the options as
  buttons in a wrap (a description in the tooltip and a faint second line, a quiet "Recommended" tag), `CheckSquare`
  and `Square` icons when `multiple`, then an "Other…" single-line `Input` (a short answer, not a multi-line field
  **(my call)**). Below: "Add a note" opens a `MarkdownEditor`; **Skip** (asks for nothing, sends `skipped`) and
  **Send** (primary, ⌘↵, enabled per the rules above). Defer snoozes as for any item; Dismiss is Skip for an ask (an
  agent waits on it: it is never dropped silently).
  After Send or Skip, a toast says where the answer goes: "Claude Code has it" (a call held it), "AVA types it into
  Claude Code's terminal when its turn ends" (a terminal), or "Claude Code reads it when it asks AVA" (neither).
- **Review.** "Open review" switches the project to the asking folder (`setWorkspace`), opens Design, and focuses the
  ask (`lib/design/review.ts`): the canvas shows its page, selects its sections and fits them. A glass **review bar**
  floats at the top centre (the toolbar owns the bottom): the asker's mark and title, the prompt (two lines, expandable),
  one chip per section (its name and the picked frame's "B · Steps", or amber "Pick one"; a click fits that section),
  "N comments" (a popover listing the comments made for this review: by you, after the ask, on frames of its sections;
  a click opens the thread), **Note** (a popover with a `MarkdownEditor`), **Skip**, **Send review** (primary; enabled
  with one pick or a note). Picks and comments are phase 1's own (the star, the comment tool), nothing new to learn.
  The Design view also shows a small "Review asked" pill when an open review targets the canvas on screen and none is
  focused.
- `lib/design/asks.ts` stays as it is: it is the user → agent queue ("Ask an agent", "3 variants of…"), not an inbox
  seam. Phase 2 adds `lib/design/review.ts` beside it.

## Left to the builder

The exact layout of the card and the bar inside DESIGN.md's rules (the polish pass settles it); the wording of
refusals beyond the ones the plan pins; whether the review bar collapses at narrow canvas widths; how the toast reads
the agent's display name; the comment list's popover styling.
