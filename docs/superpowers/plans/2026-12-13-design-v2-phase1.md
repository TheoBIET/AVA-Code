# Design v2, phase 1: the code canvas Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace v1's node-drawn Design view with a Figma-like canvas whose frames are the project's own app, rendered
live by its dev server through AVA's proxy, where agents place named variants and the user selects elements, comments,
picks and proves changes with before/after captures.

**Architecture:** The Rust backend owns `.ava/design/canvas.json` in the session folder (model, validation, batches of
typed changes with before/after snapshots for undo, atomic writes, `ava://design-canvas` events), runs the **design
server** in a terminal tab of the session, and starts one **proxy** per running server on `127.0.0.1:<free port>`: a
hand-rolled HTTP/1.1 forwarder on `std::net` (the stack `board.rs` uses; no hyper/axum in the app) that strips framing
blockers, asks upstream for `identity` encoding, tunnels WebSocket upgrades byte for byte, and streams AVA's **frame
agent** script tag into HTML. The UI draws frames as iframes on the existing pan/zoom geometry, talks to the frame
agent by a typed `postMessage` protocol (hover/select by relayed coordinates, element facts, overlay drawn inside the
page at 1/zoom, html-to-image captures), and agents use the same pipeline through `design_*` tools on
`127.0.0.1:9130/mcp`. Seams for later phases: the right panel's `ElementFacts` block (phase 3 edits there), the
`lib/design/asks.ts` queue and the comments' structured anchors (phase 2's `ask_user` and review).

**Tech Stack:** Rust (std::net, serde, sha2, base64, uuid, notify, portable-pty: all present; no new crate), React 19 +
TypeScript + Tailwind 4, `html-to-image` (present), Vite library build (IIFE) for the frame agent, vitest (Node, no
DOM) for pure TS.

**Spec:** `docs/superpowers/specs/2026-12-13-design-v2-code-canvas-design.md` (phase 1 only). Ideas from
`onlook-research.md` (scratchpad) are used as ideas; no Onlook code is copied or translated.

## Global Constraints

- Branch `task/design-v2` (off `experimental` 27a9aba), worktree `~/ava/sessions/ava-agent/design-v2`. Nothing new in
  `~/Development`. The user's running `tauri dev` is never touched: Rust checks use `CARGO_TARGET_DIR=target/check`.
- Done means (every task): `pnpm format:check`, `pnpm lint`, `pnpm check-types`,
  `CARGO_TARGET_DIR=target/check cargo clippy --workspace -- -D warnings`, `CARGO_TARGET_DIR=target/check cargo test
  --workspace`, `pnpm --filter @ava/desktop test`.
- The Rust backend owns the data; the UI never writes files (captures, assets and exports go through commands). New
  `ava.json` fields get `#[serde(default)]`. Canvas fields that may be absent get `#[serde(default)]` too.
- Every multi-line text field is a `MarkdownEditor` (comments, replies, "Ask an agent" prompts). No `<textarea>`.
- Look per `DESIGN.md`: Linear-like, glass only for what floats (the bottom toolbar, menus, popovers), plates for
  panels, colours from `packages/theme/theme.css` tokens. AVA's tokens never style a frame's content.
- English for code, comments, docs, commits; commits follow the `gitmoji` skill, **no Co-Authored-By trailer**.
- Ava stores no token and no secret; the proxy forwards cookies as the browser sends them and logs nothing.
- `.ava/` is git-ignored through `.git/info/exclude` of the repository (shared by its worktrees), added once.
- Variants are never merged: the skill says so, variant frames are badged "Variant · not for main".
- Nothing assumes Next, Tailwind or React: a non-React page gives facts without a component name.
- Default design pair for a responsive web app: **Desktop 1440×900 with its Phone 390×844 twin**, everywhere (a new
  frame from the toolbar, `design_frame_add` without arguments, the skill). Other presets: Laptop 1280×800, Tablet
  834×1194, free size.
- The canvas's floating toolbar sits at the **bottom centre** of the canvas (Figma UI3); its tooltips open **above** the
  buttons and show the name and the key ("Move V").
