---
name: ava-design
description: Draw app screens, mockups and prototypes (maquettes) in the project's Design view of AVA Code, through the design_* tools of the ava-boards MCP server. Use when the user asks to design, mock up or prototype a screen, to redraw an existing screen, or to turn a design into code.
---

# The project's designs

AVA Code's Design view is a canvas of real HTML/CSS screens that you and the user edit together: what you draw
appears live, outlined with a tag that names you, and the user can undo your batches. The `design_*` tools of the `ava-boards` MCP server
are how you draw. Without them, skip this skill. Never write a `.design.json` by hand: AVA owns the file and the user's
undo history.

## Tools

- `design_list_files`, `design_get` (`node`, `depth`): what exists. Without `node`, the pages and their screens.
- `design_tokens`: the theme's tokens, `{ name, light, dark, source: repo|file, class }`.
- `design_add` (`nodes`, `parent`, `page`, `index`): adds whole subtrees. Without `parent` each node is a new screen.
- `design_update` (`updates: [{ id, set: { attribute: value } }]`, null clears), `design_move` (`id`, `parent`, `page`,
  `index`), `design_remove` (`ids`): one batch each, which the user sees and can undo.
- `design_add_image` (`path` in the home folder, or `url`, `name`): returns the `src` for an image node.
- `design_set_tokens` (`mode`: light|dark, `tokens`: `{ name: value }`, null removes): the design file's own tokens.
- `design_screenshot` (`node`): a PNG of what AVA renders. `design_code` (`node`, `format`: react|html): the node as code.
- `design_create_file` (`name`): a new `design/<name>.design.json`. `design_add` makes `design/app.design.json` on its
  own; every tool takes `file` and `project` too, which you rarely need.

## Nodes

`type` is `frame`, `text`, `rect`, `ellipse`, `image` or `icon`. Only frames have `children`. Fields, all optional but
`type`: `name`, `width`, `height`, `sizing: { h, v }` (`fixed`, `hug` or `fill`), `layout: { mode: flex|none,
direction: row|column, gap, padding: [t,r,b,l], align: start|center|end|stretch, justify: start|center|end|between, wrap }`,
`fills: [{ color }]` (or `gradient`), `strokes: [{ color, width, align }]`, `radius: [tl,tr,br,bl]`, `shadows: [{ x, y,
blur, spread, color }]`, `opacity`, `text`, `font: { family, size, weight }`, `textAlign`, `src`, `fit`
(cover|contain|fill), `icon` (a `@getnothing/icons` name, Phosphor's, e.g. `magnifying-glass`). A child of a flex frame flows; `absolute: true` with `x`
and `y` places it by hand (or use `layout.mode: none`). Prefer flex to absolute positions: it is what the code gets.
Also: `minWidth`, `maxWidth`, `minHeight`, `maxHeight`, `visible`, `locked`, `iconStroke` (the icon's weight: 1 light, 1.5 regular, 2 bold), `font.italic`,
`font.lineHeight`, `font.letterSpacing`, a shadow's `inset`, a fill's `opacity`. `design_update` refuses an unknown
attribute and lists the known ones.

## Draw well

1. Read `design_tokens` first. Colours, radii and fonts are `var(--name)` (`var(--primary)`, `var(--border)`), never
   hex, so the screen follows the repository's theme, light and dark.
2. Redrawing an app that exists: read its pages and components first, then draw what they render, with its real
   texts, spacing and tokens. Do not invent a different look.
3. A new screen has a size: 390×844 for a phone, 1440×900 for a desktop app. Others: 834×1194 tablet, 412×915 Android.
4. Build a whole screen in one `design_add`, children nested, so it arrives and undoes as one batch. Refine with
   `design_update`.
5. Name nodes like components: `Header`, `PrimaryButton`, `ProjectCard`, not `Frame 12`.
6. After each screen, `design_screenshot` it, look, and fix what is wrong (overflow, crowding, wrong contrast) before
   saying it is done.
7. Real copy, not lorem ipsum; use icons rather than image placeholders.

```json
{
  "nodes": [
    {
      "type": "frame",
      "name": "LoginScreen",
      "width": 390,
      "height": 844,
      "sizing": { "h": "fixed", "v": "fixed" },
      "layout": { "direction": "column", "gap": 24, "padding": [64, 24, 24, 24], "justify": "center" },
      "fills": [{ "color": "var(--background)" }],
      "children": [
        {
          "type": "text",
          "name": "Title",
          "text": "Welcome back",
          "font": { "family": "var(--font-sans)", "size": 28, "weight": 600 },
          "fills": [{ "color": "var(--foreground)" }]
        },
        {
          "type": "frame",
          "name": "PrimaryButton",
          "sizing": { "h": "fill", "v": "hug" },
          "layout": {
            "direction": "row",
            "padding": [12, 16, 12, 16],
            "align": "center",
            "justify": "center",
            "gap": 8
          },
          "fills": [{ "color": "var(--primary)" }],
          "radius": [10, 10, 10, 10],
          "children": [
            {
              "type": "icon",
              "icon": "log-in",
              "width": 16,
              "height": 16,
              "fills": [{ "color": "var(--primary-foreground)" }]
            },
            {
              "type": "text",
              "text": "Sign in",
              "font": { "family": "var(--font-sans)", "size": 15, "weight": 500 },
              "fills": [{ "color": "var(--primary-foreground)" }]
            }
          ]
        }
      ]
    }
  ]
}
```

## To code

When asked to implement a screen, call `design_code` on it as the starting point (React with Tailwind classes of the
repository's tokens, or HTML), then adapt it to the repository's own components and conventions instead of pasting it.
