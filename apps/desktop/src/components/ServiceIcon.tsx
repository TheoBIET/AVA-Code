import { useVirtualizer } from '@tanstack/react-virtual';
import { Box, type LucideIcon, Search } from 'lucide-react';
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { SimpleIcon } from 'simple-icons';

import type { Service, ServiceIcon as Icon } from '@/lib/api';
import { defaultIcon, logoColor } from '@/lib/techIcons';

import { Skeleton } from './Skeleton';

/** Every logo, emoji and symbol, loaded the first time the picker or a chosen icon needs them. */
let logos: Promise<Map<string, SimpleIcon>> | null = null;
export function loadLogos() {
  logos ??= import('simple-icons').then(
    (m) =>
      new Map(
        Object.values(m)
          .filter((v): v is SimpleIcon => typeof v === 'object' && 'slug' in v)
          .map((icon) => [icon.slug, icon]),
      ),
  );
  return logos;
}

type EmojiGroup = { name: string; emojis: { emoji: string; name: string }[] };
let emojis: Promise<EmojiGroup[]> | null = null;
function loadEmojis() {
  emojis ??= import('unicode-emoji-json/data-by-group.json').then((m) => m.default as EmojiGroup[]);
  return emojis;
}

let symbols: Promise<Record<string, LucideIcon>> | null = null;
function loadSymbols() {
  symbols ??= import('lucide-react').then((m) => m.icons);
  return symbols;
}

function useLoaded<T>(load: (() => Promise<T>) | null): T | null {
  const [value, setValue] = useState<T | null>(null);
  useEffect(() => {
    let live = true;
    void load?.().then((v) => live && setValue(() => v));
    return () => {
      live = false;
    };
  }, [load]);
  return value;
}

function LogoSvg({ icon, color, className }: { icon: SimpleIcon; color: string | null; className: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill={color ?? logoColor(icon.hex)} aria-hidden>
      <path d={icon.path} />
    </svg>
  );
}

/** A chosen icon, once its set is loaded. */
function Chosen({ icon, className }: { icon: Icon; className: string }) {
  const logo = useLoaded(icon.kind === 'tech' ? loadLogos : null)?.get(icon.value);
  const Symbol = useLoaded(icon.kind === 'symbol' ? loadSymbols : null)?.[icon.value];
  if (icon.kind === 'emoji') return <span className="leading-none">{icon.value}</span>;
  if (logo) return <LogoSvg icon={logo} color={icon.color} className={className} />;
  if (Symbol) return <Symbol className={className} style={{ color: icon.color ?? undefined }} />;
  return <span className={className} />;
}

/** The service's icon: the chosen one, or the logo of its stack. */
export function ServiceIconView({ service, className = 'size-4' }: { service: Service; className?: string }) {
  if (service.icon) return <Chosen icon={service.icon} className={className} />;
  const logo = defaultIcon(service);
  if (logo) return <LogoSvg icon={logo} color={null} className={className} />;
  return <Box className={`${className} text-faint`} />;
}