- The canvas background is a per-design setting stored in the canvas file: Auto (AVA's `window` token), Light grey
  `#e7e7ea`, Dark grey `#26272b`, or a custom `#rrggbb`. It paints the canvas area only; a frame's box is white
  (`#ffffff`, the browser default) under its page, never the canvas colour.
- Design keys live in `lib/commands.ts` with `when` clauses scoped to the canvas (`designFocus` / `designViewFocus`
  through `data-command-scope`, as v1), placed **before** the global entries they shadow (`bindingFor` takes the first
  match); no chord changes meaning outside the Design view.
- `pnpm dev:web` keeps working without Rust: a fake design server whose frames are static Halden Store pages in
  `apps/desktop/public/design-demo/halden-store/` (3 checkout variants and the live checkout route).
- The other branch `task/nothing-icons` edits v1's `IconPicker`/`NodeView`: v2 deletes them; new code uses the icon
  import from `@getnothing/icons` (`XxxIcon` components, `IconComponent` type from `lib/icons.ts`), never `lucide-react`.

## Review Focus

1. **A dev server that forbids framing or inline script**: `X-Frame-Options: DENY`, `Content-Security-Policy:
   frame-ancestors 'none'; script-src 'nonce-…' 'strict-dynamic'`. Expected: the frame embeds and the frame agent
   loads (the proxy drops both headers). Pinned by `strips_framing_and_csp_headers` (Task 5) and
   `html_is_injected_once_and_blockers_are_gone` (Task 6).
2. **Streamed or compressed HTML**: Next streams chunked HTML for minutes (Suspense); some servers gzip despite
   `Accept-Encoding: identity`. Expected: the tag is injected once into the stream without buffering the page; a
   compressed page passes through byte-identical and the frame says the frame agent could not load. Pinned by
   `injector_streams_and_injects_once`, `compressed_html_is_not_injected` (Task 5) and
   `chunked_html_is_injected_while_streaming`, `gzip_html_passes_through_untouched` (Task 6).
3. **HMR through the proxy**: Vite's `/?token=` socket, Next's `/_next/webpack-hmr`, with Vite's `allowedHosts` and
   Next's `allowedDevOrigins` checks. Expected: the upgrade is tunnelled and the upstream sees its own Host and Origin.
   Pinned by `upstream_request_rewrites_host_origin_and_encoding` (Task 5) and `websocket_upgrade_is_tunnelled`
   (Task 6).
4. **The dev server is not started, crashed, is HTTPS or not on localhost**: expected a clear state (starting /
   exited with code and last lines), a 502 page in frames that retries by itself, and HTTPS refused with a sentence.
   Pinned by `parse_upstream_accepts_http_and_refuses_https`, `an_exited_server_reports_its_code_and_last_lines`
   (Task 4) and `upstream_down_answers_a_retrying_502_page` (Task 6).
5. **The session switched, or a frame navigated to another origin** (an OAuth login, an external link): frames never
   show another session's server, and a frame that left the app says so with "Back to <path>". Pinned by
   `frameSrc refuses a server of another folder` (Task 9) and `a load without ready within 5 s is "left"` (Task 9).

Also covered in their tasks: a page that is not React (Task 7, `data-component` fallback, `component: null`), a huge
page (Task 7, `captureScale` caps 4096 px; 15 s capture timeout), a hidden or zero-size element (Task 7), a broken
`canvas.json` on disk (Task 3), DNS rebinding against the proxy (Task 6, `421`).

---

### Task 1: Remove v1's node engine

Removal first, so later tasks reuse the names (`Canvas.tsx`, `types.ts`, `design_*`) without two models side by side.
The Design tab shows a placeholder until Task 10; that intermediate state never ships (release at the end).

**Files:**

- Delete: `apps/desktop/src-tauri/src/design/{change,codegen,diff,docs,model,tokens,mcp}.rs`
- Keep: `apps/desktop/src-tauri/src/design/capture.rs` (request/response to the UI; reworked in Task 3)
- Modify: `apps/desktop/src-tauri/src/design/mod.rs` (only `pub mod capture;` and `design_capture_done`)
- Modify: `apps/desktop/src-tauri/src/lib.rs:293,657-672` (drop `Designs` state and v1 commands but
  `design_capture_done`)
- Modify: `apps/desktop/src-tauri/src/board.rs:610,619-623` (drop the `design::mcp` hooks; Task 14 adds v2's)
- Delete: `apps/desktop/src/components/design/{Canvas,CaptureHost,CodePanel,ColorField,HistoryPanel,IconPicker,LayersPanel,NodeView,PropertiesPanel,TokensPanel,Toolbar}.tsx`,
  `components/design/{useCanvasDrag,useDesignCommands,useTextEdit}.ts`, `components/design/props/`
- Delete: `apps/desktop/src/lib/design/{browserDesign,clipboard,edits,fonts,iconNames,own,props,selection,share,style,tokens,useDesign,useDesignFonts}.ts` and their `.test.ts`
- Keep: `lib/design/geometry.ts` (+test), `lib/design/activity.ts` (+test), `lib/design/events.ts`, `lib/design/types.ts`
  (both reduced here, rewritten in Task 9)
- Modify: `apps/desktop/src/components/design/DesignView.tsx` (placeholder), `src/App.tsx:9,479` (no `CaptureHost`)
- Modify: `apps/desktop/src/lib/api.ts:2457-2495,2899-2915` (drop v1 design methods but `designCaptureDone`),
  `src/lib/browserBackend.ts:81,3032-3049,4331-4332`, `src/lib/sampleData.ts:1122-1272` (drop `sampleDesign`,
  `sampleTokens`, `SAMPLE_DESIGN_FILE`; keep `SAMPLE_DESIGN_PROJECT = 'sample-checkout'`)
- Modify: `apps/desktop/src/lib/commands.ts:124-130,486-492` (drop `design.*` v1 commands; keep `view.design`, the
  `DESIGN`/`DESIGN_VIEW` constants and the `designFocus`/`designViewFocus` context keys)

**Interfaces:**

- Consumes: nothing.
- Produces: `design::capture::{request, done, Shot}` unchanged; `lib/design/types.ts` exports only
  `CaptureRequest = { requestId: string; root: string; frameId: string; path: string | null; ratio: number }`;
  `lib/design/activity.ts` keeps `authorColor`, `recordActivity`, `useDesignActivity`, `useTouched`,
  `FLASH_MS`, `ACTIVITY_MS`, with `ingestState` taking `{ file: string; author: string | null; touched: string[] }`
  and `rootOfFile` matching `<root>/.ava/design/canvas.json`.

- [ ] **Step 1: Update `activity.test.ts` for the v2 file name**

```ts
test('rootOfFile reads the canvas file of a folder', () => {
  expect(rootOfFile('/u/ava/sessions/shop/feat-x/.ava/design/canvas.json')).toBe('/u/ava/sessions/shop/feat-x');
  expect(rootOfFile('/u/shop/design/app.design.json')).toBeNull();
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `pnpm --filter @ava/desktop test -- activity` — Expected: FAIL (v1 regex).

- [ ] **Step 3: Delete the v1 files listed above, reduce `mod.rs`, `lib.rs`, `board.rs`, `api.ts`,
      `browserBackend.ts`, `sampleData.ts`, `commands.ts`, `App.tsx`; change `rootOfFile`'s regex to
      `/^(.*)\/\.ava\/design\/canvas\.json$/`; `DesignView` renders a `Notice` "The design canvas is being rebuilt."**

- [ ] **Step 4: Run every check of "Done means"** — Expected: all pass, `grep -rn "design_get\|NodeView\|sampleDesign"
  apps/desktop/src apps/desktop/src-tauri/src` finds nothing.

- [ ] **Step 5: Commit**

```bash
git add -A apps/desktop
git commit -m "🔥 design: remove v1's node engine, panels and sample design"
```

---

### Task 2: The canvas model, its changes and its layout (Rust, pure)

**Files:**

- Create: `apps/desktop/src-tauri/src/design/canvas.rs` (model, presets, validation)
- Create: `apps/desktop/src-tauri/src/design/edit.rs` (changes, `apply_batch`)
- Create: `apps/desktop/src-tauri/src/design/layout.rs` (placement of new frames, twins, sections)
- Modify: `apps/desktop/src-tauri/src/design/mod.rs` (`pub mod canvas; pub mod edit; pub mod layout;`)
- Test: inline `#[cfg(test)] mod tests` in each file

**Interfaces:**

- Produces (all `#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]`, `#[serde(rename_all = "camelCase")]`;
  `Option`s `#[serde(default, skip_serializing_if = "Option::is_none")]`, bools `#[serde(default, skip_serializing_if
  = "is_false")]`, `Vec`/maps `#[serde(default)]`):
  - `canvas.rs`: `pub const CANVAS_FILE: &str = ".ava/design/canvas.json"`, `CAPTURES_DIR = ".ava/design/captures"`,
    `ASSETS_DIR = ".ava/design/assets"`, `VERSION: u32 = 1`.
    `Canvas { version: u32, background: Background, pages: Vec<Page>, picks: BTreeMap<String, String> /* section →
    frame */, comments: Vec<Comment>, proofs: Vec<Proof> }`;
    `Background { Auto, Light, Dark, Custom(String) }` serialised as the string `"auto" | "light" | "dark" | "#rrggbb"`
    (`#[serde(try_from = "String", into = "String")]`), default `Auto`;
    `Page { id, name, sections: Vec<Section>, frames: Vec<Frame>, images: Vec<ImageRef> }`;
    `Section { id, name, x: f64, y: f64, width: f64, height: f64, hidden: bool, locked: bool }`;
    `Frame { id, name, url: String, x, y, width, height: f64, z: i64, section: Option<String>, variant:
    Option<String>, twin_of: Option<String>, hidden: bool, locked: bool }`;
    `ImageRef { id, name, file: String, x, y, width, height: f64, z: i64, section: Option<String>, hidden, locked }`;
    `Rect { x, y, width, height: f64 }`;
    `Anchor { path: String, component: Option<String>, owners: Vec<String>, text: Option<String>, rect: Rect }`
    (`rect` in document coordinates);
    `Comment { id, frame: String, anchor: Option<Anchor>, capture: Option<String>, author: String, body: String, at:
    u64, replies: Vec<Reply>, resolved: bool }`; `Reply { id, author, body, at: u64 }`;
    `Proof { id, frame: String, path: Option<String>, before: String, after: Option<String>, task: Option<String>,
    comment: Option<String>, author: String, at: u64 }`;
    `pub struct Preset { pub id: &'static str, pub name: &'static str, pub width: f64, pub height: f64 }`,
    `pub const PRESETS: [Preset; 4]` = desktop "Desktop" 1440×900, laptop "Laptop" 1280×800, tablet "Tablet"
    834×1194, phone "Phone" 390×844; `pub fn preset(id: &str) -> Option<&'static Preset>`;
    `pub const DEFAULT_PRESET: &str = "desktop"`;
    `pub fn default_twin(width: f64) -> Option<&'static str>` (≥ 1024 → `"phone"`, ≤ 480 → `"desktop"`, else none);
    `impl Canvas { pub fn new() -> Canvas /* one page "Page 1" */; pub fn validate(&self) -> Result<(), String>;
    pub fn find_frame(&self, id: &str) -> Option<(usize, &Frame)>; pub fn twins_of(&self, id: &str) -> Vec<&Frame> }`.
  - `edit.rs`: `#[serde(tag = "op", rename_all = "camelCase")] pub enum Change { AddPage { page: Page }, UpdatePage {
    id, name }, RemovePage { id }, AddSection { page: String, section: Section }, UpdateSection { id, set:
    SectionPatch }, RemoveSection { id }, AddFrame { page: String, frame: Frame }, UpdateFrame { id, set: FramePatch },
    RemoveFrame { id }, AddImage { page: String, image: ImageRef }, UpdateImage { id, set: ImagePatch }, RemoveImage {
    id }, SetPick { section: String, frame: Option<String> }, AddComment { comment: Comment }, ReplyComment { id,
    reply: Reply }, ResolveComment { id, resolved: bool }, RemoveComment { id }, AddProof { proof: Proof },
    UpdateProof { id, after: Option<String>, task: Option<String> }, SetBackground { background: Background } }`;
    patches with every field optional, `section` and `variant` as `Option<Option<String>>` (absent = keep, `null` =
    clear) through a local `fn double<'de, D, T>(d: D) -> Result<Option<Option<T>>, D::Error>`;
    `pub fn apply_batch(canvas: &Canvas, changes: &[Change]) -> Result<Canvas, String>` (all or nothing, validates
    the result); `pub fn touched(changes: &[Change]) -> Vec<String>` (ids added or changed).
  - `layout.rs`: `pub const GAP: f64 = 80.0` (twin), `GROUP_GAP: f64 = 120.0` (between frame groups),
    `SECTION_PAD: f64 = 64.0`, `SECTION_GAP: f64 = 160.0`;
    `#[derive(Deserialize, Default)] #[serde(rename_all = "camelCase")] pub struct NewFrame { page, name, url:
    String, preset, width, height: Option<f64>, section, variant, twin: Option<String> /* preset id or "none" */, x,
    y: Option<f64> }` (all but `url` optional);
    `pub fn frame_changes(canvas: &Canvas, spec: &NewFrame, new_id: &mut dyn FnMut() -> String) ->
    Result<(Vec<Change>, Vec<String>), String>` (returns the changes and the new frame ids, main first);
    `pub fn section_changes(canvas: &Canvas, page: Option<&str>, name: &str, at: Option<(f64, f64)>, new_id: &mut dyn
    FnMut() -> String) -> Result<(Vec<Change>, String), String>`.

Rules `validate` enforces (each refusal names the item): unique ids across pages, sections, frames, images,
comments, replies, proofs; at least one page; `frame.section`/`image.section` on the same page; `twin_of` names a
frame of the same page that is itself no twin, and a twin's `url` equals its main's; picks name a section and a frame
in it; viewport sides 200..=4096 (frames), sections and images > 0 and ≤ 20000; `url` starts with `/`, not `//`, no
whitespace or control character, ≤ 2048 bytes; names ≤ 120 chars, variant ≤ 24, comment/reply body ≤ 10 000;
`capture`, `before`, `after` match `.ava/design/captures/<[A-Za-z0-9_-]+>.png`; `image.file` matches
`.ava/design/assets/<[A-Za-z0-9_-]+>.(png|jpg|jpeg|gif|webp|svg)`; comments and proofs name an existing frame; at
most 400 frames.

Cascades in `apply_batch`: `RemoveFrame` removes its twins, picks of it, its comments and proofs; `RemoveSection`
leaves its frames and images loose (`section: None`) and drops its pick; `RemovePage` refuses the last page and
removes what is on it (with the cascades); `UpdateFrame { url }` on a main frame sets its twins' `url` too.
Moving never moves twins here (the UI and the MCP layer move a group explicitly).

`frame_changes`: size from `preset` (default `DEFAULT_PRESET`) or `width`/`height`; twin from `twin` or
`default_twin(width)`, `"none"` for none; placement: given `x`/`y`, else in `section` to the right of its rightmost
item + `GROUP_GAP` aligned to the section's top + `SECTION_PAD`, else to the right of the page's rightmost item +
`GROUP_GAP` at the top-most `y` (0,0 on an empty page); the twin at `main.x + main.width + GAP`, same `y`; the
section grows (never shrinks) to hold the group + `SECTION_PAD` (an `UpdateSection` in the same batch).
`section_changes` places a section below the lowest item + `SECTION_GAP` at the left-most `x`, 1600×1100.

- [ ] **Step 1: Write the failing tests**

```rust
#[test] fn a_new_canvas_has_one_page_and_validates() { let c = Canvas::new(); assert_eq!(c.pages.len(), 1); c.validate().unwrap(); }
#[test] fn background_reads_and_writes_its_four_forms() {
    for s in ["\"auto\"", "\"light\"", "\"dark\"", "\"#26272b\""] { let b: Background = serde_json::from_str(s).unwrap(); assert_eq!(serde_json::to_string(&b).unwrap(), s); }
    assert!(serde_json::from_str::<Background>("\"red\"").is_err());
    assert!(serde_json::from_str::<Background>("\"#12345\"").is_err());
}
#[test] fn an_old_file_without_optional_fields_loads() {
    let c: Canvas = serde_json::from_str(r#"{"pages":[{"id":"p","name":"Page 1"}]}"#).unwrap();
    assert_eq!(c.background, Background::Auto); c.validate().unwrap();
}
#[test] fn validate_refuses_bad_urls_sizes_and_paths() {
    // each case: a canvas with one frame changed, the error contains the quoted text
    // url "https://evil.example/x" → "must be a path", url "//x" → "must be a path", width 100 → "200",
    // capture "../../.ssh/id_rsa" → ".ava/design/captures", image file "/etc/passwd" → ".ava/design/assets",
    // duplicate id "f1" on a section and a frame → "f1"
}
#[test] fn twins_follow_their_main_url_and_go_with_it() {
    // main f1 + twin f2 (twin_of f1): UpdateFrame{f1,url:"/cart"} → f2.url == "/cart"; RemoveFrame f1 → f2 gone,
    // comments on f1 and f2 gone, pick of f1 gone
}
#[test] fn a_twin_of_a_twin_is_refused() { /* AddFrame twin_of = an existing twin → Err containing "twin" */ }
#[test] fn a_failing_change_leaves_the_batch_unapplied() {
    let c = Canvas::new(); let before = c.clone();
    let r = apply_batch(&c, &[add_frame("f1"), Change::RemoveFrame { id: "nope".into() }]);
    assert!(r.unwrap_err().contains("nope")); assert_eq!(c, before);
}
#[test] fn patch_null_clears_and_absent_keeps() {
    // UpdateFrame set = json!({"variant": null}) clears; json!({"name": "B"}) keeps variant
}
#[test] fn removing_a_section_leaves_its_frames_loose() { /* frames' section == None, pick of the section gone */ }
#[test] fn default_frame_is_desktop_with_a_phone_twin_beside_it() {
    let (changes, ids) = frame_changes(&Canvas::new(), &NewFrame { url: "/".into(), ..Default::default() }, &mut ids()).unwrap();
    let c = apply_batch(&Canvas::new(), &changes).unwrap();
    let (main, twin) = (frame(&c, &ids[0]), frame(&c, &ids[1]));
    assert_eq!((main.width, main.height), (1440.0, 900.0));
    assert_eq!((twin.width, twin.height, twin.twin_of.as_deref()), (390.0, 844.0, Some(ids[0].as_str())));
    assert_eq!((twin.x, twin.y), (main.x + 1440.0 + GAP, main.y));
}
#[test] fn a_phone_frame_gets_a_desktop_twin_and_none_means_none() { /* preset phone → twin 1440×900; twin "none" → 1 id */ }
#[test] fn frames_added_to_a_section_go_right_and_grow_it() {
    // section at (0,0,1600,1100), add 2 default frames: second group's x = first twin's right + GROUP_GAP;
    // section width ≥ rightmost right + SECTION_PAD; height never shrinks
}
#[test] fn sections_stack_below_the_content() { /* second section y == first.y + first.height + SECTION_GAP */ }
```

- [ ] **Step 2: Run them to see them fail** — `CARGO_TARGET_DIR=target/check cargo test -p ava design::` → FAIL (no
      modules).

- [ ] **Step 3: Implement `canvas.rs`, `edit.rs`, `layout.rs` with the signatures above.**

- [ ] **Step 4: Run them to see them pass** — same command → PASS; clippy clean.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src-tauri/src/design
git commit -m "✨ design: the canvas model, its changes and where new frames go"
```

---

### Task 3: The canvas file, its history, captures and assets (Rust)

Adapted from v1's `docs.rs` (read it with `git show 27a9aba:apps/desktop/src-tauri/src/design/docs.rs`): same
hash-based sync, broken-file handling, atomic temp-file rename, capped linear history, `on disk` batches and
emit-after-change. Difference: each history entry keeps the canvas **before and after** the batch (the history is
linear and the file small, so the "before" is the exact inverse), so no diff module is needed.

**Files:**

- Create: `apps/desktop/src-tauri/src/design/open.rs` (`Canvases`)
- Create: `apps/desktop/src-tauri/src/design/media.rs` (captures, thumbnails, assets, exports)
- Modify: `apps/desktop/src-tauri/src/design/capture.rs` (request by root/frame/path; payload below)
- Modify: `apps/desktop/src-tauri/src/design/mod.rs` (commands), `src-tauri/src/lib.rs` (manage `Canvases`, register)
- Modify: `apps/desktop/src-tauri/src/isolation.rs:476-500` (`exclude` becomes `pub(crate) fn exclude_entry(worktree:
  &Path, entry: &str)`; `.env.ava` calls it)

**Interfaces:**

- Consumes: Task 2's `Canvas`, `Change`, `apply_batch`, `touched`, `NewFrame`, `frame_changes`.
- Produces:
  - `open.rs`: `pub const EVENT: &str = "ava://design-canvas"`; `HISTORY_CAP = 200`; `ON_DISK = "on disk"`;
    `#[derive(Default)] pub struct Canvases(Mutex<HashMap<PathBuf, Open>>)` keyed by root folder;
    `#[derive(Serialize, Clone)] #[serde(rename_all = "camelCase")] pub struct CanvasState { root: String, file:
    String, exists: bool, revision: u64, canvas: Canvas, broken: Option<String>, can_undo: bool, can_redo: bool,
    author: Option<String>, label: Option<String>, touched: Vec<String> }`;
    `HistoryItem { author, label, at: u64, undone: bool }`;
    `impl Canvases { pub fn open(&self, root: &Path) -> Result<CanvasState>; pub fn apply(&self, app:
    Option<&AppHandle>, root: &Path, author: &str, label: &str, changes: Vec<Change>) -> Result<CanvasState>; pub fn
    undo(&self, app, root) -> Result<CanvasState>; pub fn redo(..); pub fn refresh(&self, app, root) ->
    Result<CanvasState>; pub fn history(&self, root: &Path) -> Vec<HistoryItem> }`;
    `pub fn ui_root(store: &Store, project_id: &str) -> Result<PathBuf>` (`crate::repos::focus(..)?.root`, as v1);
    `pub fn root_for(store: &Store, project_id: &str, branch: Option<&str>) -> Result<PathBuf>` (v1's, unchanged).
    A missing file opens as `Canvas::new()` with `exists: false` and is written by the first batch, which also calls
    `isolation::exclude_entry(root, ".ava/")`.
  - `media.rs`: `pub fn save_capture(root: &Path, png: &[u8], stem: &str) -> Result<String>` (checks the PNG
    signature, writes `.ava/design/captures/<stem>-<8 hex>.png`, returns the relative path);
    `pub fn save_thumbnail(root, frame_id: &str, png) -> Result<String>` (`thumb-<frame_id>.png`, overwritten, never
    in the canvas file); `pub fn save_asset(root, bytes: &[u8], name: &str) -> Result<String>` (sniffs png/jpeg/gif/
    webp by magic bytes and svg by `<svg`, ≤ 20 MB, file `<sha256 first 12 hex>.<ext>`, same bytes = same file);
    `pub fn asset_from_path(root, source: &Path, home: &Path) -> Result<String>` (source must be under `home`);
    `pub fn read(root, relative: &str) -> Result<(Vec<u8>, &'static str)>` (only under the two dirs, no `..`);
    `pub fn data_url(root, relative) -> Result<String>`; `pub fn export_png(png: &[u8], name: &str, downloads: &Path)
    -> Result<PathBuf>` (unique `name.png`, `name 2.png`…).
  - `capture.rs`: `pub fn request(app: &AppHandle, root: &Path, frame: &str, path: Option<&str>, ratio: f64, timeout:
    Duration) -> Result<Shot>` emits `ava://design-capture` with `{ requestId, root, frameId, path, ratio }`.
  - Commands (`mod.rs`, all `project_id: String`, root from `ui_root`; `root: String` is the root the UI shows, refused
    with "The design changed under you — reopen it." when it moved): `design_canvas_open(project_id) -> CanvasState`,
    `design_canvas_apply(project_id, root, label, changes: Vec<Change>) -> CanvasState`, `design_canvas_undo(project_id,
    root)`, `design_canvas_redo(project_id, root)`, `design_canvas_refresh(project_id) -> CanvasState`,
    `design_canvas_history(project_id) -> Vec<HistoryItem>`, `design_frame_add(project_id, root, spec: NewFrame) ->
    CanvasState` (author `you`), `design_media_save(request: tauri::ipc::Request) -> String` (raw body; headers
    `project`, `kind` = `capture|thumbnail|asset`, `frame`, `name`, percent-encoded as `terminal_stage_drop`'s),
    `design_media_url(project_id, file) -> String`, `design_pick_image(project_id) -> Option<String>`
    (`folders::choose_image`), `design_asset_from_path(project_id, path) -> String`, `design_export_png(request) ->
    String` (raw PNG, header `name`; writes to `~/Downloads`), `design_capture_done` (kept).

- [ ] **Step 1: Write the failing tests** (scratch folders as v1's tests did)

```rust
#[test] fn the_first_batch_writes_the_file_and_undo_restores() {
    // open on an empty folder → exists false; apply AddFrame → file exists, parses, can_undo; undo → canvas == new(), can_redo
}
#[test] fn history_is_capped_at_200() {}
#[test] fn an_edit_on_disk_becomes_an_undoable_batch_by_on_disk() {
    // write the file by hand with a renamed frame; refresh → author "on disk", label "Edited the file"; undo → old name, file rewritten
}
#[test] fn a_broken_file_keeps_the_last_good_canvas_and_blocks_writes() {
    // write "{ half"; refresh → broken Some("… can't be read: …"), canvas unchanged; apply → Err(broken); file bytes unchanged
}
#[test] fn a_deleted_file_is_broken_and_never_written_back() {}
#[test] fn writes_are_atomic_and_pretty_with_a_trailing_newline() { /* no .tmp left; ends with "}\n" */ }
#[test] fn media_paths_never_leave_the_design_folders() {
    // read(root, "../x"), read(root, ".ava/design/../../etc/passwd"), read(root, "/etc/passwd") → Err
}
#[test] fn a_capture_must_be_a_png_and_an_asset_an_image() { /* save_capture(b"GIF89a…") Err; save_asset(b"hello") Err */ }
#[test] fn the_same_image_twice_is_one_asset() {}
#[test] fn assets_from_outside_home_are_refused() {}
#[test] fn ava_folder_is_excluded_once() {
    // git init a scratch repo; first apply → .git/info/exclude contains ".ava/" exactly once after two applies
}
```

- [ ] **Step 2: Run them to see them fail** — `CARGO_TARGET_DIR=target/check cargo test -p ava design::open
  design::media` → FAIL.

- [ ] **Step 3: Implement `open.rs`, `media.rs`, the `capture.rs` change, `exclude_entry`, the commands and their
      registration in `lib.rs`.**

- [ ] **Step 4: Run them to see them pass**, then the full Rust checks.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src-tauri/src
git commit -m "✨ design: the canvas file with its history, captures and image assets"
```

---

### Task 4: The design server

**Files:**

- Create: `apps/desktop/src-tauri/src/design/server.rs`
- Modify: `apps/desktop/src-tauri/src/store.rs:104` (`Project` gets `#[serde(default)] pub design_server:
  Option<crate::design::server::DesignServerConfig>`)
- Modify: `apps/desktop/src-tauri/src/scripts.rs:52` (`fn scripts` → `pub(crate) fn scripts`)
- Modify: `apps/desktop/src-tauri/src/status.rs:594-640` (`pub(crate) fn ports_under(ports: &[Port], folder: &Path)
  -> Vec<u16>` and `pub(crate) fn listening_under(folder: &Path) -> Vec<u16>`)
- Modify: `apps/desktop/src-tauri/src/terminal.rs:301-495,577-588` (`terminal_open` gains `design_server:
  Option<bool>`; the reader feeds `server::output`, the end calls `server::exited`; `Terminals::close(&self, id)`
  holds `terminal_close`'s body)
- Modify: `apps/desktop/src-tauri/src/sessions.rs:643` (`remove_session` calls `server::stop_folder` first)
- Modify: `apps/desktop/src-tauri/src/design/mod.rs`, `lib.rs` (state `Servers`, commands)

**Interfaces:**

- Consumes: `scripts::scripts`, `isolation::env_for`, `status::listening_under`, `Terminals::close`, Task 6's
  `proxy::start` (until Task 6 lands, `Running` is reached without a proxy: `proxy: None`).
- Produces:
  - `#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)] #[serde(rename_all = "camelCase")] pub struct
    DesignServerConfig { pub command: String, #[serde(default)] pub dir: String, #[serde(default)] pub url:
    Option<String> }`;
  - `#[derive(Serialize, Clone, Copy, PartialEq, Debug)] #[serde(rename_all = "camelCase")] pub enum ServerState {
    Stopped, Starting, Running, Exited }`;
  - `#[derive(Serialize, Clone, Debug)] #[serde(rename_all = "camelCase")] pub struct ServerStatus { state, folder:
    String, command: String, upstream: Option<String>, proxy: Option<String>, terminal: Option<u32>, log:
    Vec<String> /* last 40 */, error: Option<String>, exit_code: Option<i32> }`;
  - `pub struct Upstream { pub host: String, pub port: u16 }` with `pub fn origin(&self) -> String`
    (`http://host:port`) and `pub fn authority(&self) -> String`;
  - pure: `pub fn guess(root: &Path) -> Option<DesignServerConfig>` (the `dev` script of the root package, else of
    the first package whose dependencies name `next`, `vite`, `react-scripts`, `astro`, `@remix-run/dev`, `nuxt`,
    `@sveltejs/kit`; else `start`; `command` = `Script::command`, `dir` = `Script::dir`);
    `pub fn strip_ansi(s: &str) -> String`; `pub fn sniff_url(line: &str) -> Option<String>`;
    `pub fn parse_upstream(url: &str) -> Result<Upstream, String>`; `pub fn upstream_for(config:
    &DesignServerConfig, sniffed: Option<&str>, env_port: Option<u16>, listening: &[u16]) -> Option<String>` (order:
    `config.url`, sniffed, the session's `PORT` from `isolation::env_for`, the lowest port listened under the
    folder); `pub struct LogBuffer` with `feed(&mut self, bytes: &[u8]) -> Vec<String>` (new complete lines, ANSI
    stripped, `\r` progress lines collapsed, keeps 400) and `last(&self, n: usize) -> Vec<String>`;
  - registry: `#[derive(Default)] pub struct Servers(Mutex<HashMap<PathBuf, Server>>)`;
    `pub fn start(app: &AppHandle, project_id: &str, folder: &Path) -> Result<ServerStatus>` (emits
    `DESIGN_SERVER_RUN = "design-server-run"` with `{ projectId, folder, command, dir, action: "start" }`, state
    `Starting`); `pub fn attach(app, cwd: &Path, terminal: u32)`; `pub fn output(app, cwd, bytes: &[u8])`;
    `pub fn exited(app, cwd, code: Option<u32>)` (the terminal's `cwd` is `folder/dir`: these resolve the server
    whose folder contains it, the longest match); `pub fn stop(app, folder) -> ServerStatus`; `pub fn
    stop_folder(app, folder)`; `pub fn status(app, folder) -> ServerStatus`; every state change emits
    `ava://design-server` with the `ServerStatus`. A probe thread per starting server connects to the upstream every
    1 s (300 ms timeout); success → `proxy::start` → `Running`; 180 s without answer → error "No answer from <url>
    after 3 minutes."; the port fallback (`listening_under`) is tried after 15 s without a sniffed URL.
  - Commands: `design_server_config(project_id) -> DesignServerConfig` (stored, else guessed, else empty),
    `design_server_set_config(project_id, config)`, `design_server_start(project_id) -> ServerStatus`,
    `design_server_stop(project_id) -> ServerStatus`, `design_server_status(project_id) -> ServerStatus` (folder =
    `open::ui_root`).

- [ ] **Step 1: Write the failing tests**

```rust
#[test] fn sniffs_the_local_url_of_common_dev_servers() {
    assert_eq!(sniff_url("  ➜  Local:   http://localhost:5173/").as_deref(), Some("http://localhost:5173"));
    assert_eq!(sniff_url("   - Local:        http://localhost:3000").as_deref(), Some("http://localhost:3000"));
    assert_eq!(sniff_url("┃ Local    http://localhost:4321/").as_deref(), Some("http://localhost:4321"));
    assert_eq!(sniff_url("\u{1b}[32m  Local:\u{1b}[39m http://127.0.0.1:8080/").as_deref(), Some("http://127.0.0.1:8080"));
    assert_eq!(sniff_url("Server listening on http://0.0.0.0:8000").as_deref(), Some("http://localhost:8000"));
    assert_eq!(sniff_url("ready on http://[::]:3000").as_deref(), Some("http://localhost:3000"));
    assert_eq!(sniff_url("  ➜  Network: http://192.168.1.4:5173/"), None);
    assert_eq!(sniff_url("compiled in 1.2s"), None);
}
#[test] fn parse_upstream_accepts_http_and_refuses_https() {
    assert_eq!(parse_upstream("localhost:3000").unwrap().origin(), "http://localhost:3000");
    assert_eq!(parse_upstream("http://myapp.test:8080/app").unwrap().authority(), "myapp.test:8080");
    assert_eq!(parse_upstream("http://localhost").unwrap().port, 80);
    assert!(parse_upstream("https://localhost:3000").unwrap_err().contains("without HTTPS"));
}
#[test] fn upstream_prefers_the_setting_then_the_log_then_the_session_port() {}
#[test] fn guesses_the_dev_script_of_a_next_or_vite_app() {
    // scratch: package.json {"scripts":{"dev":"next dev"},"dependencies":{"next":"15"}} + pnpm-lock.yaml
    // → command == scripts(root)'s dev Script.command, dir == ""; monorepo apps/web → dir "apps/web"; none → None
}
#[test] fn the_log_keeps_whole_lines_and_the_last_400() {}
#[test] fn an_exited_server_reports_its_code_and_last_lines() {
    // Server in Starting, feed "Error: Cannot find module 'next'\n", exited(Some(1)) →
    // state Exited, exit_code Some(1), log.last() contains "Cannot find module", error None
}
#[test] fn ports_under_keeps_the_folder_s_own_processes() { /* status.rs: two Ports, one cwd under folder → [that port] */ }
#[test] fn an_old_project_without_a_design_server_loads() { /* store.rs */ }
```

- [ ] **Step 2: Run them to see them fail** — `CARGO_TARGET_DIR=target/check cargo test -p ava design::server status::`.

- [ ] **Step 3: Implement `server.rs`, the store field, `scripts`/`status`/`terminal`/`sessions` hooks, commands.**

- [ ] **Step 4: Run them to see them pass**, then the full Rust checks.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src-tauri/src
git commit -m "✨ design: the design server, run in a session terminal and found by its port"
```

---

### Task 5: The proxy's rewriting (Rust, pure)

**Files:**

- Create: `apps/desktop/src-tauri/src/design/proxy/rewrite.rs`
- Create: `apps/desktop/src-tauri/src/design/proxy/mod.rs` (only `pub mod rewrite;` here; Task 6 fills it)
- Modify: `apps/desktop/src-tauri/src/design/mod.rs` (`pub mod proxy;`)

**Interfaces:**

- Consumes: Task 4's `Upstream`.
- Produces (`rewrite.rs`): `pub const AGENT_PATH: &str = "/__ava/frame-agent.js"`, `HEALTH_PATH = "/__ava/health"`,
  `pub const AGENT_TAG: &str = r#"<script src="/__ava/frame-agent.js" data-ava-frame-agent></script>"#`,
  `HEAD_LIMIT: usize = 64 * 1024`, `SEARCH_WINDOW: usize = 64 * 1024`;
  `pub struct Head { pub first: String /* request or status line */, pub headers: Vec<(String, String)> }` with
  `fn get(&self, name) -> Option<&str>` (case-insensitive), `fn set`, `fn remove`, `fn to_bytes(&self) -> Vec<u8>`;
  `pub fn parse_head(bytes: &[u8]) -> Result<Option<(Head, usize)>, String>` (`None` = incomplete; error past
  `HEAD_LIMIT`); `pub fn method(head: &Head) -> &str`, `pub fn target(head: &Head) -> &str`, `pub fn status(head:
  &Head) -> u16`; `pub fn is_upgrade(head: &Head) -> bool`;
  `pub fn upstream_request(head: &Head, upstream: &Upstream, proxy_origin: &str) -> Head` (Host = upstream
  authority; `Origin` and `Referer` with the proxy origin rewritten to the upstream's; `Accept-Encoding: identity`;
  non-upgrade requests get `Connection: close`; upgrades keep `Connection: Upgrade` and `Upgrade`; hop-by-hop
  headers `Keep-Alive`, `Proxy-Connection`, `TE`, `Trailer` dropped);
  `pub fn should_inject(request: &Head, response: &Head) -> bool` (GET, 200–299 but 204, `Content-Type` starts with
  `text/html`, no `Content-Encoding` or `identity`);
  `pub fn downstream_response(head: &Head, upstream: &Upstream, proxy_origin: &str, inject: bool) -> Head` (drops
  `X-Frame-Options`, `Content-Security-Policy`, `Content-Security-Policy-Report-Only`; `Location` on the upstream
  origin (or `localhost`/`127.0.0.1` with its port) rewritten to the proxy origin; `Set-Cookie` loses a `Domain=`
  attribute naming `localhost` or `127.0.0.1`; when `inject`: `Content-Length` removed, `Transfer-Encoding:
  chunked`, `Cache-Control: no-store`);
  `pub struct Injector` with `pub fn new() -> Self`, `pub fn push(&mut self, bytes: &[u8]) -> Vec<u8>`, `pub fn
  finish(&mut self) -> Vec<u8>`: holds bytes until it finds, case-insensitively, the end of `<head …>` (inserts after
  it), else the first `<script`, `<link` or `<body` (inserts before), else past `SEARCH_WINDOW` or at `finish` inserts
  after a leading `<!doctype …>` (or at the start); injects exactly once, then passes bytes through;
  `pub struct ChunkedDecoder` with `pub fn push(&mut self, bytes: &[u8]) -> Result<Vec<u8>, String>` and `pub fn
  done(&self) -> bool`; `pub fn chunk(bytes: &[u8]) -> Vec<u8>`; `pub const LAST_CHUNK: &[u8] = b"0\r\n\r\n"`.

- [ ] **Step 1: Write the failing tests**

```rust
#[test] fn parses_a_head_in_pieces() { /* first 10 bytes → Ok(None); full → (head, consumed == head length) */ }
#[test] fn upstream_request_rewrites_host_origin_and_encoding() {
    // GET /src/main.tsx, Host 127.0.0.1:51000, Origin http://127.0.0.1:51000, Referer http://127.0.0.1:51000/cart,
    // Accept-Encoding gzip, br → Host localhost:5173, Origin http://localhost:5173, Referer http://localhost:5173/cart,
    // Accept-Encoding identity, Connection close
}
#[test] fn an_upgrade_keeps_its_connection_headers() { /* Upgrade: websocket, Connection: Upgrade kept, Host rewritten */ }
#[test] fn strips_framing_and_csp_headers() {
    // X-Frame-Options DENY, CSP "frame-ancestors 'none'; script-src 'nonce-x' 'strict-dynamic'", CSP-Report-Only → all gone
}
#[test] fn rewrites_redirects_and_cookie_domains_to_the_proxy() {
    // Location http://localhost:5173/login → http://127.0.0.1:51000/login; Location https://accounts.example.com/x kept;
    // Set-Cookie "sid=1; Domain=localhost; Path=/" → "sid=1; Path=/"
}
#[test] fn injected_responses_are_chunked_and_uncached() {}
#[test] fn compressed_html_is_not_injected() { /* Content-Encoding gzip → should_inject false; br → false; identity → true */ }
#[test] fn only_successful_html_gets_the_tag() { /* 304, 204, text/css, HEAD → false */ }
#[test] fn injector_streams_and_injects_once() {
    let mut i = Injector::new();
    let mut out = i.push(b"<!doctype html><html><he");
    out.extend(i.push(b"ad lang=\"en\"><title>x</title></head><body><head>"));
    out.extend(i.finish());
    let s = String::from_utf8(out).unwrap();
    assert_eq!(s.matches(AGENT_TAG).count(), 1);
    assert!(s.starts_with(&format!("<!doctype html><html><head lang=\"en\">{AGENT_TAG}<title>")));
}
#[test] fn injector_without_head_goes_before_the_first_script_or_after_the_doctype() {}
#[test] fn injector_does_not_hold_a_huge_page() { /* 200 KiB without tags: push returns bytes after SEARCH_WINDOW, tag after doctype */ }
#[test] fn chunked_decoder_handles_split_sizes_extensions_and_trailers() {}
```

- [ ] **Step 2: Run them to see them fail** — `CARGO_TARGET_DIR=target/check cargo test -p ava design::proxy`.

- [ ] **Step 3: Implement `rewrite.rs`.**

- [ ] **Step 4: Run them to see them pass.**

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src-tauri/src/design
git commit -m "✨ design: the proxy's header rewriting and streamed script injection"
```

---

### Task 6: The proxy server and the frame CSP

**Files:**

- Modify: `apps/desktop/src-tauri/src/design/proxy/mod.rs`
- Modify: `apps/desktop/src-tauri/src/design/server.rs` (start the proxy on `Running`, drop it on stop/exit)
- Modify: `apps/desktop/src-tauri/tauri.conf.json:33` (CSP gains `frame-src 'self' http://127.0.0.1:*`)
- Create: `apps/desktop/src-tauri/resources/frame-agent.js` (placeholder `/* ava-frame/1 */` until Task 8 builds it)

**Interfaces:**

- Consumes: Task 5's `rewrite::*`, Task 4's `Upstream`.
- Produces: `pub const FRAME_AGENT_JS: &str = include_str!(concat!(env!("CARGO_MANIFEST_DIR"),
  "/resources/frame-agent.js"))`; `pub struct Proxy { pub port: u16, .. }` (`Drop` stops the listener: a stop flag
  and a connection to itself); `pub fn start(upstream: Upstream, explain: Arc<dyn Fn() -> String + Send + Sync>) ->
  Result<Proxy, String>` (binds `127.0.0.1:0`; `explain` gives the sentence for the 502 page: the server's state,
  exit code and last 12 log lines); `pub fn origin(port: u16) -> String`.
  Behaviour, a thread per client connection, keep-alive across requests: Host other than `127.0.0.1:<port>` or
  `localhost:<port>` → `421`; an absolute-form target (`GET http://…`) → `400` (never an open proxy); `AGENT_PATH` →
  the script, `application/javascript`, `no-store`; `HEALTH_PATH` → `200` when the upstream accepts a connection,
  else `503`; anything else → a fresh upstream connection (3 s connect timeout), the rewritten head, the request body
  (`Content-Length` or chunked, copied as is), the response head rewritten, the body streamed (injected through
  `Injector` when `should_inject`, de-chunked if needed and re-chunked); a `101` answer to an upgrade → the two sockets
  copied both ways on two threads until either closes; upstream unreachable → `502` HTML page titled "The dev server
  isn't answering" with `explain()` and a script that polls `HEALTH_PATH` every 2 s and reloads when it answers.

- [ ] **Step 1: Write the failing integration tests** (a fake upstream on `127.0.0.1:0` in a thread, a client
      `TcpStream`)

```rust
#[test] fn html_is_injected_once_and_blockers_are_gone() {}
#[test] fn chunked_html_is_injected_while_streaming() {
    // upstream sends head + first chunk "<html><head>" then waits 500 ms before the rest:
    // the client reads the tag before the upstream sends the rest (read with a 300 ms timeout succeeds)
}
#[test] fn gzip_html_passes_through_untouched() { /* body bytes identical, Content-Encoding gzip kept, no tag */ }
#[test] fn the_upstream_sees_identity_and_its_own_host() {}
#[test] fn websocket_upgrade_is_tunnelled() { /* upstream answers 101 then echoes; client writes b"ping" reads b"ping" */ }
#[test] fn upstream_down_answers_a_retrying_502_page() { /* body contains "isn't answering", the explain text, HEALTH_PATH */ }
#[test] fn another_host_is_refused() { /* Host: evil.example → 421 */ }
#[test] fn two_requests_on_one_connection_are_both_answered() {}
#[test] fn the_bundled_frame_agent_speaks_the_protocol() { assert!(FRAME_AGENT_JS.contains("ava-frame/1")); }
```

- [ ] **Step 2: Run them to see them fail** — `CARGO_TARGET_DIR=target/check cargo test -p ava design::proxy`.

- [ ] **Step 3: Implement `proxy/mod.rs`, start/stop it from `server.rs`, add `frame-src` to the CSP.**

- [ ] **Step 4: Run them to see them pass**, then the full Rust checks.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src-tauri
git commit -m "✨ design: a local proxy that frames the dev server, HMR included"
```

---

### Task 7: The frame protocol and the frame agent's pure logic (TS)

**Files:**

- Create: `apps/desktop/src/lib/design/protocol.ts` (+ `protocol.test.ts`)
- Create: `apps/desktop/src/frameAgent/facts.ts` (+ `facts.test.ts`), `frameAgent/overlay.ts` (+ test),
  `frameAgent/capture.ts` (+ test)

**Interfaces:**

- Consumes: nothing (the selector and React-fiber ideas come from `src/lib/annotator.js`: port `selectorFor`,
  `componentName`, `stackSource`, `framework` and its `SKIPPED_COMPONENTS` to typed functions; the annotator itself
  stays as is).
- Produces:
  - `protocol.ts`: `export const PROTOCOL = 'ava-frame/1'`; `export const FRAME_NAME_PREFIX = 'ava-frame:'`;
    `export type FrameRect = { x: number; y: number; width: number; height: number }`;
    `export type ElementFacts = { path: string; tag: string; component: string | null; owners: string[]; source:
    string | null; text: string | null; rect: FrameRect /* viewport */; docRect: FrameRect /* document */; classes:
    string[]; layout: { display: string; position: string; flexDirection: string; gap: string; padding: string;
    margin: string; gridTemplateColumns: string; justifyContent: string; alignItems: string }; attributes:
    Record<string, string> }`;
    `export type CaptureTarget = { kind: 'frame' } | { kind: 'element'; path: string }`;
    `export type CanvasMessage = { protocol: typeof PROTOCOL; frameId: string } & ({ type: 'hover'; x: number; y:
    number } | { type: 'clearHover' } | { type: 'select'; x: number; y: number; additive: boolean } | { type:
    'selectPath'; path: string } | { type: 'clearSelection' } | { type: 'zoom'; zoom: number } | { type: 'mode';
    mode: 'select' | 'interact' | 'comment' } | { type: 'track'; anchors: { id: string; path: string }[] } | { type:
    'capture'; requestId: string; target: CaptureTarget; ratio: number })`;
    `export type FrameMessage = { protocol: typeof PROTOCOL; frameId: string } & ({ type: 'ready'; url: string;
    title: string; react: boolean } | { type: 'hovered'; facts: ElementFacts | null } | { type: 'selected'; facts:
    ElementFacts | null; additive: boolean } | { type: 'scroll'; x: number; y: number } | { type: 'anchors'; rects:
    Record<string, FrameRect | null> } | { type: 'navigated'; url: string } | { type: 'error'; message: string } | {
    type: 'captured'; requestId: string; png: string /* base64 */; width: number; height: number } | { type:
    'captureFailed'; requestId: string; reason: string } | { type: 'key'; key: 'Escape' })`;
    `export function parseFrameMessage(data: unknown): FrameMessage | null`; `export function
    parseCanvasMessage(data: unknown): CanvasMessage | null`; `export function frameName(frameId: string): string`;
    `export function frameIdFromName(name: string): string | null`.
  - `facts.ts`: `export type NodeLike` (the few DOM members used: `tagName`, `id`, `classList`, `parentElement`,
    `children`, `getAttribute`, `textContent`, React's `__reactFiber$…` keys); `export function cssPath(el: NodeLike,
    unique: (selector: string) => boolean): string`; `export type FiberLike = { type?: unknown; elementType?: unknown;
    return?: FiberLike | null; _debugSource?: { fileName: string; lineNumber: number }; _debugStack?: { stack?: string }
    }`; `export function componentChain(fiber: FiberLike | null, max = 6): { component: string | null; owners:
    string[]; source: string | null }`; `export function fallbackComponent(el: NodeLike): string | null` (nearest
    `data-component`); `export function textOf(el: NodeLike, max = 120): string | null`; `export function
    stableClasses(classes: string[]): string[]` (drops hashed/generated names).
  - `overlay.ts`: `export function outline(rect: FrameRect, zoom: number): { left: number; top: number; width: number;
    height: number; border: number }` (`border = 1 / zoom`, so 1 screen px at any zoom).
  - `capture.ts`: `export function captureScale(width: number, height: number, ratio: number, maxSide = 4096): number`;
    `export function cannotCapture(box: { width: number; height: number; display: string; visibility: string }):
    string | null`.

- [ ] **Step 1: Write the failing tests**

```ts
test('parseFrameMessage accepts its own protocol and nothing else', () => {
  expect(parseFrameMessage({ protocol: 'ava-frame/1', frameId: 'f1', type: 'scroll', x: 0, y: 120 })).toEqual({
    protocol: 'ava-frame/1',
    frameId: 'f1',
    type: 'scroll',
    x: 0,
    y: 120,
  });
  expect(parseFrameMessage({ protocol: 'ava-frame/2', frameId: 'f1', type: 'scroll', x: 0, y: 0 })).toBeNull();
  expect(parseFrameMessage({ protocol: 'ava-frame/1', frameId: 'f1', type: 'scroll', x: '0', y: 0 })).toBeNull();
  expect(parseFrameMessage({ protocol: 'ava-frame/1', type: 'ready', url: '/', title: '', react: true })).toBeNull();
  expect(parseFrameMessage('webpackHotUpdate')).toBeNull();
});
test('frame names carry the frame id', () => {
  expect(frameIdFromName(frameName('f1'))).toBe('f1');
  expect(frameIdFromName('stripe-iframe')).toBeNull();
});
test('componentChain names the component and its owners, skipping wrappers', () => {
  // fiber: host div → PayButton → Provider → CheckoutForm → Root ; → { component: 'PayButton', owners: ['CheckoutForm'] }
});
test('componentChain reads a React 19 owner stack as the source', () => {
  // _debugStack.stack "Error\n at PayButton (http://127.0.0.1:51000/src/checkout/PayButton.tsx?t=1:12:9)" → source 'src/checkout/PayButton.tsx:12'
});
test('a page without React has no component but a data-component fallback', () => {
  expect(componentChain(null)).toEqual({ component: null, owners: [], source: null });
});
test('cssPath prefers a stable id, then stable classes, then nth-of-type, and is unique', () => {});
test('the outline stays one screen pixel at any zoom', () => {
  expect(outline({ x: 10, y: 20, width: 100, height: 40 }, 0.25).border).toBe(4);
  expect(outline({ x: 10, y: 20, width: 100, height: 40 }, 2).border).toBe(0.5);
});
test('captureScale caps a huge page at 4096 px', () => {
  expect(captureScale(390, 844, 2)).toBe(2);
  expect(captureScale(1440, 20000, 2)).toBeCloseTo(4096 / 20000);
});
test('cannotCapture explains hidden and empty elements', () => {
  expect(cannotCapture({ width: 0, height: 0, display: 'block', visibility: 'visible' })).toBe(
    'The element has no size (0×0).',
  );
  expect(cannotCapture({ width: 10, height: 10, display: 'none', visibility: 'visible' })).toBe(
    'The element is hidden.',
  );
});
```

- [ ] **Step 2: Run them to see them fail** — `pnpm --filter @ava/desktop test -- protocol facts overlay capture`.

- [ ] **Step 3: Implement the four modules** (validation by hand per message type, no schema library).

- [ ] **Step 4: Run them to see them pass**; `pnpm check-types`, `pnpm lint`.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src/lib/design/protocol.* apps/desktop/src/frameAgent
git commit -m "✨ design: the frame protocol and how the frame agent describes an element"
```

---

### Task 8: The frame agent at work, and its bundle

**Files:**

- Create: `apps/desktop/src/frameAgent/main.ts` (the runtime, DOM only)
- Create: `apps/desktop/vite.frame-agent.config.ts`, `apps/desktop/scripts/check-frame-agent.mjs`
- Modify: `apps/desktop/package.json` (`"build:frame-agent": "vite build --config vite.frame-agent.config.ts"`,
  `"check:frame-agent": "node scripts/check-frame-agent.mjs"`, `"lint": "oxlint && pnpm check:frame-agent"`)
- Replace: `apps/desktop/src-tauri/resources/frame-agent.js` (built, committed)
- Modify: `.oxfmtrc.json`, `.oxlintrc.json` (`ignorePatterns` gain `apps/desktop/src-tauri/resources/frame-agent.js`)

**Interfaces:**

- Consumes: Task 7's protocol, `cssPath`, `componentChain`, `fallbackComponent`, `outline`, `captureScale`,
  `cannotCapture`; `html-to-image`'s `toPng`.
- Produces: the IIFE `frame-agent.js` (Vite library mode: entry `src/frameAgent/main.ts`, format `iife`, name
  `AvaFrameAgent`, `outDir` `src-tauri/resources`, `emptyOutDir: false`, minified; `FRAME_AGENT_OUT` env overrides
  `outDir` for the check script, which builds to a temp folder and fails when the bytes differ from the committed
  file: "frame-agent.js is stale: run pnpm --filter @ava/desktop build:frame-agent").
  Runtime behaviour (`main.ts`): runs once per document (`window.__avaFrameAgent`); its frame id from
  `frameIdFromName(window.name)` (no id → does nothing: the page is open outside AVA); accepts messages only from
  `window.parent` and through `parseCanvasMessage`; posts to `window.parent` with target origin `'*'` (it carries no
  secret); sends `ready` on load and `navigated` on `popstate`/`pushState`/`replaceState` (patched), `scroll`
  (rAF-throttled), `error` on `window.onerror`/`unhandledrejection` (message only, 300 chars); `hover`/`select` use
  `document.elementFromPoint(x, y)` skipping its own layer; the overlay is one `position: fixed; inset: 0;
  pointer-events: none; z-index: 2147483647` element in a closed shadow root appended to `document.documentElement`,
  re-appended by a `MutationObserver` if the page removes it, its own mutations ignored; hover = dashed accent
  outline, selection = solid outline + tag/component label + padding/margin bands, borders from `outline(rect,
  zoom)`; `mode: 'select' | 'comment'` swallows nothing (the canvas's shield takes the pointer), `mode: 'interact'`
  hides the hover box; `track` answers `anchors` on scroll, resize and DOM mutation (throttled to 100 ms);
  `capture` waits for `document.fonts.ready` and pending `<img>` (5 s), then `toPng` of the element (or of
  `document.documentElement` clipped to the viewport for a frame) at `captureScale`, with a 15 s timeout → `captured`
  or `captureFailed` ("The page took more than 15 s to capture.", `cannotCapture`'s reason, or html-to-image's
  error); `Escape` keydown posts `{ type: 'key', key: 'Escape' }`.

- [ ] **Step 1: Write the failing check** — run `pnpm --filter @ava/desktop check:frame-agent` before the script
      exists: Expected FAIL (missing script).

- [ ] **Step 2: Implement `main.ts`, the Vite config, the check script; run `pnpm --filter @ava/desktop
  build:frame-agent`.**

- [ ] **Step 3: Verify** — `pnpm --filter @ava/desktop check:frame-agent` → PASS; `CARGO_TARGET_DIR=target/check
  cargo test -p ava the_bundled_frame_agent_speaks_the_protocol` → PASS; the bundle is under 60 KB
      (`wc -c apps/desktop/src-tauri/resources/frame-agent.js`).

- [ ] **Step 4: Run every check of "Done means".**

- [ ] **Step 5: Commit**

```bash
git add apps/desktop .oxfmtrc.json .oxlintrc.json
git commit -m "✨ design: the frame agent: hover, select, overlay and captures inside the page"
```

---

### Task 9: The UI's data layer, the fake server and the Halden Store demo

**Files:**

- Rewrite: `apps/desktop/src/lib/design/types.ts`, `lib/design/events.ts`
- Create: `lib/design/useCanvas.ts`, `lib/design/frameUrl.ts` (+test), `lib/design/twins.ts` (+test),
  `lib/design/liveFrames.ts` (+test), `lib/design/frameStatus.ts` (+test), `lib/design/pins.ts` (+test),
  `lib/design/prompts.ts` (+test), `lib/design/serverRuns.ts`, `lib/design/asks.ts`, `lib/design/browserCanvas.ts`
  (+test)
- Modify: `lib/design/geometry.ts` (+ `align`, `distribute`; tests in `geometry.test.ts`)
- Modify: `apps/desktop/src/lib/api.ts`, `lib/browserBackend.ts`, `lib/sampleData.ts` (`sampleCanvas()`),
  `lib/native.ts:15-33` (`terminalOpen` gains `designServer?: boolean`), `lib/useEditor.ts:334-363`
  (`openTerminal(..., account = null, designServer = false)`, tab field `designServer?: boolean`),
  `components/TerminalPane.tsx:408` (passes it), `components/ProjectView.tsx` (drains `serverRuns` and `asks`)
- Create: `apps/desktop/public/design-demo/halden-store/{index,cart,checkout}.html`,
  `public/design-demo/halden-store/variants/checkout-{a,b,c}.html`, `public/design-demo/halden-store/store.css`

**Interfaces:**

- Consumes: Rust commands of Tasks 3–4; Task 7's protocol.
- Produces:
  - `types.ts`: TS mirrors of Task 2/3/4 types with the same camelCase names: `Background`, `Section`, `Frame`,
    `ImageRef`, `Page`, `Anchor`, `Reply`, `Comment`, `Proof`, `Canvas`, `CanvasState`, `HistoryItem`, `Change` (the
    union of the 20 `op`s), `NewFrame`, `PresetId = 'desktop' | 'laptop' | 'tablet' | 'phone'`, `PRESETS:
    Record<PresetId, { name: string; width: number; height: number }>` (same numbers as Rust), `DEFAULT_PRESET:
    PresetId = 'desktop'`, `BACKGROUNDS = { light: '#e7e7ea', dark: '#26272b' }`, `ServerState`, `ServerStatus`,
    `DesignServerConfig`, `CaptureRequest`, `ServerRun = { projectId; folder; command; dir; action: 'start' }`.
  - `api.ts`: `designCanvasOpen(projectId)`, `designCanvasApply(projectId, root, label, changes)`,
    `designCanvasUndo(projectId, root)`, `designCanvasRedo(projectId, root)`, `designCanvasRefresh(projectId)`,
    `designCanvasHistory(projectId)`, `designFrameAdd(projectId, root, spec: NewFrame)`, `designMediaSave(projectId,
    kind: 'capture' | 'thumbnail' | 'asset', bytes: Uint8Array, meta: { frame?: string; name?: string }) =>
    Promise<string>`, `designMediaUrl(projectId, file)`, `designPickImage(projectId)`, `designAssetFromPath(projectId,
    path)`, `designExportPng(bytes, name) => Promise<string>`, `designCaptureDone(requestId, png, error, width,
    height)`, `designServerConfig(projectId)`, `designServerSetConfig(projectId, config)`,
    `designServerStart(projectId)`, `designServerStop(projectId)`, `designServerStatus(projectId)`.
  - `events.ts`: `onCanvasState(listener)`, `onCaptureRequest(listener)`, `onServerStatus(listener)`,
    `onServerRun(listener)` (Tauri `listen`, else the browser fake's subscriptions).
  - `useCanvas(projectId: string, copy?: unknown) => { state: CanvasState | null; error: string | null; apply(label,
    changes): Promise<boolean>; undo(); redo(); addFrame(spec: NewFrame): Promise<string[]> }` (as v1's `useDesign`:
    state from `ava://design-canvas` events and `watchFolder` changes of `.ava/design/canvas.json`, stale states
    dropped by `revision`).
  - `useServer(projectId: string) => { status: ServerStatus | null; config: DesignServerConfig | null; start();
    stop(); setConfig(c) }`.
  - `frameUrl.ts`: `frameSrc(server: ServerStatus | null, root: string, url: string): string | null` (null unless
    `state === 'running'`, `proxy` set and `server.folder === root`); `demoSrc(url: string): string`
    (`/design-demo/halden-store` + path + `.html`, `/` → `/index.html`, the query kept); `framePath(input: string,
    upstream: string | null): string | null` (`'/checkout'`, `'checkout'` → `'/checkout'`; an absolute URL on the
    upstream origin → its path + query + hash; any other origin → null); `realUrl(server, url): string | null`
    (upstream + path, for "Open in the browser").
  - `twins.ts`: `groupOf(page: Page, id: string): string[]` (main first, then twins); `withTwins(page, ids): string[]`;
    `cloneItems(page: Page, ids: string[], offset: { x: number; y: number }, newId: () => string): Change[]`
    (sections bring their frames and images; twins keep pointing at their cloned main; a twin copied without its
    main becomes a main; `z` above the page's top).
  - `liveFrames.ts`: `pickLive(frames: Frame[], camera: Camera, viewport: Size, opts?: { max?: number /* 6 */;
    minZoom?: number /* 0.1 */; margin?: number /* 0.25 */; keep?: string[] }): Set<string>` (frames intersecting
    the viewport grown by `margin`, nearest the centre first, `keep` (selected/interacting) always live).
  - `frameStatus.ts`: `type FrameStatus = { kind: 'loading' | 'live' | 'left' | 'error'; url: string; since: number;
    message?: string }`; `nextFrameStatus(status: FrameStatus, event: { type: 'load'; at: number } | { type: 'ready';
    url: string; at: number } | { type: 'navigated'; url: string; at: number } | { type: 'tick'; at: number } | {
    type: 'error'; message: string; at: number }): FrameStatus` (`READY_MS = 5000`).
  - `pins.ts`: `pinPoint(frame: Frame, anchor: Anchor, live: FrameRect | null, scroll: { x: number; y: number }):
    Point | null` (world point at the anchor's top-right; from `live` when known, else the stored document rect minus
    scroll; null when outside the frame's viewport).
  - `prompts.ts`: `elementPrompt(frame: Frame, facts: ElementFacts, ask: string, capture: string | null): string`;
    `variantsPrompt(subject: string): string` (asks for 3 variants per surface with the `ava-design` skill).
  - `geometry.ts`: `align(rects: { id: string; rect: Rect }[], edge: 'left' | 'hcenter' | 'right' | 'top' | 'vcenter' |
    'bottom'): Record<string, Point>`; `distribute(rects, axis: 'x' | 'y'): Record<string, Point>` (equal gaps,
    first and last stay).
  - `serverRuns.ts` / `asks.ts`: module queues as `lib/memberRuns.ts` (`queueServerRun`, `takeServerRuns(projectId)`,
    `onServerRuns`; `queueAsk({ projectId, folder, prompt, title })`, `takeAsks`, `onAsks`). ProjectView drains them:
    a server run opens `editorState.openTerminal(['sh', '-c', command], 'Dev server', dir ? `${folder}/${dir}` :
    folder, null, folder, null, null, null, true)` (absolute `dir`, so a session switch in between changes nothing;
    no tab switch); an ask opens the session's agent with the prompt as `startChild` does and shows
    the Code tab.
  - `browserCanvas.ts`: in-memory `CanvasState` per project with apply/undo/redo (snapshots, refusing what Rust
    refuses for ids, urls and twins), a fake `ServerStatus` `{ state: 'running', folder: <the sample session>,
    command: 'pnpm dev', upstream: 'http://localhost:3000', proxy: 'demo', … }` that `frameSrc` maps through
    `demoSrc` when `proxy === 'demo'`; captures, assets and thumbnails kept as data URLs.
  - `sampleData.ts`: `sampleCanvas(): Canvas` for `SAMPLE_DESIGN_PROJECT` — page "Checkout"; section "Checkout · 3
    variants" with frames "A · Express" (`/variants/checkout-a`), "B · Steps" (`/variants/checkout-b`), "C · Summary
    first" (`/variants/checkout-c`), each Desktop with its Phone twin, variant labels A/B/C, B picked; section "Live"
    with `/checkout` Desktop + Phone; two open comments (Inès on B's pay button "Apple Pay first on phone, please",
    Kai on C's summary "Shipping line wraps at 390"), each with an anchor and no capture.
  - Demo pages: plain HTML + `store.css` with a 640 px breakpoint (the phone twin really re-lays out), Halden's look
    from `public/demo/store.html`, `data-component` on the meaningful elements, and
    `<script type="module" src="/src/frameAgent/main.ts"></script>` (Vite serves it in `pnpm dev:web`).

- [ ] **Step 1: Write the failing tests**

```ts
test('frameSrc refuses a server of another folder', () => {
  const s = { state: 'running', folder: '/s/feat-a', proxy: 'http://127.0.0.1:51000' } as ServerStatus;
  expect(frameSrc(s, '/s/feat-a', '/cart?x=1')).toBe('http://127.0.0.1:51000/cart?x=1');
  expect(frameSrc(s, '/s/feat-b', '/cart')).toBeNull();
  expect(frameSrc({ ...s, state: 'exited' }, '/s/feat-a', '/cart')).toBeNull();
});
test('framePath keeps the app’s own pages only', () => {
  expect(framePath('checkout', 'http://localhost:3000')).toBe('/checkout');
  expect(framePath('http://localhost:3000/a?b=1#c', 'http://localhost:3000')).toBe('/a?b=1#c');
  expect(framePath('https://stripe.com/x', 'http://localhost:3000')).toBeNull();
});
test('demoSrc maps routes to the demo pages', () => {
  expect(demoSrc('/')).toBe('/design-demo/halden-store/index.html');
  expect(demoSrc('/variants/checkout-b?step=2')).toBe('/design-demo/halden-store/variants/checkout-b.html?step=2');
});
test('a load without ready within 5 s is "left"', () => {
  let s = nextFrameStatus({ kind: 'loading', url: '/cart', since: 0 }, { type: 'load', at: 0 });
  s = nextFrameStatus(s, { type: 'tick', at: 5001 });
  expect(s.kind).toBe('left');
  expect(nextFrameStatus(s, { type: 'ready', url: '/cart', at: 6000 }).kind).toBe('live');
});
test('withTwins and cloneItems keep twins with their main', () => {});
test('pickLive keeps six frames nearest the centre and the selected one', () => {});
test('pinPoint follows the live rect and hides outside the viewport', () => {});
test('align and distribute', () => {});
test('elementPrompt names the frame, the component, the path and the capture', () => {});
test('browserCanvas applies, undoes and refuses a twin of a twin', async () => {});
test('the sample canvas validates its picks and twins', () => {});
```

- [ ] **Step 2: Run them to see them fail** — `pnpm --filter @ava/desktop test -- design`.

- [ ] **Step 3: Implement the modules, the API entries (Tauri and browser), the queues and their draining in
      `ProjectView`, the terminal flag, the demo pages.**

- [ ] **Step 4: Run them to see them pass**; `pnpm check-types`, `pnpm lint`, `pnpm format:check`; Rust checks (the
      terminal flag).

- [ ] **Step 5: Commit**

```bash
git add apps/desktop
git commit -m "✨ design: the canvas's data in the UI, and a Halden Store demo for the browser"
```

---

### Task 10: The canvas: frames live, the bottom toolbar, background, zoom and empty states

**Files:**

- Rewrite: `apps/desktop/src/components/design/DesignView.tsx`
- Create: `components/design/Canvas.tsx` (camera, world, input routing), `FrameView.tsx` (chrome, iframe or
  thumbnail, shield, status overlays), `SectionView.tsx`, `ImageRefView.tsx`, `CanvasToolbar.tsx` (bottom centre),
  `ZoomMenu.tsx`, `BackgroundMenu.tsx`, `ServerBar.tsx`, `EmptyCanvas.tsx`, `useFrameBridge.ts`
- Modify: `apps/desktop/src/lib/commands.ts` (tool and zoom commands, see below; `commands.test.ts`)

**Interfaces:**

- Consumes: Task 9's `useCanvas`, `useServer`, `frameSrc`/`demoSrc`, `pickLive`, `nextFrameStatus`, `groupOf`;
  `geometry.ts` (`Camera`, `fitCamera`, `zoomAt`, `wheelZoomFactor`, `rectToScreen`); protocol.
- Produces:
  - `type Bridge = { send(message: Omit<CanvasMessage, 'protocol' | 'frameId'>): void; on(listener: (message:
    FrameMessage) => void): () => void }`; `useFrameBridge(frameId: string, iframe: RefObject<HTMLIFrameElement>,
    origin: string | null) => Bridge & { status: FrameStatus; scroll: Point }` and a module registry `liveFrame(root:
    string, frameId: string): Bridge | null` (Task 13's capture host uses it). Messages are taken only
    when `event.source === iframe.contentWindow` and `event.origin === origin` (the proxy origin, or
    `location.origin` for the demo) and `parseFrameMessage` passes.
  - `type Tool = 'move' | 'hand' | 'frame' | 'section' | 'comment' | 'image'`; `CanvasToolbar` props `{ tool, onTool,
    interact: boolean, onInteract, zoom: number, onZoom(action: ZoomAction), background: Background, onBackground,
    framePreset: PresetId, onFramePreset }`; `type ZoomAction = 'in' | 'out' | 'fit' | 'selection' | 'actual'`.
  - Commands (in `COMMANDS`, **before** `zoomIn`/`zoomOut`/`zoomReset`, `when: DESIGN`):
    `design.tool.move` `v`, `design.tool.hand` `h`, `design.tool.frame` `f`, `design.tool.section` `s`,
    `design.tool.comment` `c`, `design.tool.image` `i`, `design.zoomActual` `shift+0`, `design.zoomFit` `shift+1`,
    `design.zoomSelection` `shift+2`, `design.zoomIn` `mod+=`, `mod+shift+=`, `mod++`, `mod+shift++`,
    `design.zoomOut` `mod+-`, `design.escape` `escape`.
    Behaviour: frames are iframes at their viewport size inside a world `div` transformed by the camera
    (`translate(x,y) scale(zoom)`), `name={frameName(id)}`, `sandbox` omitted (same as a browser tab of the app),
    `allow="clipboard-read; clipboard-write"`; each frame has a title row above it (name, variant badge "Variant B ·
    not for main" or "Live route", preset size, status dot) and a transparent **shield** over the iframe that takes
    every pointer event unless the frame is in interact mode; only `pickLive` frames mount an iframe, the others show
    their thumbnail (`designMediaUrl(thumb-<id>.png)`) or a plate with the name; a frame that goes idle is captured to
    its thumbnail first (ratio 1, through the bridge, saved with `designMediaSave(kind 'thumbnail')`); a frame whose
    status is `left` shows "This frame left the app (<host>)" with "Back to <path>"; `error` with the server's
    `exited` state shows the last log lines and "Restart"; zoom changes are sent to live frames (`{ type: 'zoom' }`);
    wheel = pan, pinch/⌘-wheel = zoom at the pointer, Space-drag and H = pan, middle-drag = pan; ⇧1 fit all, ⇧2 fit
    selection (Task 11's selection; fit all until then), ⇧0 100 %; the camera is kept per root for the session; the
    background paints the canvas area (`auto` → `var(--color-window)`, `light`/`dark` → `BACKGROUNDS`, custom → its hex)
    and a frame's box is `#ffffff`; `BackgroundMenu` offers Auto, Light grey, Dark grey and a custom colour (`<input
    type="color">`), applied with `setBackground`; the toolbar is glass, bottom centre, 8 px above the canvas's edge,
    tooltips above ("Move V"), the zoom menu shows the percentage and opens upward; `ServerBar` over the canvas shows
    the server's state, URL, Start/Stop, the command (editable, saved with `designServerSetConfig`) and "Logs" (focuses
    its terminal tab); `EmptyCanvas` (no frame on the page): "Start the dev server" with the guessed command editable,
    and "Ask an agent for 3 variants of…" (a `MarkdownEditor`, queued with `queueAsk` and `variantsPrompt`); the frame
    tool: click places the default pair (`designFrameAdd` with the toolbar's preset), drag draws a free-size frame;
    the section tool: drag draws a section. The view root has `data-command-scope="designView"`, the canvas
    `data-command-scope="design"`.

- [ ] **Step 1: Write the failing command test** (`commands.test.ts`)

```ts
test('design keys win on the canvas and change nothing elsewhere', () => {
  const on = { designFocus: true, designViewFocus: true };
  expect(commandFor(press('mod+='), on)).toBe('design.zoomIn');
  expect(commandFor(press('mod+='), {})).toBe('zoomIn');
  expect(commandFor(press('shift+1'), on)).toBe('design.zoomFit');
  expect(commandFor(press('v'), on)).toBe('design.tool.move');
  expect(commandFor(press('v'), { ...on, inputFocus: true })).toBeNull();
  expect(commandFor(press('v'), {})).toBeNull();
});
```

- [ ] **Step 2: Run it to see it fail** — `pnpm --filter @ava/desktop test -- commands`.

- [ ] **Step 3: Implement the components, the bridge and the commands.**

- [ ] **Step 4: Verify** — tests pass; `pnpm dev:web`, open Halden Store › Design: both sections show, B carries its
      star, the phone twins lay out differently from the desktops, pan/zoom/fit work, the toolbar sits bottom centre
      with tooltips above, the background menu changes only the canvas; screenshot light and dark into the scratchpad.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src
git commit -m "✨ design: live frames on the canvas, with a bottom toolbar, zoom and background"
```

---

### Task 11: Figma essentials I: select, move, resize, snap, align, copy and keys

**Files:**

- Create: `apps/desktop/src/components/design/useCanvasInput.ts` (pointer: marquee, move, ⌥-drag copy, resize,
  snapping), `components/design/useCanvasCommands.ts`, `components/design/Guides.tsx`,
  `components/design/ShortcutSheet.tsx`, `lib/design/clipboard.ts` (+test)
- Modify: `components/design/Canvas.tsx`, `FrameView.tsx`, `SectionView.tsx`, `ImageRefView.tsx`,
  `lib/commands.ts` (+test)

**Interfaces:**

- Consumes: `geometry.ts` (`snap`, `distances`, `resizeRect`, `marqueeHits`, `align`, `distribute`), `twins.ts`
  (`withTwins`, `cloneItems`), `useCanvas().apply`.
- Produces:
  - `type Selection = { page: string; ids: string[] }` (frames, sections, images; empty = none);
  - `lib/design/clipboard.ts`: `copyItems(page: Page, ids: string[]): string` (JSON with `"ava-canvas/1"`),
    `readItems(text: string): { page: Page; ids: string[] } | null`, `pasteChanges(target: Page, copied, inPlace:
    boolean, newId): Change[]` (offset +40,+40 unless in place, or unless pasted on another page); written to the
    system clipboard as text so it survives switching sessions.
  - Commands (`when: DESIGN`, before the global entries with the same chords; undo/redo `when: DESIGN_VIEW`):
    `design.undo` `mod+z`, `design.redo` `mod+shift+z`, `design.copy` `mod+c`, `design.paste` `mod+v`,
    `design.pasteInPlace` `mod+shift+v`, `design.duplicate` `mod+d`, `design.delete` `backspace`, `delete`,
    `design.selectAll` `mod+a`, `design.nudgeLeft|Right|Up|Down` `left|right|up|down`,
    `design.nudgeLeftBig|RightBig|UpBig|DownBig` `shift+left|…`, `design.shortcuts` `mod+/`, `shift+/`.
    Behaviour: click selects (a frame by its title row or its shield edge in move mode, a section by its label, an
    image anywhere), shift-click toggles, drag on empty canvas draws a marquee (`marqueeHits`), Escape clears;
    dragging moves the selection with its twins (`withTwins`), snapping to other items' edges and centres within 6
    screen px with smart guides and distance labels (`Guides.tsx`), ⌥-drag duplicates (`cloneItems`) and moves the
    copy; handles resize: frames change their viewport live (the iframe follows, the page re-lays out), sections and
    images resize, ⇧ keeps the ratio, a frame's sides clamp to 200..=4096; one batch per gesture ("Move 2 frames",
    "Resize Desktop"); nudge 1 px / 10 px; a section moved moves its frames and images; a frame dropped inside a
    section joins it (`section` set), dragged out leaves it; align (left, centre, right, top, middle, bottom) and
    distribute (horizontal, vertical) buttons in the right panel for 2+ items (Task 13's panel shows them; until then
    a strip above the selection); `ShortcutSheet` lists every `design.*` command with `shortcutLabel` plus the
    pointer gestures (Space-drag, ⌥-drag, ⇧-resize, hold Z), opened by ⌘/ or ?.

- [ ] **Step 1: Write the failing tests**

```ts
test('copy then paste offsets by 40 and keeps twins together', () => {});
test('paste in place keeps the position; pasting on another page keeps it too', () => {});
test('readItems refuses other clipboard text', () => {
  expect(readItems('hello')).toBeNull();
});
test('design.paste wins on the canvas, mod+shift+v elsewhere is unchanged', () => {
  expect(commandFor(press('mod+shift+v'), { designFocus: true })).toBe('design.pasteInPlace');
  expect(commandFor(press('mod+shift+v'), {})).not.toBe('design.pasteInPlace');
});
test('arrows nudge only on the canvas', () => {
  expect(commandFor(press('left'), {})).not.toMatch(/^design\./);
});
```

- [ ] **Step 2: Run them to see them fail.**

- [ ] **Step 3: Implement.**

- [ ] **Step 4: Verify** — tests pass; in `pnpm dev:web`: marquee two frames, ⌥-drag copies them with their twin,
      ⌘Z removes the copy, resize a Desktop frame to 900 wide and watch the demo page switch layout, ⌘C/⌘V/⌘D, ⇧⌘V,
      arrows/⇧arrows, Delete, align/distribute, ⌘/ opens the sheet; ⌘C in the Code tab still copies text.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src
git commit -m "✨ design: select, move, resize with smart guides, copy, paste and the canvas keys"
```

---

### Task 12: Figma essentials II: layers, rename, context menu, image references, interact mode

**Files:**

- Create: `apps/desktop/src/components/design/LayersPanel.tsx`, `components/design/CanvasMenu.tsx`,
  `components/design/RenameField.tsx`, `lib/design/layers.ts` (+test)
- Modify: `components/design/Canvas.tsx`, `FrameView.tsx`, `SectionView.tsx`, `ImageRefView.tsx`, `DesignView.tsx`,
  `CanvasToolbar.tsx`, `lib/commands.ts`

**Interfaces:**

- Consumes: `useCanvas().apply`, `designMediaSave(kind 'asset')`, `designPickImage`, `designAssetFromPath`, Task 11's
  selection and commands.
- Produces:
  - `layers.ts`: `type LayerRow = { id: string; kind: 'section' | 'frame' | 'image'; name: string; depth: 0 | 1 | 2;
    hidden: boolean; locked: boolean; twinOf: string | null }`; `layerRows(page: Page): LayerRow[]` (sections by
    order with their frames (twins under their main) and images by `z` descending, then loose items by `z`
    descending); `reorderChanges(page: Page, id: string, before: string | null): Change[]` (sets `z`, or moves a
    frame into/out of a section); `frontChanges(page, ids): Change[]`, `backChanges(page, ids): Change[]`.
  - Commands (`when: DESIGN`): `design.rename` `mod+r`, `design.bringToFront` `mod+alt+]`, `design.sendToBack`
    `mod+alt+[`.
  - `CanvasMenu` items (right-click on an item or the empty canvas): Copy, Paste, Duplicate, Rename, Delete, Bring
    to front, Send to back; Task 13 adds Capture PNG, Open in the browser and Comment here.
    Behaviour: the left panel lists pages (add, rename by double-click, remove but the last) and the layer rows;
    double-click a row or a title on the canvas renames inline (`RenameField`, Enter saves, Escape cancels); rows drag
    to reorder; eye and lock toggles (`hidden` items are not drawn, `locked` ones are not selected or moved on the
    canvas); image references: drop image files from Finder on the canvas (DOM `drop`, `dragDropEnabled` is false),
    paste an image (`paste` with an image item), or the I tool (`designPickImage` → `designAssetFromPath`); each becomes
    an `AddImage` at the drop point (pasted: at the viewport's centre) at its natural size capped to 1600 px wide,
    named after the file ("Pasted image" otherwise); interact mode: the toolbar toggle (and holding Z: keydown on the
    canvas turns it on, keyup off; ignored with a modifier or in a field) lifts the shields so the user clicks and
    scrolls inside the frames; the frame agent's `key: Escape` and the canvas's Escape leave it.

- [ ] **Step 1: Write the failing tests**

```ts
test('layerRows nests frames and twins under their section, top-most first', () => {});
test('reorderChanges moves a frame out of a section and above another', () => {});
test('frontChanges puts the selection above every other frame and image', () => {});
test('mod+alt+] is free outside the canvas', () => {
  expect(commandFor(press('mod+alt+]'), {})).toBeNull();
});
```

- [ ] **Step 2: Run them to see them fail.**

- [ ] **Step 3: Implement.**

- [ ] **Step 4: Verify** — tests pass; in `pnpm dev:web`: rename a frame from the canvas and from the layers, hide and
      lock a section, drop a PNG from Finder and paste one from the clipboard, right-click menus, hold Z and click a
      link inside a frame.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src
git commit -m "✨ design: layers, renaming, a context menu, image references and interact mode"
```

---

### Task 13: Elements, comments with captures, picks, proofs, export and "Ask an agent"

**Files:**

- Create: `apps/desktop/src/components/design/Inspector.tsx` (right panel), `ElementFacts.tsx`,
  `CommentComposer.tsx`, `CommentThread.tsx`, `CommentPins.tsx`, `ProofView.tsx`, `FrameCaptureHost.tsx`,
  `lib/design/captures.ts` (+test)
- Modify: `components/design/Canvas.tsx`, `FrameView.tsx`, `CanvasMenu.tsx`, `DesignView.tsx`, `src/App.tsx` (mount
  `FrameCaptureHost` where `CaptureHost` was)

**Interfaces:**

- Consumes: the bridge (`send`, `liveFrame`), `parseFrameMessage`, `ElementFacts`, `pinPoint`, `elementPrompt`,
  `queueAsk`, `designMediaSave`, `designMediaUrl`, `designExportPng`, `designCaptureDone`, `onCaptureRequest`,
  `useCanvas().apply`, `MarkdownEditor`.
- Produces:
  - `captures.ts`: `captureFrame(bridge: Bridge, target: CaptureTarget, ratio: number, timeoutMs = 20000):
    Promise<{ png: string; width: number; height: number }>` (rejects with the frame agent's reason, or "The frame
    didn't answer in 20 s."); `base64ToBytes(b64: string): Uint8Array`; `exportName(frame: Frame, facts:
    ElementFacts | null, ratio: 1 | 2): string` (`"B · Steps — PayButton@2x"`).
  - `FrameCaptureHost`: for each `ava://design-capture` request, the live frame (`liveFrame(root, frameId)`) or an
    offscreen iframe it mounts (`position: fixed; left: 0; top: 0; opacity: 0; pointer-events: none; z-index: -1`,
    at the frame's viewport size, `frameSrc` of the root's server) waits for `ready` (10 s), captures, and answers
    `designCaptureDone` (`png` base64 and the CSS size, or `error`).
    Behaviour: in move mode, pointer moves over a frame's shield are relayed as `hover` (frame coordinates =
    `(world − frame.xy)`), a click as `select` (shift = additive); the frame agent draws the boxes; the right panel
    shows: for a frame, its name, URL path (`framePath` validated on change), preset dropdown (Desktop, Laptop,
    Tablet, Phone, custom) with a portrait/landscape toggle, size fields, twins (add Phone/Tablet/Desktop twin,
    remove), section, variant label, the pick star ("Pick for <section>": `setPick`), Export PNG 1×/2×, and align/
    distribute for a multi-selection; for an element, `ElementFacts` (component and owners, source, path, size,
    classes, computed layout: read only, the block phase 3 makes editable), its comments, Capture, Export PNG 1×/2×,
    "Capture before" / "Capture after" (a proof), and "Ask an agent" (a `MarkdownEditor`; `queueAsk` with
    `elementPrompt`). The comment tool (C) or "Comment here": click an element → its facts are selected, it is
    captured (ratio 2) and saved (`designMediaSave(kind 'capture')`), a composer (`MarkdownEditor`) opens at the pin;
    Send applies `addComment` with the anchor `{ path, component, owners, text, rect: docRect }`, author `you`;
    pins sit on the canvas at `pinPoint` (live rects from `track`/`anchors`, else stored), numbered, accent for open
    and faint for resolved, the thread in a popover with replies (`MarkdownEditor`), Resolve/Reopen, the capture
    thumbnail; a comment's "Capture after" makes a proof with the comment's capture as `before`; proofs list in the
    left panel and open `ProofView` (before | after side by side, same scale, the task link when set); exports go to
    Downloads (`designExportPng`) with a toast "Saved <name> to Downloads" and "Show in Finder"
    (`revealItemInDir`); the context menu gains Capture PNG (copies the 2× PNG to the clipboard), Open in the browser
    (`realUrl` in the built-in browser), Comment here.

- [ ] **Step 1: Write the failing tests**

```ts
test('captureFrame resolves with the png and rejects with the agent’s reason', async () => {});
test('captureFrame gives up after the timeout', async () => {});
test('exportName names the frame, the component and the scale', () => {
  expect(exportName(frame('B · Steps'), facts('PayButton'), 2)).toBe('B · Steps — PayButton@2x');
  expect(exportName(frame('B · Steps'), null, 1)).toBe('B · Steps');
});
```

- [ ] **Step 2: Run them to see them fail.**

- [ ] **Step 3: Implement.**

- [ ] **Step 4: Verify** — tests pass; in `pnpm dev:web`: hover and select the pay button in B's phone twin (outline 1
      px at 25 % and 200 % zoom), facts show `PayButton` (from `data-component`), comment it with a capture, the pin
      follows a scroll of the frame, resolve it, Capture before → edit the demo page's CSS → Capture after shows the
      pair, export 2× lands in Downloads, the pick star moves.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src
git commit -m "✨ design: select elements in frames, comment with captures, pick, prove and export"
```

---

### Task 14: The agents' tools (MCP) and live presence

**Files:**

- Create: `apps/desktop/src-tauri/src/design/mcp.rs`
- Modify: `apps/desktop/src-tauri/src/board.rs:610,619-623` (`all.extend(crate::design::mcp::tools())`; calls whose
  name starts with `design_` go to `crate::design::mcp::call`)
- Modify: `apps/desktop/src/lib/design/activity.ts` (+test), `components/design/FrameView.tsx` (outline and name
  chip on frames an agent touched), `components/WorkspaceRail.tsx` (unchanged API, check)

**Interfaces:**

- Consumes: `open::{Canvases, root_for, CanvasState}`, `edit::{Change, apply_batch}`, `layout::{frame_changes,
  section_changes, NewFrame, GAP}`, `media::*`, `capture::request`, `server::{start, status}`, `board::{Caller,
  check_member, may_write, position}`, `tasks` comments (as the boards' `add_comment` does).
- Produces: `pub fn tools() -> Vec<Value>`; `pub fn call(name: &str, args: &Value, app: &AppHandle, caller: &Caller)
  -> Result<Vec<Value>, String>`; `pub struct Ctx<'a> { store, canvases, caller, capture: &'a dyn Fn(&Path, &str,
  Option<&str>) -> Result<Shot>, server: &'a dyn Fn(&str, &Path, bool /* start */) -> Result<ServerStatus>, app:
  Option<&'a AppHandle> }`; `pub fn run(name: &str, args: &Value, ctx: &Ctx) -> Result<Vec<Value>, String>`.
  The project comes from `project` (id or name) or the caller; the root from the caller's `X-Ava-Branch` session
  (v1's `Target::of`), and every write checks the boards' access rules (v1's `writable`, same messages); the author
  is v1's `author()` (member name, else the agent, capitalised). Tools (JSON Schema in `tools()`; every one takes
  `project`):
  `design_server_start` → the status as text (write); `design_server_status` → `{ state, url, proxy, exitCode,
  error, log: last 30 lines }`; `design_frames` (`page`) → pages › sections (with `picked`) › frames (`id, name, url,
  width, height, x, y, variant, twinOf, section`) and image references (`id, name, file` absolute);
  `design_frame_add` (`url` required; `name`, `preset` = desktop|laptop|tablet|phone (default desktop), `width`,
  `height`, `section`, `variant`, `twin` = phone|tablet|desktop|none (default: phone for desktop and laptop, desktop
  for phone), `page`, `x`, `y`) → the new ids; `design_frame_update` (`id`; `name`, `url`, `x`, `y`, `width`,
  `height`, `preset`, `variant` ("" clears), `section` ("" leaves), `twin` = phone|tablet|desktop|none to add,
  switch or remove the twin) — moving a main moves its twins by the same delta; `design_frame_remove` (`ids`);
  `design_section_add` (`name`, `page`, `x`, `y`) → id; `design_section_update` (`id`; `name`, `x`, `y`, `width`,
  `height`; moving moves its items); `design_section_remove` (`id`); `design_capture` (`frame`, `path`) → an image
  block + text "<frame> <path> W×H, saved as <file>" (refuses with "The dev server isn't running: call
  design_server_start." when it is not); `design_comments` (`resolved`: false by default, `frame`) → the comments as
  JSON (anchor, author, body, replies, capture's absolute path) and up to 6 image blocks of their captures;
  `design_comment_reply` (`id`, `body`); `design_comment_resolve` (`id`, `resolved` default true);
  `design_picks` → `[{ section, frame: { id, name, url, variant } | null }]`; `design_proof` (`frame`, `path`;
  `proof` to take the after of an existing one; `task`, `comment`) → before (and after) image blocks and the proof
  id; a completed proof with a `task` adds a comment on that task: "Before/after proof of <frame> › <component or
  path>: .ava/design/captures/<before>.png → <after>.png (Design view, session <name>)";
  `design_references` (`id`) → the image references, or one as an image block.
  Each write is one batch labelled for the history ("Claude added 3 frames"). Presence: `activity.ts` ingests
  `CanvasState` (`file`, `author`, `touched` = frame/section ids); `FrameView` outlines touched frames for
  `FLASH_MS` with the author's colour and name chip, as v1 did for nodes; the rail's dot keeps working through
  `useDesignActivity`.

- [ ] **Step 1: Write the failing tests** (v1's test setup: a store with project `p1`, a session on `feat/x`, a
      `claude()` caller; `capture` and `server` stubs)

```rust
#[test] fn frame_add_defaults_to_desktop_with_a_phone_twin() { /* 2 frames 1440×900 and 390×844 in the session's canvas.json */ }
#[test] fn writes_go_to_the_callers_session_folder() {}
#[test] fn moving_a_main_frame_moves_its_twin() {}
#[test] fn twin_none_removes_and_tablet_switches_the_twin() {}
#[test] fn capture_refuses_when_the_server_is_not_running() {}
#[test] fn capture_returns_an_image_block_and_saves_the_file() {}
#[test] fn comments_list_open_ones_with_their_captures() {}
#[test] fn a_completed_proof_comments_on_its_task() {}
#[test] fn picks_name_the_frame_per_section() {}
#[test] fn writes_follow_board_access() { /* a disabled member and an outside agent are refused, reads stay open */ }
#[test] fn tools_list_the_sixteen_design_tools() {}
```

```ts
test('activity keys presence by the canvas file and its frames', () => {
  ingestState({ file: '/s/x/.ava/design/canvas.json', author: 'Claude', touched: ['f1'] });
  expect(getTouched('/s/x/.ava/design/canvas.json').get('f1')?.author).toBe('Claude');
  expect(getActivity('/s/x')?.author).toBe('Claude');
});
```

- [ ] **Step 2: Run them to see them fail** — `CARGO_TARGET_DIR=target/check cargo test -p ava design::mcp`;
      `pnpm --filter @ava/desktop test -- activity`.

- [ ] **Step 3: Implement `mcp.rs`, the `board.rs` hooks, presence.**

- [ ] **Step 4: Run them to see them pass**, then every check of "Done means".

- [ ] **Step 5: Commit**

```bash
git add apps/desktop
git commit -m "✨ design: agents place frames, capture, read comments and prove changes over MCP"
```

---

### Task 15: The `ava-design` skill and the docs

**Files:**

- Rewrite: `skills/ava-design/SKILL.md` (installed by `ava_skills.rs` as before)
- Modify: `AGENTS.md` (the `design/` entry in "Where things are"), `docs/HANDOFF.md` ("Latest": Design v2 phase 1,
  what was tried live and what was not), `PRODUCT.md` only if it describes the Design view

**Interfaces:**

- Consumes: Task 14's tool names and arguments, Task 9's presets.
- Produces: the skill, with this outline: when (a design question, a page change, a new component, "make it look
  like"); the loop: 1. `design_server_status`, start it if needed; 2. write **3 variants per surface** as real pages
  with the app's real components and fake data, on the session's branch, named ("A · Vitrine", "B · Grille", "C …"),
  never merged; 3. place them: `design_section_add` per surface, `design_frame_add` per variant with `variant` set
  (Desktop 1440×900 with its Phone 390×844 twin by default); 4. `design_capture` each and look before showing; 5.
  ask the user to pick (the star) and read `design_comments`/`design_picks`; 6. iterate (v2 of the variants); 7. build
  the pick into the real page; 8. prove it: `design_proof` before, change, `design_proof` after with the task; 9.
  delete the variant pages before the branch is merged. Stack recipes for where variant pages go: Next app router
  `app/(ava)/variants/<surface>-<letter>/page.tsx`, Next pages `pages/ava/variants/<surface>-<letter>.tsx`, Vite React
  a route `/ava/variants/<surface>-<letter>` in the app's router, any other: a route the router serves; reference
  images through `design_references`. Rules: no UI work without a before/after proof; never write
  `.ava/design/canvas.json` by hand; comments are answered with `design_comment_reply` and resolved when done.

- [ ] **Step 1: Write the skill and docs.**

- [ ] **Step 2: Verify** — `grep -n "design_get\|design_add\b\|design_screenshot\|design.json" skills/ava-design
  AGENTS.md docs/HANDOFF.md` finds nothing; every tool the skill names is in `design::mcp::tools()` (`rg -o
  'design_[a-z_]+' skills/ava-design/SKILL.md | sort -u` ⊆ the tool list); `pnpm format:check`.

- [ ] **Step 3: Commit**

```bash
git add skills/ava-design AGENTS.md docs/HANDOFF.md
git commit -m "📝 design: the ava-design skill and the docs for the code canvas"
```

---

### Task 16: UI and UX polish pass

**Files:**

- Modify: `apps/desktop/src/components/design/*` (whatever the pass finds), nothing else unless a token is missing
  (then `packages/theme/theme.css`, per `DESIGN.md`)

**Interfaces:**

- Consumes: the whole Design view.
- Produces: no new behaviour; fixes only.

- [ ] **Step 1: Screenshots before** — `pnpm dev:web`, Halden Store › Design, light and dark: the canvas with
      sections, a selected element with its panel, an open comment thread, the empty state, the shortcut sheet; saved in
      the scratchpad as `design-before-<light|dark>-<n>.png`.

- [ ] **Step 2: Invoke the `impeccable` skill** on the Design view against `DESIGN.md` (glass only for what floats,
      plates, one accent, quiet at rest, 13 px UI, radii, density tokens, focus rings, empty and error states, toolbar
      hit targets and tooltips above, contrast of chrome over the Light/Dark/custom backgrounds) and apply its findings.

- [ ] **Step 3: Screenshots after**, same shots, `design-after-…png`; compare pairs; every finding fixed or written
      down in `docs/HANDOFF.md` with why.

- [ ] **Step 4: Run every check of "Done means".**

- [ ] **Step 5: Commit**

```bash
git add apps/desktop packages/theme docs/HANDOFF.md
git commit -m "💄 design: polish pass on the code canvas"
```
