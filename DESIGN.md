# Design: Ava

**Direction (pinned by the user): very sober, in the spirit of Linear.** Quiet neutrals, one accent, dense and calm.
The interface recedes; the projects and services are the only things that stand out.

## Tokens

All colours live in `packages/theme/theme.css`, light and dark, switched by the system setting
(`prefers-color-scheme`). Components use the Tailwind names, never raw colours.

- Surfaces: `window` (window and sidebar), `panel` (the content panel), `hover`, `active` (selected row).
- Lines: `border` (dividers, panel edge), `border-strong` (inputs, secondary buttons).
- Text: `foreground`, `muted` (secondary text, placeholders; meets 4.5:1), `faint` (icons and decoration only).
- Accent: `accent` (#5e6ad2 indigo), only for the primary action, focus and text selection. `danger` for destructive.

## Type

Inter Variable at 13 px for everything, `font-medium` for names and headings, page title 24 px semibold with
-0.02em tracking. Geist Mono only for data a user copies or compares (repository paths, hosts).

## Rich text

Multi-line text (descriptions) is edited in place with `MarkdownEditor`, no box around it: 14 px, 1.6 line height,
65ch measure, headings 600, links in the accent, inline code on the `hover` tint, task lists with accent checkboxes.

## Layout

Flat sidebar (224 px) on the window colour; the content sits in one bordered panel inset 8 px from the window edge,
with a 48 px header (breadcrumb, icon actions). Content column max 768 px. Lists are one bordered box with hairline
dividers, 44 px rows, actions revealed on hover or focus.

## Rules

- No gradients, glows, shadows at rest or display fonts. The only shadow is on the floating error toast.
- No coloured side bars on selected rows: selection is the `active` tint.
- Buttons: `primary` once per view at most, `secondary` (bordered) for section actions, `ghost` for icon actions.
- Transitions are 100 ms colour or opacity changes, nothing else.

## Shapes and window

- Icons, logos and avatars are squircles (the `squircle` utility in `styles.css`, the same mask as Matepedia), never
  circles or rounded squares. The app icon is a squircle too.
- The sidebar is a 56px rail of squircles, like Discord's server list: project logos, a new-project button, then
  Agents and Settings. Names show in a tooltip; a pill on the left edge marks the current item.
- One 40px title bar, the colour of the window: traffic lights, the logo and "AVA", then the current view's tabs and
  actions (`TitleBarSlot`). It drags the window (`data-tauri-drag-region`); the content sits below it in a bordered
  panel.
- Tabs are a quiet segmented control: a pill slides to the chosen tab with a slight overshoot. Motion stays short
  (140–260ms, `--ease-out-soft`), small (4px, scale .96) and off under reduced motion.
- A status bar runs along the bottom: agent quotas on the left, keep-awake, CLI updates, resources and ports on the
  right. Each item opens a panel above it.
- Provider colours, in charts and next to logos: Claude `#d97757`, OpenAI/Codex `#10a37f`. They are close for
  protanopia, so a logo or a legend always goes with them.

## Profile

- The user's page is a bento grid: 68px row units (a block is two per row, a section title one), 12px gaps, up to four
  columns, fewer when narrow. Cards follow the rest of AVA (outline by default; filled or plain on request).
- The accent the user picks re-tints `--ava-accent` and `--color-accent` on the page only: the rest of AVA keeps
  indigo. Brand logos keep their colour on a 14% tint of it; near-black logos take the text colour.
- "Customize" never changes the page's shape: a side panel opens on the right, blocks get a ring and a floating
  toolbar above their top edge.

## Menus and dialogs

- Right-click opens AVA's own context menu (`components/Overlay.tsx`), never the system's, except in text fields.
  Every object that has actions gets one: projects in the rail, services, tasks, skills, ports. Destructive items
  are last, in red, with an ellipsis, and always go through the confirmation dialog (`confirm` from `useOverlay`).
- Changes are optimistic: they show at once and are saved behind. A failure puts things back and says so in a toast
  (`notify` in `lib/notify.ts`, `optimistic` in `lib/optimistic.ts`): bottom right above the status bar, the panel
  colour, an icon of its kind, a title saying what failed, the reason in one muted line, and Retry.
- Settings are one large modal (inset 4vw/4vh): sections on the left, one section at a time on the right, rows with
  the label and detail on the left and the control on the right.
- GitHub data (README, activity, languages) keeps GitHub's own conventions: language colours as on GitHub, the
  README in AVA's type, activity bars in the accent.
- A project's cover is a pattern (rings, waves, dots, grid, stripes, plain) in one of ten colours mixed into the
  panel colour, or an image. Patterns stay quiet: tint 14%, lines 36%. An image shows its author and licence on hover.
