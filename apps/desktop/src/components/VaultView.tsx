import { openUrl } from '@tauri-apps/plugin-opener';
import { Brain, ChevronRight, ExternalLink, FileText, FolderOpen, Link2, Lock, Search } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';

import { type VaultNote, api, errorMessage } from '@/lib/api';
import { loadSettings, useSettingValue } from '@/lib/appearance';
import { formatAgo } from '@/lib/format';

import { useHermesInstall } from './HermesView';
import { MarkdownEditor } from './MarkdownEditor';
import { VAULT_KEY, VaultSyncBar } from './MemoryView';
import { Skeleton, SkeletonList } from './Skeleton';
import { Button } from './ui';

/** The vault's sections, in the order agents read them (AGENTS.md), then the rest. */
const SECTIONS: { prefix: string; label: string }[] = [
  { prefix: 'shared/', label: 'Shared' },
  { prefix: 'projects/', label: 'Projects' },
  { prefix: 'journal/', label: 'Journal' },
  { prefix: 'inbox/', label: 'Inbox' },
  { prefix: 'agents/', label: 'Agents' },
  { prefix: 'research/', label: 'Research' },
  { prefix: 'skills/', label: 'Skills' },
  { prefix: '_meta/', label: 'Schema' },
  { prefix: '', label: 'Vault' },
];

/** Hermes's core memory: only its memory tool writes it (`§`-separated entries). */
const ownedByHermes = (path: string) => /^agents\/[^/]+\/(MEMORY|USER)\.md$/.test(path);

/**
 * The Home's Memory tab: the agents' Obsidian vault, which Hermes owns. Its shared memory, a folder per project, the
 * journals, the inbox of proposals Hermes consolidates every night, and what Hermes remembers; whether Hermes sees it
 * (mounted at /vault), and its sync with GitHub.
 */
