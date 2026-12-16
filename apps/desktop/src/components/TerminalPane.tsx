import {
  ArrowDownIcon,
  ArrowUpIcon,
  ClipboardIcon,
  CopyIcon,
  EraserIcon,
  MagnifyingGlassIcon,
  MicrophoneIcon,
  SelectionAllIcon,
  XIcon,
} from '@getnothing/icons';
import { openUrl } from '@tauri-apps/plugin-opener';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { WebLinksAddon } from '@xterm/addon-web-links';

import '@xterm/xterm/css/xterm.css';
import { type ILink, type ITerminalOptions, Terminal } from '@xterm/xterm';
import { type DragEvent, type MouseEvent, type ReactNode, useEffect, useRef, useState } from 'react';

import { useLimitHits } from '@/lib/activity';
import { noteInput, registerAgentInput } from '@/lib/agentInput';
import { useSettingValue } from '@/lib/appearance';
import { terminalLinksInBrowser } from '@/lib/browserNav';
import { type DemoTerminal, playDemoTerminal } from '@/lib/demoTerminal';
import { DICTATION_EVENT, toggleDictation, useDictation } from '@/lib/dictation';
import {
  native,
  onTerminalExit,
  terminalAttach,
  terminalClose,
  terminalOpen,
  terminalResize,
  terminalStageDrop,
  terminalWrite,
} from '@/lib/native';
import { isMac, keyLabel } from '@/lib/platform';
import { processStarted, usePoppedOut } from '@/lib/popout';
import { agentEnded, agentOutput, seen } from '@/lib/sessionActivity';
import { gateLaunch, type LaunchGate, type LaunchWait, launchLabel } from '@/lib/watchdog';

import { LaunchWaiting } from './LaunchWaiting';
import { LimitBanner } from './LimitHandover';
import { useOverlay } from './Overlay';
import { PoppedOutNotice } from './PoppedOut';

type CursorStyle = NonNullable<ITerminalOptions['cursorStyle']>;
type BellStyle = 'none' | 'visual' | 'sound';

function cursorStyleOf(value: unknown): CursorStyle {
  return value === 'bar' || value === 'underline' ? value : 'block';
}

function bellStyleOf(value: unknown): BellStyle {
  return value === 'visual' || value === 'sound' ? value : 'none';
}

/** The processes of the terminal tabs, by tab: to end one before its conversation goes on elsewhere. */
const processes = new Map<string, number>();

/** The process of a terminal tab open in this window, for a pop-out window to attach to. */
export function terminalProcess(tab: string): number | null {
  return processes.get(tab) ?? null;
}

/** Ends a terminal tab's process and waits for it to be gone (3 s at most). */
export async function stopTerminal(tab: string): Promise<void> {
  const id = processes.get(tab);
  if (id === undefined) return;
  await new Promise<void>((resolve) => {
    let off = () => {};
    const done = () => {
      window.clearTimeout(timer);
      off();
      resolve();
    };
    const timer = window.setTimeout(done, 3000);
    void onTerminalExit((ended) => {
      if (ended === id) done();
    }).then((unlisten) => {
      off = unlisten;
    });
    terminalClose(id).catch(done);
  });
}

/** What types into the terminal tabs, by tab: for text sent to an agent from elsewhere (the browser's notes). */
const inputs = new Map<string, (text: string) => void>();

/**
 * Sends a message to the agent of a terminal tab: pasted at its prompt, as one block, then Enter. False when the tab
 * has no terminal open.
 */
export function sendToTerminal(tab: string, text: string): boolean {
  const send = inputs.get(tab);
  send?.(text);
  return send !== undefined;
}

/** The agent terminals open, by tab: the folder each agent works in. */
const agentTabs = new Map<string, string>();

/** Whether an agent has a terminal open in `workspace` (a session's folder, or the project's). */
export function hasAgentIn(workspace: string): boolean {
  return [...agentTabs.values()].includes(workspace);
}

/** Sends a message to the agent working in `workspace`, as `sendToTerminal` does: false when none has a terminal. */
export function sendToAgentIn(workspace: string, text: string): boolean {
  const tab = [...agentTabs.entries()].find(([, folder]) => folder === workspace)?.[0];
  return tab !== undefined && sendToTerminal(tab, text);
}

