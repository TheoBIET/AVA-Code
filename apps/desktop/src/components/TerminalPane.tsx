import { openUrl } from '@tauri-apps/plugin-opener';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Terminal } from '@xterm/xterm';

import '@xterm/xterm/css/xterm.css';
import { Mic } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { useSettingValue } from '@/lib/appearance';
import { DICTATION_EVENT, toggleDictation, useDictation } from '@/lib/dictation';
import { native, onTerminalExit, terminalClose, terminalOpen, terminalResize, terminalWrite } from '@/lib/native';
import { agentEnded, agentOutput, seen } from '@/lib/sessionActivity';

function cssVar(name: string) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/** The terminal's colours, from the theme's tokens: the ANSI colours from its syntax colours. */
function theme() {
  const fg = cssVar('--ava-fg');
  return {
    background: cssVar('--ava-panel'),
    foreground: fg,
    cursor: cssVar('--ava-accent'),
    cursorAccent: cssVar('--ava-panel'),
    // #rrggbb and an alpha.
    selectionBackground: `${cssVar('--ava-accent')}59`,
    black: cssVar('--ava-active'),
    red: cssVar('--ava-danger'),
    green: cssVar('--ava-success'),
    yellow: cssVar('--ava-warning'),
    blue: cssVar('--ava-syntax-function'),
    magenta: cssVar('--ava-syntax-keyword'),
    cyan: cssVar('--ava-syntax-property'),
    white: cssVar('--ava-muted'),
    brightBlack: cssVar('--ava-faint'),
    brightRed: cssVar('--ava-danger'),
    brightGreen: cssVar('--ava-syntax-string'),
    brightYellow: cssVar('--ava-syntax-type'),
    brightBlue: cssVar('--ava-syntax-function'),
    brightMagenta: cssVar('--ava-syntax-keyword'),
    brightCyan: cssVar('--ava-syntax-property'),
    brightWhite: fg,
  };
}

/**
 * A terminal tab: the user's shell (or one command) in the project's current folder, drawn by xterm.js. It keeps
 * running while other tabs show; closing the tab ends it. Settings: `terminal.scrollSensitivity` (3 by default) and
 * `terminal.shiftEnterNewline` (Shift+Enter sends Esc+Return, a new line for Claude Code; on by default).
 */
