# Design: AVA Code

**One floating layer of glass over one calm canvas, lit by the project you are in.** The window is a graphite ground;
what you work on sits on opaque plates; only what floats is glass. The current project's colour washes the window,
and its cover tops its overview, so you know where you are. An agent shows its provider's logo, a bot its own
face, and a small dot tells you what it is doing.

It stays practical: a developer coding or running agents gets no more on screen than before, only calmer and more
premium. Precision and restraint are the ambition on every working screen.

## Principles

- **Glass only for what floats**: the sidebar, a toolbar once content runs under it, the chat composer, menus,
  popovers, dialogs and the Settings sheet. Content sits on opaque plates; text is never set on raw glass over content.
- **The project lights the window.** A soft wash of its colour at the top left, and its cover on a plate above its
  overview (on by default; a project can turn it off). No tinted panels.
- **One accent.** Iris is for the one primary action of a view, focus, selection and what is live. States use mint,
  amber and coral, always with a word or an icon.
- **Agents show who they are.** Wherever an agent appears, it is its `AgentMark`: its provider's logo, or the face of
  the AVA of the bot it runs as (still when small, alive when there is room). AVAs are for bots and the companion only.
- **Quiet at rest.** Only the caret, an agent waiting for you and AVA itself move on their own. What arrives may settle in once
  (see Motion), then stays still.

## Tokens