/** The terminal last focused, for the palette's terminal commands. */
let focusedTerminal: { clear: () => void; find: () => void } | null = null;

/** Clears the terminal last focused (its scrollback too). */
export function clearFocusedTerminal() {
  focusedTerminal?.clear();
}

/** Opens the find bar of the terminal last focused. */
export function findInFocusedTerminal() {
  focusedTerminal?.find();
}

/** `src/pay.ts:12:3`, `./a/b.rs:4`, `/abs/path.py(7)`: a file with an extension, then a line and maybe a column. */
const FILE_LINK =
  /(?:^|[\s'"`([])((?:\.{0,2}\/)?[\w@.-]+(?:\/[\w@.-]+)*\.[A-Za-z]\w*)(?::(\d+)(?::(\d+))?|\((\d+)(?:,\s*(\d+))?\))/g;

/** The `file:line` places in a line of the terminal. */
export function fileLinks(text: string): { start: number; end: number; path: string; line: number }[] {
  const found = [];
  for (const match of text.matchAll(FILE_LINK)) {
    const path = match[1] ?? '';
    const start = match.index + match[0].indexOf(path);
    const line = Number(match[2] ?? match[4]);
    found.push({ start, end: match.index + match[0].length, path, line });
  }
  return found;
}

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
    // The scrollbar as the app's own (styles.css): the foreground, faint, stronger under the pointer.
    scrollbarSliderBackground: `${fg}29`,
    scrollbarSliderHoverBackground: `${fg}4d`,
    scrollbarSliderActiveBackground: `${fg}66`,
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
 * running while other tabs show; closing the tab ends it. Settings (`terminal.*`) apply live; the shell is chosen
 * when the tab opens.
 */
export function TerminalPane({
  projectId,
  command,
  agent,
  member = null,
  account = null,
  designServer = false,
  tab,
  dir,
  workspace,
  visible,
  onTitle,
  onOpenFile,
  onOpenUrl,
  attach = null,
}: {
  projectId: string;
  command: string[] | null;
  agent: string | null;
  /** The team member the agent runs as. */
  member?: string | null;
  /** The agent's account, when not the project's or the active one. */
  account?: string | null;
  /** The design server's terminal: the backend reads its output for the server's URL and its end. */
  designServer?: boolean;
  /** The tab's key, to find its process (stopTerminal). */
  tab?: string;
  dir: string | null;
  /** The folder the agent works in: its activity shows on the session. */
  workspace?: string | null;
  visible: boolean;
  onTitle: (title: string) => void;
  /** A `file:line` clicked with ⌘: the path as the terminal wrote it, relative or absolute. */
  onOpenFile?: (path: string, line: number) => void;
  /** A http(s) link clicked in the terminal: opens in AVA's browser when that setting says so. */
  onOpenUrl?: (url: string) => void;
  /**
   * A terminal already open in the main window (a pop-out window's): shown here, its process left running when this
   * pane goes.
   */
  attach?: number | null;
}) {
  const host = useRef<HTMLDivElement>(null);
  const term = useRef<Terminal | null>(null);
  const fit = useRef<FitAddon | null>(null);
  const id = useRef<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [waiting, setWaiting] = useState<LaunchWait | null>(null);
  const search = useRef<SearchAddon | null>(null);
  const [finding, setFinding] = useState(false);
  const [dropping, setDropping] = useState(false);
  const findingRef = useRef(setFinding);
  const { openMenu, choose } = useOverlay();
  const chooseRef = useRef(choose);
  chooseRef.current = choose;
  const openFileRef = useRef(onOpenFile);
  openFileRef.current = onOpenFile;
  const fontSize = useSettingValue('terminal.fontSize');
  const fontFamily = useSettingValue('terminal.fontFamily');
  const familyRef = useRef(fontFamily);
  familyRef.current = fontFamily;
  const family = () =>
    typeof familyRef.current === 'string' && familyRef.current.trim()
      ? familyRef.current
      : cssVar('--font-mono') || 'monospace';
  const lineHeight = useSettingValue('terminal.lineHeight');
  const cursorStyle = cursorStyleOf(useSettingValue('terminal.cursorStyle'));
  const cursorBlink = useSettingValue('terminal.cursorBlink') !== false;
  const scrollback = useSettingValue('terminal.scrollback');
  const copyOnSelection = useSettingValue('terminal.copyOnSelection') === true;
  const copyRef = useRef(copyOnSelection);
  copyRef.current = copyOnSelection;
  const optionIsMeta = useSettingValue('terminal.macOptionIsMeta') !== false;
  const bellStyle = bellStyleOf(useSettingValue('terminal.bellStyle'));
  const openLinksInBrowser = terminalLinksInBrowser(useSettingValue('browser.openTerminalLinks'));
  const pasteWarning = useSettingValue('terminal.enableMultiLinePasteWarning');
  const pasteWarningRef = useRef(pasteWarning);
  pasteWarningRef.current = pasteWarning;
  const sensitivity = useSettingValue('terminal.scrollSensitivity');
  const shiftEnter = useSettingValue('terminal.shiftEnterNewline') !== false;
  const shiftEnterRef = useRef(shiftEnter);
  shiftEnterRef.current = shiftEnter;
  const bellRef = useRef(bellStyle);
  bellRef.current = bellStyle;
  const openUrlRef = useRef(onOpenUrl);
  openUrlRef.current = onOpenUrl;
  const openLinksRef = useRef(openLinksInBrowser);
  openLinksRef.current = openLinksInBrowser;
  const titleRef = useRef(onTitle);
  titleRef.current = onTitle;
  const limits = useLimitHits();
  const limit = agent && workspace ? limits.get(workspace) : undefined;
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  // Shown in a pop-out window: this pane steps aside (its size no longer drives the PTY's), then takes it back.
  const popped = usePoppedOut(attach === null ? tab : null);
  const poppedRef = useRef(popped);
  poppedRef.current = popped;
  /** Where the terminal's output goes in this pane, set once the terminal is made. */
  const output = useRef<(bytes: Uint8Array) => void>(() => {});
  useEffect(() => {
    if (visible && workspace) seen(workspace);
  }, [visible, workspace]);

  useEffect(() => {
    const root = host.current;
    if (!root) return;
    const terminal = new Terminal({
      fontFamily: family(),
      fontSize: Number.parseFloat(cssVar('--ava-code-size')) || 12.5,
      lineHeight: 1.25,
      cursorBlink: true,
      cursorStyle: 'block',
      allowProposedApi: true,
      scrollback: 10_000,
      macOptionIsMeta: true,
      theme: theme(),
    });
    const fitAddon = new FitAddon();
    terminal.loadAddon(fitAddon);
    const searchAddon = new SearchAddon();
    terminal.loadAddon(searchAddon);
    search.current = searchAddon;
    // ⌘-click on `src/pay.ts:12` opens the file at that line.
    const links = terminal.registerLinkProvider({
      provideLinks(row, callback) {
        const line = terminal.buffer.active.getLine(row - 1)?.translateToString(true) ?? '';
        const found: ILink[] = fileLinks(line).map((link) => ({
          range: { start: { x: link.start + 1, y: row }, end: { x: link.end, y: row } },
          text: line.slice(link.start, link.end),
          decorations: { pointerCursor: true, underline: true },
          activate: (event) => {
            if (event.metaKey || event.ctrlKey) openFileRef.current?.(link.path, link.line);
          },
        }));
        callback(found.length ? found : undefined);
      },
    });
    terminal.loadAddon(
      new WebLinksAddon((_, uri) => {
        if (openLinksRef.current && openUrlRef.current) openUrlRef.current(uri);
        else void openUrl(uri);
      }),
    );
    // xterm only reports the bell; what it does (a flash or a beep) is the setting's.
    terminal.onBell(() => {
      if (bellRef.current === 'visual') {
        root.animate([{ opacity: 0.55 }, { opacity: 1 }], { duration: 150 });
      } else if (bellRef.current === 'sound') {
        const audio = new AudioContext();
        const tone = audio.createOscillator();
        tone.frequency.value = 880;
        tone.connect(audio.destination);
        tone.start();
        tone.stop(audio.currentTime + 0.08);
        tone.onended = () => void audio.close();
      }
    });
    terminal.open(root);
    term.current = terminal;
    fit.current = fitAddon;
    if (root.clientWidth > 0) fitAddon.fit();

    terminal.attachCustomKeyEventHandler((event) => {
      // On Linux Ctrl belongs to the shell: Ctrl+Shift copies, pastes and finds, as GNOME Terminal does.
      if (!isMac && event.type === 'keydown' && event.ctrlKey && event.shiftKey) {
        const key = event.key.toLowerCase();
        if (key === 'c' && terminal.hasSelection()) void navigator.clipboard.writeText(terminal.getSelection());
        else if (key === 'v') void navigator.clipboard.readText().then((text) => terminal.paste(text));
        else if (key === 'f') findingRef.current(true);
        if (['c', 'v', 'f'].includes(key)) {
          event.preventDefault();
          return false;
        }
      }
      if (event.type === 'keydown' && event.metaKey && !event.shiftKey && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        findingRef.current(true);
        return false;
      }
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
    terminal.onSelectionChange(() => {
      const text = terminal.getSelection();
      if (copyRef.current && text) void navigator.clipboard.writeText(text);
    });
    const api = { clear: () => terminal.clear(), find: () => findingRef.current(true) };
    const onFocus = () => {
      focusedTerminal = api;
    };
    terminal.textarea?.addEventListener('focus', onFocus);
    // Several lines pasted run as several commands: asked first, unless the program takes pastes as a block.
    const onPaste = (event: ClipboardEvent) => {
      const text = event.clipboardData?.getData('text/plain') ?? '';
      const lines = text.replace(/\r?\n$/, '').split(/\r?\n/).length;
      const setting = pasteWarningRef.current;
      if (lines < 2 || setting === 'never' || setting === false) return;
      if (setting !== 'always' && terminal.modes.bracketedPasteMode) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      void chooseRef
        .current({
          title: `Paste ${lines} lines?`,
          body: 'Each line may run as a command in the terminal.',
          choices: [
            { id: 'paste', label: 'Paste' },
            { id: 'one', label: 'Paste as one line' },
            { id: 'cancel', label: 'Cancel' },
          ],
        })
        .then((picked) => {
          if (picked === 'paste') terminal.paste(text);
          if (picked === 'one') terminal.paste(text.replace(/\r?\n/g, ' ').trim());
          terminal.focus();
        });
    };
    root.addEventListener('paste', onPaste, true);

    const run = { closed: false };
    const onBytes = (bytes: Uint8Array) => {
      terminal.write(bytes);
      if (agent && workspace) agentOutput(workspace, () => visibleRef.current);
    };
    output.current = onBytes;
    const exits = onTerminalExit((ended, code) => {
      if (ended !== id.current) return;
      if (tab) processes.delete(tab);
      if (agent && workspace) agentEnded(workspace);
      terminal.write(`\r\n\x1b[2m[Process ended${code === null ? '' : ` with code ${code}`}]\x1b[0m\r\n`);
      id.current = null;
    });
    // An agent asks the watchdog first: it may wait in line while the machine is short of resources.
    // A pop-out window's pane attaches to the terminal the main window opened: no launch, no new process.
    const launch =
      attach === null && (agent || member)
        ? gateLaunch(projectId, launchLabel(agent, member, workspace ?? dir), setWaiting)
        : null;
    const gate: Promise<LaunchGate> = launch ? launch.gate : Promise.resolve({ go: true, ticket: null });
    let demo: DemoTerminal | null = null;
    void gate.then((decided) => {
      if (run.closed) return;
      if (!decided.go) {
        terminal.write('\x1b[2m[Start cancelled]\x1b[0m\r\n');
        return;
      }
      // In a browser (`pnpm dev:web`) there is no shell: a recorded session plays instead, and says its agent works.
      if (native && attach !== null) {
        id.current = attach;
        terminalAttach(attach, onBytes).then(
          () => redraw(attach, terminal),
          (e: unknown) => setError(String(e)),
        );
        return;
      }
      if (!native) {
        demo = playDemoTerminal(
          (text) => {
            terminal.write(text);
            if (agent && workspace) agentOutput(workspace, () => visibleRef.current);
          },
          agent,
          { projectId, member, command, folder: workspace ?? dir },
        );
        return;
      }
      terminalOpen(
        projectId,
        command,
        agent,
        dir,
        terminal.cols,
        terminal.rows,
        onBytes,
        member,
        decided.ticket,
        account,
        designServer,
      ).then(
        (opened) => {
          if (run.closed) void terminalClose(opened);
          else {
            id.current = opened;
            if (tab) {
              processes.set(tab, opened);
              processStarted();
            }
          }
        },
        (e: unknown) => setError(String(e)),
      );
    });
    const input = terminal.onData((data) => {
      if (id.current !== null) void terminalWrite(id.current, data);
      else demo?.input(data);
      // What the user types to an agent: the "running without you" nudge counts from it.
      if (agent && workspace) noteInput(workspace);
    });
    // Dictated text, typed as a paste at the prompt.
    const dictated = (event: Event) => {
      if (event instanceof CustomEvent && typeof event.detail === 'string') terminal.paste(event.detail);
    };
    root.addEventListener(DICTATION_EVENT, dictated);
    if (tab && agent && workspace) agentTabs.set(tab, workspace);
    const sendText = (text: string) => {
      // The recorded session of the preview has no prompt to paste into: the message shows as typed there.
      if (!native) {
        terminal.write(`\r\n\x1b[1m>\x1b[0m ${text.trimEnd().replace(/\n/g, '\r\n  ')}\r\n`);
        return;
      }
      terminal.paste(text);
      // After the paste has landed, or the agent's prompt takes the Enter as a new line of it.
      window.setTimeout(() => {
        if (id.current !== null) void terminalWrite(id.current, '\r');
      }, 150);
    };
    if (tab) inputs.set(tab, sendText);
    // A goal's next prompt or a re-brief reaches the agent here (lib/agentInput.ts).
    const unregister =
      agent && workspace
        ? registerAgentInput(workspace, {
            send: sendText,
            interrupt: () => {
              if (id.current !== null) void terminalWrite(id.current, '\x1b');
            },
          })
        : null;
    terminal.onResize(({ cols, rows }) => {
      if (id.current !== null && !poppedRef.current) void terminalResize(id.current, cols, rows);
    });

    const resize = new ResizeObserver(() => {
      if (root.clientWidth > 0 && root.clientHeight > 0) fitAddon.fit();
    });
    resize.observe(root);
    // The theme or the fonts changed.
    const restyle = new MutationObserver(() => {
      terminal.options.theme = theme();
      terminal.options.fontFamily = family();
    });
    restyle.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style'] });

    return () => {
      run.closed = true;
      launch?.cancel();
      if (tab) processes.delete(tab);
      demo?.stop();
      resize.disconnect();
      restyle.disconnect();
      links.dispose();
      root.removeEventListener('paste', onPaste, true);
      terminal.textarea?.removeEventListener('focus', onFocus);
      if (focusedTerminal === api) focusedTerminal = null;
      input.dispose();
      root.removeEventListener(DICTATION_EVENT, dictated);
      if (tab) inputs.delete(tab);
      if (tab) agentTabs.delete(tab);
      unregister?.();
      void exits.then((stop) => stop());
      // A pop-out's pane leaves the terminal running: the main window takes it back.
      if (id.current !== null && attach === null) void terminalClose(id.current);
      terminal.dispose();
    };
    // One terminal for the tab's life.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Back from a pop-out window: the output comes here again, from what the terminal wrote last.
  const wasPopped = useRef(false);
  useEffect(() => {
    if (popped) {
      wasPopped.current = true;
      return;
    }
    if (!wasPopped.current) return;
    wasPopped.current = false;
    const terminal = term.current;
    const opened = id.current;
    if (!terminal || opened === null || !native) return;
    terminal.reset();
    terminalAttach(opened, (bytes) => output.current(bytes)).then(
      () => {
        if (host.current && host.current.clientWidth > 0) fit.current?.fit();
        redraw(opened, terminal);
      },
      (e: unknown) => setError(String(e)),
    );
  }, [popped]);

  useEffect(() => {
    if (term.current) term.current.options.scrollSensitivity = typeof sensitivity === 'number' ? sensitivity : 3;
  }, [sensitivity]);

  // terminal.* appearance and behaviour: applied as they change.
  useEffect(() => {
    const terminal = term.current;
    if (!terminal) return;
    terminal.options.fontSize =
      typeof fontSize === 'number' && fontSize > 0 ? fontSize : Number.parseFloat(cssVar('--ava-code-size')) || 12.5;
    terminal.options.fontFamily = family();
    terminal.options.lineHeight = typeof lineHeight === 'number' && lineHeight >= 1 ? lineHeight : 1.25;
    terminal.options.cursorStyle = cursorStyle;
    terminal.options.cursorBlink = cursorBlink;
    terminal.options.scrollback = typeof scrollback === 'number' && scrollback > 0 ? scrollback : 10_000;
    terminal.options.macOptionIsMeta = optionIsMeta;
    if (host.current && host.current.clientWidth > 0) fit.current?.fit();
  }, [fontSize, fontFamily, lineHeight, cursorStyle, cursorBlink, scrollback, optionIsMeta]);

  // Files dropped from Finder are typed as quoted paths, as macOS Terminal does: an agent picks an image path up as an
  // attachment. The webview gives the bytes, not the path, so each file is first kept in a temporary folder.
  const droppable = (event: DragEvent) => native && event.dataTransfer.types.includes('Files');
  function dropFiles(event: DragEvent) {
    setDropping(false);
    if (!droppable(event)) return;
    event.preventDefault();
    const files = [...event.dataTransfer.files];
    void Promise.all(files.map((file) => terminalStageDrop(file)))
      .then((paths) => {
        if (id.current !== null && paths.length) void terminalWrite(id.current, `${paths.join(' ')} `);
        term.current?.focus();
      })
      .catch((e: unknown) => setError(String(e)));
  }

  function contextMenu(event: MouseEvent) {
    const terminal = term.current;
    if (!terminal) return;
    event.preventDefault();
    openMenu(event, [
      {
        label: 'Copy',
        icon: CopyIcon,
        shortcut: isMac ? '⌘C' : 'Ctrl+Shift+C',
        disabled: !terminal.hasSelection(),
        onSelect: () => void navigator.clipboard.writeText(terminal.getSelection()),
      },
      {
        label: 'Paste',
        icon: ClipboardIcon,
        shortcut: isMac ? '⌘V' : 'Ctrl+Shift+V',
        onSelect: () => void navigator.clipboard.readText().then((text) => terminal.paste(text)),
      },
      {
        label: 'Select all',
        icon: SelectionAllIcon,
        shortcut: isMac ? '⌘A' : undefined,
        onSelect: () => terminal.selectAll(),
      },
      'separator',
      {
        label: 'Find',
        icon: MagnifyingGlassIcon,
        shortcut: isMac ? '⌘F' : 'Ctrl+Shift+F',
        onSelect: () => setFinding(true),
      },
      { label: 'Clear', icon: EraserIcon, onSelect: () => terminal.clear() },
    ]);
  }

  useEffect(() => {
    if (!visible) return;
    const frame = requestAnimationFrame(() => {
      if (host.current && host.current.clientWidth > 0) fit.current?.fit();
      term.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [visible]);

  return (
    <div className={`relative min-h-0 flex-1 flex-col bg-panel ${visible ? 'flex' : 'hidden'}`}>
      {limit && <LimitBanner hit={limit} projectId={projectId} />}
      {error && <p className="px-4 py-2 text-danger">{error}</p>}
      {/* xterm sits in an absolute box: its rows never push the pane taller than the space it has. */}
      {popped && <PoppedOutNotice label={popped} what="terminal" />}
      <div
        className={`group/term relative min-h-0 flex-1 overflow-hidden ${dropping ? 'outline-2 -outline-offset-2 outline-accent' : ''}`}
        onContextMenu={contextMenu}
        onDragOver={(event) => {
          if (!droppable(event)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = 'copy';
          setDropping(true);
        }}
        onDragLeave={(event) => {
          if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)))
            setDropping(false);
        }}
        onDrop={dropFiles}
      >
        <div ref={host} className="ava-terminal absolute inset-0 py-2 pl-3" />
        {finding && search.current && (
          <FindBar
            search={search.current}
            onClose={() => {
              setFinding(false);
              search.current?.clearDecorations();
              term.current?.focus();
            }}
          />
        )}
        {agent && !finding && <DictateButton onFocus={() => term.current?.focus()} />}
        {waiting && <LaunchWaiting wait={waiting} />}
      </div>
    </div>
  );
}

/**
 * The PTY takes this pane's size, a row short then right, so the program in it (an agent's screen) draws itself again:
 * the replayed output may have begun mid-screen.
 */
function redraw(id: number, terminal: Terminal) {
  void terminalResize(id, terminal.cols, Math.max(2, terminal.rows - 1));
  window.setTimeout(() => void terminalResize(id, terminal.cols, terminal.rows), 80);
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
      title={keyLabel(listening ? 'Stop (⌘⇧D)' : 'Dictate (⌘⇧D, hold to talk)')}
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
      <MicrophoneIcon className={`size-4 ${busy ? 'animate-pulse text-accent' : ''}`} />
    </button>
  );
}

/** Find in the terminal's text and scrollback: Enter for the next match, ⇧Enter for the one before. */
function FindBar({ search, onClose }: { search: SearchAddon; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const [count, setCount] = useState<{ index: number; total: number } | null>(null);
  useEffect(() => {
    const results = search.onDidChangeResults(({ resultIndex, resultCount }) =>
      setCount({ index: resultIndex, total: resultCount }),
    );
    return () => results.dispose();
  }, [search]);
  const options = {
    decorations: {
      matchOverviewRuler: cssVar('--ava-warning'),
      activeMatchColorOverviewRuler: cssVar('--ava-accent'),
      matchBackground: `${cssVar('--ava-warning')}55`,
      activeMatchBackground: `${cssVar('--ava-accent')}88`,
    },
  };
  const next = (back = false) => {
    if (!query) return;
    if (back) search.findPrevious(query, options);
    else search.findNext(query, options);
  };
  let label = '';
  if (query && count) label = count.total ? `${count.index + 1} of ${count.total}` : 'No results';
  return (
    <div className="absolute top-2 right-4 z-20 flex h-8 items-center gap-1 rounded-md border border-border bg-panel pr-1 pl-2 shadow-sm">
      <MagnifyingGlassIcon className="size-3.5 text-faint" />
      <input
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- opened by ⌘F to type in
        autoFocus
        aria-label="Find in the terminal"
        value={query}
        placeholder="Find"
        onChange={(e) => {
          setQuery(e.target.value);
          if (e.target.value) search.findNext(e.target.value, { ...options, incremental: true });
          else {
            search.clearDecorations();
            setCount(null);
          }
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') next(e.shiftKey);
          if (e.key === 'Escape') onClose();
        }}
        className="w-44 bg-transparent text-xs outline-none placeholder:text-faint"
      />
      <span className="min-w-14 text-right text-[11px] text-faint tabular-nums">{label}</span>
      <IconButton label="Previous match (⇧Enter)" onClick={() => next(true)}>
        <ArrowUpIcon className="size-3.5" />
      </IconButton>
      <IconButton label="Next match (Enter)" onClick={() => next()}>
        <ArrowDownIcon className="size-3.5" />
      </IconButton>
      <IconButton label="Close (Esc)" onClick={onClose}>
        <XIcon className="size-3.5" />
      </IconButton>
    </div>
  );
}

function IconButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="grid size-6 place-items-center rounded text-muted hover:bg-hover hover:text-foreground"
    >
      {children}
    </button>
  );
}
