import type { EditorView } from '@codemirror/view';
import {
  ChevronRight,
  Code2,
  Columns2,
  Container,
  Eye,
  FileCode2,
  Globe,
  Plus,
  Sparkles,
  SquareTerminal,
  X,
} from 'lucide-react';
import { type MouseEvent, useEffect, useRef, useState } from 'react';

import { AGENT_NAMES, type Project, api, errorMessage } from '@/lib/api';
import { AUTOCOMPLETE_KEY, useSettingValue } from '@/lib/appearance';
import { runCommand, shortcutLabel, useCommand } from '@/lib/commands';
import { type LintResult, setProblems } from '@/lib/diagnostics';
import { baseName, formatBytes } from '@/lib/format';
import { COMMIT_AGENT_KEY, COMMIT_MODEL_KEY, quickModel } from '@/lib/gitmoji';
import { browserGo, ideSelection, ideWorkspace, onIdeOpenFile } from '@/lib/native';
import { reportActivity } from '@/lib/presence';
import { dirty, type Editor, type EditorTab, isFilePath } from '@/lib/useEditor';

import { BrowserPane } from './BrowserPane';
import { CodeEditor } from './CodeEditor';
import { DockerDashboard } from './DockerMonitor';
import { FileIcon } from './FileExplorer';
import { MarkdownPreview } from './MarkdownPreview';
import { useOverlay } from './Overlay';
import { type TabOption, Tabs } from './Tabs';
import { TerminalPane } from './TerminalPane';

/**
 * The Code tab, VS Code-like: the files opened from the explorer in tabs (a preview tab in italics gives way to the
 * next one until you edit it or double-click), a path above the text, line and column below. ⌘S saves, ⌘W closes,
 * ⌃Tab moves between files.
 */