export function TerminalPane({
  projectId,
  command,
  agent,
  dir,
  workspace,
  visible,
  onTitle,
}: {
  projectId: string;
  command: string[] | null;
  agent: string | null;
  dir: string | null;
  /** The folder the agent works in: its activity shows on the session. */
  workspace?: string | null;
  visible: boolean;
  onTitle: (title: string) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const term = useRef<Terminal | null>(null);
  const fit = useRef<FitAddon | null>(null);
  const id = useRef<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const sensitivity = useSettingValue('terminal.scrollSensitivity');
  const shiftEnter = useSettingValue('terminal.shiftEnterNewline') !== false;
  const shiftEnterRef = useRef(shiftEnter);
  shiftEnterRef.current = shiftEnter;
  const titleRef = useRef(onTitle);
  titleRef.current = onTitle;
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  useEffect(() => {
    if (visible && workspace) seen(workspace);
  }, [visible, workspace]);

  useEffect(() => {
    const root = host.current;
    if (!root) return;
    const terminal = new Terminal({
      fontFamily: cssVar('--font-mono') || 'monospace',
      fontSize: Number.parseFloat(cssVar('--ava-code-size')) || 12.5,
      lineHeight: 1.25,
      cursorBlink: true,
      allowProposedApi: true,
      scrollback: 10_000,
      macOptionIsMeta: true,
      theme: theme(),
    });
    const fitAddon = new FitAddon();
    terminal.loadAddon(fitAddon);
    terminal.loadAddon(new WebLinksAddon((_, uri) => void openUrl(uri)));
    terminal.open(root);
    term.current = terminal;
    fit.current = fitAddon;
    if (root.clientWidth > 0) fitAddon.fit();

    terminal.attachCustomKeyEventHandler((event) => {
      if (event.type === 'keydown' && event.key === 'Enter' && event.shiftKey && shiftEnterRef.current) {
        if (id.current !== null) void terminalWrite(id.current, '\x1b\r');
        return false;
      }
      // AVA's Ctrl shortcuts: new terminal, next tab, the explorer. Ctrl+B stays the shell's (tmux, readline).
      if (event.ctrlKey && (event.key === '`' || event.key === 'Tab' || (event.shiftKey && event.code === 'KeyB'))) {
        return false;
      }
      // ⌘ shortcuts are AVA's (⌘K, ⌘W, ⌘T…), except copy and paste, which the page does.
      if (event.metaKey && !['c', 'v', 'a'].includes(event.key.toLowerCase())) return false;
      return true;
    });
    terminal.onTitleChange((title) => titleRef.current(title));

    const run = { closed: false };
    const exits = onTerminalExit((ended, code) => {
      if (ended !== id.current) return;
      if (agent && workspace) agentEnded(workspace);
      terminal.write(`\r\n\x1b[2m[Process ended${code === null ? '' : ` with code ${code}`}]\x1b[0m\r\n`);
      id.current = null;
    });
    if (!native) {
      terminal.write('Terminals open in the AVA Code app, not in a browser.\r\n');
    } else {
      terminalOpen(projectId, command, agent, dir, terminal.cols, terminal.rows, (bytes) => {
        terminal.write(bytes);
        if (agent && workspace) agentOutput(workspace, () => visibleRef.current);
      }).then(
        (opened) => {
          if (run.closed) void terminalClose(opened);
          else id.current = opened;
        },
        (e: unknown) => setError(String(e)),
      );
    }
    const input = terminal.onData((data) => {
      if (id.current !== null) void terminalWrite(id.current, data);
    });
    // Dictated text, typed as a paste at the prompt.
    const dictated = (event: Event) => {
      if (event instanceof CustomEvent && typeof event.detail === 'string') terminal.paste(event.detail);
    };
    root.addEventListener(DICTATION_EVENT, dictated);
    terminal.onResize(({ cols, rows }) => {
      if (id.current !== null) void terminalResize(id.current, cols, rows);
    });

    const resize = new ResizeObserver(() => {
      if (root.clientWidth > 0 && root.clientHeight > 0) fitAddon.fit();
    });
    resize.observe(root);
    // The theme or the fonts changed.
    const restyle = new MutationObserver(() => {
      terminal.options.theme = theme();
      terminal.options.fontFamily = cssVar('--font-mono') || 'monospace';
    });
    restyle.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style'] });

    return () => {
      run.closed = true;
      resize.disconnect();
      restyle.disconnect();
      input.dispose();
      root.removeEventListener(DICTATION_EVENT, dictated);
      void exits.then((stop) => stop());
      if (id.current !== null) void terminalClose(id.current);
      terminal.dispose();
    };
    // One terminal for the tab's life.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (term.current) term.current.options.scrollSensitivity = typeof sensitivity === 'number' ? sensitivity : 3;
  }, [sensitivity]);

  useEffect(() => {
    if (!visible) return;
    const frame = requestAnimationFrame(() => {
      if (host.current && host.current.clientWidth > 0) fit.current?.fit();
      term.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [visible]);

  return (
    <div className={`min-h-0 flex-1 flex-col bg-panel ${visible ? 'flex' : 'hidden'}`}>
      {error && <p className="px-4 py-2 text-danger">{error}</p>}
      {/* xterm sits in an absolute box: its rows never push the pane taller than the space it has. */}
      <div className="group/term relative min-h-0 flex-1 overflow-hidden">
        <div ref={host} className="ava-terminal absolute inset-0 py-2 pl-3" />
        {agent && <DictateButton onFocus={() => term.current?.focus()} />}
      </div>
    </div>
  );
}

/** Talk to the agent: the text goes to its prompt. Shows while hovering, and while listening. */
function DictateButton({ onFocus }: { onFocus: () => void }) {
  const dictation = useDictation();
  const listening = dictation.phase === 'listening';
  const busy = dictation.phase === 'transcribing';
  return (
    <button
      type="button"
      aria-label={listening ? 'Stop and type what was said' : 'Dictate to the agent'}
      title={listening ? 'Stop (⌘⇧D)' : 'Dictate (⌘⇧D, hold to talk)'}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => {
        if (!listening) onFocus();
        toggleDictation();
      }}
      className={`absolute top-2 right-4 z-10 grid size-8 place-items-center rounded-full border shadow-sm transition-[opacity,color,background-color] duration-150 ${
        listening
          ? 'border-danger/40 bg-danger/15 text-danger opacity-100'
          : 'border-border bg-panel text-muted opacity-0 group-hover/term:opacity-100 hover:text-foreground focus-visible:opacity-100'
      } ${busy ? 'opacity-100' : ''}`}
    >
      <Mic className={`size-4 ${busy ? 'animate-pulse text-accent' : ''}`} />
    </button>
  );
}
