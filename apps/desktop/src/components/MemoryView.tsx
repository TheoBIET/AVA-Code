import { openUrl } from '@tauri-apps/plugin-opener';
import { Brain, Cloud, CloudUpload, ExternalLink, FolderOpen, ListCollapse, RefreshCw, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';

import { type Project, type ProjectMemory, type VaultSync, api, errorMessage } from '@/lib/api';
import { loadSettings, useSettingValue } from '@/lib/appearance';

import { MarkdownEditor } from './MarkdownEditor';
import { NotesPanel, NoteTree } from './NoteTree';
import { Skeleton, SkeletonList } from './Skeleton';
import { Button, IconButton } from './ui';

export const VAULT_KEY = 'memory.vault';

/**
 * A project's memory: its folder in the agents' Obsidian vault, `projects/<slug>/` (Home, Memory, for the whole
 * vault). Its index (MEMORY.md, kept by Hermes), notes and daily log, newest first, and the chosen one to read and
 * edit. Agents follow the vault's AGENTS.md.
 */
export function MemoryView({ project }: { project: Project }) {
  const saved = useSettingValue(VAULT_KEY);
  // The vault just picked, shown before settings.json is read again.
  const [picked, setPicked] = useState<string | null>(null);
  const vault = picked ?? (typeof saved === 'string' && saved ? saved : null);
  const [memory, setMemory] = useState<ProjectMemory | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<{ path: string; text: string } | null>(null);
  const [filter, setFilter] = useState('');
  const [collapse, setCollapse] = useState(0);

  const load = useCallback(() => {
    if (!vault) return;
    api.projectMemory(project.id, vault).then(setMemory, (e) => setError(errorMessage(e)));
  }, [project.id, vault]);
  useEffect(() => {
    setMemory(null);
    setOpen(null);
    load();
  }, [load]);

  const show = (path: string) => {
    if (!vault) return;
    api.readNote(project.id, vault, path).then(
      (text) => setOpen({ path, text }),
      (e) => setError(errorMessage(e)),
    );
  };
  useEffect(() => {
    if (memory && !open) show(memory.notes.find((n) => n.path === 'MEMORY.md')?.path ?? memory.notes[0]?.path ?? '');
    // Opens the index once the notes are known.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [memory]);

  async function choose() {
    const picked = await api.pickVault();
    if (picked) {
      setPicked(picked);
      await api.setSetting(VAULT_KEY, picked);
      await loadSettings();
    }
  }

  if (!vault) {
    return (
      <div className="grid flex-1 animate-enter place-items-center p-10">
        <div className="flex max-w-md flex-col items-center gap-3 text-center">
          <div className="grid size-11 place-items-center rounded-xl bg-accent/12 text-accent">
            <Brain className="size-5" />
          </div>
          <h1 className="font-medium">A memory for every project</h1>
          <p className="text-muted">
            One Obsidian vault, owned by Hermes, holds a folder per project: its index, notes and daily log, written by
            you and by the agents. Pick a vault, or an empty folder to start one; Home, Memory shows all of it.
          </p>
          <Button variant="primary" onClick={() => void choose()}>
            <FolderOpen /> Choose the vault…
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 animate-enter">
      <div className="min-w-0 flex-1 overflow-y-auto">
        {error && <p className="px-8 pt-6 text-danger">{error}</p>}
        {open && (
          <div key={open.path} className="mx-auto max-w-3xl px-8 py-6">
            <MarkdownEditor
              label={open.path}
              value={open.text}
              onSave={(text) => {
                setOpen({ path: open.path, text });
                void api.writeNote(project.id, vault, open.path, text).then(load, (e) => setError(errorMessage(e)));
              }}
            />
          </div>
        )}
      </div>
      <NotesPanel label="Project notes">
        <div className="flex h-9 shrink-0 items-center gap-1 pr-1.5 pl-3">
          <span className="min-w-0 flex-1 truncate text-xs font-medium" title={memory?.folder}>
            {memory ? memory.relative : <Skeleton className="h-2.5 w-32" />}
          </span>
          <IconButton label="Collapse folders" size="sm" onClick={() => setCollapse((n) => n + 1)}>
            <ListCollapse />
          </IconButton>
          {memory && (
            <IconButton
              label="Open in Obsidian"
              size="sm"
              onClick={() =>
                void openUrl(
                  `obsidian://open?path=${encodeURIComponent(`${memory.folder}/${open?.path ?? 'MEMORY.md'}`)}`,
                )
              }
            >
              <ExternalLink />
            </IconButton>
          )}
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
              <X className="size-3.5" />
            </button>
          )}
        </div>
        {!memory && !error && <SkeletonList dense rows={4} label="Reading the vault" />}
        {memory && (
          <NoteTree
            key={project.id}
            notes={memory.notes}
            selected={open?.path ?? null}
            onSelect={show}
            expandAll
            filter={filter}
            storageKey={`ava.memory.open.${project.id}`}
            label="Project notes"
            collapse={collapse}
          />
        )}
        <VaultSyncBar vault={vault} />
        <button
          type="button"
          onClick={() => void choose()}
          className="truncate border-t border-border px-3 py-2 text-left text-xs text-faint hover:text-foreground"
          title={vault}
        >
          Vault: {vault.split('/').pop()}
        </button>
      </NotesPanel>
    </div>
  );
}

/** The vault on GitHub: backed up in a private repository, and synced between Macs in one click. */
export function VaultSyncBar({ vault }: { vault: string }) {
  const [sync, setSync] = useState<VaultSync | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void api.vaultSyncStatus(vault).then(setSync, () => {});
  }, [vault]);
  async function run(action: () => Promise<VaultSync>) {
    setBusy(true);
    setError(null);
    try {
      setSync(await action());
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  if (!sync) return null;
  const pending = sync.changes + sync.ahead + sync.behind;
  return (
    <div className="flex flex-col gap-1 border-t border-border px-3 py-2">
      {sync.remote ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => void run(() => api.vaultSync(vault))}
          className="flex items-center gap-2 text-left text-xs text-muted hover:text-foreground disabled:opacity-60"
        >
          {busy ? <RefreshCw className="size-3.5 animate-spin" /> : <Cloud className="size-3.5" />}
          <span className="flex-1 truncate">{busy ? 'Syncing…' : 'Sync with GitHub'}</span>
          {!busy && pending > 0 && <span className="text-warning tabular-nums">{pending}</span>}
        </button>
      ) : (
        <button
          type="button"
          disabled={busy}
          title="Creates a private repository on your GitHub account, through the GitHub CLI"
          onClick={() => void run(() => api.vaultPublish(vault, 'obsidian-vault'))}
          className="flex items-center gap-2 text-left text-xs text-muted hover:text-foreground disabled:opacity-60"
        >
          {busy ? <RefreshCw className="size-3.5 animate-spin" /> : <CloudUpload className="size-3.5" />}
          <span className="truncate">{busy ? 'Backing up…' : 'Back up on GitHub (private)'}</span>
        </button>
      )}
      {error && <p className="text-xs text-danger">{error}</p>}
    </div>
  );
}
