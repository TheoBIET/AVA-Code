# Design v2: the code canvas

Status: written 2026-12-13 in autonomy (the user said "continue en full autonomie"). The calls marked **(my call)** are
the spec writer's; the rest comes from the user.

## Why

Design v1 (0.7.0-exp.6) draws screens in its own node model (`design/*.design.json`). The live test on Matepedia's home
page showed what that gives: a copy of the app, not the app (wrong font, noisy tokens, images and backgrounds lost).
Matepedia had learned the same thing: a canvas mockup was rejected as "ai slop"; the same mockup built as real pages
with the real components was "incroyable". But real pages cost the app's build loop: `next dev`, stale Turbopack CSS,
Tailwind classes not generated, reloads.

The user wants a Figma-like canvas whose frames ARE the app: an existing app's real code, rendered live, at several
sizes, where agents propose variants and the user reviews, picks and comments, fast, for any existing app (not tied to
one design system).

## The work it serves (from Matepedia, to bring into AVA)

1. For any design question (a new component, a page change, a layout), an agent proposes **3 variants per surface**,
   named (A "Vitrine", B "Grille", C …). The home page: 3 layouts, 3 "next match", 3 "past matches".
2. The user looks at them side by side, at desktop and phone sizes, comments, **picks** one per surface or mixes
   ("card = D with A's header").
3. The agent iterates (v2 of the variants), then builds the chosen one into the real pages.
4. **No UI work is done without proof**: a screenshot before and after, of the same element or page.

## Goals

- A canvas of **frames**. A frame shows a URL of the project's own app (a route, or a variant page an agent wrote) at a
  viewport size, live: HMR re-renders it as the code changes.
- Frame presets: Desktop 1440×900, Laptop 1280×800, Tablet 834×1194, Phone 390×844 (viewport sizes; the frame's chrome
  is outside). Free resize.
- **Responsive twins.** A desktop frame shows its phone twin beside it by default: the same URL at 390 wide, so the
  app's own media queries and breakpoints decide the layout. A twin can be removed, or switched to tablet. Mobile-first
  works the same way: a phone frame gets its desktop twin.
- **Sections and variants.** Frames sit in sections (a surface: "Next match"); a frame carries a variant label (A, B,
  C) and a name. The user **picks** a frame per section (a star); the pick is stored and told to the agent.
- **Comments anchored to elements.** Click an element in a frame (hover outline, then select): AVA knows its frame, its
  CSS path, its React component name when the page runs React in dev, its text, its size, and takes a **cropped
  screenshot** of it. A comment carries all of that. Comments show as pins; agents read them through MCP.
- **Before and after.** A comment, a task or an agent can ask for "after" of a "before" capture: the same element (same
  frame, same path) captured again; the pair is shown side by side and can be attached to a task as its proof.
- **The same feedback on live pages**: a frame on a real route (not a variant) takes the same comments. So reviewing a
  page in development and reviewing a mockup are one tool.
- **Agents work the canvas** through MCP tools on AVA's server (`127.0.0.1:9130/mcp`): add, move, resize and remove
  frames and sections; label variants; read comments and picks; capture a frame or an element (PNG back to the agent);
  answer a comment. The `ava-design` skill rewritten for v2.
- **Any existing app.** Nothing assumes Next, Tailwind or a design system. The app runs with its own dev server; AVA
  only needs its URL. Variants are files the agent writes in the app (where is the agent's call per stack; the skill
  gives the recipe for Next app router, Next pages, Vite React, and "any other: a route your router serves").
- **Fast**: no full rebuild per change. The dev server's HMR is the loop; AVA keeps the server running per session.

## Non-goals (v2 phase 1)

- Visual editing written back to code (size, flex/grid, spacing → Tailwind classes, breakpoint-aware). Wanted by the
  user (right panel: layer size, auto layout flex/grid), planned as **phase 3** below, after the canvas and the feedback
  loop work. Phase 1's right panel shows the selected element's facts (component, size, classes, computed layout) read
  only, and the comment box.
- Rendering components in isolation without the app (Storybook-like). Research showed it needs per-project config
  (Vite aliases, CSS entry, `next/*` shims) that breaks on server components and fonts; running the real dev server
  avoids all of it **(my call)**.
- Remote access (tunnel). Later.

## Anti-goals

- A drawing that only looks like the app. If it is not the app's code, it is not a variant.
- Writing to the user's main checkout behind their back: variants live in the session's worktree, on its branch.
- Shipping variants: they never reach main (Matepedia rule). The skill says so; the canvas marks variant files.

## Approaches considered

1. **Our node model (v1), improved** – rejected by the user: a copy, not the app.
2. **Isolated renderer (Vite, Storybook-like)** – fast, but per-project setup and framework shims; fails on Next server
   components, `next/font`, routing, env.
3. **The app's own dev server in frames** (chosen, Onlook's local approach) – 1:1 by construction, any stack, HMR speed;
   costs a running dev server per session and a proxy so frames can be embedded and instrumented.

## How it works

### The dev server

- Per project, a **design server** setting: the command and the folder (picked from the Run view's scripts, `scripts.rs`
  already lists them), and the port or URL; AVA guesses from `package.json` (`dev` script) and the port it prints.
  Stored in `ava.json` with the project (`#[serde(default)]`) **(my call)**.
- AVA starts it in the selected session's folder (the design follows the session, as in v1), in a terminal tab of that
  session so the user sees its logs, and watches the port (`status.rs` already lists listening ports). An agent can
  start it too (MCP `design_server_start`), and gets its status and last log lines (`design_server_status`).
