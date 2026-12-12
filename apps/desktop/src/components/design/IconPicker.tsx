import { icons, type LucideIcon } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { iconName } from '@/lib/design/iconNames';

import { Input } from '../ui';

/** Lucide's icons by the name a design stores, in its order. */
const ALL = Object.entries(icons as Record<string, LucideIcon>).map(([component, Icon]) => ({
  name: iconName(component),
  Icon,
}));

/** The most icons shown at once: a search narrows them down. */
const LIMIT = 200;
const WIDTH = 296;
const HEIGHT = 300;

/**
 * A small popover to pick a Lucide icon for the icon tool: a search over the names and a grid of the first 200
 * matches. Escape or a click outside closes it.
 */
export function IconPicker({
  anchor,
  onPick,
  onClose,
}: {
  /** The button it opens under. */
  anchor: HTMLElement | null;
  onPick: (name: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const [position, setPosition] = useState({ top: 0, left: 0 });
  const panel = useRef<HTMLDivElement>(null);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase().replace(/\s+/g, '-');
    if (!q) return ALL.slice(0, LIMIT);
    // The name itself first, then names starting with it, then the rest that hold it.
    const rank = (name: string) => {
      if (name === q) return 0;
      return name.startsWith(q) ? 1 : 2;
    };
    return ALL.filter((i) => i.name.includes(q))
      .sort((a, b) => rank(a.name) - rank(b.name))
      .slice(0, LIMIT);
  }, [query]);

  useLayoutEffect(() => {
    if (!anchor) return;
    const r = anchor.getBoundingClientRect();
    const left = Math.max(8, Math.min(r.left + r.width / 2 - WIDTH / 2, window.innerWidth - WIDTH - 8));
    setPosition({ top: r.bottom + 6, left });
  }, [anchor]);

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const target = e.target instanceof Node ? e.target : null;
      if (panel.current?.contains(target) || anchor?.contains(target)) return;
      onClose();
    };
    window.addEventListener('pointerdown', onDown, true);
    return () => window.removeEventListener('pointerdown', onDown, true);
  }, [anchor, onClose]);

  return createPortal(
    <div
      ref={panel}
      role="dialog"
      aria-label="Pick an icon"
      style={{ top: position.top, left: position.left, width: WIDTH, height: HEIGHT }}
      className="glass fixed z-50 flex animate-lift flex-col overflow-hidden rounded-glass glass-strong"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="shrink-0 p-2">
        <Input
          autoFocus
          aria-label="Search icons"
          placeholder="Search icons"
          className="w-full"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            const first = shown[0];
            if (e.key === 'Enter' && first) {
              e.preventDefault();
              onPick(first.name);
            }
          }}
        />
      </div>
      <div className="grid min-h-0 flex-1 auto-rows-[32px] grid-cols-8 content-start gap-0.5 overflow-y-auto px-2 pb-2">
        {shown.map(({ name, Icon }) => (
          <button
            key={name}
            type="button"
            title={name}
            aria-label={name}
            className="grid place-items-center rounded-control text-muted hover:bg-hover hover:text-foreground"
            onClick={() => onPick(name)}
          >
            <Icon className="size-4" />
          </button>
        ))}
        {shown.length === 0 && <p className="col-span-8 py-6 text-center text-[13px] text-muted">No icon found.</p>}
      </div>
    </div>,
    document.body,
  );
}