export function CodeView({ project, editor, visible }: { project: Project; editor: Editor; visible: boolean }) {
  const { tabs, active, buffers } = editor;
  const [cursor, setCursor] = useState<{ line: number; column: number } | null>(null);
  // Ctrl+K: the instruction box, under the selection.
  const [asking, setAsking] = useState<{
    view: EditorView;
    from: number;
    to: number;
    top: number;
    left: number;
  } | null>(null);
  const { openMenu, confirm } = useOverlay();
  const strip = useRef<HTMLDivElement>(null);

  // Claude Code's IDE link: the folder and open files, the selection, and the files it asks to open.
  const root = project.workspace ?? project.path;
  useEffect(() => {
    if (!visible || !root) return;
    ideWorkspace(
      [root],
      tabs
        .filter((t) => isFilePath(t.path))
        .map((t) => ({
          uri: `file://${encodeURI(`${root}/${t.path}`)}`,
          isActive: t.path === active,
          label: baseName(t.path),
          languageId: '',
          isDirty: dirty(buffers.get(t.path)),
        })),
    );
  }, [visible, root, tabs, active, buffers]);
  useEffect(() => {
    if (!visible || !root) return undefined;
    return onIdeOpenFile((path) => {
      if (path.startsWith(`${root}/`)) editor.open(path.slice(root.length + 1), { pin: true });
    });
  }, [visible, root, editor]);
  // Autocomplete from a local model (settings: editor.autocomplete), off without one.
  const completeModel = useSettingValue(AUTOCOMPLETE_KEY);
  const autocomplete =
    typeof completeModel === 'string' && completeModel.trim()
      ? (before: string, after: string) => api.codeComplete(completeModel.trim(), before, after)
      : undefined;
  const selectionTimer = useRef<number | undefined>(undefined);
  function reportSelection(view: EditorView) {
    if (!root || !active) return;
    window.clearTimeout(selectionTimer.current);
    selectionTimer.current = window.setTimeout(() => {
      const { from, to } = view.state.selection.main;
      const at = (pos: number) => {
        const line = view.state.doc.lineAt(pos);
        return { line: line.number - 1, character: pos - line.from };
      };
      const filePath = `${root}/${active}`;
      ideSelection({
        text: view.state.sliceDoc(from, to),
        filePath,
        fileUrl: `file://${encodeURI(filePath)}`,
        selection: { start: at(from), end: at(to), isEmpty: from === to },
      });
    }, 150);
  }

  async function close(path: string) {
    if (dirty(buffers.get(path))) {
      const ok = await confirm({
        title: `Close ${baseName(path)} without saving?`,
        body: 'Its unsaved changes will be lost.',
        confirmLabel: 'Close without saving',
        danger: true,
      });
      if (!ok) return;
    }
    editor.close(path);
  }

  const [mdMode, setMdMode] = useState<MarkdownMode>(() => {
    const saved = localStorage.getItem('ava.markdown.mode');
    return saved === 'code' || saved === 'preview' ? saved : 'split';
  });
  function showMarkdown(mode: MarkdownMode) {
    setMdMode(mode);
    localStorage.setItem('ava.markdown.mode', mode);
  }
  const fileActive = active !== null && isFilePath(active);
  const markdown = fileActive && /\.(md|mdx|markdown)$/i.test(active);
  const mode: MarkdownMode = markdown ? mdMode : 'code';

  useCommand(['save', 'closeEditor', 'nextEditor', 'previousEditor', 'markdownPreview'], (id) => {
    if (!visible) return;
    if (id === 'markdownPreview' && markdown) showMarkdown(mdMode === 'preview' ? 'code' : 'preview');
    if (id === 'save' && active && fileActive) void saveAndReload(active);
    if (id === 'closeEditor' && active) void close(active);
    if (id === 'nextEditor') editor.cycle(1);
    if (id === 'previousEditor') editor.cycle(-1);
  });

  // A page AVA serves reloads when one of its files is saved.
  async function saveAndReload(path: string) {
    await editor.save(path);
    for (const tab of tabs) {
      if (tab.kind === 'browser' && tab.url && /^http:\/\/127\.0\.0\.1:\d+\//.test(tab.url)) {
        void browserGo(tab.path, 'reload').catch(() => {});
      }
    }
  }

  function addMenu(event: MouseEvent) {
    openMenu(event, [
      {
        label: 'New terminal',
        icon: SquareTerminal,
        shortcut: shortcutLabel('newTerminal'),
        onSelect: () => editor.openTerminal(),
      },
      {
        label: 'New browser tab',
        icon: Globe,
        shortcut: shortcutLabel('newBrowser'),
        onSelect: () => editor.openBrowser('https://duckduckgo.com', 'New tab'),
      },
    ]);
  }

  // The active tab stays in sight.
  useEffect(() => {
    if (!active) return;
    strip.current?.querySelector(`[data-path="${CSS.escape(active)}"]`)?.scrollIntoView({ inline: 'nearest' });
  }, [active]);

  function menu(event: MouseEvent, path: string) {
    const tab = tabs.find((t) => t.path === path);
    if (tab && !isFilePath(path)) {
      openMenu(event, [
        { label: 'Close', onSelect: () => editor.close(path) },
        { label: 'Close others', onSelect: () => editor.closeOthers(path) },
        ...(tab.kind === 'browser'
          ? [
              'separator' as const,
              { label: 'Reload', onSelect: () => void browserGo(path, 'reload') },
              { label: 'Copy address', onSelect: () => void navigator.clipboard.writeText(tab.url ?? '') },
            ]
          : []),
      ]);
      return;
    }
    openMenu(event, [
      { label: 'Close', onSelect: () => void close(path) },
      { label: 'Close others', onSelect: () => editor.closeOthers(path) },
      'separator',
      { label: 'Keep open', disabled: !tabs.find((t) => t.path === path)?.preview, onSelect: () => editor.pin(path) },
      { label: 'Copy relative path', onSelect: () => void navigator.clipboard.writeText(path) },
      {
        label: 'Copy path',
        onSelect: () => void navigator.clipboard.writeText(`${project.path ?? ''}/${path}`),
      },
    ]);
  }

  const buffer = active ? buffers.get(active) : undefined;
  const saved = buffer?.saved;
  const [lint, setLint] = useState<{ path: string; result: LintResult; running: boolean } | null>(null);

  // The linters run on the file as saved: when it opens and after each save. Fast ones first, then the types.
  useEffect(() => {
    if (!active || saved === null || saved === undefined || !project.path) return;
    // An object, so the check after each await reads its value then.
    const run = { cancelled: false };
    const live = () => !run.cancelled;
    setLint((l) => (l?.path === active ? { ...l, running: true } : { path: active, result: EMPTY, running: true }));
    void (async () => {
      try {
        const fast = await api.lintFile(project.id, active, false);
        if (!live()) return;
        setLint({ path: active, result: fast, running: true });
        const full = await api.lintFile(project.id, active, true);
        if (live()) setLint({ path: active, result: full, running: false });
      } catch {
        if (live()) setLint((l) => (l ? { ...l, running: false } : l));
      }
    })();
    return () => {
      run.cancelled = true;
    };
  }, [active, saved, project.id, project.path]);

  // The status bar shows the problems of the file on screen.
  useEffect(() => {
    // Nothing to say for a file no linter reads, a Markdown file say.
    if (!visible || !active || lint?.path !== active || (!lint.running && lint.result.linters.length === 0)) {
      setProblems(null);
      return;
    }
    const list = lint.result.diagnostics;
    setProblems({
      path: active,
      linters: lint.result.linters,
      errors: list.filter((d) => d.severity === 'error').length,
      warnings: list.filter((d) => d.severity === 'warning').length,
      running: lint.running,
    });
  }, [visible, active, lint]);
  useEffect(() => () => setProblems(null), []);

  // Discord's presence: the tab on screen.
  const activeTab = tabs.find((t) => t.path === active);
  useEffect(() => {
    if (!visible || !activeTab) {
      reportActivity({ file: null, line: null, column: null, language: null, terminal: null, browser: false });
      return;
    }
    reportActivity({
      file: fileActive ? active : null,
      language: fileActive ? languageName(active) : null,
      line: fileActive ? (cursor?.line ?? 1) : null,
      column: fileActive ? (cursor?.column ?? 1) : null,
      editing: fileActive && dirty(buffers.get(active)),
      terminal: activeTab.kind === 'terminal' ? { agent: activeTab.agent ? agentLabel(activeTab.agent) : null } : null,
      browser: activeTab.kind === 'browser',
    });
  }, [visible, activeTab, fileActive, active, cursor, buffers]);
  useEffect(() => () => reportActivity({ file: null, terminal: null, browser: false }), []);
  const parts = fileActive ? active.split('/') : [];

  return (
    <div className={`min-h-0 flex-1 flex-col ${visible ? 'flex animate-enter' : 'hidden'}`}>
      {tabs.length > 0 && (
        <div
          ref={strip}
          role="tablist"
          aria-label="Open files"
          className="flex h-9 shrink-0 [scrollbar-width:none] items-stretch overflow-x-auto border-b border-border bg-window"
        >
          {tabs.map((tab) => {
            const selected = tab.path === active;
            const changed = dirty(buffers.get(tab.path));
            return (
              <div
                key={tab.path}
                data-path={tab.path}
                role="tab"
                aria-selected={selected}
                tabIndex={selected ? 0 : -1}
                title={tabTitle(tab)}
                onClick={() => editor.setActive(tab.path)}
                onDoubleClick={() => editor.pin(tab.path)}
                onAuxClick={(e) => e.button === 1 && void close(tab.path)}
                onContextMenu={(e) => menu(e, tab.path)}
                className={`group relative flex max-w-60 min-w-0 shrink-0 cursor-pointer items-center gap-1.5 border-r border-border pr-1.5 pl-3 text-[13px] ${
                  selected ? 'bg-panel text-foreground' : 'text-muted hover:bg-hover/60 hover:text-foreground'
                }`}
              >
                {selected && <span className="absolute inset-x-0 top-0 h-px bg-accent" />}
                <TabIcon tab={tab} />
                <span className={`truncate ${tab.preview ? 'italic' : ''}`}>{tabLabel(tab)}</span>
                <button
                  type="button"
                  aria-label={`Close ${tabLabel(tab)}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    void close(tab.path);
                  }}
                  className={`grid size-5 shrink-0 place-items-center rounded text-muted hover:bg-active hover:text-foreground ${
                    changed || selected ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                  }`}
                >
                  {changed ? <span className="size-2 rounded-full bg-foreground group-hover:hidden" /> : null}
                  <X className={`size-3.5 ${changed ? 'hidden group-hover:block' : ''}`} />
                </button>
              </div>
            );
          })}
          <button
            type="button"
            aria-label="New terminal or browser tab"
            title="New terminal or browser tab"
            onClick={addMenu}
            className="grid w-9 shrink-0 place-items-center text-muted hover:bg-hover/60 hover:text-foreground"
          >
            <Plus className="size-4" />
          </button>
        </div>
      )}

      {fileActive && (
        <nav
          aria-label="Path"
          className="flex h-7 shrink-0 items-center gap-1 overflow-hidden px-3 text-xs whitespace-nowrap text-muted"
        >
          {parts.map((part, i) => (
            <span key={`${i}-${part}`} className="flex items-center gap-1">
              {i > 0 && <ChevronRight className="size-3 text-faint" />}
              <span className={i === parts.length - 1 ? 'text-foreground' : ''}>{part}</span>
            </span>
          ))}
          {markdown && (
            <Tabs
              label="Markdown view"
              value={mdMode}
              options={MARKDOWN_MODES}
              onChange={showMarkdown}
              compact
              className="ml-auto scale-90"
            />
          )}
        </nav>
      )}

      <div className="flex min-h-0 flex-1 flex-col">
        {!active && (
          <Empty
            canOpen={project.path !== null}
            onTerminal={() => editor.openTerminal()}
            onBrowser={() => editor.openBrowser('https://duckduckgo.com', 'New tab')}
          />
        )}
        {tabs.map((tab) => {
          if (tab.kind === 'terminal') {
            return (
              <TerminalPane
                key={tab.path}
                projectId={project.id}
                command={tab.command ?? null}
                dir={tab.dir ?? null}
                agent={tab.agent ?? null}
                workspace={tab.workspace ?? project.path ?? null}
                visible={visible && tab.path === active}
                onTitle={(title) => editor.describe(tab.path, { title })}
              />
            );
          }
          if (tab.kind === 'docker') {
            return tab.path === active && visible ? (
              <DockerDashboard
                key={tab.path}
                projectId={project.id}
                opener={{
                  onTerminal: (command, title) => editor.openTerminal(command, title),
                  onBrowser: (url) => editor.openBrowser(url),
                }}
              />
            ) : null;
          }
          if (tab.kind !== 'browser') return null;
          return (
            <BrowserPane
              key={tab.path}
              label={tab.path}
              url={tab.url ?? 'about:blank'}
              visible={visible && tab.path === active}
              onDescribe={(info) => editor.describe(tab.path, info)}
              onNewTab={(url) => editor.openBrowser(url)}
            />
          );
        })}
        {active && buffer?.loading && <p className="px-4 py-3 text-muted">Opening {baseName(active)}…</p>}
        {active && buffer?.error && <p className="px-4 py-3 text-danger">{buffer.error}</p>}
        {active && buffer && (buffer.binary || buffer.tooLarge) && (
          <div className="grid flex-1 place-items-center text-center text-muted">
            <p className="max-w-sm">
              {buffer.binary
                ? `${baseName(active)} is a binary file: open it with its own app from the explorer’s menu.`
                : `${baseName(active)} is too large to open here (over ${formatBytes(4 * 1024 * 1024)}).`}
            </p>
          </div>
        )}
        {active && buffer && buffer.text !== null && (
          <div className="flex min-h-0 flex-1">
            {/* Kept while the preview shows, so its history and cursor stay. */}
            <div className={`min-h-0 min-w-0 flex-1 flex-col ${mode === 'preview' ? 'hidden' : 'flex'}`}>
              <CodeEditor
                key={active}
                path={active}
                text={buffer.text}
                reveal={editor.reveal}
                diagnostics={lint?.path === active ? lint.result.diagnostics : undefined}
                onChange={(text) => editor.edit(active, text)}
                onCursor={(line, column) => setCursor({ line, column })}
                onSelect={reportSelection}
                complete={autocomplete}
                onInlineEdit={(view) => {
                  const { from, to } = view.state.selection.main;
                  const at = view.coordsAtPos(to) ?? view.coordsAtPos(from);
                  const box = view.dom.getBoundingClientRect();
                  setAsking({
                    view,
                    from,
                    to,
                    top: (at?.bottom ?? box.top) - box.top + 6,
                    left: Math.max(8, Math.min((at?.left ?? box.left) - box.left, box.width - 420)),
                  });
                }}
              />
              {asking && (
                <InlineEdit
                  projectId={project.id}
                  path={active}
                  request={asking}
                  onClose={() => {
                    asking.view.focus();
                    setAsking(null);
                  }}
                />
              )}
            </div>
            {mode !== 'code' && (
              <div
                className={`flex min-h-0 min-w-0 flex-1 flex-col ${mode === 'split' ? 'border-l border-border' : ''}`}
              >
                <MarkdownPreview
                  text={buffer.text}
                  path={active}
                  onOpenFile={(path) => editor.open(path, { pin: true })}
                />
              </div>
            )}
          </div>
        )}
      </div>

      {active && buffer?.text !== null && buffer && (
        <footer className="flex h-6 shrink-0 items-center gap-4 border-t border-border px-3 text-[11px] text-muted tabular-nums">
          <span>{dirty(buffer) ? 'Unsaved changes' : 'Saved'}</span>
          {editor.error && <span className="text-danger">{editor.error}</span>}
          <span className="ml-auto">{cursor ? `Ln ${cursor.line}, Col ${cursor.column}` : ''}</span>
          <span>{languageName(active)}</span>
        </footer>
      )}
    </div>
  );
}

function Empty({
  canOpen,
  onTerminal,
  onBrowser,
}: {
  canOpen: boolean;
  onTerminal: () => void;
  onBrowser: () => void;
}) {
  return (
    <div className="grid flex-1 place-items-center">
      <div className="flex max-w-xs flex-col items-center gap-3 text-center">
        <FileCode2 className="size-6 text-faint" />
        <p className="text-muted">
          {canOpen
            ? 'Open a file from the explorer, or go to one by name.'
            : 'Choose the project’s folder to open its files here.'}
        </p>
        {canOpen && (
          <div className="flex flex-col gap-1.5 text-xs text-muted">
            <Hint label="Go to file" keys="mod+p" onClick={() => runCommand('quickOpen')} />
            <Hint label="Search in files" keys="mod+shift+f" onClick={() => runCommand('search')} />
            <Hint label="Toggle the explorer" keys="mod+b" onClick={() => runCommand('toggleExplorer')} />
            <Hint label="New terminal" keys="ctrl+`" onClick={onTerminal} />
            <Hint label="New browser tab" keys="mod+shift+o" onClick={onBrowser} />
          </div>
        )}
      </div>
    </div>
  );
}

function Hint({ label, keys, onClick }: { label: string; keys: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="flex items-center justify-between gap-6 hover:text-foreground">
      <span>{label}</span>
      <kbd className="rounded border border-border bg-window px-1.5 py-px font-sans text-[11px]">
        {shortcutLabel(keys)}
      </kbd>
    </button>
  );
}

const LANGUAGES: [RegExp, string][] = [
  [/\.tsx?$/, 'TypeScript'],
  [/\.jsx?$|\.mjs$|\.cjs$/, 'JavaScript'],
  [/\.rs$/, 'Rust'],
  [/\.py$/, 'Python'],
  [/\.go$/, 'Go'],
  [/\.json$/, 'JSON'],
  [/\.md$/, 'Markdown'],
  [/\.css$/, 'CSS'],
  [/\.html?$/, 'HTML'],
  [/\.ya?ml$/, 'YAML'],
  [/\.toml$/, 'TOML'],
  [/\.sh$/, 'Shell'],
  [/\.sql$/, 'SQL'],
];

function languageName(path: string): string {
  return LANGUAGES.find(([pattern]) => pattern.test(path))?.[1] ?? 'Plain text';
}

const EMPTY: LintResult = { linters: [], diagnostics: [] };

type MarkdownMode = 'code' | 'split' | 'preview';

const MARKDOWN_MODES: TabOption<MarkdownMode>[] = [
  { id: 'code', label: 'Code', icon: Code2 },
  { id: 'split', label: 'Side by side', icon: Columns2 },
  { id: 'preview', label: 'Preview', icon: Eye },
];

function tabLabel(tab: EditorTab): string {
  if (tab.kind === 'docker') return 'Docker';
  if (tab.kind === 'terminal') return tab.title || 'Terminal';
  if (tab.kind === 'browser') return tab.title || tab.url || 'New tab';
  return baseName(tab.path);
}

function tabTitle(tab: EditorTab): string {
  if (tab.kind === 'browser') return `${tab.title ?? ''}\n${tab.url ?? ''}`.trim();
  if (tab.kind === 'terminal') return tab.command?.join(' ') ?? tab.title ?? 'Terminal';
  return tab.path;
}

function TabIcon({ tab }: { tab: EditorTab }) {
  if (tab.kind === 'terminal') return <SquareTerminal className="size-4 shrink-0 text-muted" />;
  if (tab.kind === 'docker') return <Container className="size-4 shrink-0 text-muted" />;
  if (tab.kind === 'browser') return <Globe className="size-4 shrink-0 text-muted" />;
  return <FileIcon name={baseName(tab.path)} className="size-4" />;
}

function agentLabel(kind: string): string {
  return Object.entries(AGENT_NAMES).find(([id]) => id === kind)?.[1] ?? kind;
}

/** Ctrl+K's box: what to change; the agent's code replaces the selection, or goes in at the cursor, undoable. */
function InlineEdit({
  projectId,
  path,
  request,
  onClose,
}: {
  projectId: string;
  path: string;
  request: { view: EditorView; from: number; to: number; top: number; left: number };
  onClose: () => void;
}) {
  const [instruction, setInstruction] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const agent = useSettingValue(COMMIT_AGENT_KEY) === 'codex' ? 'codex' : 'claude';
  const model = useSettingValue(COMMIT_MODEL_KEY);

  async function run() {
    const { view, from, to } = request;
    const doc = view.state.doc.toString();
    setBusy(true);
    setError(null);
    try {
      const code = await api.inlineEdit(
        projectId,
        agent,
        quickModel(agent, model),
        path,
        doc.slice(0, from),
        doc.slice(from, to),
        doc.slice(to),
        instruction,
      );
      view.dispatch({ changes: { from, to, insert: code }, selection: { anchor: from, head: from + code.length } });
      onClose();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }

  return (
    <div
      className="absolute z-20 w-[420px] animate-pop rounded-lg border border-border-strong bg-panel p-1.5 shadow-[0_8px_24px_rgb(0_0_0/0.25)]"
      style={{ top: request.top, left: request.left }}
    >
      <div className="flex items-center gap-2 px-1.5">
        <Sparkles className={`size-3.5 shrink-0 ${busy ? 'animate-pulse text-accent' : 'text-muted'}`} />
        <input
          autoFocus
          aria-label="What to change"
          placeholder={request.from === request.to ? 'Write code here…' : 'Change the selection…'}
          value={instruction}
          disabled={busy}
          onChange={(e) => setInstruction(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') onClose();
            if (e.key === 'Enter' && instruction.trim()) void run();
          }}
          className="h-7 flex-1 bg-transparent text-[13px] outline-none placeholder:text-faint"
        />
        <span className="shrink-0 text-[11px] text-faint">{busy ? 'Writing…' : '↵'}</span>
      </div>
      {error && <p className="px-1.5 pt-1 text-xs text-danger">{error}</p>}
    </div>
  );
}
