# Design tab Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A per-project Design view: a canvas of app screens rendered as real HTML/CSS, which agents draw live through
MCP tools and the user edits by hand, exported to React + Tailwind.

**Architecture:** The Rust backend (`src-tauri/src/design/`) owns each open design file (`design/*.design.json` in the
repository, keyed by absolute path): it validates and applies batches of changes, keeps one shared undo history, writes
the file after every batch, diffs outside edits into undoable batches, and emits the **whole document** to the UI after
each batch (`ava://design`), so there is one apply implementation. The UI renders nodes as DOM elements with inline
CSS (flexbox does the layout), draws selection and guides in an overlay, and sends hand edits as batches. Agents reach
the same pipeline through `design_*` tools on AVA's existing MCP server (`board.rs`, `127.0.0.1:9130/mcp`).

**Tech Stack:** Rust (serde, serde_json, notify already present), React 19 + TypeScript + Tailwind 4, lucide-react
(icons), new deps: `html-to-image` (UI, screenshots), `vitest` (dev, pure TS modules).

**Spec:** `docs/superpowers/specs/2026-12-12-design-tab-design.md`. Read it first; this plan argues from it.

## Global Constraints

- Work on branch `task/design-tab` cut from `origin/experimental` (it has the views layout, commit 29d5482), in a
  worktree at `~/ava/sessions/ava-agent/design-tab` (nothing new in `~/Development`).
- The backend owns the data; the UI never writes files. New `ava.json` fields get `#[serde(default)]` (none planned).
- Colours of AVA's own chrome come from `packages/theme/theme.css`; look per `DESIGN.md` (sober, Linear-like). The
  design itself renders in its own tokens, never AVA's.
- No Penpot code copied or translated; no Penpot dependency, embed or Docker.
- English for code, comments, docs, commits; commits follow the `gitmoji` skill, no Co-Authored-By trailer.
- Done = `pnpm format:check`, `pnpm lint`, `pnpm check-types`, `cargo clippy --workspace -- -D warnings`,
  `cargo test --workspace`, plus `pnpm --filter @ava/desktop test` (vitest, added in Task 1). Rust checks with
  `CARGO_TARGET_DIR=target/check` so a running `tauri dev` is not disturbed.
