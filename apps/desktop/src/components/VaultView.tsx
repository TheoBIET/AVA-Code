import {
  ArrowSquareOutIcon,
  ArrowsInLineVerticalIcon,
  BrainIcon,
  FolderOpenIcon,
  MagnifyingGlassIcon,
  SidebarSimpleIcon,
  TreeStructureIcon,
  XIcon,
} from '@getnothing/icons';
import { openUrl } from '@tauri-apps/plugin-opener';
import { useCallback, useEffect, useMemo, useState } from 'react';

import { type VaultGraph as Graph, type VaultNote, api, errorMessage } from '@/lib/api';
import { setSetting, useSettingValue } from '@/lib/appearance';
import { optimistic } from '@/lib/optimistic';
import { keyLabel } from '@/lib/platform';
import { newNotePath, projectSlug, resolveNote } from '@/lib/vaultLinks';

import { ClaudeMemoryImport } from './ClaudeMemoryImport';
import { FileIcon } from './FileExplorer';
import { VAULT_KEY, VaultSyncBar } from './MemoryView';
import { NoteEditor } from './NoteEditor';
import { NotesPanel, NoteTree, noteMenu, useNotesPanel } from './NoteTree';
import { useOverlay } from './Overlay';
import { SkeletonList } from './Skeleton';
import { Button, IconButton } from './ui';
import { VaultGraph } from './VaultGraph';
import { VaultSwitcher } from './VaultSwitcher';

/**
 * The Home's Memory tab: the agents' Obsidian vault. Its shared memory, a folder per project, the journals, the inbox
 * of proposals the nightly consolidation (your own agent, run headless: Automations) sorts, and its sync with GitHub.
 */
