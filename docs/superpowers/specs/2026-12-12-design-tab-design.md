# Design tab: a canvas where agents draw app screens live

Date: 2026-12-12. Status: draft, awaiting the user's approval. Ships as one whole v1 on `experimental` (the user's choice).

## Intent

A project can turn on a **Design** view to prototype an app's screens quickly, inside AVA Code. The point, in the
user's words: watch agents draw and change the design **live**, the way pencil.dev does, and still be able to change
anything by hand. The design is the starting point agents code the app from, for new apps and for existing ones.

It fits AVA's story (a Collaborative Agentic OS): the agent the user already runs gets one more surface to work on, and
the user watches and steers.

## Goals

- A **Design** view per project, off by default, turned on in the existing views layout ("Customize views",
  `tabLayout` / `set_project_tabs`, commit 29d5482 on `experimental`). No new setting.
- An infinite canvas of **screens** (top-level frames) made of real app building blocks: frames with flex layout, text,
  rectangles, ellipses, images, icons.
- **Agents draw through MCP tools**; every change shows on the canvas at once, with who made it.
- **Hand editing** of everything an agent can do (list below).
- **Existing apps:** the canvas uses the repository's theme (colours, radii, fonts as CSS variables), so a design looks
  like the real app and the code an agent writes from it plugs into the repo.
- **Design to code:** a deterministic export of a screen or a node to React + Tailwind (and HTML/CSS), for the user
  (copy) and for agents (an MCP tool).

## Non-goals (v1)

- Components with instances, overrides and sync; variants. (Phase 2, see the end.)
- Grid layout, boolean operations, pen tool / free paths, masks, interactions and click-through prototypes, comments.
- Multi-user editing across machines.
- Reading an existing app's screens automatically: an agent redraws them from the code with the tools, that's agent
  work, not engine work.
- Integrating Penpot in any way (no Docker, no embed, no dependency, no copied or translated code).

## Anti-goals

- A canvas that looks right but whose export does not match it: what you see must be what the code produces.
- Agent edits that clobber the user's hand edits, or the reverse, without a way back.
- Something that needs a server, Docker or an account to run.

## Constraints

- Tauri 2, Rust backend owns the data, the UI never writes files (AGENTS.md). React 19 + Tailwind 4, colours from
  `packages/theme/theme.css`, sober look per `DESIGN.md`.
- MVP stage: smallest thing that lets us try the idea; no migrations or prod hardening.
- Penpot (MPL-2.0) is a source of **ideas only**: we reimplement concepts in our own code, never copy or translate its
  files (doing so would put those files under MPL with its notice).
- `pnpm dev:web` must work: the browser backend gets a sample design for a Halden demo project.
- Done = `pnpm format:check`, `pnpm lint`, `pnpm check-types`, clippy, `cargo test`.

## Approaches considered

1. **Render as real HTML/CSS (picked).** Each node is a real DOM element styled with CSS (flexbox for layout) on a
   pan/zoom surface; selection handles are an overlay. The browser does layout and text; theme tokens are real CSS
   variables; export is close to a 1:1 translation. Weak at pure vector work and past a few thousand nodes, which app
   screens don't need.
2. **Our own renderer like Penpot's `render-wasm`** (Rust + Skia to WebGL, a flex/grid engine such as `taffy`).
   Figma-grade speed and vector power, but weeks of work, text layout becomes a project, and export needs translating
   back to CSS with drift. Penpot's own default is still SVG; `render-wasm` is an opt-in beta.
3. **Edit the running app visually** (Onlook / v0 style). Exact for existing apps, but it is not a design canvas, and
   the user asked for one.

The user picked 1. Penpot ideas kept: the flat node map, changes as the only way to edit with their inverse, flex on
frames with fix/hug/fill sizing, design-to-code. Dropped: its own layout engine (stored absolute geometry), its
renderer, its plugin-sandbox MCP (agents running arbitrary JS).

## The design

### Document and storage