export function VaultView() {
  const saved = useSettingValue(VAULT_KEY);
  const [picked, setPicked] = useState<string | null>(null);
  const vault = picked ?? (typeof saved === 'string' && saved ? saved : null);
  const [notes, setNotes] = useState<VaultNote[] | null>(null);
  const [open, setOpen] = useState<{ path: string; text: string } | null>(null);
  const [filter, setFilter] = useState('');
  const [error, setError] = useState<string | null>(null);
  const hermes = useHermesInstall();
  const docker = hermes.install?.id.startsWith('docker:') ? hermes.install.id : null;
  // The folder Hermes sees as /vault: undefined while reading.
  const [linked, setLinked] = useState<string | null | undefined>(undefined);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(() => {
    if (!vault) return;
    api.vaultNotes(vault).then(setNotes, (e) => setError(errorMessage(e)));
  }, [vault]);
  useEffect(() => {
    setNotes(null);
    setOpen(null);
    load();
  }, [load]);
  useEffect(() => {
    if (!docker) {
      setLinked(null);
      return;
    }
    void api.hermesVault(docker).then(setLinked, () => setLinked(null));
  }, [docker]);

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

  async function link(folder: string | null) {
    if (!docker) return;
    setBusy(folder ? 'Giving Hermes the vault: it restarts…' : 'Taking the vault back from Hermes: it restarts…');
    setError(null);
    try {
      await api.hermesLinkVault(docker, folder);
      setLinked(folder);
    } catch (e) {
      setError(errorMessage(e));
    }
    setBusy(null);
  }

  async function choose() {
    const folder = await api.pickVault();
    if (!folder) return;
    setPicked(folder);
    await api.setSetting(VAULT_KEY, folder);
    await loadSettings();
    // The vault belongs to Hermes: it gets it at once when it runs in Docker.
    if (docker) await link(folder);
  }

  const groups = useMemo(() => {
    const query = filter.trim().toLowerCase();
    const shown = (notes ?? []).filter((n) => !query || n.path.toLowerCase().includes(query));
    const taken = new Set<string>();
    return SECTIONS.map(({ prefix, label }) => {
      const inside = shown
        .filter((n) => !taken.has(n.path) && n.path.startsWith(prefix))
        .sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }));
      for (const n of inside) taken.add(n.path);
      return { label, prefix, notes: inside };
    }).filter((g) => g.notes.length > 0);
  }, [notes, filter]);

  if (!vault) {
    return (
      <div className="grid flex-1 animate-enter place-items-center p-10">
        <div className="flex max-w-md flex-col items-center gap-3 text-center">
          <div className="grid size-11 place-items-center rounded-xl bg-accent/12 text-accent">
            <Brain className="size-5" />
          </div>
          <h1 className="font-medium">The agents’ memory</h1>
          <p className="text-muted">
            One Obsidian vault that Hermes owns and every agent shares: what holds for every project, a folder per
            project, the journals, and the proposals Hermes sorts every night. Pick a vault, or an empty folder to start
            one.
          </p>
          <Button variant="primary" onClick={() => void choose()}>
            <FolderOpen /> Choose the vault…
          </Button>
        </div>
      </div>
    );
  }

  const readOnly = open ? ownedByHermes(open.path) : false;
  return (
    <div className="flex min-h-0 flex-1 animate-enter">
      <aside className="flex w-72 shrink-0 flex-col border-r border-border">
        <div className="flex items-center gap-2 px-3 pt-3 pb-2">
          <span className="min-w-0 flex-1 truncate font-medium" title={vault}>
            {vault.split('/').pop()}
          </span>
          <button
            type="button"
            title="Open in Obsidian"
            aria-label="Open in Obsidian"
            onClick={() =>
              void openUrl(`obsidian://open?path=${encodeURIComponent(`${vault}/${open?.path ?? 'Home.md'}`)}`)
            }
            className="grid size-6 place-items-center rounded text-muted hover:bg-hover hover:text-foreground"
          >
            <ExternalLink className="size-3.5" />
          </button>
        </div>
        <HermesLink
          vault={vault}
          linked={linked}
          hasHermes={hermes.installs === null ? null : docker !== null}
          busy={busy}
          onLink={(folder) => void link(folder)}
        />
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
        {!notes && !error && <SkeletonList dense rows={8} label="Reading the vault" />}
        <nav className="min-h-0 flex-1 overflow-y-auto pb-2" aria-label="Vault notes">
          {groups.map((group) => (
            <Section
              key={group.label}
              label={group.label}
              prefix={group.prefix}
              notes={group.notes}
              open={open?.path ?? null}
              onShow={show}
            />
          ))}
        </nav>
        <VaultSyncBar vault={vault} />
        <button
          type="button"
          onClick={() => void choose()}
          className="truncate border-t border-border px-3 py-2 text-left text-xs text-faint hover:text-foreground"
          title={vault}
        >
          Change the vault…
        </button>
      </aside>
      <div className="min-w-0 flex-1 overflow-y-auto">
        {error && <p className="px-8 pt-6 text-danger">{error}</p>}
        {open && (
          <div key={open.path} className="mx-auto flex max-w-3xl flex-col gap-3 px-8 py-6">
            <p className="flex items-center gap-1.5 font-mono text-xs text-faint">
              {readOnly && <Lock className="size-3" />}
              {open.path}
              {readOnly && <span className="font-sans">· written by Hermes’s memory tool only</span>}
            </p>
            {readOnly ? (
              <ul className="flex flex-col gap-2">
                {open.text
                  .split('§')
                  .map((entry) => entry.trim())
                  .filter(Boolean)
                  .map((entry) => (
                    <li key={entry} className="border-l-2 border-border pl-2.5 text-[13px] text-muted">
                      {entry}
                    </li>
                  ))}
              </ul>
            ) : (
              <MarkdownEditor
                label={open.path}
                value={open.text}
                onSave={(text) => {
                  setOpen({ path: open.path, text });
                  void api.writeVaultNote(vault, open.path, text).then(load, (e) => setError(errorMessage(e)));
                }}
              />
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** Whether Hermes sees this vault at /vault, and the button that gives it (restarting Hermes). */
function HermesLink({
  vault,
  linked,
  hasHermes,
  busy,
  onLink,
}: {
  vault: string;
  linked: string | null | undefined;
  /** null while the installs are read. */
  hasHermes: boolean | null;
  busy: string | null;
  onLink: (folder: string | null) => void;
}) {
  const frame = 'mx-3 mb-2 flex flex-col gap-2 rounded-lg border border-border bg-panel/60 px-2.5 py-2 text-xs';
  if (busy) return <p className={`${frame} animate-pulse text-muted`}>{busy}</p>;
  if (hasHermes === null || (hasHermes && linked === undefined)) {
    return (
      <div className={frame}>
        <Skeleton className="h-2.5 w-40" />
      </div>
    );
  }
  if (!hasHermes) {
    return (
      <p className={`${frame} text-muted`}>No Hermes in Docker yet: install it from the Configuration tab to own it.</p>
    );
  }
  if (linked === vault) {
    return (
      <div className={`${frame} flex-row items-center`}>
        <span className="size-1.5 rounded-full bg-success" />
        <span className="flex-1 text-muted">
          Hermes owns it, at <span className="font-mono text-foreground">/vault</span>
        </span>
        <button type="button" onClick={() => onLink(null)} className="text-faint hover:text-danger">
          Unlink
        </button>
      </div>
    );
  }
  return (
    <div className={frame}>
      <span className="text-muted">
        {linked
          ? `Hermes uses another vault: ${linked.split('/').pop()}.`
          : 'Hermes does not see this vault: it cannot keep the memory or consolidate it.'}
      </span>
      <Button variant="primary" className="justify-center" onClick={() => onLink(vault)}>
        <Link2 /> Give it to Hermes (restarts it)
      </Button>
    </div>
  );
}

/** One of the vault's top folders, folded open; a project's notes are shown under its folder name. */
function Section({
  label,
  prefix,
  notes,
  open,
  onShow,
}: {
  label: string;
  prefix: string;
  notes: VaultNote[];
  open: string | null;
  onShow: (path: string) => void;
}) {
  const [folded, setFolded] = useState(prefix === '_meta/' || prefix === 'skills/');
  return (
    <section className="mt-1">
      <button
        type="button"
        aria-expanded={!folded}
        onClick={() => setFolded((f) => !f)}
        className="flex w-full items-center gap-1 px-3 py-1 text-left text-[11px] font-medium tracking-wide text-faint uppercase hover:text-muted"
      >
        <ChevronRight className={`size-3 transition-transform ${folded ? '' : 'rotate-90'}`} />
        <span className="flex-1">{label}</span>
        <span className="font-normal tabular-nums">{notes.length}</span>
      </button>
      {!folded && (
        <ul>
          {notes.map((note) => {
            const rest = note.path.slice(prefix.length);
            const folder = rest.includes('/') ? rest.slice(0, rest.lastIndexOf('/')) : '';
            return (
              <li key={note.path}>
                <button
                  type="button"
                  aria-current={open === note.path}
                  title={note.path}
                  onClick={() => onShow(note.path)}
                  className="flex w-full items-center gap-2 py-1 pr-3 pl-6 text-left text-[13px] hover:bg-hover/70 aria-[current=true]:bg-hover"
                >
                  {ownedByHermes(note.path) ? (
                    <Lock className="size-3.5 shrink-0 text-faint" />
                  ) : (
                    <FileText className="size-3.5 shrink-0 text-faint" />
                  )}
                  <span className="min-w-0 flex-1 truncate">{note.title}</span>
                  {folder && <span className="max-w-24 shrink-0 truncate text-xs text-faint">{folder}</span>}
                  {!folder && <span className="shrink-0 text-xs text-faint">{formatAgo(note.modified)}</span>}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