export function VaultView({ project }: { project?: string }) {
  const { confirm } = useOverlay();
  const slug = project ? projectSlug(project) : null;
  const saved = useSettingValue(VAULT_KEY);
  const [picked, setPicked] = useState<string | null>(null);
  const vault = picked ?? (typeof saved === 'string' && saved ? saved : null);
  const [notes, setNotes] = useState<VaultNote[] | null>(null);
  const [open, setOpen] = useState<{ path: string; text: string } | null>(null);
  const [filter, setFilter] = useState('');
  const [graph, setGraph] = useState<Graph | null>(null);
  const [mode, setMode] = useState<'note' | 'graph'>('note');
  const [tag, setTag] = useState<string | null>(null);
  const [switching, setSwitching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [collapse, setCollapse] = useState(0);
  const [showPanel, togglePanel] = useNotesPanel();

  const load = useCallback(() => {
    if (!vault) return;
    api.vaultNotes(vault).then(setNotes, (e) => setError(errorMessage(e)));
    api.vaultGraph(vault).then(setGraph, () => setGraph(null));
  }, [vault]);
  useEffect(() => {
    setNotes(null);
    setGraph(null);
    setOpen(null);
    load();
  }, [load]);

  const show = (path: string) => {
    if (!vault) return;
    api.readVaultNote(vault, path).then(
      (text) => setOpen({ path, text }),
      (e) => setError(errorMessage(e)),
    );
  };
  useEffect(() => {
    if (notes && !open) show(notes.some((n) => n.path === 'shared/MEMORY.md') ? 'shared/MEMORY.md' : 'Home.md');
    // Opens the shared index once the notes are known.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [notes]);

  // ⌘O: go to a note.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'o' || !vault) return;
      e.preventDefault();
      setSwitching(true);
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [vault]);

  const goTo = (path: string) => {
    setMode('note');
    show(path);
  };

  const paths = useMemo(() => (notes ?? []).map((n) => n.path), [notes]);
  const exists = useCallback((target: string) => resolveNote(target, paths) !== null, [paths]);

  // A [[wikilink]]: opens the note, or makes it after asking when it does not exist.
  async function followLink(target: string) {
    if (!vault || !notes) return;
    const found = resolveNote(target, paths);
    if (found) return goTo(found);
    const path = newNotePath(target, open?.path ?? '');
    const ok = await confirm({
      title: `Create “${target}”?`,
      body: `No note has this name yet. It will be made at ${path}.`,
      confirmLabel: 'Create',
    });
    if (!ok) return;
    const title = target.split('/').pop() ?? target;
    const text = `# ${title}\n`;
    const before = open;
    await optimistic({
      apply: () => {
        setMode('note');
        setOpen({ path, text });
      },
      call: () => api.writeVaultNote(vault, path, text),
      commit: load,
      rollback: () => setOpen(before),
      error: `Couldn’t create “${target}”`,
    });
  }

  async function choose() {
    const folder = await api.pickVault();
    if (!folder) return;
    setPicked(folder);
    await setSetting(VAULT_KEY, folder);
  }

  const tags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const n of graph?.nodes ?? []) for (const t of n.tags) counts.set(t, (counts.get(t) ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 12);
  }, [graph]);
  const listed = useMemo(() => {
    if (!tag || !graph) return notes ?? [];
    const withTag = new Set(graph.nodes.filter((n) => n.tags.includes(tag)).map((n) => n.path));
    return (notes ?? []).filter((n) => withTag.has(n.path));
  }, [notes, graph, tag]);
  const backlinks = useMemo(() => {
    if (!open || !graph) return [];
    const from = new Set(graph.edges.filter((e) => e.to === open.path).map((e) => e.from));
    return graph.nodes.filter((n) => from.has(n.path));
  }, [open, graph]);
  const openTags = graph?.nodes.find((n) => n.path === open?.path)?.tags ?? [];

  if (!vault) {
    return (
      <div className="grid flex-1 animate-enter place-items-center p-10">
        <div className="flex max-w-md flex-col items-center gap-3 text-center">
          <div className="grid size-11 place-items-center rounded-xl bg-accent/12 text-accent">
            <BrainIcon className="size-5" />
          </div>
          <h1 className="font-medium">The agents’ memory</h1>
          <p className="text-muted">
            One Obsidian vault every agent shares: what holds for every project, a folder per project, the journals, and
            the proposals your own agent sorts every night. Pick a vault, or an empty folder to start one.
          </p>
          <Button variant="primary" onClick={() => void choose()}>
            <FolderOpenIcon /> Choose the vault…
          </Button>
        </div>
      </div>
    );
  }

  const panel = (
    <NotesPanel label="Vault notes">
      <div className="flex h-9 shrink-0 items-center gap-1 pr-1.5 pl-3">
        <span className="min-w-0 flex-1 truncate text-xs font-medium" title={vault}>
          {vault.split('/').pop()}
        </span>
        <IconButton label="Collapse folders" size="sm" onClick={() => setCollapse((n) => n + 1)}>
          <ArrowsInLineVerticalIcon />
        </IconButton>
        <IconButton
          label="Open in Obsidian"
          size="sm"
          onClick={() =>
            void openUrl(`obsidian://open?path=${encodeURIComponent(`${vault}/${open?.path ?? 'Home.md'}`)}`)
          }
        >
          <ArrowSquareOutIcon />
        </IconButton>
      </div>
      <div className="relative mx-2 mb-1.5">
        <input
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          onKeyDown={(e) => e.key === 'Escape' && setFilter('')}
          placeholder="Filter notes"
          aria-label="Filter notes"
          className="h-7 w-full rounded-md border border-border bg-window px-2 pr-7 text-xs outline-none placeholder:text-faint focus:border-accent"
        />
        {filter && (
          <button
            type="button"
            aria-label="Clear the filter"
            onClick={() => setFilter('')}
            className="absolute top-1/2 right-1.5 -translate-y-1/2 text-faint hover:text-foreground"
          >
            <XIcon className="size-3.5" />
          </button>
        )}
      </div>
      {tags.length > 0 && (
        <div className="flex flex-wrap gap-1 px-2 pb-1.5" aria-label="Tags">
          {tags.map(([name, count]) => (
            <button
              key={name}
              type="button"
              aria-pressed={tag === name}
              onClick={() => setTag(tag === name ? null : name)}
              className="rounded-full border border-border px-1.5 text-[11px] text-muted hover:bg-hover aria-pressed:border-accent aria-pressed:text-accent"
            >
              #{name} <span className="text-faint tabular-nums">{count}</span>
            </button>
          ))}
        </div>
      )}
      {!notes && !error && <SkeletonList dense rows={8} label="Reading the vault" />}
      {notes && (
        <NoteTree
          notes={listed}
          selected={open?.path ?? null}
          onSelect={goTo}
          pinned={slug ? `projects/${slug}` : null}
          filter={filter}
          storageKey="ava.vault.open"
          label="Vault notes"
          collapse={collapse}
          menu={(row) => noteMenu(vault, row, goTo)}
        />
      )}
      <VaultSyncBar vault={vault} />
      <button
        type="button"
        onClick={() => void choose()}
        className="truncate border-t border-border px-3 py-2 text-left text-xs text-faint hover:text-foreground"
        title={vault}
      >
        Change the vault…
      </button>
    </NotesPanel>
  );
  return (
    <div className="flex min-h-0 flex-1 animate-enter">
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-9 shrink-0 items-center gap-1 border-b border-border px-3">
          <ModeButton on={mode === 'note'} onClick={() => setMode('note')}>
            Note
          </ModeButton>
          <ModeButton on={mode === 'graph'} onClick={() => setMode('graph')}>
            <TreeStructureIcon className="size-3.5" /> Graph
          </ModeButton>
          <span className="flex-1" />
          <button
            type="button"
            onClick={() => setSwitching(true)}
            className="flex h-6 items-center gap-1.5 rounded-md border border-border px-2 text-xs text-muted hover:bg-hover hover:text-foreground"
          >
            <MagnifyingGlassIcon className="size-3" /> Go to a note{' '}
            <kbd className="font-sans text-faint">{keyLabel('⌘O')}</kbd>
          </button>
          <IconButton
            label={showPanel ? 'Hide the notes' : 'Show the notes'}
            size="sm"
            aria-pressed={showPanel}
            onClick={togglePanel}
          >
            <SidebarSimpleIcon className="-scale-x-100" />
          </IconButton>
        </div>
        <ClaudeMemoryImport onMoved={load} />
        {error && <p className="px-8 pt-6 text-danger">{error}</p>}
        {mode === 'graph' && graph && (
          <VaultGraph
            graph={graph}
            project={slug}
            selected={open?.path ?? null}
            onOpen={goTo}
            tag={tag}
            onTag={setTag}
          />
        )}
        {mode === 'graph' && !graph && <SkeletonList dense rows={4} label="Reading the links" />}
        {mode === 'note' && open && (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <div key={open.path} className="mx-auto flex max-w-3xl flex-col gap-3 px-8 py-6">
              <p className="flex items-center gap-1.5 font-mono text-xs text-faint">{open.path}</p>
              {openTags.length > 0 && (
                <p className="flex flex-wrap gap-1">
                  {openTags.map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setTag(t)}
                      className="rounded-full border border-border px-1.5 text-[11px] text-muted hover:bg-hover"
                    >
                      #{t}
                    </button>
                  ))}
                </p>
              )}
              <NoteEditor
                path={open.path}
                text={open.text}
                onWikilink={(target) => void followLink(target)}
                wikilinkExists={exists}
                onSave={(text) => {
                  setOpen({ path: open.path, text });
                  // What was typed stays in the editor; Retry saves it again.
                  void optimistic({
                    call: () => api.writeVaultNote(vault, open.path, text),
                    commit: load,
                    error: 'Couldn’t save the note',
                    id: `note:${open.path}`,
                  });
                }}
              />
              {backlinks.length > 0 && (
                <section aria-label="Backlinks" className="mt-6 border-t border-border pt-3">
                  <h2 className="mb-1 text-[11px] font-medium text-faint">
                    Linked from <span className="font-normal tabular-nums">{backlinks.length}</span>
                  </h2>
                  <ul>
                    {backlinks.map((n) => (
                      <li key={n.path}>
                        <button
                          type="button"
                          onClick={() => goTo(n.path)}
                          className="flex w-full items-center gap-2 rounded px-1 py-1 text-left text-[13px] hover:bg-hover"
                        >
                          <FileIcon name={`${n.title}.md`} className="size-4" />
                          <span className="truncate">{n.title}</span>
                          <span className="min-w-0 flex-1 truncate text-xs text-faint">{n.path}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </div>
          </div>
        )}
      </div>
      {showPanel && panel}
      {switching && (
        <VaultSwitcher vault={vault} recent={notes ?? []} onOpen={goTo} onClose={() => setSwitching(false)} />
      )}
    </div>
  );
}

function ModeButton({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className="flex h-6 items-center gap-1 rounded-md px-2 text-xs text-muted hover:bg-hover hover:text-foreground aria-pressed:bg-hover aria-pressed:text-foreground"
    >
      {children}
    </button>
  );
}
