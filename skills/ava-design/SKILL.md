---
name: ava-design
description: Design UI as variants on AVA Code's code canvas - real pages of the app, 3 per surface, shown as live frames the user picks from - then build the pick and prove it with before/after captures. Use for any design question, a page change, a new component, or "make it look like", in a project AVA Code manages, through the design_* tools of AVA's ava-design MCP server (ava-boards in older setups).
---

# Design on the code canvas

AVA's Design view is a canvas of live frames: each one shows a real page of the project's running app. You do not draw
mockups. You write the design as real pages, with the app's own components and fake data, and place them on the canvas
for the user to compare. Without the `design_*` tools, skip this skill.

## When

A design question ("how should the checkout look?"), a change to a page, a new component, "make it look like this".
Skip it for a one-line copy or colour fix: make it, then prove it (step 8).

## The loop

1. **Server.** `design_server_status`. If it is `stopped` or `exited`, `design_server_start`, then
   `design_server_status` until `running`. If it fails or a frame stays blank, read its `log`, fix the cause (missing
   install, port, wrong dev command) and start again. If the dev command is wrong, tell the user: it is set in the
   Design view.
2. **3 variants per surface.** One surface is one screen or component. Write 3 different ideas, not 3 tweaks, as real
   pages on the session's branch, named by idea: "A · Showcase", "B · Grid", "C · Steps". Use the app's real components,
   tokens and fake data. Never merge variants: they stay on the session's branch and are deleted before it is merged
   (step 9). `design_references` lists the images the user dropped on the canvas (moodboards, screenshots): read them
   first.
3. **Place them.** `design_section_add` once per surface, then `design_frame_add` per variant with `url` (the
   variant page's path), `section`, `variant` (A, B, C) and `name`. The default is a Desktop 1440×900 frame with its Phone 390×844 twin: keep it, so
   every variant shows at both sizes. For an app people install on their phone (a PWA), `design_frame_update` with
   `twin: "app"` adds it as it opens from the home screen. `design_frames` shows what is on the canvas;
   `design_frame_update` and `design_frame_remove` change it. Never write `.ava/design/canvas.json` by hand.
4. **Check.** `design_capture` every frame you add or change, and look at it. Fix overflow, crowding, contrast and
   broken layouts before you say it is ready.
5. **Ask for a review.** `ask_user` with `kind: "review"`, `review.sections` = the sections that are ready (ids or
   names), `review.prompt` = what to compare and what you need from them, `task` = the board task. The answer gives the
   pick per section (`frame: null` = none), the comments made during the review with their element and capture (and
   the replies, for a comment of yours the user answered), and a note. On `pending`, do what its `next` says: from an
   AVA terminal (`delivery: "terminal"`) end your turn and the answer is typed in when it comes; otherwise (a chat, a
   run, outside AVA: `delivery: "ask_answer"`) call `ask_answer` with the ask's `id` later. On `skipped`, the user won't
   review: follow its `note` if it has one, else pick the variant you recommend and say which and why in a comment on
   the task. If the review no longer makes sense (the variants changed, the question is settled), withdraw it with
   `ask_cancel` and a `reason`. Never pick for the user while a review is open; `design_picks` still reads the stars
   between reviews.
6. **Iterate on comments.** `design_comments` gives the open ones, each with its element (CSS path, component, text)
   and a capture. Change the variants, `design_capture` again, answer with `design_comment_reply` (what you changed),
   then `design_comment_resolve`. Ask for a new review when the variants changed a lot.
7. **Build the pick.** Put the picked variant into the real page with the real data: same components, no variant
   routes left behind. If the user mixes variants ("card = D with A's header"), build the combination as a new variant
   on the canvas, capture it, and ask again. If the request is unambiguous, build the mix directly.
8. **Prove it.** No UI work is finished without tangible proof. Before the change, `design_proof` with the `frame` (and
   `path` for one element); after it, `design_proof` with that `proof` and the `task` (the board task) so the
   captures are attached to it. For a comment, give `comment`: one call after the fix completes the proof. Look at both
   images.
9. **Clean up.** Delete the variant pages and their frames (`design_frame_remove`, `design_section_remove`) before the
   branch is merged.

## Where variant pages go

Pick by the project's stack. `<surface>-<letter>` is `checkout-a`, `checkout-b`:

- **Next, app router:** `app/(ava)/variants/<surface>-<letter>/page.tsx`, served at `/variants/<surface>-<letter>`.
- **Next, pages router:** `pages/ava/variants/<surface>-<letter>.tsx`, served at `/ava/variants/<surface>-<letter>`.
- **Vite React:** a component under `src/ava/variants/` and a route `/ava/variants/<surface>-<letter>` in the app's
  router.
- **Anything else:** a route your router serves, at `/ava/variants/<surface>-<letter>`.

The frame's `url` is that path (`/ava/variants/checkout-a`). A variant may also be the real page behind a flag
(`/checkout?variant=b`) when the change is small.

## Rules

- 3 variants per surface, as real pages: never static images, never one lone option for a design question.
- Real components and fake data, in the app's own tokens (see `DESIGN.md` and the theme when the project has them).
- Re-capture after every change before calling a frame fine.
- Ask the user to choose with `ask_user`, never in chat.
- The user chooses with the star; you build what is picked. Answer every comment with `design_comment_reply`, and
  resolve it only once it is handled.
- Never merge variants into main.