/** The service's icon as a button that opens the picker. */
export function ServiceIconButton({ service, onChange }: { service: Service; onChange: (icon: Icon | null) => void }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={button}
        type="button"
        aria-label={`Change ${service.name}'s icon`}
        title="Change icon"
        onClick={() => setOpen((o) => !o)}
        className={`flex size-8 shrink-0 items-center justify-center rounded-md text-[18px] transition-colors duration-100 hover:bg-hover ${open ? 'bg-hover' : ''}`}
      >
        <ServiceIconView service={service} className="size-[18px]" />
      </button>
      {open && button.current && (
        <IconPicker
          anchor={button.current}
          current={service.icon}
          onPick={(icon) => {
            onChange(icon);
            if (icon?.kind !== 'tech' && icon?.kind !== 'symbol') setOpen(false);
          }}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

type Tab = 'tech' | 'emoji' | 'symbol';
const TABS: { id: Tab; label: string }[] = [
  { id: 'tech', label: 'Logos' },
  { id: 'emoji', label: 'Emoji' },
  { id: 'symbol', label: 'Icons' },
];

const COLORS = [
  '#8a8f98',
  '#a27b5c',
  '#e2834b',
  '#d9a62e',
  '#4cb782',
  '#4ea7fc',
  '#5e6ad2',
  '#a26be0',
  '#e25c9d',
  '#eb5757',
];

const PLACEHOLDERS: Record<Tab, string> = {
  tech: 'Search 3,000+ logos',
  emoji: 'Search emoji',
  symbol: 'Search icons',
};

/** Logos shown first, before the alphabet: what services are made of. */
const FIRST = new Set(
  'react nextdotjs nestjs typescript javascript nodedotjs npm pnpm bun deno vite vitest jest storybook tauri rust go python django fastapi docker kubernetes postgresql mysql sqlite redis mongodb prisma drizzle graphql trpc tailwindcss svelte vuedotjs nuxt angular astro remix electron expo supabase firebase stripe vercel cloudflare github gitlab turborepo'.split(
    ' ',
  ),
);

const WIDTH = 360;
const CELL = 36;
const COLUMNS = Math.floor((WIDTH - 16) / CELL);

type Cell = { key: string; label: string; icon: Icon; render: ReactNode };
type Row = { kind: 'header'; label: string } | { kind: 'cells'; cells: Cell[] };

function rows(groups: { label: string | null; cells: Cell[] }[]): Row[] {
  const out: Row[] = [];
  for (const group of groups) {
    if (group.cells.length === 0) continue;
    if (group.label) out.push({ kind: 'header', label: group.label });
    for (let i = 0; i < group.cells.length; i += COLUMNS) {
      out.push({ kind: 'cells', cells: group.cells.slice(i, i + COLUMNS) });
    }
  }
  return out;
}

/** Notion's icon picker: technology logos, emoji and symbols, searchable, with a colour; the grid is virtual. */
function IconPicker({
  anchor,
  current,
  onPick,
  onClose,
}: {
  anchor: HTMLElement;
  current: Icon | null;
  onPick: (icon: Icon | null) => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<Tab>(current?.kind ?? 'tech');
  const [query, setQuery] = useState('');
  const [color, setColor] = useState<string | null>(current?.kind === 'emoji' ? null : (current?.color ?? null));
  const panel = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ top: 0, left: 0 });

  const logoSet = useLoaded(tab === 'tech' ? loadLogos : null);
  const emojiSet = useLoaded(tab === 'emoji' ? loadEmojis : null);
  const symbolSet = useLoaded(tab === 'symbol' ? loadSymbols : null);

  useLayoutEffect(() => {
    const r = anchor.getBoundingClientRect();
    const height = 420;
    const top = r.bottom + 6 + height > window.innerHeight ? Math.max(8, r.top - height - 6) : r.bottom + 6;
    setPosition({ top, left: Math.min(r.left, window.innerWidth - WIDTH - 8) });
  }, [anchor]);

  useEffect(() => {
    const down = (e: MouseEvent) => {
      const target = e.target;
      if (target instanceof Node && !panel.current?.contains(target) && !anchor.contains(target)) onClose();
    };
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('mousedown', down);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('mousedown', down);
      window.removeEventListener('keydown', key);
    };
  }, [anchor, onClose]);

  const list = useMemo<Row[]>(() => {
    const q = query.trim().toLowerCase();
    if (tab === 'tech' && logoSet) {
      const cells = [...logoSet.values()]
        .sort((x, y) => Number(FIRST.has(y.slug)) - Number(FIRST.has(x.slug)))
        .filter((i) => !q || i.title.toLowerCase().includes(q) || i.slug.includes(q))
        .map((i) => ({
          key: i.slug,
          label: i.title,
          icon: { kind: 'tech' as const, value: i.slug, color },
          render: <LogoSvg icon={i} color={color} className="size-5" />,
        }));
      return rows([{ label: null, cells }]);
    }
    if (tab === 'emoji' && emojiSet) {
      return rows(
        emojiSet.map((g) => ({
          label: q ? null : g.name,
          cells: g.emojis
            .filter((e) => !q || e.name.includes(q))
            .map((e) => ({
              key: e.emoji,
              label: e.name,
              icon: { kind: 'emoji' as const, value: e.emoji, color: null },
              render: <span className="text-[20px] leading-none">{e.emoji}</span>,
            })),
        })),
      );
    }
    if (tab === 'symbol' && symbolSet) {
      const cells = Object.entries(symbolSet)
        .filter(([name]) => !q || name.toLowerCase().includes(q.replaceAll(' ', '')))
        .map(([name, Symbol]) => ({
          key: name,
          label: name.replace(/([a-z])([A-Z0-9])/g, '$1 $2'),
          icon: { kind: 'symbol' as const, value: name, color },
          render: <Symbol className="size-5" style={{ color: color ?? undefined }} />,
        }));
      return rows([{ label: null, cells }]);
    }
    return [];
  }, [tab, query, color, logoSet, emojiSet, symbolSet]);

  const virtual = useVirtualizer({
    count: list.length,
    getScrollElement: () => scroller.current,
    estimateSize: (i) => (list[i]?.kind === 'header' ? 28 : CELL),
    overscan: 6,
  });

  useEffect(() => {
    scroller.current?.scrollTo({ top: 0 });
  }, [tab, query]);

  const loading = (tab === 'tech' && !logoSet) || (tab === 'emoji' && !emojiSet) || (tab === 'symbol' && !symbolSet);
  const selected = current?.value;

  return createPortal(
    <div
      ref={panel}
      role="dialog"
      aria-label="Choose an icon"
      style={{ top: position.top, left: position.left, width: WIDTH }}
      className="fixed z-50 flex h-[420px] origin-top-left animate-pop flex-col overflow-hidden rounded-lg border border-border-strong bg-panel shadow-[0_8px_24px_rgb(0_0_0/0.22),0_1px_3px_rgb(0_0_0/0.12)]"
    >
      <div className="flex h-10 shrink-0 items-center gap-1 border-b border-border px-2">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => {
              setTab(t.id);
              setQuery('');
            }}
            className={`rounded-md px-2 py-1 text-[13px] transition-colors duration-100 ${tab === t.id ? 'bg-hover font-medium text-foreground' : 'text-muted hover:text-foreground'}`}
          >
            {t.label}
          </button>
        ))}
        <button
          type="button"
          onClick={() => {
            onPick(null);
            onClose();
          }}
          className="ml-auto rounded-md px-2 py-1 text-[13px] text-muted transition-colors duration-100 hover:bg-hover hover:text-foreground"
        >
          Reset
        </button>
      </div>

      <div className="flex shrink-0 flex-col gap-2 p-2">
        <label className="flex h-8 items-center gap-2 rounded-md border border-border bg-window px-2 focus-within:border-accent">
          <Search className="size-3.5 shrink-0 text-faint" />
          <input
            // oxlint-disable-next-line jsx-a11y/no-autofocus -- the picker opens to search
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={PLACEHOLDERS[tab]}
            spellCheck={false}
            className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-faint"
          />
        </label>
        {tab !== 'emoji' && (
          <div className="flex items-center gap-1" role="radiogroup" aria-label="Colour">
            <button
              type="button"
              role="radio"
              aria-checked={color === null}
              title={tab === 'tech' ? 'Brand colour' : 'Text colour'}
              onClick={() => setColor(null)}
              className={`flex h-6 items-center rounded-md px-1.5 text-[11px] text-muted ring-offset-1 ring-offset-panel hover:text-foreground ${color === null ? 'ring-2 ring-accent' : ''}`}
            >
              {tab === 'tech' ? 'Brand' : 'Default'}
            </button>
            {COLORS.map((c) => (
              <button
                key={c}
                type="button"
                role="radio"
                aria-checked={color === c}
                aria-label={c}
                onClick={() => setColor(c)}
                style={{ background: c }}
                className={`size-5 rounded-full ring-offset-2 ring-offset-panel ${color === c ? 'ring-2 ring-accent' : ''}`}
              />
            ))}
          </div>
        )}
      </div>

      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {loading && (
          <div aria-busy="true" aria-label="Loading icons" className="grid grid-cols-8 gap-1 p-2">
            {Array.from({ length: 32 }, (_, i) => (
              <Skeleton key={i} className="size-9 rounded-md" />
            ))}
          </div>
        )}
        {!loading && list.length === 0 && (
          <p className="p-4 text-center text-[13px] text-muted">Nothing matches “{query}”.</p>
        )}
        {list.length > 0 && (
          <div style={{ height: virtual.getTotalSize() }} className="relative">
            {virtual.getVirtualItems().map((item) => {
              const row = list[item.index];
              if (!row) return null;
              return (
                <div
                  key={item.key}
                  style={{ transform: `translateY(${item.start}px)`, height: item.size }}
                  className="absolute inset-x-0 top-0 flex items-center"
                >
                  {row.kind === 'header' ? (
                    <span className="px-1 pt-1 text-[11px] font-medium text-faint">{row.label}</span>
                  ) : (
                    row.cells.map((cell) => (
                      <button
                        key={cell.key}
                        type="button"
                        title={cell.label}
                        aria-label={cell.label}
                        onClick={() => onPick(cell.icon)}
                        style={{ width: CELL, height: CELL }}
                        className={`flex shrink-0 items-center justify-center rounded-md transition-colors duration-75 hover:bg-hover ${selected === cell.key ? 'bg-accent/15' : ''}`}
                      >
                        {cell.render}
                      </button>
                    ))
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
