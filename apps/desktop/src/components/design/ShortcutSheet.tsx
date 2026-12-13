import { XIcon } from '@getnothing/icons';
import { useEffect } from 'react';

import { type Command, COMMANDS, shortcutLabel } from '@/lib/commands';

/** The canvas's commands in the sheet's groups, by id prefix or id; nudges fold into two rows. */
const GROUPS: { title: string; ids: (id: string) => boolean }[] = [
  { title: 'Tools', ids: (id) => id.startsWith('design.tool.') },
  { title: 'View', ids: (id) => id.startsWith('design.zoom') },
  {
    title: 'Edit',
    ids: (id) =>
      [
        'design.undo',
        'design.redo',
        'design.copy',
        'design.paste',
        'design.pasteInPlace',
        'design.duplicate',
        'design.delete',
        'design.selectAll',
        'design.rename',
        'design.bringToFront',
        'design.sendToBack',
        'design.escape',
        'design.shortcuts',
      ].includes(id),
  },
];

/** What the pointer does, with the key held. */
const GESTURES: { label: string; keys: string }[] = [
  { label: 'Pan', keys: 'Space + drag' },
  { label: 'Copy while dragging', keys: '⌥ + drag' },
  { label: 'Keep the ratio while resizing', keys: '⇧ + drag a handle' },
  { label: 'Add to or take from the selection', keys: '⇧ + click' },
  { label: 'Use the pages for a moment', keys: 'Hold Z' },
  { label: 'Rename a frame or a section', keys: 'Double-click its name' },
];

/** "Design: zoom in" as the sheet writes it: "Zoom in". */
const nameOf = (c: Command) => {
  const name = c.label.replace(/^Design: /, '');
  return name.charAt(0).toUpperCase() + name.slice(1);
};

function Cap({ children }: { children: string }) {
  return (
    <kbd className="inline-flex h-5 min-w-5 items-center justify-center rounded-chip border border-border bg-plate-2 px-1.5 font-sans text-[11px] whitespace-nowrap text-muted tabular-nums">
      {children}
    </kbd>
  );
}

function Row({ label, keys }: { label: string; keys: string[] }) {
  return (
    <li className="flex min-h-7 items-center justify-between gap-4">
      <span className="truncate">{label}</span>
      <span className="flex shrink-0 items-center gap-1">
        {keys.length === 0 ? <span className="text-faint">—</span> : keys.map((k) => <Cap key={k}>{k}</Cap>)}
      </span>
    </li>
  );
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-1">
      <h3 className="text-[11px] font-medium tracking-wide text-faint uppercase">{title}</h3>
      <ul className="flex flex-col">{children}</ul>
    </section>
  );
}

/**
 * Every key of the canvas (each `design.*` command with its keys as keybindings.json leaves them) and the pointer's
 * gestures, in a glass sheet over the canvas. ⌘/ or ? opens and closes it, so do Escape and a press outside.
 */
export function ShortcutSheet({ onClose }: { onClose: () => void }) {
  // Escape closes the sheet only, before the canvas reads it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  const design = COMMANDS.filter((c) => c.id.startsWith('design.'));
  const nudge = (big: boolean) =>
    design
      .filter((c) => c.id.startsWith('design.nudge') && c.id.endsWith('Big') === big)
      .flatMap((c) => c.keys.slice(0, 1).map(shortcutLabel));
  // Each key once as the Mac draws it (⌘= and ⌘+ are one key), two at most; ⇧/ is ?.
  const keysOf = (c: Command) =>
    [...new Set(c.keys.map((k) => (k === 'shift+/' ? '?' : shortcutLabel(k))))].slice(0, 2);

  return (
    <div
      role="dialog"
      aria-label="Keyboard shortcuts"
      data-canvas-ui
      className="glass absolute top-1/2 left-1/2 z-30 flex max-h-[calc(100%-96px)] w-[min(720px,calc(100%-32px))] -translate-x-1/2 -translate-y-1/2 animate-lift flex-col overflow-hidden rounded-glass text-[13px] glass-strong"
      onPointerDown={(e) => e.stopPropagation()}
    >
      <header className="flex items-center justify-between px-4 pt-3 pb-2">
        <h2 className="font-semibold">Keyboard shortcuts</h2>
        <button
          type="button"
          aria-label="Close"
          className="grid size-7 place-items-center rounded-control text-muted hover:bg-hover hover:text-foreground"
          onClick={onClose}
        >
          <XIcon className="size-4" />
        </button>
      </header>
      <div className="grid min-h-0 grid-cols-2 gap-x-8 gap-y-4 overflow-y-auto px-4 pb-4">
        <div className="flex flex-col gap-4">
          {GROUPS.slice(0, 2).map((g) => (
            <Group key={g.title} title={g.title}>
              {design
                .filter((c) => g.ids(c.id))
                .map((c) => (
                  <Row key={c.id} label={nameOf(c)} keys={keysOf(c)} />
                ))}
            </Group>
          ))}
        </div>
        <div className="flex flex-col gap-4">
          {GROUPS.slice(2).map((g) => (
            <Group key={g.title} title={g.title}>
              {design
                .filter((c) => g.ids(c.id))
                .map((c) => (
                  <Row key={c.id} label={nameOf(c)} keys={keysOf(c)} />
                ))}
              <Row label="Nudge 1 px" keys={nudge(false)} />
              <Row label="Nudge 10 px" keys={nudge(true)} />
            </Group>
          ))}
          <Group title="Pointer">
            {GESTURES.map((g) => (
              <Row key={g.label} label={g.label} keys={[g.keys]} />
            ))}
          </Group>
        </div>
      </div>
    </div>
  );
}
