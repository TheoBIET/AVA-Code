import { PackageIcon } from '@getnothing/icons';
import { useState } from 'react';

import type { Service } from '@/lib/api';

import { Button } from './ui';

/**
 * Under a service whose repository is a monorepo: the packages found, offered as sub-services. Shows only while some
 * package is not a sub-service yet.
 */
export function MonorepoSplit({
  service,
  subServices,
  onSplit,
}: {
  service: Service;
  subServices: Service[];
  onSplit: (paths: string[]) => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const added = new Set(subServices.map((s) => s.path));
  const left = service.workspace?.packages.filter((p) => !added.has(p.path)) ?? [];
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [saving, setSaving] = useState(false);

  if (!service.workspace || left.length === 0 || dismissed) return null;
  const { tool } = service.workspace;
  const chosen = left.filter((p) => picked.has(p.path));

  async function split() {
    setSaving(true);
    const ok = await onSplit(chosen.map((p) => p.path));
    setSaving(false);
    if (ok) setOpen(false);
  }

  if (!open) {
    return (
      <div className="flex items-center gap-2.5 bg-plate-2 py-2 pr-3 pl-9 text-muted">
        <PackageIcon className="size-3.5 shrink-0" />
        <span className="flex-1">
          {subServices.length === 0 ? 'Monorepo' : 'More packages'} · {tool} ·{' '}
          <span className="text-foreground">
            {left.length} {left.length === 1 ? 'package' : 'packages'}
          </span>
          {subServices.length === 0 ? ' that could be services of their own' : ' not added yet'}
        </span>
        <Button variant="ghost" onClick={() => setDismissed(true)}>
          Not now
        </Button>
        <Button
          onClick={() => {
            // Every package not added yet, checked: the list is only known once the repository is read.
            setPicked(new Set(left.map((p) => p.path)));
            setOpen(true);
          }}
        >
          Split into sub-services
        </Button>
      </div>
    );
  }

  return (
    <div className="flex flex-col bg-plate-2 py-2 pr-3 pl-9">
      <p className="py-1 text-muted">
        Each package you keep becomes a sub-service of {service.name}, with its folder and what its manifest says.
      </p>
      <ul className="flex flex-col py-1">
        {left.map((p) => (
          <li key={p.path}>
            <label className="flex cursor-pointer items-start gap-2.5 rounded-md px-2 py-1.5 hover:bg-hover">
              <input
                type="checkbox"
                className="mt-1 accent-[var(--color-accent)]"
                checked={picked.has(p.path)}
                onChange={(e) =>
                  setPicked((s) => {
                    const next = new Set(s);
                    if (e.target.checked) next.add(p.path);
                    else next.delete(p.path);
                    return next;
                  })
                }
              />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="flex items-baseline gap-2">
                  <span className="font-medium">{p.name ?? p.path}</span>
                  {p.version && <span className="font-mono text-[11px] text-faint">v{p.version}</span>}
                  <span className="ml-auto truncate font-mono text-xs text-muted">{p.path}</span>
                </span>
                {(p.description ?? p.stack.length > 0) && (
                  <span className="truncate text-xs text-muted">
                    {[p.description, p.stack.join(', ')].filter(Boolean).join(' · ')}
                  </span>
                )}
              </span>
            </label>
          </li>
        ))}
      </ul>
      <div className="flex justify-end gap-2 pt-1">
        <Button variant="ghost" onClick={() => setOpen(false)}>
          Cancel
        </Button>
        <Button variant="primary" disabled={chosen.length === 0 || saving} onClick={() => void split()}>
          Add {chosen.length} {chosen.length === 1 ? 'sub-service' : 'sub-services'}
        </Button>
      </div>
    </div>
  );
}
