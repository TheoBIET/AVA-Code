import {
  ArrowSquareOutIcon,
  ArrowsClockwiseIcon,
  ArrowsInLineVerticalIcon,
  BrainIcon,
  CloudArrowUpIcon,
  CloudIcon,
  FolderOpenIcon,
  XIcon,
} from '@getnothing/icons';
import { openUrl } from '@tauri-apps/plugin-opener';
import { useCallback, useEffect, useState } from 'react';

import { accountSite } from '@/lib/accounts';
import { type Project, type ProjectMemory, type VaultSync, api, errorMessage } from '@/lib/api';
import { setSetting, useSettingValue } from '@/lib/appearance';
import { type Forge, forgeName, forgeOfUrl } from '@/lib/forge';
import { optimistic } from '@/lib/optimistic';
import { useAccounts } from '@/lib/useAccounts';
import { newNotePath, resolveNote } from '@/lib/vaultLinks';

import { ClaudeMemoryImport } from './ClaudeMemoryImport';
import { NoteEditor } from './NoteEditor';
import { NotesPanel, NoteTree, noteMenu } from './NoteTree';
import { useOverlay } from './Overlay';
import { Skeleton, SkeletonList } from './Skeleton';
import { Button, IconButton } from './ui';

export const VAULT_KEY = 'memory.vault';

/**
 * A project's memory: its folder in the agents' Obsidian vault, `projects/<slug>/` (Home, Memory, for the whole
 * vault). Its index (MEMORY.md, kept by the nightly consolidation), notes and daily log, newest first, and the chosen one to read and
 * edit. Agents follow the vault's AGENTS.md.
 */
