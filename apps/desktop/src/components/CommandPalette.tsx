import {
  ArrowElbowDownLeftIcon,
  BracketsCurlyIcon,
  CheckSquareIcon,
  CircleDashedIcon,
  FolderPlusIcon,
  GitPullRequestIcon,
  MagnifyingGlassIcon,
  UsersIcon,
  XIcon,
} from '@getnothing/icons';
import { SquareSlash } from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';

import { type Project, api } from '@/lib/api';
import { COMMANDS, commandShortcut, runCommand, shortcutLabel, VIEW_SLOTS } from '@/lib/commands';
import { baseName } from '@/lib/format';
import type { IconComponent } from '@/lib/icons';
import { openAbsolute } from '@/lib/lsp';
import { findPullUrl, projectOfPull, pullLabel, pullNoun, type PullRef } from '@/lib/pulls';
import { recentFiles } from '@/lib/recent';
import {
  type FileSymbol,
  type WorkspaceSymbol,
  documentSymbols,
  focusedEditor,
  revealSymbol,
  workspaceSymbols,
} from '@/lib/symbols';
import { isDone, isStarted } from '@/lib/tasks';

import { FileIcon } from './FileExplorer';
import { ProjectLogo } from './ProjectLogo';
import { PROJECT_TABS, type ProjectTab, useProjectViews } from './projectTabs';

export type PaletteMode = 'all' | 'projects' | 'files' | 'tasks' | 'commands' | 'symbols' | 'workspace';

const FILTERS: { id: PaletteMode; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'projects', label: 'Projects' },
  { id: 'files', label: 'Files' },
  { id: 'tasks', label: 'Tasks' },
  { id: 'commands', label: 'Commands' },
];

type Item = {
  key: string;
  group: Exclude<PaletteMode, 'all'>;
  label: string;
  hint?: string;
  icon: ReactNode;
  /** `line`: a file asked as `name:line`. */
  run: (line?: number) => void;
  /** Ranks ties: recent and open things first. */
  weight?: number;
};

const GROUP_TITLES: Record<Item['group'], string> = {
  projects: 'Projects',
  files: 'Files',
  tasks: 'Tasks',
  commands: 'Commands',
  symbols: 'Symbols in the file',
  workspace: 'Symbols',
};

/** How many rows a group shows in All; its own filter shows them all. */
const PER_GROUP = 6;

/**
 * ⌘K, as Matepedia's spotlight: one field that finds projects, files of the open project, tasks and commands. Letters
 * match in order (`pvw` finds ProjectView), the matched ones marked. ↑↓ move, ↵ opens, ⇥ changes the filter.
 */