All colours live in `packages/theme/theme.css` (derived steps, Tailwind names) and `packages/theme/themes.css` (each
theme's base set). Components use the Tailwind names, never raw colours.

| Role                            | Light                             | Dark                          | Tailwind                        |
| ------------------------------- | --------------------------------- | ----------------------------- | ------------------------------- |
| Ground (the window)             | `#f1f2f4`                         | `#0f1013`                     | `window`                        |
| Plate (opaque content)          | `#ffffff`                         | `#17181c`                     | `panel` = `plate`               |
| Plate, second step              | `#f7f7f9`                         | `#1c1d22`                     | `plate-2`                       |
| Hover, active (tints)           | 4.5 %, 7.5 % ink                  | 5 %, 8.5 % white              | `hover`, `active`               |
| Hairlines                       | 8 %, 14 % ink                     | 7 %, 12 % white               | `border`, `border-strong`       |
| Text                            | `#16171a`                         | `#ececef`                     | `foreground`                    |
| Muted, faint text (both 4.5:1)  | `#55565e`, `#6c6d75`              | `#a2a3ac`, `#84858e`          | `muted`, `faint`                |
| Accent (fill, white text 4.9:1) | `#5a5fe4`                         | `#5a5fe4`                     | `accent`, `on-accent`           |
| Accent as text                  | `#4b50d4`                         | `#a3a7ff`                     | `accent-text`, `accent-soft`    |
| Mint, amber, coral              | `#15875a` `#a8670a` `#cc3a3a`     | `#56c592` `#eeb04f` `#ff7a72` | `success` `warning` `danger`    |
| Providers                       | Claude `#d97757`, Codex `#10a37f` | same                          | `series-claude`, `series-codex` |

- Muted and faint both carry text now; faint is the quieter one (labels, counts, kbd hints).
- Hover and active are translucent, so they read the same on the ground, on plates and on glass.
- The VS Code themes in Settings › Appearance set the base tokens; glass, plates and accent text derive from them
  (`light-dark()` follows each theme's scheme). The Accent setting replaces the theme's accent with iris, teal,
  amber, rose or graphite.
- Syntax: violet keywords, green strings, amber functions, coral tags and types, blue attributes, grey comments.

## Materials

- **Ground**: the window itself, graphite, never pure black or white.
- **Plates**: opaque surfaces, one step off the ground, a 1 px hairline drawn as an inset shadow (`rounded-plate`, 12).
  Lists are one plate with hairline dividers, 44 px rows. Nested plates use `plate-2`, never another bordered box.
- **Glass** (`glass` utility in `styles.css`; `glass-strong` for menus, dialogs and tooltips): tint about 50 %, blur
  28 px with saturation, a faint sheen from the top, a specular rim lit from the top left (bright in dark, white in
  light) and a deeper soft shadow (light). The element must be positioned; the rim is its `::before`. Glass is a
  containing block for anything `fixed` inside it: portal tooltips and popovers to `document.body`.
- **Solid fallback**: when macOS asks to Reduce transparency (read natively, `reduce_transparency`, and through
  `prefers-reduced-transparency`) or Settings › Appearance › Translucency is Solid, `data-translucency="solid"` on
  `<html>` turns every glass pane into a plate. Subtle keeps the frost but denser (`glass-strong`'s tint).
- **Density**: Settings › Appearance › Density (`appearance.density` in settings.json) puts `data-density`
  (`comfortable` or `compact`) on `<html>`; rows take their height from its tokens: `h-row` for list rows (44, 36),
  `h-row-tree` for the explorer (26, 22), `min-h-row-setting` for settings rows (56, 46).

## Project light

`--ava-project` (a registered colour, so it interpolates) is set on the window by `App`: the project's cover colour
(`projectColor`, its hue a little brighter than the cover's ink), iris `#6e73f0` on Home and on your page. The
`project-light` class draws two radial washes from the top left (40 % and 18 % in dark, 44 % and 20 % in light) and
cross-fades them in 700 ms on a project switch. Settings › Appearance › Project light turns it off.

## Agent marks

`components/AgentMark.tsx`, one component everywhere an agent appears: Home's agents at work, the sidebar's sessions,
the Sessions view, task cards (pill and foot line), the chat's bar, the team, the Code tab's agent tabs.

- **An agent** (Claude Code, Codex, Cursor, Antigravity, Kilo: what `agents.rs` knows) is its provider's own logo
  (`ProviderIcon`) on a squircle tinted 16 % with the provider's colour (Claude coral, Codex green, Cursor graphite,
  Antigravity blue, Kilo gold). A session with no agent is a branch on slate.
- **A bot** (a Team identity such as Developer, running on an agent) is its own face, emoji or picture (`BotAvatar`),
  with its provider's logo in a small round badge at the bottom right. Drawn faces belong to bots alone.
- **The state** is a dot at the bottom right (a bot's badge takes it as its ring): iris **working**, amber **waiting
  for you**, mint **done**, nothing **idle**. Only waiting pulses, and only where `pulse` asks (the sidebar's
  sessions).

40 px on Home, 28 in the sidebar (grid and list) and in the rail, 16 to 22 inline. Under 24 px the logo stands
alone, without its tile; under 22 a bot loses its provider badge for the dot. The badge's ring takes the colour of
what it sits on.

## Activity badges

`components/ActivityBadge.tsx`, from `lib/activity.ts`: one badge on the bottom-right corner of a session's mark (the
sidebar's grid and list, the rail) and of a project's logo (the projects row, the rail, a folded folder), like
Discord's count, ringed in the colour of what it sits on. It shows the most important state only: a coral **?** when an
agent asks (a permission prompt, a question), an amber **bell** when one needs you otherwise (news unseen, blocked), an
iris **spinner with a count** of the agents working (a project's always; a session's only past one, its mark already
says one works), nothing when idle. It reads what AVA already follows: the terminals' and chats' states and the agents'
events. Its words go in the tooltip; under reduced motion the spinner stands still.

## Brand marks

Brands are shown by their own logos, never a stand-in pictogram: the agents' marks (`ProviderIcon`), GitHub's
(`GitHubMark`), and Simple Icons for the rest (`lib/brandIcons.ts` draws them like `@getnothing/icons`'s: Docker,
Discord, Railway, Ollama, Copilot; services and integrations read Simple Icons directly). In navigation and menus they
take the text colour like their neighbours; in an editor tab or a list of providers they may keep the brand's colour.

## Type

Geist (UI) and Geist Mono (code, paths, ids, keys), bundled through Fontsource. The user's font settings still win.

- 13 px UI (`text-ui`, 18 px line), 14/22 reading (`text-read`, Markdown and READMEs), 20 and 28 titles (`text-title`,
  `text-display`, tracking -0.015 and -0.025 em). Weights 400, 500 for names and nav, 600 for titles and numbers.
- Numbers that line up use `num` (tabular figures). Mono only for code and data a user copies or compares.

## Radii and shapes

Glass 16 (`rounded-glass`), the Settings sheet and dialogs 22 (`rounded-sheet`), plates 12 (`rounded-plate`), controls
8 (`rounded-control`), chips 6 (`rounded-chip`). Logos, avatars and agent marks stay squircles (`squircle` utility).

## Motion

Short and small, never in the way; all of it off under reduced motion (only colour changes remain).

- AVA is alive (`components/ava/AvaRig.tsx`), the one exception: it breathes, blinks, glances, hops now and then,
  naps, and can be picked up and dropped (`Roamer`), on the launch screen, Home, the empty states and as the
  companion. Transforms only, springs that settle, never jittery; under reduced motion it stands still.

- Hover 120 ms colour; a press scales to .97 on a small spring (`press` utility, `--ease-spring`).
- Menus and popovers lift in 260 ms (`animate-lift`: 4 px, scale .97, a little blur).
- The Settings sheet rises in 340 ms (`animate-sheet`) and leaves in 150 ms (`animate-sheet-out`).
- Segmented controls (`Tabs`): the pill slides with a slight overshoot.
- The project's light cross-fades in 700 ms. A waiting agent's dot breathes every 2.4 s.
- The rail's project switcher unfolds like a shutter in 240 ms, its items 28 ms apart, and folds back in 180 ms.
- On Home and the user's page, figures roll up to their value (900 ms, easing out) and rings and bars fill once when
  they appear (`useRoll`, `useMounted`); never again while you look, and not at all under reduced motion.
- Arrival, once per view (`components/Motion.tsx`): the cover comes out of a soft blur in 900 ms and the logo rises
  onto its edge on the spring; blocks below settle in (10 px, a 3 px blur, 480 ms) as they first scroll into view,
  60 ms apart (`Reveal`); figures roll to their value like an odometer (`Roll`); bars and meters draw in from their
  base (`draw-y`, `draw-x`). Nothing replays at rest.
- A plate that opens something lifts 1 px with a soft shadow on hover (`plate-lift`); rows reveal a chevron; small
  avatars and icons grow a little on the spring. The cover's art slides a few pixels slower than the page.

## The shell

- **Sidebar**: a 248 px glass pane floating 8 px from the window's edges. From the top: the traffic lights' row with
  **Home**, a labelled pill with AVA, the character, alone, without a ground (the AVA picked in Appearance; never one
  more squircle among the projects), and Fold (⌥⌘B); the projects as logos on tiles, five to a row (drag to reorder, onto another to make a folder).
  One size scale for every mark of the sidebar and the rail (`styles.css`, `MARK` in `SidebarSlot.tsx`): `mark-sm`,
  28 px on a 34 px `target-sm`, in the sidebar's rows (Home's logo, the sessions' marks in the list, the rings, you);
  `mark-md`, 28 px on a 40 px `target-md`, in the rail (the same, plus the + and ⌘K as 28 px squircles). The full
  sidebar's grids (the projects, the views, the sessions, Home's conversations) share one tile (`SIDEBAR_GRID`,
  `GRID_TILE`): `mark-lg`, 32 px on a 40 px `tile`, five to a row 8 px (`tile-gap`) apart, which fill the pane's
  232 px exactly, so icons sit the same distance apart in every grid. Logos fill their squircle edge to edge; badges
  are 16 px. The current one's tile is filled with its own colour, a soft gradient from the top left and a hairline of
  it (Home's in iris); a logo lifts a little on hover, 150 ms. **New session** (New project on Home), the one primary
  action; Search or jump to (⌘K); the views, every one of a project's (its Inbox among them, that project's items alone), or Home's own (Overview, Inbox, Team, Automations, Chat, then
  Memory), under a Views header like the sessions' (grid or list, a + for the add-ons' gallery, whose foot leads to Customize
  views; Customize views also on a view's right-click): a list of rows, or icons five to a row, names in the tooltip; dragged to their place in both; the hidden ones in a folded Hidden
  section, each shown again in a click; the arrow keys move between them. A section header's buttons show only while
  the pointer is over the section or the focus is in it, as VS Code's view headers. Then the project's sessions, a grid of agent marks five to a row (names in the tooltip) or a list (a 36 px
  row: agent mark, name, branch in mono, the state in a word and its colour), chosen in the Sessions header and
  remembered; worktrees made outside AVA are one faint line under them. At the foot, the agents' limits: a 24 px ring per
  provider in its colour (amber from 80 %, coral from 90 %), its logo inside, the figure under it, then today's time as
  an iris ring; you and Settings.
- **The rail**: folding the sidebar (⌥⌘B, remembered) leaves a 56 px rail under the traffic lights. On top, the current
  project's logo alone (Home's circle on Home), a 28 px squircle on a 40 px tile filled with its colour and marked by a
  white pill on the rail's edge; a coral or amber dot on its top left when another project asks or needs you. A click
  (Enter, Space, ↓) unfolds the others under it like a shutter, the column growing in 240 ms while each item drops in
  28 ms after the one above (instant under reduced motion): Home, the projects and folders (a folder is a 2×2 mosaic
  of its logos; drag and folders work as in the row), New project. Picking one switches and folds it back, as do a
  click elsewhere, Escape, or 4 s untouched (not while the pointer is on it). Then the + (New session) and ⌘K; the views as 20 px icons in 40 px targets, muted until open, the open one
  in ink with an iris bar on the edge, name and shortcut in the tooltip; the sessions as 28 px agent marks; the limits
  as 28 px rings stacked, then Unfold, Settings and you. Full or folded is one choice for every view, remembered. Each editor group and the terminal
  panel sit on a plate with pill tabs, and the file's line, indentation and language join the status bar. An agent's
  proposed edit is answered under each change, in the file's own tab (a bar: accept ⌘↵, reject ⌘⌫), or as a whole
  from its diff tab.
- **The explorer** stands on one side on every tab, the right unless Settings › Editor › Explorer side
  (`explorer.side`) says left.
- **Title bar**: 52 px, quiet: where you are (project › view, Home › view) and the view's actions (`TitleBarSlot`).
  It drags the window.
- **Status bar**: one 28 px line in faint text under the canvas: branch and problems left, the Mac's state right.
- **Canvas**: no panel; views sit on the ground and put their content on plates.
- **A main column and a side column** (the overview, the profile) are one piece, `SideLayout`: the shorter
  column sticks just under the title bar while the other scrolls, scrolls on its own when taller than the window, and
  lets go at the end. Never `sticky` by hand.

## Components

- Buttons (`components/ui.tsx`): `primary` (accent, a faint top light; once per view at most), `secondary` (a raised
  chip with a hairline), `ghost` (tint on hover), `danger`, `destructive`. Controls are 28 to 30 px, radius 8.
- Fields: opaque, a hairline that firms on hover, the accent edge and a soft ring on focus.
- Segmented: a tinted track, a lifted pill (`selected`) that slides.
- Switches: 30 × 18, the knob on a spring.
- Settings rows sit in plates (`Card`), label and detail left, control right.
- Selected rows on glass are a lifted chip (`selected` with a hairline drop), never a coloured side bar.
- Links off the app open in the system browser, wherever they are (`lib/externalLinks.ts`, and the backend refuses
  any navigation of the app's page off the app); the built-in browser opens a page only when asked.
- A page embedded full size (a web page in a tab) sits on a plate like the rest: rounded 12, its hairline kept.

## Rich text

Multi-line text is edited in place with `MarkdownEditor`, no box around it: 14/22, 65ch measure, headings 600, links in
`accent-text`, inline code on the `hover` tint, task lists with accent checkboxes.

## Menus and dialogs

- Right-click opens AVA's own context menu (`components/Overlay.tsx`), never the system's, except in text fields.
  Every object that has actions gets one. Destructive items are last, in coral, with an ellipsis, and always go
  through the confirmation dialog (`confirm` from `useOverlay`).
- Changes are optimistic: they show at once and are saved behind. A failure puts things back and says so in a toast
  (`notify` in `lib/notify.ts`, `optimistic` in `lib/optimistic.ts`): bottom right above the status bar, an icon of
  its kind, a title saying what failed, the reason in one muted line, and Retry.
- Settings are a glass sheet (inset 4vw/4vh, radius 22): the pages on the glass at the left, the chosen page on an
  opaque plate. GitHub data keeps GitHub's conventions (language colours) in AVA's type.
- A project's cover is a pattern in one of ten colours mixed into the plate colour, or an image, on a plate lit from
  its top left by the project's light. Its colour is also the project's light. The logo sits on its bottom edge in a
  thin plate frame.
- **Icon picker** (`components/IconPicker.tsx`), the one picker for project logos and service icons, as Notion's: a
  glass popover with tabs (Logos for services, Emoji, Icons, Upload), a search, Shuffle, a colour for icons and logos,
  the categories along the bottom, and Remove (back to the favicon, the stack's logo). An uploaded picture is cropped
  square and made 128 px. A project's picked logo wins over its website's favicon.

## Home and the profile: one widget system

Home and the user's page are the two screens apart from the work, meant to be a pleasure: gamified and customizable.
They share one grid (`profile/ProfileGrid`), one registry of widgets (`lib/profile.ts › BLOCKS`; `only: 'home'` keeps
a widget to Home), one edit mode (`profile/LayoutEditor`: Customize or ⌘E or a long press, drag, resize, add from the
gallery, remove, ⌘Z) and the same cards. A new widget joins the registry; it is never drawn twice.

**Home** is a dashboard across the canvas, six columns (fewer when narrow): the greeting on the ground (no card: the day
in a sentence and the one thing that waits on you, as an "Up next" button), then plates: today against the goal as a
ring, the streak's flame, the level and its next badge, tasks shipped, the agents at work as creatures, what needs you,
the projects in flight with their two weeks as sparklines, coding activity, the agents' usage, the year, the
companion, the badges and the hours. Its layout is data in settings (`home` in `ava.json`, `origin: user | agent`),
so the user's agent can arrange the morning's Home; when it has, the date line says so.

- **Charts**: projects take the categorical series in the project list's order (accent, then `series-2` to `series-5`,
  the rest in "Other"), so a project keeps its colour whatever the range; providers take `series-claude` and
  `series-codex`; magnitude (the year) is one hue, the accent mixed into the plate. A legend or a label always names
  a colour, and big charts carry a table for screen readers.
- **Rings**: the goal ring fills in the accent and turns mint once the goal is met; locked badges show their progress
  as a ring, earned ones a tinted squircle.

## Profile

The user's page is a bento grid: 68 px row units, 12 px gaps, up to four columns. Cards follow the rest of AVA (plates
by default). The accent the user picks there re-tints `--ava-accent` on the page only. "Customize" never changes the
page's shape: a side panel opens on the right, blocks get a ring and a floating toolbar above their top edge.