- A design is a JSON file **in the project's repository**: `design/<name>.design.json` (default `design/app.design.json`),
  images in `design/assets/`. Versioned with git, visible in sessions (worktrees), readable by agents directly.
  A project whose folder holds several repositories (not itself a git repo): the file goes in the repository the
  project focuses on (`repo_focus`), else the first one; its CSS is read for the theme. _(Spec writer's call.)_
  A project without a folder on this Mac: the Design view says so and offers to pick one.
- **Sessions: the design follows the session**, like the Code tab (the user's choice). The view opens the copy in the
  folder picked on the left (`Project.workspace`, `files::root`); documents in `design.rs` are keyed by file path. An
  MCP call is routed to the worktree of the branch the agent sends (`X-Ava-Branch`, already sent by AVA's terminals),
  else to the project's main folder. Live presence shows when the view is on that same copy; other sessions with an
  agent drawing get a dot in the sidebar. Designs on two branches can conflict at merge, like code.
- Several design files per project are allowed; the view lists them (a small picker), one open at a time.
- Shape of the file (our own format, inspired by Penpot's):

```jsonc
{
  "version": 1,
  "pages": [{ "id": "p1", "name": "App", "children": ["s1", "s2"] }],
  "nodes": {
    "s1": {
      "id": "s1",
      "type": "frame",
      "name": "Login",
      "parent": null,
      "x": 0,
      "y": 0,
      "width": 390,
      "height": 844, // top-level frames: position on the canvas
      "layout": {
        "mode": "flex",
        "direction": "column",
        "gap": 16,
        "padding": [24, 24, 24, 24],
        "align": "stretch",
        "justify": "start",
        "wrap": false,
      },
      "fills": [{ "color": "var(--background)" }],
      "radius": [0, 0, 0, 0],
      "children": ["t1"],
    },
    "t1": {
      "id": "t1",
      "type": "text",
      "parent": "s1",
      "text": "Welcome back",
      "font": { "family": "var(--font-sans)", "size": 24, "weight": 600, "lineHeight": 1.2 },
      "fills": [{ "color": "var(--foreground)" }],
      "sizing": { "h": "fill", "v": "hug" },
    },
  },
}
```

- Node types (closed set): `frame`, `text`, `rect`, `ellipse`, `image` (file in `design/assets/`), `icon` (a Lucide
  icon by name, the set AVA already uses; stroke colour and size).
- Common attributes: `name`, `parent`, ordered `children` (frames only; order = z-order and flex order), `visible`,
  `locked`, `opacity`, `fills[]` (colour or linear gradient; a colour may be a token `var(--x)` or a literal),
  `strokes[]` (colour, width, inside/center/outside), `radius` (4 corners), `shadows[]`, `sizing` `{h, v}` each
  `fixed | hug | fill`, `width`/`height` when fixed, `min`/`max`.
- Position: a child of a flex frame has **no x/y**, the layout places it; a child with `"absolute": true` or of a
  frame with `layout.mode: "none"` has `x`/`y` relative to its parent. Only layout settings are stored; the browser
  computes the rest (the difference from Penpot, which stores computed absolute geometry).
- Text: one style per text node in v1 (no mixed runs); `align`, `font` (family, size, weight, italic, line height,
  letter spacing), `fills`.

### Changes: one pipeline for agents and hand edits

- Every edit is a **change**: `add` (node, parent, index), `set` (node, attr, value), `remove` (node), `move` (node,
  new parent, index). A **batch** is a list of changes with an author (`you`, or the agent's name) and a label.
- The Rust backend (`design.rs`) owns the open documents: it applies a batch, builds its inverse at the same time,
  writes the file (debounced), and emits `ava://design` to the UI with the batch. The UI applies the same batch to its
  copy; it never writes the file.
- Hand edits call a Tauri command with a batch; MCP tools produce batches the same way. No conflict logic is needed:
  there is one writer, the backend, and batches apply in order.
- **Undo/redo:** one linear history per document, shared by everyone; ⌘Z undoes the last batch whoever made it, and
  the history panel shows each batch with its author so the user can see what an agent did. (Builder's call to refine,
  e.g. a "revert this agent's last run" action.)
- **Edits from outside** (an agent writing the JSON directly, `git checkout`): the existing watcher (`watch.rs`) sees
  the file change. The backend first flushes any pending write of its own, then diffs the old and new node maps per
  node id (added, removed, changed node → `add` / `remove` / whole-node `set`) and applies that as one batch authored
  "on disk", so it shows live and stays undoable; nothing the user did is lost. The flat node map makes this diff
  cheap. _(Spec writer's call.)_ The skill still tells agents to use the tools, not write the JSON.

### Agents: MCP tools

- Added to AVA's existing MCP server (`127.0.0.1:9130/mcp`, `board.rs`), so agents already set up get them without
  reinstalling. The project comes from the bearer token, as for boards. Tools are prefixed `design_`.
- Typed, semantic tools rather than "run this JavaScript":
  - read: `design_list_files`, `design_get` (tree of a page or a node, compact), `design_tokens` (the theme's
    variables), `design_screenshot` (PNG of a screen or node, so the agent sees what it drew), `design_code` (React +
    Tailwind for a node).
  - write: `design_create_file`, `design_add` (a node or a whole subtree in one call, so a screen arrives in one
    batch), `design_update` (attributes of one or several nodes), `design_move`, `design_remove`,
    `design_add_image` (from a path or URL into `design/assets/`).
- Each write call is one batch, labelled with the agent's name.
- **Live presence:** while an agent's batch lands, the nodes it touched flash with its colour and a small label
  ("Claude"), and the screens list marks the screen being edited.
- `design_screenshot` is taken by the UI (it has the DOM): the backend asks the page, the page renders the node
  off-screen if the Design view is not open, captures it, returns the PNG. (Library choice left to the builder.)
- A new AVA skill in `skills/` (installed for Claude Code and Codex by `ava_skills.rs`) teaches agents the tools, the
  node model, and good habits: use the project's tokens, flex over absolute, screen sizes (390×844 mobile, 1440×900
  desktop), take a screenshot after drawing.

### Existing apps: the theme

- **Tokens live in the design file** (`"tokens": { "light": {...}, "dark": {...} }`, names without `--`), so a new app
  has a theme too. A new file starts with a small default set (background, foreground, primary, muted, border,
  radius, font-sans…, shadcn-style names, since that's what most React + Tailwind apps use). Tokens are edited in a
  Tokens panel in v1. _(Spec writer's call.)_
- For an existing app, the backend also reads the repository's CSS variables (`:root` / `.dark` / Tailwind 4 `@theme` in the project's CSS
  files; detection of which files is the builder's call, with a way for the user to pick them) and offers them as
  **tokens**: colours, radii, font families, spacing. Repo tokens are read-only in the canvas and take precedence over
  the file's tokens of the same name; AVA never writes the repo's CSS in v1.
- The canvas injects those variables, so `var(--primary)` renders as in the app; a light/dark toggle on the canvas
  switches the set. Fonts: the Mac's installed fonts (`user_settings.rs` already lists them) plus Google Fonts named
  in the theme if reachable.
- The properties panel shows token names first, literals second.

### Design to code

- A deterministic generator turns a node into React + Tailwind (and plain HTML/CSS): flex → `flex flex-col gap-4
  p-6`, fill/hug/fixed → `w-full` / `w-fit` / `w-[390px]`, token colours → the project's Tailwind classes
  (`bg-primary`) when the token maps to one, else `bg-[var(--x)]`.
- Shown in an **Inspect / Code** panel (copy button) and returned by `design_code`. Agents then adapt it to the repo's
  own components; the export is a starting point, not the final code.

### Hand editing (v1)

- Canvas: pan (space-drag, trackpad), zoom (pinch, ⌘+/⌘−, ⌘0 fit, ⌘1 100%), screens laid out freely on the canvas.
- Select: click, shift-click, marquee, ⌘-click to reach a deep child, Esc to parent; layers panel tree with drag to
  reorder/reparent, rename, hide, lock.
- Insert: frame (F), rectangle (R), ellipse (O), text (T), image (drop a file), icon (picker); new screen from presets
  (iPhone, Android, desktop, tablet).
- Move/resize with handles; inside a flex frame dragging reorders; Shift keeps ratio; smart guides for absolute
  children and screens (alignment lines, distances).
- Double-click a text to edit in place.
- Properties panel: position/size and sizing (fixed/hug/fill), layout (flex on/off, direction, gap, padding, align,
  justify, wrap), fills, strokes, radius, shadows, opacity, text style.
- ⌘C/⌘V/⌘D/⌫, ⌘G to wrap in a flex frame, ⌘Z/⇧⌘Z. Shortcuts go through `lib/commands.ts`.

### Look

Follows `DESIGN.md`: sober, Linear-like. Layout: screens and layers on the left, canvas in the middle, properties /
code on the right, a small toolbar at the top. The canvas background uses the theme's muted surface; the design
itself renders in the project's own theme, not AVA's.

```
┌ Screens / Layers ┐┌──────────────── canvas ─────────────────┐┌ Design · Code ┐
│ ▾ Login          ││   ┌─────────┐    ┌─────────┐             ││ Layout  flex ↓ │
│   ▸ Header       ││   │ Login   │    │ Home    │ ◀ Claude    ││ Gap 16  Pad 24 │
│ ▾ Home  ●        ││   │         │    │         │             ││ Fill  primary  │
└──────────────────┘└─────────────────────────────────────────┘└────────────────┘
```

## Phase 2 (after v1 is tried)

Components (a main and its instances, overriding text and fills only), grid layout, multi-style text, free paths, a
"design → code" agent action that opens a session and implements a screen, comments on nodes.

## Left to the builder

- The pan/zoom implementation and the screenshot library.
- How CSS variables are detected in a repo, and the exact token-to-Tailwind-class mapping.
- File-write debounce, ids format, the compact tree format `design_get` returns.
- Exact MCP tool argument schemas (keep them small and typed).
- The demo design for the Halden sample project in `pnpm dev:web`.
