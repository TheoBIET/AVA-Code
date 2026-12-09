import { openUrl } from '@tauri-apps/plugin-opener';
import { Brain, Cloud, CloudUpload, ExternalLink, FolderOpen, RefreshCw, Search } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';

import { type Project, type ProjectMemory, type VaultSync, api, errorMessage } from '@/lib/api';
import { loadSettings, useSettingValue } from '@/lib/appearance';

import { MarkdownEditor } from './MarkdownEditor';
import { NoteTree } from './NoteTree';
import { Skeleton, SkeletonList } from './Skeleton';
import { Button } from './ui';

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
      <aside className="flex w-64 shrink-0 flex-col border-r border-border">
        <div className="flex items-center gap-2 px-3 py-2.5">
          <span className="min-w-0 flex-1 truncate text-xs text-muted" title={memory?.folder}>
            {memory ? memory.relative : <Skeleton className="h-2.5 w-32" />}
          </span>
          {memory && (
            <button
              type="button"
              title="Open in Obsidian"
              aria-label="Open in Obsidian"
              onClick={() =>
                void openUrl(
                  `obsidian://open?path=${encodeURIComponent(`${memory.folder}/${open?.path ?? 'MEMORY.md'}`)}`,
                )
              }
              className="grid size-6 place-items-center rounded text-muted hover:bg-hover hover:text-foreground"
            >
              <ExternalLink className="size-3.5" />
            </button>
          )}
        </div>
        {!memory && !error && <SkeletonList dense rows={4} label="Reading the vault" />}
        <label className="mx-3 mb-1 flex h-7 items-center gap-1.5 rounded-md border border-border px-2 text-xs text-muted focus-within:border-accent">
          <Search className="size-3.5 shrink-0" />
          <input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter notes"
            aria-label="Filter notes"
            className="min-w-0 flex-1 bg-transparent text-foreground outline-none placeholder:text-faint"
          />
        </label>
        <nav className="min-h-0 flex-1 overflow-y-auto" aria-label="Project notes">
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
            />
          )}
        </nav>
        <VaultSyncBar vault={vault} />
        <button
          type="button"
          onClick={() => void choose()}
          className="truncate border-t border-border px-3 py-2 text-left text-xs text-faint hover:text-foreground"
          title={vault}
        >
          Vault: {vault.split('/').pop()}
        </button>
      </aside>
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
