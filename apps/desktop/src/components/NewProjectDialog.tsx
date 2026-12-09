import { FolderOpen, GitBranch } from 'lucide-react';
import { type FormEvent, useEffect, useState } from 'react';

import { Button, Input } from './ui';

/**
 * A new project: a name, which also names its new folder in the developer folder, made a git repository. Or an
 * existing folder, whose repository and services are read from it.
 */
export function NewProjectDialog({
  onCreate,
  onOpenFolder,
  onClose,
}: {
  onCreate: (name: string) => Promise<boolean>;
  onOpenFolder: () => Promise<void>;
  onClose: () => void;
}) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [onClose]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    const ok = await onCreate(name.trim());
    setBusy(false);
    if (ok) onClose();
  }

  const slug = folderSlug(name) || 'my-project';

  return (
    <div
      className="fixed inset-0 z-50 grid animate-fade place-items-center bg-black/50 p-6"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-project-title"
        onSubmit={(e) => void submit(e)}
        className="flex w-full max-w-md animate-pop flex-col gap-4 rounded-xl border border-border-strong bg-panel p-5 shadow-[0_16px_48px_rgb(0_0_0/0.3)]"
      >
        <h2 id="new-project-title" className="text-[15px] font-semibold">
          New project
        </h2>
        <label className="flex flex-col gap-1.5">
          <span className="text-xs text-muted">Name</span>
          <Input autoFocus placeholder="My project" value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <p className="flex items-center gap-2 text-xs text-muted">
          <GitBranch className="size-3.5 shrink-0" />
          <span>
            Creates <code className="font-mono text-foreground">~/Development/{slug}</code> with{' '}
            <code className="font-mono">git init</code>.
          </span>
        </p>
        <div className="mt-1 flex items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            className="-ml-2"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void onOpenFolder().finally(() => setBusy(false));
            }}
          >
            <FolderOpen className="size-3.5" /> Open an existing folder…
          </Button>
          <Button type="button" className="ml-auto" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={!name.trim() || busy}>
            {busy ? 'Creating…' : 'Create'}
          </Button>
        </div>
      </form>
    </div>
  );
}

/** As the backend names the folder: lowercase, accents dropped, dashes between words. */
function folderSlug(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}