- One server per session folder; stopped with the session or by the user.

### The proxy and the in-page script

- Frames are **iframes** in AVA's UI pointing at AVA's local proxy, `http://127.0.0.1:<proxy port>/…`, which forwards to
  the dev server (HTTP and WebSocket, so HMR works) **(my call; Tauri has no embeddable `<webview>` tag)**.
- The proxy strips `X-Frame-Options` and `frame-ancestors`, and injects one script tag into HTML responses: AVA's
  **frame agent** (a small bundled JS file served by the proxy). AVA's CSP gains `frame-src` for the proxy origin.
- The frame agent talks to the canvas by `postMessage` with a typed protocol and a frame id: hover and select by
  coordinates the canvas relays (the canvas owns pan and zoom: a transparent shield over frames during pan, pointer
  events relayed when the select tool is active), element facts (rect, CSS path, text, computed size and layout,
  classes, React component name and owner chain from the dev-mode fiber when present), scroll position, page errors.
- The overlay (hover box, selection box, spacing bands) is drawn **inside** the page by the frame agent, in a fixed
  layer with `pointer-events: none`, scaled to stay 1px at any canvas zoom; the page's own DOM is never changed.

### Screenshots

- An element or a whole frame is captured inside the page by the frame agent (html-to-image on the element, fonts and
  images awaited) and returned as PNG; a failure says why (hidden, zero size, cross-origin images missing). **(my call:
  native webview capture would be exact but Tauri has no cross-platform API for an iframe region; revisit if
  html-to-image proves unfaithful on real apps.)**
- Captures are files under `.ava/design/captures/` in the session folder (git-ignored through `.git/info/exclude`),
  referenced by comments and proofs.

### The canvas file

- `.ava/design/canvas.json` in the session folder **(my call: not under the app's source, so Tailwind/Next never scan
  it, and per branch like the variants)**: pages, sections (name, position), frames (id, name, url path, viewport
  size, position, variant label, twin of, section), picks, comments (id, frame, element anchor {path, component, text,
  rect}, capture file, author, body, replies, resolved), proofs (before capture, after capture, task id).
- The Rust backend owns it (read, validate, apply, write atomically, emit), with an undo history like v1's for canvas
  changes (moving frames, labels), and watches it for outside writes. v1's batch/inverse machinery is reused where it
  fits.

### UI

- The Design view keeps its place (a project tab, follows the session). Toolbar: select, hand, add frame (presets
  menu), add section, comment. Left: pages, sections and their frames. Centre: the canvas (pan, zoom, ⇧1 fit). Right:
  the selection (frame: URL, size, twins, variant label, pick; element: facts, its comments, capture, "ask an agent").
- A frame far off screen or idle shows its last capture instead of the live page **(my call: performance; many live
  iframes of a heavy app are expensive)**.
- Empty state: "Start the dev server" (command guessed, editable) and "Ask an agent for 3 variants of…" (a prompt box
  that starts an agent in the session with the skill).

### Agents (MCP)

Tools on the existing server, same access rules as the board's: `design_server_start`, `design_server_status`,
`design_frames` (list), `design_frame_add` (url, preset, section, variant, twin by default), `design_frame_update`,
`design_frame_remove`, `design_section_add`, `design_capture` (frame or element by CSS path → PNG, the same way the user
captures), `design_comments` (open ones, with captures), `design_comment_reply`, `design_comment_resolve`,
`design_picks`, `design_proof` (before/after pair for an element, attached to a task). Live presence as in v1 (outline
and name on frames an agent touches).

### The skill

`skills/ava-design` rewritten: when a design question comes, write **3 variants** per surface as real pages in the app
with its real components and fake data, on the session's branch, never merged; place them on the canvas with labels and
sections; capture each and check it; ask the user to pick (through the inbox review, phase 2); iterate; build the pick
into the real page; prove it with before/after captures. Stack recipes for where variant pages go.

## Phases

1. **Phase 1, the code canvas** (this spec's goals above, release as an experimental version): dev server, proxy and
   frame agent, frames with presets and twins, sections, variants, picks, element selection with facts, comments with
   captures, before/after proofs, MCP tools, skill. **v1's node engine is removed** (its files, tools, panels and the
   sample design), keeping only what phase 1 reuses (history, file watching, presence, MCP plumbing).
2. **Phase 2, the inbox asks.** A typed ask from an agent (`ask_user` MCP tool): **questionnaire** (questions, each
   with 2–4 options and an "other" free text; the user answers in the inbox in a few clicks) and **review** (a canvas
   section to review: open it, pick per surface, comment). The answer goes back to the agent (typed into its terminal
   when it waits in one, else as a message), and grilling/brainstorming skills are told to use it.
3. **Phase 3, visual editing.** The right panel edits the selected element's size (fixed/hug/fill), auto layout (flex,
   grid: direction, gap, align, columns) and spacing; AVA maps the element to its JSX (React dev metadata + source
   maps, else asks the agent), rewrites its `className` with tailwind-merge (or its style for non-Tailwind apps), with
   the breakpoint prefix chosen by the frame's width (`max-md:` on a phone frame, base classes on desktop, inverted for
   mobile-first projects), preview first then write, undo.

## Left to the builder

The proxy's implementation (Rust, hyper or axum, already in the dependency tree?), the frame agent's bundling, the
postMessage protocol's exact shape, capture caching, how a variant's route is opened in a frame (URL path field).
