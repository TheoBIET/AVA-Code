import { ArrowsLeftRightIcon } from '@getnothing/icons';
import { useCallback, useEffect, useState } from 'react';

import { type ClaudeMemory, type ProjectMemories, api } from '@/lib/api';
import { notify } from '@/lib/notify';

import { ProviderIcon } from './ProviderIcon';
import { Button } from './ui';

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * The one-off move of Claude Code's auto-memory into the vault (memory_import.rs): a quiet line when Claude Code kept
 * memories for the project's folders (or any project's, without `projectId`), and a dialog that lists them. Offered,
 * never forced; the originals stay unless "Remove from Claude Code" is ticked.
 */
export function ClaudeMemoryImport({ projectId = null, onMoved }: { projectId?: string | null; onMoved?: () => void }) {
  const [found, setFound] = useState<ProjectMemories[]>([]);
  const [open, setOpen] = useState<ProjectMemories | null>(null);
  const load = useCallback(() => {
    api.claudeMemories().then(
      (list) => setFound(list.filter((p) => !projectId || p.projectId === projectId)),
      () => setFound([]),
    );
  }, [projectId]);
  useEffect(load, [load]);

  if (found.length === 0) return null;
  return (
    <>
      <div className="flex flex-col gap-1 border-b border-border bg-raised px-8 py-2">
        {found.map((p) => (
          <div key={p.projectId} className="flex items-center gap-2.5 text-xs text-muted">
            <ProviderIcon kind="claude" className="size-3.5 shrink-0" />
            <span className="min-w-0 flex-1 truncate">
              Claude Code kept {plural(p.files.length, 'memory', 'memories')}
              {projectId ? ' for this project' : ` for ${p.projectName}`}. The vault is the agents&rsquo; only memory
              now.
            </span>
            <Button className="h-6 shrink-0 px-2 text-xs" onClick={() => setOpen(p)}>
              <ArrowsLeftRightIcon /> Move {plural(p.files.length, 'memory', 'memories')} into the vault
            </Button>
          </div>
        ))}
      </div>
      {open && (
        <ImportDialog
          memories={open}
          onClose={() => setOpen(null)}
          onMoved={() => {
            setOpen(null);
            load();
            onMoved?.();
          }}
        />
      )}
    </>
  );
}

function ImportDialog({
  memories,
  onClose,
  onMoved,
}: {
  memories: ProjectMemories;
  onClose: () => void;
  onMoved: () => void;
}) {
  // Memories about the user stay in Claude Code unless picked: what its own memory is for now.
  const [chosen, setChosen] = useState<Set<string>>(
    () => new Set(memories.files.filter((f) => !f.personal).map((f) => f.path)),
  );
  const [remove, setRemove] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const toggle = (file: ClaudeMemory, on: boolean) =>
    setChosen((set) => {
      const next = new Set(set);
      if (on) next.add(file.path);
      else next.delete(file.path);
      return next;
    });

  async function move() {
    setBusy(true);
    try {
      const done = await api.importClaudeMemories(memories.projectId, [...chosen], remove);
      const said = [
        `${plural(done.notes.length, 'note', 'notes')} in ${memories.target}`,
        done.skipped ? `${done.skipped} already there` : '',
        done.removed ? `${done.removed} removed from Claude Code` : '',
      ].filter(Boolean);
      notify.success('Moved into the vault', said.join(' · '));
      onMoved();
    } catch (e) {
      notify.error('Couldn’t move the memories', e);
      setBusy(false);
    }
  }

  const folder = (path: string) => path.split('/').pop() ?? path;
  return (
    <div className="fixed inset-0 z-50 grid animate-enter place-items-center bg-black/40 p-8">
      <div
        role="dialog"
        aria-label="Move Claude Code's memories into the vault"
        className="flex max-h-[calc(100vh-4rem)] w-full max-w-lg animate-pop flex-col overflow-hidden rounded-xl border border-border-strong bg-panel shadow-[0_16px_48px_rgb(0_0_0/0.3)]"
      >
        <header className="flex shrink-0 flex-col gap-1 px-5 pt-5 pb-3">
          <h2 className="font-medium">Move Claude Code&rsquo;s memories into the vault</h2>
          <p className="text-[13px] text-muted">
            Each one is copied to <span className="font-mono text-xs">{memories.target}</span> with its frontmatter and
            a line in the project&rsquo;s index. Memories about you stay with Claude Code unless you pick them: they are
            what its own memory keeps now.
          </p>
        </header>
        <div className="flex shrink-0 items-center justify-between px-5 pb-1 text-xs text-muted">
          <span>
            {chosen.size} of {memories.files.length} chosen
          </span>
          <button
            type="button"
            className="text-accent hover:underline"
            onClick={() =>
              setChosen(chosen.size === memories.files.length ? new Set() : new Set(memories.files.map((f) => f.path)))
            }
          >
            {chosen.size === memories.files.length ? 'Choose none' : 'Choose all'}
          </button>
        </div>
        <ul className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-3 pb-3">
          {memories.files.map((file) => (
            <li key={file.path}>
              <label
                className="flex cursor-pointer items-start gap-3 rounded-lg px-2 py-1.5 hover:bg-hover"
                title={file.path}
              >
                <input
                  type="checkbox"
                  checked={chosen.has(file.path)}
                  onChange={(e) => toggle(file, e.target.checked)}
                  className="mt-0.5 size-4 shrink-0 accent-accent"
                />
                <span className="flex min-w-0 flex-col">
                  <span className="flex items-center gap-1.5">
                    <span className="truncate font-mono text-xs">{file.name}</span>
                    {file.personal && (
                      <span className="shrink-0 rounded-chip bg-hover px-1.5 text-[11px] text-muted">about you</span>
                    )}
                  </span>
                  <span className="truncate text-xs text-muted">
                    {file.description ?? file.kind ?? 'No description'} · {folder(file.folder)}
                  </span>
                </span>
              </label>
            </li>
          ))}
        </ul>
        <footer className="flex shrink-0 items-center gap-2 border-t border-border px-5 py-3">
          <label
            className="mr-auto flex cursor-pointer items-center gap-2 text-[13px] whitespace-nowrap text-muted"
            title="Renames each original to .moved and takes its line out of Claude Code's MEMORY.md"
          >
            <input
              type="checkbox"
              checked={remove}
              onChange={(e) => setRemove(e.target.checked)}
              className="size-4 accent-accent"
            />
            Remove from Claude Code
          </label>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={busy || chosen.size === 0} onClick={() => void move()}>
            Move {chosen.size > 0 ? plural(chosen.size, 'memory', 'memories') : ''}
          </Button>
        </footer>
      </div>
    </div>
  );
}
