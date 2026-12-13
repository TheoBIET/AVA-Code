import { Icon } from '@getnothing/icons/dynamic';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { type IconMeta, loadIconMeta } from '@/lib/iconSet';

import { Input } from '../ui';

/** The most icons shown at once: a search narrows them down. */
const LIMIT = 200;
const WIDTH = 296;
const HEIGHT = 300;

/**
 * A small popover to pick a `@getnothing/icons` icon for the icon tool: a search over the names and tags and a grid
 * of the first 200 matches, each icon loaded on its own. Escape or a click outside closes it.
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
  const [all, setAll] = useState<IconMeta[]>([]);
  const [position, setPosition] = useState({ top: 0, left: 0 });
  const panel = useRef<HTMLDivElement>(null);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase().replace(/\s+/g, '-');
    if (!q) return all.slice(0, LIMIT);
    // The name itself first, then names starting with it, then the rest that hold it, then those tagged with it.
    const words = q.split('-');
    const rank = (i: IconMeta) => {
      if (i.name === q) return 0;
      if (i.name.startsWith(q)) return 1;
      if (i.name.includes(q)) return 2;
      return words.every((w) => i.tags.some((t) => t.includes(w))) ? 3 : 4;
    };
    return all
      .map((i) => ({ i, r: rank(i) }))
      .filter(({ r }) => r < 4)
      .sort((a, b) => a.r - b.r)
      .slice(0, LIMIT)
      .map(({ i }) => i);
  }, [query, all]);

  useEffect(() => {
    let live = true;
    void loadIconMeta().then((m) => live && setAll(m));
    return () => {
      live = false;
    };
  }, []);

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
        {shown.map(({ name }) => (
          <button
            key={name}
            type="button"
            title={name}
            aria-label={name}
            className="grid place-items-center rounded-control text-muted hover:bg-hover hover:text-foreground"
            onClick={() => onPick(name)}
          >
            <Icon name={name} variant="regular" className="size-4" fallback={<span className="size-4" />} />
          </button>
        ))}
        {all.length > 0 && shown.length === 0 && (
          <p className="col-span-8 py-6 text-center text-[13px] text-muted">No icon found.</p>
        )}
      </div>
    </div>,
    document.body,
  );
}
