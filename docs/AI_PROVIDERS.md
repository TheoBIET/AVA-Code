# AI providers in the Code tab

Ghost text and Ctrl+K come from the person's own subscription, chosen in Settings → AI (`ai.*` in `settings.json`).
Cursor is the default; GitHub Copilot is the other full provider; Claude Code and Codex can do Ctrl+K, Ollama can do
ghost text. This note is the feasibility study behind it and the assumptions each integration rests on.

## What each provider offers, and through what

| Provider       | Through                                            | Ghost text | Ctrl+K        | Sign-in kept by                        |
| -------------- | -------------------------------------------------- | ---------- | ------------- | -------------------------------------- |
| Cursor         | `cursor-agent` (Cursor's official CLI)             | no         | yes, streamed | the CLI (`cursor-agent login`)         |
| GitHub Copilot | `@github/copilot-language-server` (official, MIT)  | yes        | yes, streamed | the server, `~/.config/github-copilot` |
| Claude Code    | `claude -p` (`commit::ask`)                        | no         | yes           | Claude Code (Settings → Coding agents) |
| Codex          | `codex exec` (`commit::ask`)                       | no         | yes           | Codex (Settings → Coding agents)       |
| Ollama         | `127.0.0.1:11434/api/generate`, fill in the middle | yes        | no            | nothing, it is local                   |

The capabilities are listed by `ai.rs` (`ai_providers`) and the editor offers only what the chosen provider has. With
the default settings (Cursor, no fallback) there is no ghost text, and Settings → AI says why: pick GitHub Copilot under
"Comes from", or turn on the fallback. A provider never hands work to another one unless the person turned the fallback
on (`ai.autoFallback`, off by default) or picked that provider explicitly.

## Cursor

- **Ctrl+K**: `cursor-agent -p --trust --mode ask --output-format stream-json --stream-partial-output`, from an empty
  temporary folder (read-only mode, no files to touch). Deltas stream to the page; the final `result` event is the
  answer. Usage-limit errors are recognised and said as such.
- **Accounts**: `cursor-agent status` / `login` (opens Cursor's page in the browser) / `logout`. AVA respects the
  Cursor account chosen in Settings → Coding agents (`agents::launch_for`).
- **No ghost text, on purpose.** Cursor publishes no API for Cursor Tab. Its editor talks to private endpoints
  (`api2.cursor.sh`), and its requests carry a client checksum meant to keep other clients out. Calling them would mean
  reverse engineering a private protocol and getting around that check, which Cursor's terms forbid, and the
  interoperability exception (Article L122-6-1 IV of the French Code de la propriété intellectuelle, Article 6 of the
  Software Directive 2009/24/EC) covers decompiling to make independent software interoperate, not getting around an
  online service's access controls or its contract. So AVA does not do it. If Cursor publishes a completion API (or its
  CLI gains one), `cursor.rs` is where it goes, and the `inlineCompletion` capability turns on.

## GitHub Copilot

- **The server**: GitHub's language server, published on npm for "any editor or IDE to integrate with GitHub Copilot"
  (its README documents the protocol; Zed, Neovim and JetBrains use it). AVA finds `copilot-language-server` on the
  PATH, else installs the package into its own data folder (`<app data>/copilot`, Settings → AI → Install) and runs
  the native build npm puts there.
- **Ghost text** (`copilot_complete`): one long-lived server over stdio (LSP, `--stdio`), started with the Code tab
  (`ai_warm_up`, a cold start takes seconds). Documents are synced incrementally (`didOpen`, then `didChange` with only
  the changed middle, UTF-16 positions), the project's folder is a workspace folder, and
  `textDocument/inlineCompletion` answers with items and ranges. A newer request cancels the older one on the server;
  a request past the timeout is cancelled with `$/cancelRequest`; an answer for a document or cursor that moved on is
  dropped in the editor. Shown and accepted suggestions are reported as the README asks (`didShowCompletion`, the
  item's command), as Copilot's own editors do.
- **Ctrl+K** (`copilot::edit`): the same package in ACP mode (`--acp`), a second long-lived process. Each edit is a new
  session in an empty temporary folder, with no file system or terminal offered and every permission request refused;
  `agent_message_chunk` updates stream to the page.
- **Accounts**: `signIn` gives a device code; "Copy and open GitHub" runs the returned command
  (`github.copilot.finishDeviceFlow`), the server opens github.com/login/device and resolves once the code is entered.
  `checkStatus` and `signOut` do the rest. The server's own storage is shared with the person's other editors: someone
  already signed in from Zed or Neovim is signed in here too.
- **Quotas**: Copilot Free and paid plans apply as they are; the server enforces them.
- Found while building it: in ACP mode the server hangs at `initialize` when its stderr goes to `/dev/null`, so AVA
  reads and drops it.

## What AVA never does

- Store or read a token: each provider's own tool keeps the sign-in.
- Send code to a provider the person did not pick (Settings → AI lists what leaves the Mac for each one).
- Call an undocumented endpoint, or present itself as another client.

## Not there yet

- Ctrl+L (chat with the current context): no provider here exposes chat as a capability yet; the terminals' agents do
  that today.
- Multi-file edits from Ctrl+K, next edit suggestions (`textDocument/copilotInlineEdit`), partial acceptance (word by
  word).
- Configurable keys for ghost text (Tab, Esc, ⌥], ⌥[, ⌥\ are fixed in `lib/ghostText.ts`); Ctrl+K is in the editor's
  keymap.

## Checking it

- `cargo test` covers the pure parts (incremental changes in UTF-16, framings, Cursor's events and errors, the prompt).
- Against the real Copilot server, signed in:
  `COPILOT_LS=/path/to/copilot-language-server cargo test -- --ignored real_server` (a completion and a streamed edit).
- `pnpm dev:web` has sample providers: pick GitHub Copilot under Settings → AI → Ghost text → Comes from, type at the
  end of a line in the Code tab, ⌥] for the second suggestion; Ctrl+K on a selection streams, previews and applies.