export function MemoryView({ project, showNotes = true }: { project: Project; showNotes?: boolean }) {
  const { confirm } = useOverlay();
  const saved = useSettingValue(VAULT_KEY);
  // The vault just picked, shown before settings.json is read again.
  const [picked, setPicked] = useState<string | null>(null);
  const vault = picked ?? (typeof saved === 'string' && saved ? saved : null);
  const [memory, setMemory] = useState<ProjectMemory | null>(null);
  // Every note of the vault, from its root: what a [[wikilink]] can name, in this project or elsewhere.
  const [paths, setPaths] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The open note, by its path from the vault's root: a link may lead out of the project's folder.
  const [open, setOpen] = useState<{ path: string; text: string } | null>(null);
  const [filter, setFilter] = useState('');
  const [collapse, setCollapse] = useState(0);

  const load = useCallback(() => {
    if (!vault) return;
    api.projectMemory(project.id, vault).then(setMemory, (e) => setError(errorMessage(e)));
    api.vaultNotes(vault).then(
      (notes) => setPaths(notes.map((n) => n.path)),
      () => setPaths([]),
    );
  }, [project.id, vault]);
  useEffect(() => {
    setMemory(null);
    setPaths(null);
    setOpen(null);
    load();
  }, [load]);

  const prefix = memory ? `${memory.relative}/` : null;
  const show = (path: string) => {
    if (!vault) return;
    api.readVaultNote(vault, path).then(
      (text) => setOpen({ path, text }),
      (e) => setError(errorMessage(e)),
    );
  };
  useEffect(() => {
    if (!memory || !paths || open || !prefix) return;
    const index = memory.notes.find((n) => n.path === 'MEMORY.md') ?? memory.notes[0];
    if (index) show(prefix + index.path);
    // Opens the index once the notes are known.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [memory, paths]);

  const exists = useCallback((target: string) => resolveNote(target, paths ?? []) !== null, [paths]);
  // A [[wikilink]]: opens the note, or makes it after asking when it does not exist.
  async function followLink(target: string) {
    if (!vault || !paths) return;
    const found = resolveNote(target, paths);
    if (found) return show(found);
    const path = newNotePath(target, open?.path ?? prefix ?? '');
    const ok = await confirm({
      title: `Create “${target}”?`,
      body: `No note has this name yet. It will be made at ${path}.`,
      confirmLabel: 'Create',
    });
    if (!ok) return;
    const text = `# ${target.split('/').pop() ?? target}\n`;
    const before = open;
    await optimistic({
      apply: () => setOpen({ path, text }),
      call: () => api.writeVaultNote(vault, path, text),
      commit: load,
      rollback: () => setOpen(before),
      error: `Couldn’t create “${target}”`,
    });
  }

  async function choose() {
    const picked = await api.pickVault();
    if (picked) {
      setPicked(picked);
      await setSetting(VAULT_KEY, picked);
    }
  }

  if (!vault) {
    return (
      <div className="grid flex-1 animate-enter place-items-center p-10">
        <div className="flex max-w-md flex-col items-center gap-3 text-center">
          <div className="grid size-11 place-items-center rounded-xl bg-accent/12 text-accent">
            <BrainIcon className="size-5" />
          </div>
          <h1 className="font-medium">A memory for every project</h1>
          <p className="text-muted">
            One Obsidian vault, shared by every agent, holds a folder per project: its index, notes and daily log,
            written by you and by the agents. Pick a vault, or an empty folder to start one; Home, Memory shows all of
            it.
          </p>
          <Button variant="primary" onClick={() => void choose()}>
            <FolderOpenIcon /> Choose the vault…
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 animate-enter">
      <div className="min-w-0 flex-1 overflow-y-auto">
        <ClaudeMemoryImport projectId={project.id} onMoved={load} />
        {error && <p className="px-8 pt-6 text-danger">{error}</p>}
        {open && (
          <div key={open.path} className="mx-auto flex max-w-3xl flex-col gap-3 px-8 py-6">
            {prefix && !open.path.startsWith(prefix) && <p className="font-mono text-xs text-faint">{open.path}</p>}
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
          </div>
        )}
      </div>
      {showNotes && (
        <NotesPanel label="Project notes">
          <div className="flex h-9 shrink-0 items-center gap-1 pr-1.5 pl-3">
            <span className="min-w-0 flex-1 truncate text-xs font-medium" title={memory?.folder}>
              {memory ? memory.relative : <Skeleton className="h-2.5 w-32" />}
            </span>
            <IconButton label="Collapse folders" size="sm" onClick={() => setCollapse((n) => n + 1)}>
              <ArrowsInLineVerticalIcon />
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
                <ArrowSquareOutIcon />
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
                <XIcon className="size-3.5" />
              </button>
            )}
          </div>
          {!memory && !error && <SkeletonList dense rows={4} label="Reading the vault" />}
          {memory && (
            <NoteTree
              key={project.id}
              notes={memory.notes}
              selected={open && prefix && open.path.startsWith(prefix) ? open.path.slice(prefix.length) : null}
              onSelect={(path) => prefix && show(prefix + path)}
              expandAll
              filter={filter}
              storageKey={`ava.memory.open.${project.id}`}
              label="Project notes"
              collapse={collapse}
              menu={(row) => noteMenu(memory.folder, row, (path) => prefix && show(prefix + path))}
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
      )}
    </div>
  );
}

/**
 * The vault on GitHub or GitLab: backed up in a private repository of the primary account, and synced between Macs in
 * one click. Without any account, the button says to connect one.
 */
export function VaultSyncBar({ vault }: { vault: string }) {
  const [sync, setSync] = useState<VaultSync | null>(null);
  const [busy, setBusy] = useState(false);
  const { primary } = useAccounts();
  useEffect(() => {
    void api.vaultSyncStatus(vault).then(setSync, () => {});
  }, [vault]);
  async function run(action: () => Promise<VaultSync>, error: string) {
    setBusy(true);
    await optimistic({ call: action, commit: setSync, error, id: 'vault-sync' });
    setBusy(false);
  }
  if (!sync) return null;
  const pending = sync.changes + sync.ahead + sync.behind;
  return (
    <div className="flex flex-col gap-1 border-t border-border px-3 py-2">
      {sync.remote ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => void run(() => api.vaultSync(vault), 'Couldn’t sync the vault')}
          className="flex items-center gap-2 text-left text-xs text-muted hover:text-foreground disabled:opacity-60"
        >
          {busy ? <ArrowsClockwiseIcon className="size-3.5 animate-spin" /> : <CloudIcon className="size-3.5" />}
          <span className="flex-1 truncate">{busy ? 'Syncing…' : `Sync with ${remoteSite(sync.remote)}`}</span>
          {!busy && pending > 0 && <span className="text-warning tabular-nums">{pending}</span>}
        </button>
      ) : (
        <button
          type="button"
          disabled={busy || !primary}
          title={
            primary
              ? `Creates a private repository on your ${accountSite(primary)} account (@${primary.login}), through the ${primary.forge === 'gitlab' ? 'GitLab' : 'GitHub'} CLI`
              : 'Connect a GitHub or GitLab account in Settings to back the vault up'
          }
          onClick={() =>
            primary &&
            void run(
              () => api.vaultPublish(vault, 'obsidian-vault', primary.forge === 'gitlab' ? primary.host : null),
              'Couldn’t back up the vault',
            )
          }
          className="flex items-center gap-2 text-left text-xs text-muted hover:text-foreground disabled:opacity-60"
        >
          {busy ? <ArrowsClockwiseIcon className="size-3.5 animate-spin" /> : <CloudArrowUpIcon className="size-3.5" />}
          <span className="truncate">{busy ? 'Backing up…' : backUpLabel(primary?.forge ?? null)}</span>
        </button>
      )}
    </div>
  );
}

/** Where the vault's remote lives, by its address (`git@gitlab.com:…` too): "GitHub", "GitLab", else its host. */
function remoteSite(remote: string | null): string {
  if (!remote) return 'its remote';
  const url = remote.replace(/^git@([^:]+):/, 'https://$1/');
  const forge = forgeOfUrl(url);
  if (forge) return forgeName(forge);
  return /^https?:\/\/([^/]+)/.exec(url)?.[1] ?? 'its remote';
}

/** The backup button's words: on the primary account's site, or what to connect first. */
function backUpLabel(forge: Forge | null): string {
  return forge ? `Back up on ${forgeName(forge)} (private)` : 'Back up: connect GitHub or GitLab';
}