export function CommandPalette({
  mode,
  projects,
  current,
  onOpenProject,
  onOpenTask,
  onOpenView,
  onOpenFile,
  onJoinShared,
  onOpenPull,
  onAddRepo,
  onClose,
  pick,
}: {
  /** The files alone, to choose one (what to compare with): the field's text. */
  pick?: string;
  mode: PaletteMode;
  projects: Project[];
  current: Project | null;
  onOpenProject: (id: string) => void;
  onOpenTask: (projectId: string) => void;
  /** A view of the open project, hidden from its sidebar or not. */
  onOpenView: (tab: ProjectTab) => void;
  onOpenFile: (path: string, line?: number) => void;
  /** A shared project's link pasted in the field: the join dialog, with that link. */
  onJoinShared: (link: string) => void;
  /** A GitHub pull request's link pasted in the field: that pull request, in AVA. */
  onOpenPull: (pull: PullRef, projectId: string | null) => void;
  /** The same of a repository no project has: a project for it. */
  onAddRepo: (pull: PullRef) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<PaletteMode>(mode);
  const [active, setActive] = useState(0);
  const [files, setFiles] = useState<string[]>([]);
  const [recent] = useState(() => (current ? recentFiles(current.id) : []));
  const [symbols, setSymbols] = useState<FileSymbol[]>([]);
  const [found, setFound] = useState<WorkspaceSymbol[]>([]);
  const [view] = useState(focusedEditor);
  const views = useProjectViews(current);
  const list = useRef<HTMLDivElement>(null);

  // ⇧⌘O: the focused file's symbols.
  useEffect(() => {
    if (filter !== 'symbols' || !view) return undefined;
    let live = true;
    void documentSymbols(view).then((s) => live && setSymbols(s));
    return () => {
      live = false;
    };
  }, [filter, view]);
  // ⌘T: the workspace's symbols, asked again as the query changes.
  useEffect(() => {
    if (filter !== 'workspace') return undefined;
    let live = true;
    const timer = setTimeout(() => {
      void workspaceSymbols(query.trim()).then((s) => live && setFound(s));
    }, 150);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [filter, query]);

  useEffect(() => setFilter(mode), [mode]);

  useEffect(() => {
    if (!current?.path) return;
    let cancelled = false;
    void api.listFiles(current.id).then(
      (f) => !cancelled && setFiles(f),
      () => !cancelled && setFiles([]),
    );
    return () => {
      cancelled = true;
    };
  }, [current?.id, current?.path]);

  const items = useMemo<Item[]>(() => {
    const all: Item[] = [];
    for (const project of projects) {
      all.push({
        key: `p:${project.id}`,
        group: 'projects',
        label: project.name,
        hint:
          project.id === current?.id
            ? 'Open'
            : `${project.tasks.filter((t) => !isDone(project, t.status) && !t.archived).length} open tasks`,
        icon: <ProjectLogo project={project} className="size-6 text-[10px]" />,
        run: () => onOpenProject(project.id),
        weight: project.id === current?.id ? 1 : 0,
      });
    }
    for (const path of files) {
      const opened = recent.indexOf(path);
      all.push({
        key: `f:${path}`,
        group: 'files',
        label: baseName(path),
        hint: path.slice(0, path.length - baseName(path).length).replace(/\/$/, '') || current?.name,
        icon: <FileIcon name={baseName(path)} className="size-4" />,
        run: (line) => onOpenFile(path, line),
        // The files opened last come first.
        weight: opened >= 0 ? 100 - opened : 0,
      });
    }
    symbols.forEach((symbol, index) => {
      all.push({
        key: `s:${index}`,
        group: 'symbols',
        label: `${'  '.repeat(symbol.depth)}${symbol.name}`.trimStart(),
        hint: `${symbol.kind}${symbol.detail ? ` · ${symbol.detail}` : ''} · line ${symbol.line}`,
        icon: <TileIcon icon={BracketsCurlyIcon} />,
        run: () => {
          if (view) revealSymbol(view, symbol);
        },
        weight: -index,
      });
    });
    found.forEach((symbol, index) => {
      const root = current?.workspace ?? current?.path ?? '';
      const where = symbol.path.startsWith(`${root}/`) ? symbol.path.slice(root.length + 1) : symbol.path;
      all.push({
        key: `w:${index}`,
        group: 'workspace',
        label: symbol.name,
        hint: `${symbol.kind}${symbol.container ? ` · ${symbol.container}` : ''} · ${where}:${symbol.line}`,
        icon: <TileIcon icon={BracketsCurlyIcon} />,
        run: () => openAbsolute(symbol.path, symbol.line),
        weight: -index,
      });
    });
    for (const project of projects) {
      for (const task of project.tasks.filter((t) => !t.archived)) {
        if (isDone(project, task.status)) continue;
        all.push({
          key: `t:${task.id}`,
          group: 'tasks',
          label: task.title,
          hint: project.name,
          icon: isStarted(project, task.status) ? (
            <TileIcon icon={CircleDashedIcon} accent />
          ) : (
            <TileIcon icon={CheckSquareIcon} />
          ),
          run: () => onOpenTask(project.id),
          weight: isStarted(project, task.status) ? 1 : 0,
        });
      }
    }
    // The open project's views by name, hidden ones too, with the shortcut of those the sidebar lists.
    const listed = views.filter((v) => v.shown);
    for (const slot of current ? views : []) {
      const tab = PROJECT_TABS.find((t) => t.id === slot.id);
      if (!tab) continue;
      const key = VIEW_SLOTS[listed.findIndex((v) => v.id === slot.id)];
      all.push({
        key: `v:${slot.id}`,
        group: 'commands',
        label: `Show ${tab.label}`,
        hint: key ? commandShortcut(key) : undefined,
        icon: <TileIcon icon={tab.icon ?? SquareSlash} />,
        run: () => onOpenView(slot.id),
      });
    }
    for (const command of COMMANDS) {
      if (command.hidden || (VIEW_SLOTS as readonly string[]).includes(command.id)) continue;
      if (!current && ['Views', 'Files', 'Editor', 'Editing', 'Testing', 'Design'].includes(command.group)) continue;
      all.push({
        key: `c:${command.id}`,
        group: 'commands',
        label: command.label,
        hint: command.keys[0] ? shortcutLabel(command.keys[0]) : undefined,
        icon: <TileIcon icon={SquareSlash} />,
        run: () => runCommand(command.id),
      });
    }
    return all;
  }, [
    projects,
    files,
    recent,
    symbols,
    found,
    view,
    views,
    current,
    onOpenProject,
    onOpenFile,
    onOpenTask,
    onOpenView,
  ]);

  // `name:42` opens the file at that line.
  const asked = /^(.*?):(\d+)(?::\d+)?$/.exec(query.trim());
  const line = asked ? Number(asked[2]) : undefined;
  const results = useMemo(() => {
    const raw = query.trim();
    const typed = /^(.*?):(\d+)(?::\d+)?$/.exec(raw);
    const scored = items
      .filter((item) =>
        filter === 'all' ? item.group !== 'symbols' && item.group !== 'workspace' : item.group === filter,
      )
      .map((item) => {
        // The server already chose the workspace's symbols.
        if (item.group === 'workspace') return { item, match: match(item.label, raw) ?? match('', '') };
        const q = typed && item.group === 'files' ? (typed[1] ?? '') : raw;
        return { item, match: match(item.label, q) ?? (item.hint ? hintMatch(item.hint, q) : null) };
      })
      .filter((r): r is { item: Item; match: Match } => r.match !== null)
      .sort((a, b) => b.match.score - a.match.score || (b.item.weight ?? 0) - (a.item.weight ?? 0));
    // Without a query, All shows a few of each; of the files, only the ones opened lately.
    const q = raw;
    const groups = new Map<Item['group'], { item: Item; match: Match }[]>();
    for (const result of scored) {
      if (filter === 'all' && !q && result.item.group === 'files' && !result.item.weight) continue;
      const group = groups.get(result.item.group) ?? [];
      if (filter === 'all' && group.length >= PER_GROUP) continue;
      if (group.length >= 200) continue;
      group.push(result);
      groups.set(result.item.group, group);
    }
    const order: Item['group'][] = q
      ? bestFirst(groups)
      : ['projects', 'tasks', 'files', 'commands', 'symbols', 'workspace'];
    const found = order.flatMap((g) => groups.get(g) ?? []);
    const first = (item: Item) => ({ item, match: { score: Infinity, ranges: [], label: true } });
    // A pull request's link: it opens in AVA, or its repository is offered as a project.
    const pull = findPullUrl(raw);
    if (pull && (filter === 'all' || filter === 'commands')) {
      const owner = projectOfPull(projects, pull);
      const open: Item = {
        key: 'pull',
        group: 'commands',
        label: `Open ${pullNoun(pull.url)} ${pullLabel(pull)}`,
        hint: `${pull.owner}/${pull.repo}${owner ? ` · ${owner.name}` : ''}`,
        icon: <TileIcon icon={GitPullRequestIcon} accent />,
        run: () => onOpenPull(pull, owner?.id ?? null),
      };
      const add: Item = {
        key: 'pull-repo',
        group: 'commands',
        label: `Add ${pull.owner}/${pull.repo} as a project`,
        hint: 'No project has this repository',
        icon: <TileIcon icon={FolderPlusIcon} />,
        run: () => onAddRepo(pull),
      };
      return owner ? [first(open), ...found] : [first(open), first(add), ...found];
    }
    // A shared project's link: joining it comes first.
    const link = raw.split(/\s+/).find(isJoinLink);
    if (!link || (filter !== 'all' && filter !== 'commands')) return found;
    const join: Item = {
      key: 'join',
      group: 'commands',
      label: 'Join shared project',
      hint: link,
      icon: <TileIcon icon={UsersIcon} />,
      run: () => onJoinShared(link),
    };
    return [first(join), ...found];
  }, [items, query, filter, projects, onJoinShared, onOpenPull, onAddRepo]);

  useEffect(() => setActive(0), [query, filter]);

  useEffect(() => {
    list.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  function choose(index: number) {
    const result = results[index];
    if (!result) return;
    onClose();
    result.item.run(line);
  }

  function onKeyDown(event: React.KeyboardEvent) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActive((a) => (results.length ? (a + step + results.length) % results.length : 0));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      choose(active);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
    } else if (event.key === 'Tab') {
      event.preventDefault();
      if (pick) return;
      const at = FILTERS.findIndex((f) => f.id === filter);
      const step = event.shiftKey ? -1 : 1;
      setFilter(FILTERS[(at + step + FILTERS.length) % FILTERS.length]?.id ?? 'all');
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex animate-[fade-in_120ms_ease-out] items-start justify-center bg-black/40 pt-[12vh]"
      onPointerDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        role="dialog"
        aria-label={pick ?? 'Search everything'}
        className="flex max-h-[70vh] w-[min(680px,92vw)] animate-enter flex-col overflow-hidden rounded-xl border border-border-strong bg-panel shadow-[0_24px_64px_rgb(0_0_0/0.45)]"
      >
        <div className="flex h-12 shrink-0 items-center gap-3 border-b border-border px-4">
          <MagnifyingGlassIcon className="size-4 shrink-0 text-muted" />
          <input
            autoFocus
            role="combobox"
            aria-expanded
            aria-controls="palette-results"
            aria-activedescendant={results[active] ? `palette-${active}` : undefined}
            aria-label={pick ?? 'Search projects, files, tasks and commands'}
            placeholder={pick ?? PLACEHOLDERS[filter]}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
            className="min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-faint"
          />
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="grid size-6 place-items-center rounded text-muted hover:bg-hover hover:text-foreground"
          >
            <XIcon className="size-4" />
          </button>
        </div>

        <div ref={list} id="palette-results" role="listbox" className="min-h-0 flex-1 overflow-y-auto p-2">
          {results.length === 0 && (
            <p className="px-3 py-8 text-center text-muted">
              {query ? `Nothing matches “${query}”.` : 'Type to search.'}
            </p>
          )}
          {results.map(({ item, match: m }, i) => {
            const header = i === 0 || results[i - 1]?.item.group !== item.group;
            return (
              <div key={item.key}>
                {header && (
                  <div className="px-3 pt-3 pb-1.5 text-[11px] font-medium text-faint first:pt-1">
                    {GROUP_TITLES[item.group]}
                  </div>
                )}
                <div
                  id={`palette-${i}`}
                  data-index={i}
                  role="option"
                  aria-selected={i === active}
                  onPointerMove={() => i !== active && setActive(i)}
                  onClick={() => choose(i)}
                  className={`flex h-10 cursor-pointer items-center gap-3 rounded-lg px-2 ${i === active ? 'bg-active' : ''}`}
                >
                  <span className="grid size-7 shrink-0 place-items-center rounded-md bg-window">{item.icon}</span>
                  <span className="min-w-0 flex-1 truncate">{highlight(item.label, m.label ? m.ranges : [])}</span>
                  {item.hint && (
                    <span
                      className={`max-w-[40%] shrink-0 truncate text-xs ${item.group === 'commands' && item.key !== 'join' ? 'font-sans tracking-wider' : ''} text-muted`}
                    >
                      {item.group === 'commands' ? item.hint : highlight(item.hint, m.label ? [] : m.ranges)}
                    </span>
                  )}
                  {i === active && <ArrowElbowDownLeftIcon className="size-3.5 shrink-0 text-faint" />}
                </div>
              </div>
            );
          })}
        </div>

        <div className="flex h-11 shrink-0 items-center gap-1 border-t border-border bg-window px-2">
          {(pick ? [] : FILTERS).map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setFilter(f.id)}
              className={`h-7 rounded-md px-2.5 text-xs ${
                filter === f.id ? 'bg-active text-foreground' : 'text-muted hover:text-foreground'
              }`}
            >
              {f.label}
            </button>
          ))}
          <span className="ml-auto flex items-center gap-3 pr-1 text-[11px] text-faint">
            <Kbd keys="↑↓">navigate</Kbd>
            <Kbd keys="↵">open</Kbd>
            {!pick && <Kbd keys="⇥">filter</Kbd>}
            <Kbd keys="esc">close</Kbd>
          </span>
        </div>
      </div>
    </div>
  );
}