- `pnpm dev:web` keeps working: the browser backend serves a Halden sample design.
- Ships as one whole v1 on `experimental` (the user's choice); intermediate commits are fine, the release is at the end.

Deviations from the spec, decided here: fit/100% zoom are ⇧1/⇧0 (Figma's keys) because ⌘1…⌘9 are project slots and
⌘0/⌘± are AVA's zoom; the file is written after every batch instead of debounced (simpler, nothing to flush); the
backend sends the whole document instead of the batch (one apply implementation).

## Review Focus

1. **An invalid tree edit** (parent is a text node, moving a frame into its own descendant, duplicate id, unknown
   attribute): refused with a message naming the problem, the document and the file untouched, the whole batch
   rejected (no half-applied batch). Tests in Task 3.
2. **The file is broken on disk** (an agent writing half a JSON, a merge conflict marker): the last good document stays
   on screen, the view shows "design/app.design.json can't be read: <error>" and becomes read-only, and no write
   overwrites the broken file until it parses again. Tests in Task 5.
3. **An agent's batch removes the node the user is dragging or editing**: the hand edit's batch is refused by the
   backend ("Node x no longer exists"), the UI drops the drag quietly with a toast, nothing crashes. Test in Task 5
   (backend), behaviour in Task 12.
4. **Tokens that are missing or loop** (`var(--brand)` with no `brand`, `--a: var(--b)` and `--b: var(--a)`): rendering
   and code export terminate; a missing colour renders transparent and the properties panel marks it "missing token".
   Tests in Task 6 (Rust) and Task 10 (TS).
5. **An image path outside `design/assets/`** (`../../.ssh/id_rsa`, `/etc/passwd`) in `src` or `design_add_image`:
   refused. Tests in Task 3 and Task 8.

---

### Task 1: Worktree, vitest and the Design view slot

**Files:**

- Modify: `apps/desktop/src/components/projectTabs.ts` (add `'design'` to `ProjectTab` and `PROJECT_TABS`, after
  `code`, icon `PenTool` from lucide-react, label `Design`; `useProjectViews` always auto-hides it)
- Modify: `apps/desktop/src/lib/viewLayout.ts` (`arrangeViews`)
- Modify: `apps/desktop/src/components/ProjectView.tsx` (render `<DesignView project={project} visible={active && tab === 'design'} />` when `tab === 'design'`)
- Modify: `apps/desktop/src/lib/commands.ts` (`'view.design'` hidden command like `view.code`; add `'Design'` to `Command['group']`)
- Create: `apps/desktop/src/components/design/DesignView.tsx` (placeholder: "Design" title, empty state)
- Create: `apps/desktop/vitest.config.ts`, `apps/desktop/src/lib/viewLayout.test.ts`
- Modify: `apps/desktop/package.json` (devDependency `vitest`, script `"test": "vitest run"`), root `package.json` (`"test"` runs cargo then `pnpm --filter @ava/desktop test`)

**Interfaces:**

- Produces: `ProjectTab` includes `'design'`; `DesignView({ project: Project; visible: boolean })`.

- [ ] **Step 1: Create the worktree.** `git fetch origin && git worktree add -b task/design-tab ~/ava/sessions/ava-agent/design-tab origin/experimental`, then `pnpm install` there.
- [ ] **Step 2: Add vitest and write the failing test** `viewLayout.test.ts`:

```ts
test('a view added after the user saved a layout stays hidden when auto-hidden', () => {
  const slots = arrangeViews(
    ['overview', 'code', 'design'],
    { order: ['code', 'overview'], hidden: [] },
    new Set(['design']),
    'overview',
  );
  expect(slots).toEqual([
    { id: 'code', shown: true },
    { id: 'overview', shown: true },
    { id: 'design', shown: false },
  ]);
});
test('a view the user placed and showed stays shown even if auto-hidden', () => {
  const slots = arrangeViews(
    ['overview', 'design'],
    { order: ['design', 'overview'], hidden: [] },
    new Set(['design']),
    'overview',
  );
  expect(slots[0]).toEqual({ id: 'design', shown: true });
});
```

- [ ] **Step 3: Run** `pnpm --filter @ava/desktop test` — Expected: the first test FAILS (today an unplaced view is shown when a layout exists).
- [ ] **Step 4: Fix `arrangeViews`:** with a layout, a view not in `layout.order` is shown unless `autoHidden` has it; placed views keep `!layout.hidden.includes(id)`.
- [ ] **Step 5: Add the slot, the placeholder view and the command;** run the test (PASS), `pnpm check-types`, `pnpm lint`. In `pnpm dev:web`, "Customize views" lists Design hidden; showing it opens the placeholder.
- [ ] **Step 6: Commit** `✨ design: a Design view, hidden until a project turns it on`.

### Task 2: The design document model (Rust)

**Files:**

- Create: `apps/desktop/src-tauri/src/design/mod.rs` (module root, re-exports, Tauri commands added in Task 5), `design/model.rs`
- Modify: `apps/desktop/src-tauri/src/lib.rs` (`mod design;`)

**Interfaces:**

- Produces (all `#[serde(rename_all = "camelCase")]`, JSON as in the spec):
  - `pub struct Doc { version: u32 /* 1 */, pages: Vec<Page>, nodes: BTreeMap<String, Node>, tokens: Tokens, #[serde(default)] theme_files: Vec<String> }`
  - `pub struct Page { id: String, name: String, children: Vec<String> }`
  - `pub struct Tokens { light: BTreeMap<String, String>, dark: BTreeMap<String, String> }` (names without `--`)
  - `pub enum NodeType { Frame, Text, Rect, Ellipse, Image, Icon }` (`#[serde(rename_all = "lowercase")]`)
  - `pub struct Node { id, r#type: NodeType, name: String, parent: Option<String>, children: Vec<String>, x: Option<f64>, y: Option<f64>, width: Option<f64>, height: Option<f64>, sizing: Sizing, min_width/max_width/min_height/max_height: Option<f64>, absolute: bool, visible: bool /* default true */, locked: bool, opacity: f64 /* default 1 */, fills: Vec<Fill>, strokes: Vec<Stroke>, radius: [f64; 4], shadows: Vec<Shadow>, layout: Option<Layout>, text: Option<String>, font: Option<Font>, text_align: Option<TextAlign>, src: Option<String>, fit: Option<ImageFit>, icon: Option<String>, icon_stroke: Option<f64> }` — every field but `id`/`type` `#[serde(default)]`, empty/default ones `skip_serializing_if` so files stay small.
  - `Sizing { h: SizeMode, v: SizeMode }`, `SizeMode { Fixed, Hug, Fill }` (default `Fixed`)
  - `Fill { color: Option<String>, gradient: Option<Gradient>, opacity: f64 }`, `Gradient { angle: f64, stops: Vec<Stop { color: String, at: f64 }> }`
  - `Stroke { color: String, width: f64, align: StrokeAlign /* inside|center|outside */ }`, `Shadow { x, y, blur, spread: f64, color: String, inset: bool }`
  - `Layout { mode: LayoutMode /* flex|none */, direction: Direction /* row|column */, gap: f64, padding: [f64; 4], align: Align /* start|center|end|stretch */, justify: Justify /* start|center|end|between */, wrap: bool }`
  - `Font { family: String, size: f64, weight: u16, italic: bool, line_height: Option<f64>, letter_spacing: Option<f64> }`, `TextAlign { Left, Center, Right }`, `ImageFit { Cover, Contain, Fill }`
  - `impl Doc { pub fn new() -> Doc; pub fn validate(&self) -> Result<(), String>; pub fn screen_of(&self, id: &str) -> Option<&str>; pub fn subtree(&self, id: &str) -> Vec<String> /* id first, depth-first */ }`
  - `pub fn default_tokens() -> Tokens`: light and dark sets for `background, foreground, primary, primary-foreground, muted, muted-foreground, border, accent, destructive, radius, font-sans` (shadcn's neutral values).

- [ ] **Step 1: Write failing tests** in `model.rs`: `new_doc_round_trips` (serialize → parse equal, one page "Page 1", default tokens present); `spec_example_parses` (the JSON of the spec's example); `validate_rejects` for each of: child whose `parent` disagrees with the parent's `children`, a non-frame with children, a node listed twice, a cycle, a top-level node not in a page, `src` not starting with `design/assets/` or containing `..`, a text node without `text`; `subtree_is_depth_first`.
- [ ] **Step 2: Run** `CARGO_TARGET_DIR=target/check cargo test -p ava design::model` — FAIL (module missing).
- [ ] **Step 3: Implement the types and `validate`.**
- [ ] **Step 4: Run the tests** — PASS; clippy clean.
- [ ] **Step 5: Commit** `✨ design: the design document model`.

### Task 3: Changes and their inverses

**Files:**

- Create: `apps/desktop/src-tauri/src/design/change.rs`

**Interfaces:**

- Consumes: `Doc`, `Node` (Task 2).
- Produces:
  - `#[serde(tag = "op", rename_all = "camelCase")] pub enum Change { Add { node: Node, parent: Option<String>, page: Option<String>, index: Option<usize> }, Set { id: String, attr: String, value: Value }, Remove { id: String }, Move { id: String, parent: Option<String>, page: Option<String>, index: Option<usize> }, Put { node: Node }, Delete { id: String }, SetPages { pages: Vec<Page> }, SetToken { mode: Mode, name: String, value: Option<String> }, SetThemeFiles { files: Vec<String> } }` — `Put`/`Delete`/`SetPages` are raw (no tree upkeep), used by inverses and the disk diff; `Mode { Light, Dark }`.
  - `pub fn apply_batch(doc: &Doc, changes: &[Change]) -> Result<(Doc, Vec<Change>), String>` — returns the new doc and the inverse batch (in the order to apply it); all-or-nothing; the result must pass `Doc::validate`.
  - `pub fn touched(changes: &[Change]) -> Vec<String>` — node ids a batch adds or changes (for presence).

Rules: `Add` with `parent: None` puts a screen on `page` (default the first page); a screen without `x`/`y` goes 80 px
right of the rightmost screen, `y` 0. `Set` serializes the node to JSON, sets `attr` (camelCase field name; `null`
clears it), parses back — unknown attributes are refused with the list of known ones; `id`, `type`, `parent`,
`children` cannot be `Set`. `Remove` removes the subtree; its inverse is the `Put`s of the subtree plus the parent's
old `children` (a `Set` of `children` on the parent, or `SetPages` for a screen). `Move` refuses a target inside the
moved node's subtree and a non-frame target.

- [ ] **Step 1: Write failing tests:** `add_then_inverse_restores` (apply a batch adding a screen with two children, apply its inverse, equal to the start); `set_unknown_attr_refused`; `set_id_refused`; `move_into_descendant_refused`; `move_into_text_refused`; `remove_subtree_and_undo`; `screen_without_position_goes_right` (two screens at x 0 w 390 → third at x 470); `batch_is_all_or_nothing` (second change invalid → `Err`, input doc unchanged); `src_outside_assets_refused` (`Set src "../../x.png"`); `touched_lists_added_and_set_ids`.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** `apply_batch` on a clone of the doc, collecting inverses in reverse.
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `✨ design: changes to a design, each with its inverse`.

### Task 4: The disk diff

**Files:**

- Create: `apps/desktop/src-tauri/src/design/diff.rs`

**Interfaces:**

- Produces: `pub fn diff(old: &Doc, new: &Doc) -> Vec<Change>` — `Put` for each added or changed node, `Delete` for each removed one, `SetPages` when pages differ, `SetToken` per changed token, `SetThemeFiles` when they differ. Applying it to `old` with `apply_batch` gives `new`.

- [ ] **Step 1: Failing tests:** `diff_of_equal_is_empty`; `diff_applied_gives_new` (old/new differing by an added screen, a removed rect, a changed text, a renamed page, a changed token, new theme files); `inverse_of_diff_gives_old`.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `✨ design: a design changed on disk becomes one undoable batch`.

### Task 5: Open documents, history, routing and the Tauri commands

**Files:**

- Create: `apps/desktop/src-tauri/src/design/docs.rs`
- Modify: `apps/desktop/src-tauri/src/design/mod.rs` (commands), `apps/desktop/src-tauri/src/lib.rs` (manage `Designs`, register commands), `apps/desktop/src-tauri/src/repos.rs` (add `pub(crate) fn main_root(store: &Store, project_id: &str) -> Result<PathBuf>`: the focused repository ignoring the open session, else the project's folder)

**Interfaces:**

- Consumes: Tasks 2–4; `repos::focus(store, project_id)` (`.root`: the open session's worktree, else the focused repo).
- Produces:
  - `#[derive(Default)] pub struct Designs(Mutex<HashMap<PathBuf, Open>>)`; `Open { doc: Doc, broken: Option<String>, hash: [u8; 32] /* sha2 of the bytes last read or written */, history: Vec<Entry>, cursor: usize }`; `Entry { author: String, label: String, redo: Vec<Change>, undo: Vec<Change>, at: u64 }`; history capped at 200 entries.
  - `pub fn root_for(store: &Store, project_id: &str, branch: Option<&str>) -> Result<PathBuf>`: the project's session whose `branch` equals `branch` → its `path`; else `repos::main_root`.
  - `pub fn ui_root(store: &Store, project_id: &str) -> Result<PathBuf>` = `repos::focus(...)?.root`.
  - `pub fn file_path(root: &Path, file: Option<&str>) -> Result<PathBuf>`: `file` relative to the root, must match `design/<name>.design.json` (no `..`); `None` → `design/app.design.json`.
  - `impl Designs { pub fn open(&self, path: &Path) -> Result<DesignState>; pub fn apply(&self, app: Option<&AppHandle>, path: &Path, author: &str, label: &str, changes: Vec<Change>) -> Result<DesignState>; pub fn undo(&self, …) / redo(&self, …) -> Result<DesignState>; pub fn refresh(&self, app: Option<&AppHandle>, path: &Path) -> Result<DesignState>; pub fn history(&self, path: &Path) -> Vec<HistoryItem> }` — `app: None` in tests (no event).
  - `#[serde(rename_all = "camelCase")] pub struct DesignState { file: String /* absolute */, relative: String, revision: u64, doc: Doc, broken: Option<String>, can_undo: bool, can_redo: bool, author: Option<String>, label: Option<String>, touched: Vec<String> }` — also the payload of the `ava://design` event emitted after every apply/undo/redo/refresh that changed something.
  - Tauri commands (project-relative `file`, e.g. `design/app.design.json`): `design_files(project_id) -> Vec<DesignFile { relative, screens: usize }>`, `design_open(project_id, file) -> DesignState`, `design_create(project_id, name) -> DesignState` (creates `Doc::new()`), `design_apply(project_id, file, label, changes) -> DesignState` (author `you`), `design_undo(project_id, file)`, `design_redo(project_id, file)`, `design_refresh(project_id, file)`, `design_history(project_id, file) -> Vec<HistoryItem { author, label, at, undone: bool }>`.

Behaviour: every operation first `refresh`es (re-reads the file when its hash changed): a parse or validation failure
sets `broken` and keeps the last good doc; while `broken`, `apply`/`undo`/`redo` return `Err("<relative> can't be
read: …")` and nothing is written; a good new file becomes a `diff` batch authored `on disk` in the history. After a
successful batch the file is written pretty-printed (2 spaces, trailing newline), `design/` created if needed, and the
hash updated. `open` of a missing file returns `Err("No design yet")` (the UI offers to create).

- [ ] **Step 1: Failing tests** (temp dirs, `app: None`): `apply_writes_file_and_undo_restores`; `refresh_turns_disk_edit_into_undoable_batch` (write a changed JSON by hand → refresh → history has an `on disk` entry → undo restores the earlier file content); `broken_file_blocks_writes` (write `{"version":` → refresh → `broken` set, `apply` errs, file bytes unchanged; write a good file → refresh clears it); `batch_on_removed_node_is_refused` (agent batch removes node n → hand batch `Set n …` errs with "no longer exists", file unchanged); `root_for_routes_by_branch` (project with a session on `feat/x` at path P → `root_for(…, Some("feat/x")) == P`; unknown branch → main root); `file_path_refuses_escapes` (`../x.design.json`, `design/a.json`).
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement**, register commands. **Step 4: Run** — PASS; clippy clean.
- [ ] **Step 5: Commit** `✨ design: open designs, a shared history, and sessions keep their own copy`.

### Task 6: The repository's theme tokens

**Files:**

- Create: `apps/desktop/src-tauri/src/design/tokens.rs`; modify `design/mod.rs` (`design_repo_tokens(project_id, file) -> RepoTokens`)

**Interfaces:**

- Produces:
  - `pub struct RepoTokens { light: BTreeMap<String, String>, dark: BTreeMap<String, String>, files: Vec<String> /* relative CSS files read */, classes: BTreeMap<String, String> /* token → Tailwind colour suffix */ }`
  - `pub fn read_repo_tokens(root: &Path, theme_files: &[String]) -> RepoTokens` — `theme_files` empty → auto-detect: walk `root` (skip `node_modules`, `.git`, `dist`, `build`, `target`, `.next`; depth ≤ 6; ≤ 400 `.css` files) for files containing `:root`, `@theme` or `.dark`.
  - `pub fn parse_css_vars(css: &str) -> (BTreeMap<String,String>, BTreeMap<String,String>)` — light from `:root {}` and `@theme {}` / `@theme inline {}`; dark from `.dark {}`, `[data-theme="dark"] {}`, and `:root` inside `@media (prefers-color-scheme: dark)`.
  - `pub fn resolve(name: &str, light: &BTreeMap<..>, dark: &BTreeMap<..>, mode: Mode) -> Option<String>` — follows `var(--x)` (and `var(--x, fallback)`) through both maps, at most 16 hops, `None` on a loop or a miss.
  - `classes`: a token `T` maps to suffix `S` when a token `color-S` has the value `var(--T)` (shadcn + Tailwind 4 `@theme inline`), or when `T` is `color-S` itself.
- Merging rule (used by the UI and codegen): repo tokens win over the file's tokens of the same name.

- [ ] **Step 1: Failing tests:** `parses_shadcn_globals` (a shadcn `globals.css` fixture: `--primary` light and dark, `--color-primary: var(--primary)` → `classes["primary"] == "primary"`); `parses_media_dark`; `resolve_follows_chain`; `resolve_stops_on_loop` (`--a: var(--b); --b: var(--a)` → `None`); `autodetect_skips_node_modules`.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement** (a small hand-written scanner over blocks and `--name: value;` declarations; no CSS crate). **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `✨ design: the repository's theme as design tokens`.

### Task 7: Design to code

**Files:**

- Create: `apps/desktop/src-tauri/src/design/codegen.rs`; modify `design/mod.rs` (`design_code(project_id, file, node, format) -> String`)

**Interfaces:**

- Produces: `pub enum Format { React, Html }`; `pub fn generate(doc: &Doc, node: &str, tokens: &RepoTokens, format: Format) -> Result<String, String>`.

Mapping (React + Tailwind; Html is the same tree with inline `style`):

- frame with flex → `flex` + `flex-col` (column) + `gap-N` + `p…` + `items-*` + `justify-*` (`between` → `justify-between`) + `flex-wrap`; no layout or `none` → `relative`; absolute child → `absolute left-[Xpx] top-[Ypx]`.
- spacing values divisible by 4 → scale classes (`gap-4` for 16), else arbitrary (`gap-[18px]`).
- sizing: fixed → `w-[390px]`; hug → `w-fit`; fill → `flex-1` on the parent's main axis, `self-stretch` on the cross axis (and `w-full` when the parent has no layout). Same for height.
- colours: `var(--T)` with `classes[T] = S` → `bg-S` / `text-S` / `border-S`; other `var(--T)` → `bg-[var(--T)]`; literals → `bg-[#0f172a]`. Gradients → `bg-[linear-gradient(...)]`.
- radius all equal → `rounded-[12px]`; else per corner. Shadows → `shadow-[...]`. Opacity → `opacity-[0.5]`.
- text → `<p>` (or `<span>` inside a row) with `text-[24px] font-semibold leading-[1.2] tracking-[…] text-center`; font family token `font-sans` → `font-sans`.
- image → `<img src="/{src}" alt="{name}" className="object-cover …" />`; icon → `<IconPascalCase className="size-[20px]" strokeWidth={2} />` and an `import { … } from 'lucide-react';` line at the top.
- output: a `export function {PascalName}() { return ( … ); }` component, 2-space indented.

- [ ] **Step 1: Failing tests:** `login_screen_to_react` (a fixture screen: column flex, gap 16, padding 24, a token-coloured title, a fill-width button with an icon) compared with an expected string in the test; `arbitrary_values_when_off_scale`; `html_format_uses_inline_style`; `unknown_token_uses_arbitrary_var`; `node_not_found_errs`.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `✨ design: a screen as React and Tailwind`.

### Task 8: MCP tools and screenshots (backend)

**Files:**

- Create: `apps/desktop/src-tauri/src/design/mcp.rs`, `apps/desktop/src-tauri/src/design/capture.rs`
- Modify: `apps/desktop/src-tauri/src/board.rs` (`tools/list` appends `crate::design::mcp::tools()`; in `tools/call`, names starting with `design_` go to `crate::design::mcp::call` and its content blocks are returned as is), `design/mod.rs` (`design_capture_done`, `design_add_asset`)

**Interfaces:**

- Consumes: `board::Caller` (`project`, `branch`, `agent`, `member`), `board::resolve` for an explicit `project` arg, `Designs`, Tasks 5–7.
- Produces:
  - `pub fn tools() -> Vec<Value>`; `pub fn call(name: &str, args: &Value, app: &AppHandle, caller: &Caller) -> Result<Vec<Value>, String>` (MCP content blocks).
  - Tools (each takes optional `project` (id or name; default the caller's) and optional `file` (default `design/app.design.json`)): `design_list_files`, `design_get { node?, depth? }` (compact nested JSON of a page or node: defaults omitted, children nested), `design_tokens` (merged tokens with `source: repo|file`), `design_screenshot { node }` (one `image` block, PNG), `design_code { node, format: react|html }`, `design_create_file { name }`, `design_add { parent?, page?, index?, nodes: [NodeSpec] }` (NodeSpec = a node without `parent`, `children` as nested NodeSpecs, `id` optional → generated; returns the ids created), `design_update { updates: [{ id, set: { attr: value } }] }`, `design_move { id, parent, page?, index? }`, `design_remove { ids }`, `design_add_image { path | url, name? }` (copies or downloads into `design/assets/`, returns the `src` to use; refuses a `path` outside the user's home or a non-image), `design_set_tokens { mode, tokens: { name: value|null } }`.
  - Every write is one batch, author = the member's name, else `caller.agent`, else `agent`; label = the tool name and a short summary. The file is routed with `docs::root_for(store, project, caller.branch)`. `design_add` on a missing file creates it.
  - `capture.rs`: `pub fn request(app: &AppHandle, file: &Path, node: &str, timeout: Duration) -> Result<Vec<u8>, String>` emits `ava://design-capture { requestId, file, node }` and waits (std `mpsc`, 15 s) for `design_capture_done(request_id, png_base64: Option<String>, error: Option<String>)`; timeout → `Err("AVA didn't answer: is it open?")`.
  - Tool descriptions teach the model briefly (screen sizes 390×844 / 1440×900, flex over absolute, tokens by `var(--name)`, take a screenshot after drawing); the long form is the skill (Task 15).

- [ ] **Step 1: Failing tests** (call `mcp::call` through a test helper taking `&Store` and `&Designs` instead of `AppHandle`; factor the core as `fn run(name, args, ctx: &Ctx) -> Result<Vec<Value>>` with `Ctx { store, designs, caller, capture: &dyn Fn(&Path, &str) -> Result<Vec<u8>> }`): `add_screen_writes_file`; `add_nested_returns_ids` (a screen with a header frame and a text → 3 ids, parents right); `update_and_get_round_trip`; `routes_to_session_worktree` (caller branch = a session's branch → file written in the session path); `add_image_refuses_outside_home`; `screenshot_returns_image_block` (fake capture); `unknown_attr_error_lists_known`.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement**, wire into `board.rs`. **Step 4: Run** — PASS.
- [ ] **Step 5: Manual check:** with `tauri dev` running, `curl -s -X POST 127.0.0.1:9130/mcp -H 'Authorization: Bearer <project id>' -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'` lists the `design_*` tools.
- [ ] **Step 6: Commit** `✨ design: agents draw through AVA's MCP server`.

### Task 9: Frontend data layer and the browser sample

**Files:**

- Create: `apps/desktop/src/lib/design/types.ts` (TS mirrors of `Doc`, `Node`, `Change`, `DesignState`, `RepoTokens`, `HistoryItem`, `DesignFile`), `apps/desktop/src/lib/design/useDesign.ts`, `apps/desktop/src/lib/design/browserDesign.ts`, `apps/desktop/src/lib/design/browserDesign.test.ts`
- Modify: `apps/desktop/src/lib/api.ts` (Backend: `designFiles`, `designOpen`, `designCreate`, `designApply`, `designUndo`, `designRedo`, `designRefresh`, `designHistory`, `designRepoTokens`, `designCode`, `designAddAsset`, `designCaptureDone`), `apps/desktop/src/lib/browserBackend.ts` (delegates to `browserDesign.ts`), `apps/desktop/src/lib/sampleData.ts` (a Halden design: `sample-checkout` gets `design/app.design.json` with a Checkout, Cart and Order confirmed screen on its tokens)

**Interfaces:**

- Produces:
  - `useDesign(projectId: string, file: string | null): { state: DesignState | null; missing: boolean; error: string | null; apply(label: string, changes: Change[]): Promise<boolean>; undo(): void; redo(): void; create(name: string): Promise<void> }` — subscribes to `ava://design` (matching `state.file`), calls `designRefresh` when `watchFolder` reports the file's relative path, `apply` resolves `false` and shows a `sonner` toast on a backend error.
  - `browserDesign`: an in-memory store with a TS `applyBrowser(doc, changes): Doc` supporting `add`, `set`, `remove`, `move`, `setToken` (no validation beyond what the demo needs), snapshot-based undo/redo, and a dispatch of the same `ava://design`-shaped state to `useDesign` subscribers.

- [ ] **Step 1: Failing tests** in `browserDesign.test.ts`: `add then undo gives back the sample`; `set changes one attribute`; `move reorders in a frame`.
- [ ] **Step 2: Run** `pnpm --filter @ava/desktop test` — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS; `pnpm check-types`.
- [ ] **Step 5: Commit** `✨ design: the Design view's data, and a Halden design in the browser`.

### Task 10: Rendering nodes as HTML/CSS

**Files:**

- Create: `apps/desktop/src/lib/design/tokens.ts`, `apps/desktop/src/lib/design/style.ts`, `apps/desktop/src/lib/design/style.test.ts`, `apps/desktop/src/components/design/NodeView.tsx`

**Interfaces:**

- Produces:
  - `type TokenSet = { light: Record<string,string>; dark: Record<string,string> }`; `mergeTokens(file: Tokens, repo: RepoTokens | null): TokenSet` (repo wins); `resolveValue(value: string, tokens: TokenSet, mode: 'light'|'dark'): string | null` (same chain rule as Task 6: ≤16 hops, `null` on loop or miss).
  - `nodeStyle(node: Node, parent: Node | null, tokens: TokenSet, mode): React.CSSProperties` — the CSS counterpart of Task 7's mapping (flex, sizing fixed/hug/fill, absolute, fills/gradients, strokes as `box-shadow: inset` for inside / `outline` for outside / `border` for center, radius, shadows, opacity, text styles, image `object-fit`); unresolved colour → `transparent`.
  - `NodeView({ doc, id, tokens, mode }: …)`: renders the node and its children recursively; every element carries `data-node-id`; text is a `div`; icons render the lucide component by name (`icons` export of lucide-react), unknown name → a dashed placeholder box; images use the Tauri asset URL of `<root>/<src>` (`convertFileSrc`), in the browser the sample's data URLs; hidden nodes not rendered.
  - `useDesignFonts(families: string[])`: families not in `listFonts` get one Google Fonts `css2` `<link>` in the
    document head (weights 400–700); offline, the browser falls back silently.

- [ ] **Step 1: Failing tests** in `style.test.ts`: column flex frame → `{ display:'flex', flexDirection:'column', gap:16, padding:'24px 24px 24px 24px' }`; fill child in a column parent → `alignSelf:'stretch'` for `h`, `flex:'1 1 0'` for `v`; hug → `width:'fit-content'`; absolute child → `position:'absolute', left, top`; token fill resolves through the repo token; looping tokens → `backgroundColor:'transparent'`; dark mode picks the dark value.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `✨ design: designs drawn as real HTML and CSS`.

### Task 11: The canvas (navigate and select)

**Files:**

- Create: `apps/desktop/src/components/design/Canvas.tsx`, `apps/desktop/src/lib/design/geometry.ts`, `apps/desktop/src/lib/design/geometry.test.ts`
- Modify: `apps/desktop/src/components/design/DesignView.tsx` (three columns: left panel slot, canvas, right panel slot; a top toolbar; file picker; empty state "No design yet — Create design" calling `create`; the `broken` banner with the error and read-only state; a light/dark toggle for the design's tokens)

**Interfaces:**

- Produces:
  - `type Camera = { x: number; y: number; zoom: number }`; `screenToWorld(p, camera)`, `worldToScreen(p, camera)`, `zoomAt(camera, point, factor): Camera` (zoom clamped 0.05–8), `fitCamera(bounds, viewport, padding = 80): Camera`.
  - `type Selection = string[]`; `Canvas` props: `{ state: DesignState; tokens: TokenSet; mode: 'light'|'dark'; selection: Selection; onSelect(ids: Selection): void; readOnly: boolean; apply: ... }` (manipulation added in Task 12).
  - Measuring: node rects come from `[data-node-id]` elements' `getBoundingClientRect`, converted to world coordinates, recomputed after each render (`ResizeObserver` on the world layer).
- Behaviour: the world layer is one `div` with `transform: translate(x,y) scale(zoom)`; screens are absolutely placed at their `x`/`y` with their name above; pan with space-drag, middle-drag or two-finger scroll; zoom with pinch or ⌘-scroll around the pointer; ⇧1 fits all screens, ⇧2 fits the selection, ⇧0 is 100%. Click selects the top-level child under the pointer within the selected container (Figma-style: first click selects the screen's direct child; double-click goes deeper; ⌘-click selects the deepest node); shift-click toggles; drag on empty canvas draws a marquee selecting screens (or children of the screen it started in); Esc selects the parent. Overlay draws hover outline and selection boxes with 8 handles in AVA's accent colour, constant pixel width at any zoom.

- [ ] **Step 1: Failing tests** in `geometry.test.ts`: `screenToWorld(worldToScreen(p)) ≈ p`; `zoomAt keeps the point under the pointer`; `zoom clamps`; `fitCamera centres two screens`; `marqueeHits` returns rects intersecting a box.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement** `geometry.ts`, then `Canvas.tsx`. **Step 4: Run** — PASS; check-types.
- [ ] **Step 5: Visual check** in `pnpm dev:web` (Halden "Checkout" project, Design view on): screens render in the project's tokens, pan/zoom/select work; screenshot it with Playwright.
- [ ] **Step 6: Commit** `✨ design: a canvas to look around and select`.

### Task 12: Editing by hand on the canvas

**Files:**

- Modify: `apps/desktop/src/components/design/Canvas.tsx`, `apps/desktop/src/lib/design/geometry.ts` (+ tests), `apps/desktop/src/lib/commands.ts`
- Create: `apps/desktop/src/components/design/Toolbar.tsx`, `apps/desktop/src/components/design/IconPicker.tsx`, `apps/desktop/src/lib/design/edits.ts` (+ `edits.test.ts`)

**Interfaces:**

- Produces:
  - `geometry.ts`: `reorderIndex(siblings: Rect[], direction: 'row'|'column', pointer: Point): number`; `snap(moving: Rect, others: Rect[], threshold: number): { dx: number; dy: number; guides: Guide[] }`; `resizeRect(rect, handle, pointer, keepRatio): Rect`.
  - `edits.ts` (pure, returns `Change[]`): `insertNode(doc, kind: 'frame'|'rect'|'ellipse'|'text'|'image'|'icon', at: { parent: string | null; index?: number; x?: number; y?: number }, props?)`, `newScreen(doc, preset: 'iphone'|'android'|'tablet'|'desktop')` (390×844, 412×915, 834×1194, 1440×900), `duplicate(doc, ids)`, `wrapInFrame(doc, ids)` (a column flex frame at the first node's place), `removeNodes(ids)`, `pasteNodes(doc, clipboard, target)` (fresh ids).
- Behaviour:
  - Drag a selected node: in a flex parent, a live insertion line shows the `reorderIndex`; dropping over another frame reparents into it (`move`); absolute children and screens move by `set x/y` with `snap` guides (edges and centres of siblings/screens, 6 px threshold at 100%) and distance labels. During the drag only a CSS transform preview changes; one batch on pointer-up. If the backend refuses (node gone), the preview is dropped and a toast says why.
  - Resize with handles → `set width/height` (and `sizing` → `fixed` on the dragged axis); Shift keeps the ratio; text width resize sets `h` fixed.
  - Tools: V select, F frame, R rect, O ellipse, T text, I image (file dialog → `designAddAsset`), K icon (IconPicker: search over lucide names). Click inserts at default size, drag draws the size; inserting into a flex frame appends to it.
  - Double-click a text → `contentEditable` in place; Enter+⌘ or blur commits `set text`; Esc cancels.
  - Keys: tool letters, ⇧0/⇧1/⇧2, Esc, ⌫ and arrows (1 px, ⇧ 10 px, for absolute nodes; reorder for flex children) are handled by the canvas's own `onKeyDown` while it has focus (single letters must not be global). Modifier commands go in `commands.ts` under group `'Design'`, handled with `useCommand` only while the Design view is visible: `design.undo` ⌘Z, `design.redo` ⇧⌘Z, `design.copy` ⌘C, `design.paste` ⌘V, `design.duplicate` ⌘D, `design.wrap` ⌥⌘G, `design.newScreen` (no key). Check each chord against the existing table first; on a clash, the existing command wins and the design one takes no key (⌘G may be taken).

- [ ] **Step 1: Failing tests:** `reorderIndex` (pointer between 2nd and 3rd child of a column → 2); `snap` aligns left edges within threshold; `resizeRect` with keepRatio; `edits.newScreen('iphone')` → an `add` with 390×844 and `layout.mode 'flex'` column; `wrapInFrame` keeps the first node's index; `pasteNodes` gives fresh ids and keeps structure.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS; check-types; lint.
- [ ] **Step 5: Visual check** in `pnpm dev:web`: draw a frame, add a text, reorder by drag, resize, undo/redo.
- [ ] **Step 6: Commit** `✨ design: draw, move and resize by hand`.

### Task 13: Panels

**Files:**

- Create: `apps/desktop/src/components/design/LayersPanel.tsx`, `PropertiesPanel.tsx`, `TokensPanel.tsx`, `CodePanel.tsx`, `HistoryPanel.tsx`, `ColorField.tsx` (all under `components/design/`)
- Modify: `apps/desktop/src/components/design/DesignView.tsx`

**Interfaces:**

- Consumes: `useDesign().apply`, `mergeTokens`, `api.designCode`, `api.designHistory`, `api.designRepoTokens`.
- Behaviour:
  - Left: pages (rename, add), then the screens list (click to focus the camera; a dot on a screen an agent is editing, Task 14) and the layers tree of the selection's screen: drag to reorder/reparent (`move`), rename on double-click, eye (visible), lock.
  - Right, tabs **Design · Code · Tokens · History**:
    - Design: position/size with sizing selects (Fixed/Hug/Fill); layout (flex on/off, direction, gap, padding as 4 fields or 1 linked, align, justify, wrap); fills, strokes, radius (linked/4 corners), shadows, opacity; text (family from `listFonts` + the tokens' font families, size, weight, italic, line height, letter spacing, align); image fit; icon name and stroke. Multi-selection edits the shared attributes. Each committed field is one batch (`label` = "Change gap"); typing in a number field commits on Enter/blur, dragging its label scrubs with a preview and commits on release.
    - `ColorField`: token picker first (swatches of the merged tokens, name), then a literal colour input; a value whose token can't be resolved shows "missing token" in the destructive colour.
    - Code: React/HTML switch, `designCode` of the selection (or its screen), monospace, Copy button.
    - Tokens: light/dark columns; repo tokens read-only with their CSS file; file tokens editable (`setToken`); "Theme files" picker (choose CSS files → `setThemeFiles`).
    - History: entries newest first, with author avatar/label and time; undone entries greyed.
  - Read-only (`broken`): panels show values but disable inputs.

- [ ] **Step 1: Implement** the panels; `pnpm check-types`, `pnpm lint`.
- [ ] **Step 2: Visual check** in `pnpm dev:web`: change a gap, a fill token, a font; the canvas follows; Code shows the Tailwind; the History lists the edits. Screenshot.
- [ ] **Step 3: Commit** `✨ design: layers, properties, tokens, code and history panels`.

### Task 14: Live presence and screenshots for agents

**Files:**

- Create: `apps/desktop/src/components/design/CaptureHost.tsx`, `apps/desktop/src/lib/design/activity.ts`
- Modify: `apps/desktop/src/App.tsx` (mount `<CaptureHost />` once), `apps/desktop/src/components/design/Canvas.tsx`, `apps/desktop/src/components/design/LayersPanel.tsx`, `apps/desktop/src/components/Sidebar.tsx` (dot on a session row whose root had design activity in the last 5 s), `apps/desktop/package.json` (`html-to-image`)

**Interfaces:**

- Produces:
  - `activity.ts`: `recordActivity(file: string, author: string, touched: string[])` fed by every `ava://design` event whose author isn't `you`; `useDesignActivity(root: string): { author: string; at: number } | null`; `useTouched(file: string): Map<string, { author: string; at: number }>`.
  - `CaptureHost`: listens to `ava://design-capture`, loads the document with `designOpen` (by absolute file → it needs `designOpenPath(file)`: add a Tauri command `design_open_path(file)` restricted to files already open in `Designs`), renders `NodeView` off-screen (`position: fixed; left: -100000px`) with the merged tokens (light), waits for `document.fonts.ready` and images, `toPng` at pixel ratio 2 (capped so the long side ≤ 2400 px), then `designCaptureDone(requestId, base64, null)`; any failure → `designCaptureDone(requestId, null, message)`.
- Behaviour: touched nodes get a 2 px outline in the author's colour (stable hash of the name over the accent palette) with a small name tag, fading after 1.5 s; the screens list shows a pulsing dot on screens with touched nodes in the last 5 s; the canvas does not move the camera on agent edits (the user may be looking elsewhere), but a "Claude is editing Login — Show" chip appears when the touched screen is off-screen.

- [ ] **Step 1: Implement**; check-types; lint.
- [ ] **Step 2: End-to-end check** in `tauri dev` (user's dev app running: use the user's instance, don't restart it without asking): from a Claude Code session started in AVA on the project, ask it to "draw a login screen with the design tools"; the screen appears live with presence outlines; `design_screenshot` returns an image the agent describes correctly.
- [ ] **Step 3: Commit** `✨ design: watch agents draw, and let them see what they drew`.

### Task 15: The `ava-design` skill and docs

**Files:**

- Create: `skills/ava-design/SKILL.md`
- Modify: `apps/desktop/src-tauri/src/ava_skills.rs` (`("ava-design", include_str!("../../../../skills/ava-design/SKILL.md"))`), `AGENTS.md` (the `design/` module in "Where things are"), `docs/HANDOFF.md` (the Design view, what's next: Phase 2 list from the spec)

**Interfaces:**

- The skill (frontmatter `name: ava-design`, a description that triggers on "design", "mockup", "maquette", "screen", "prototype" in an AVA project): when to use the tools; the node model (types, sizing fixed/hug/fill, flex settings, absolute); always read `design_tokens` first and use `var(--token)` colours; screen presets; build a whole screen in one `design_add` with nested nodes; name nodes like components (`Header`, `PrimaryButton`); `design_screenshot` after each screen and fix what looks wrong; for an existing app, read its components and pages first and redraw them faithfully; never write the `.design.json` by hand; `design_code` as the starting point when asked to implement a screen, then adapt to the repo's components.

- [ ] **Step 1: Write the skill and register it;** `cargo test` (ava_skills tests still pass), clippy.
- [ ] **Step 2: Update AGENTS.md and HANDOFF.md.**
- [ ] **Step 3: Commit** `📝 design: the ava-design skill, and the docs`.

### Task 16: Whole-branch verification and release

- [ ] **Step 1:** In the worktree: `pnpm format:check`, `pnpm lint`, `pnpm check-types`, `pnpm --filter @ava/desktop test`, `CARGO_TARGET_DIR=target/check cargo clippy --workspace -- -D warnings`, `CARGO_TARGET_DIR=target/check cargo test --workspace` — all pass; paste the summaries.
- [ ] **Step 2:** `pnpm dev:web` walkthrough with Playwright (turn Design on in "Customize views", open the Halden design, edit by hand, switch dark mode, copy code); screenshots kept in the scratchpad, not the repo.
- [ ] **Step 3:** Review Focus walkthrough against the real app: an agent asked to move a frame into its own child (refused cleanly); write a broken `app.design.json` by hand (banner, read-only, file untouched); delete a node from an agent while dragging it (toast); a looping token in the repo's CSS (transparent, "missing token"); `design_add_image` with `../../.ssh/id_rsa` (refused).
- [ ] **Step 4:** Board: the task moves to `inTesting` once merged to `experimental` and released as the next `-exp.N` (per the release-channels habit); delete the worktree's cargo target after release.
