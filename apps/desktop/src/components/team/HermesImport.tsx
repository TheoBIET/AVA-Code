import { FolderOpen } from 'lucide-react';
import { useEffect, useState } from 'react';

import { api, type Bot, errorMessage, type FoundBot } from '@/lib/api';

import { SkeletonList } from '../Skeleton';
import { Button } from '../ui';
import { BotAvatar } from './BotAvatar';

/**
 * Brings the bots made in Hermes into AVA: its profiles (a `SOUL.md` each) from the Hermes containers in Docker,
 * `~/.hermes` and the vault, or from a folder the user picks, such as an old Hermes project. Nothing is imported until
 * the user ticks and confirms; each imported bot is a global bot, on in every project.
 */
export function HermesImport({ onImported, onClose }: { onImported: (bots: Bot[]) => void; onClose: () => void }) {
  const [found, setFound] = useState<FoundBot[] | null>(null);
  const [ticked, setTicked] = useState<ReadonlySet<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function show(list: FoundBot[]) {
    setFound(list);
    setTicked(new Set(list.flatMap((f, i) => (f.note ? [] : [i]))));
  }

  useEffect(() => {
    let live = true;
    api.findHermesBots(false).then(
      (list) => live && show(list ?? []),
      (e: unknown) => {
        if (!live) return;
        setError(errorMessage(e));
        setFound([]);
      },
    );
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [onClose]);

  async function lookIn() {
    setError(null);
    try {
      const list = await api.findHermesBots(true);
      if (list) show(list);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  async function importTicked() {
    if (!found || busy) return;
    setBusy(true);
    setError(null);
    try {
      onImported(await api.importBots(found.filter((_, i) => ticked.has(i)).map((f) => f.bot)));
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  function toggle(index: number) {
    setTicked((set) => {
      const next = new Set(set);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  }

  return (
    <div
      className="fixed inset-0 z-50 grid animate-fade place-items-center bg-black/50 p-6"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="hermes-import-title"
        className="flex max-h-full w-full max-w-lg animate-pop flex-col rounded-xl border border-border-strong bg-panel shadow-[0_16px_48px_rgb(0_0_0/0.3)]"
      >
        <header className="flex flex-col gap-0.5 px-5 pt-4 pb-3">
          <h2 id="hermes-import-title" className="text-[15px] font-semibold">
            Import from Hermes
          </h2>
          <p className="text-xs text-muted">
            The agents you made in Hermes, one per profile. Each becomes an AVA bot, on in every project.
          </p>
        </header>

        <div className="flex min-h-0 flex-col gap-3 overflow-y-auto px-5 pb-4">
          {found === null && <SkeletonList rows={3} label="Looking for Hermes profiles" />}
          {found !== null && found.length === 0 && (
            <p className="rounded-lg border border-border px-4 py-3 text-muted">
              No profile in the Hermes containers, in ~/.hermes or in the vault. Look in an old Hermes project: its
              vault keeps a SOUL.md per agent.
            </p>
          )}
          {found !== null && found.length > 0 && (
            <ul className="divide-y divide-border rounded-lg border border-border">
              {found.map((f, i) => (
                <li key={`${f.source}-${f.bot.name}`}>
                  <label className="flex cursor-pointer items-center gap-3 px-3 py-2 hover:bg-hover">
                    <input
                      type="checkbox"
                      className="size-4 accent-accent"
                      checked={ticked.has(i)}
                      onChange={() => toggle(i)}
                    />
                    <BotAvatar bot={{ ...f.bot, id: f.bot.name }} size={28} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">
                        {f.bot.name}
                        {f.bot.role && <span className="font-normal text-muted"> · {f.bot.role}</span>}
                      </span>
                      <span className="block truncate text-xs text-muted">
                        {f.note ? `${f.note} · ` : ''}
                        {f.source}
                      </span>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          )}
          {error && <p className="text-danger">{error}</p>}
        </div>

        <footer className="flex items-center gap-2 border-t border-border px-5 py-3">
          <Button onClick={() => void lookIn()}>
            <FolderOpen /> Look in a folder…
          </Button>
          <span className="flex-1" />
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={busy || ticked.size === 0} onClick={() => void importTicked()}>
            {ticked.size > 1 ? `Import ${ticked.size} bots` : 'Import'}
          </Button>
        </footer>
      </div>
    </div>
  );
}