const PLACEHOLDERS: Record<PaletteMode, string> = {
  all: 'Search projects, files, tasks and commands',
  projects: 'Go to a project',
  files: 'Go to a file',
  tasks: 'Find a task',
  commands: 'Run a command',
  symbols: 'Go to a symbol in the file',
  workspace: 'Go to a symbol in the workspace',
};

/** A shared project's link, as a teammate sends it: `https://sync.example.com/join/{id}`. */
function isJoinLink(text: string): boolean {
  return /^https?:\/\/\S+\/join\/[^/\s]+\/?$/.test(text);
}

function TileIcon({ icon: Icon, accent = false }: { icon: IconComponent; accent?: boolean }) {
  return <Icon className={`size-4 ${accent ? 'text-accent' : 'text-muted'}`} />;
}

function Kbd({ keys, children }: { keys: string; children: string }) {
  return (
    <span className="flex items-center gap-1">
      <kbd className="rounded border border-border px-1 font-sans text-[10px] text-muted">{keys}</kbd>
      {children}
    </span>
  );
}

type Range = { start: number; end: number };
type Match = { score: number; ranges: Range[]; label: boolean };

/** The query's letters in order in the text: a whole run scores best, then a run at a word's start. */
function match(text: string, query: string): Match | null {
  if (!query) return { score: 0, ranges: [], label: true };
  const lower = text.toLowerCase();
  const q = query.toLowerCase().replace(/\s+/g, '');
  const at = lower.indexOf(q);
  if (at >= 0) {
    const wordStart = at === 0 || /[\s/._-]/.test(lower[at - 1] ?? '');
    return {
      score: 100 + (wordStart ? 50 : 0) - at * 0.5 - text.length * 0.1,
      ranges: [{ start: at, end: at + q.length }],
      label: true,
    };
  }
  const ranges: Range[] = [];
  let cursor = 0;
  for (const char of q) {
    const i = lower.indexOf(char, cursor);
    if (i < 0) return null;
    const last = ranges[ranges.length - 1];
    if (last && last.end === i) last.end += 1;
    else ranges.push({ start: i, end: i + 1 });
    cursor = i + 1;
  }
  return { score: 50 - ranges.length * 5 - text.length * 0.1, ranges, label: true };
}

/** A file's folder or a task's project matches too, below a match in the name. */
function hintMatch(hint: string, query: string): Match | null {
  const lower = hint.toLowerCase();
  const q = query.toLowerCase().trim();
  const at = lower.indexOf(q);
  return at >= 0 ? { score: 10, ranges: [{ start: at, end: at + q.length }], label: false } : null;
}

function bestFirst(groups: Map<Item['group'], { match: Match }[]>): Item['group'][] {
  return [...groups.entries()]
    .sort((a, b) => (b[1][0]?.match.score ?? 0) - (a[1][0]?.match.score ?? 0))
    .map(([g]) => g);
}

function highlight(text: string, ranges: Range[]): ReactNode {
  if (ranges.length === 0) return text;
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (const range of ranges) {
    if (range.start > cursor) parts.push(text.slice(cursor, range.start));
    parts.push(
      <mark key={range.start} className="rounded-sm bg-accent/30 text-foreground">
        {text.slice(range.start, range.end)}
      </mark>,
    );
    cursor = range.end;
  }
  parts.push(text.slice(cursor));
  return parts;
}
