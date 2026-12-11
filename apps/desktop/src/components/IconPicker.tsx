import { useVirtualizer } from '@tanstack/react-virtual';
import {
  Briefcase,
  Cpu,
  Ellipsis,
  Flag,
  Hand,
  Heart,
  ImageUp,
  Leaf,
  Lightbulb,
  type LucideIcon,
  Pizza,
  Plane,
  Search,
  Shapes,
  Shuffle,
  Smile,
  Trophy,
  User,
  Volleyball,
} from 'lucide-react';
import {
  type ChangeEvent,
  type CSSProperties,
  type DragEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import type { SimpleIcon } from 'simple-icons';

import type { PickedIcon } from '@/lib/api';
import { keyLabel } from '@/lib/platform';
import { logoColor } from '@/lib/techIcons';

import { Skeleton } from './Skeleton';
import { type TabOption, Tabs } from './Tabs';
import { Button, IconButton } from './ui';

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

export function LogoSvg({ icon, color, className }: { icon: SimpleIcon; color: string | null; className: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill={color ?? logoColor(icon.hex)} aria-hidden>
      <path d={icon.path} />
    </svg>
  );
}

/** An emoji drawn in SVG, so it fills whatever box it is given, from a 12 px chip to a 64 px logo. */
function EmojiSvg({ emoji, className }: { emoji: string; className: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden>
      <text x="12" y="12.5" fontSize="19" textAnchor="middle" dominantBaseline="central">
        {emoji}
      </text>
    </svg>
  );
}

/** A picked icon, whatever its kind, once its set is loaded. */
export function IconView({ icon, className }: { icon: PickedIcon; className: string }) {
  const logo = useLoaded(icon.kind === 'tech' ? loadLogos : null)?.get(icon.value);
  const Symbol = useLoaded(icon.kind === 'symbol' ? loadSymbols : null)?.[icon.value];
  if (icon.kind === 'emoji') return <EmojiSvg emoji={icon.value} className={className} />;
  if (icon.kind === 'image')
    return <img src={icon.value} alt="" draggable={false} className={`${className} squircle object-cover`} />;
  if (logo) return <LogoSvg icon={logo} color={icon.color} className={className} />;
  if (Symbol) return <Symbol className={className} style={{ color: icon.color ?? undefined }} />;
  return <span className={className} />;
}

export type PickerTab = 'tech' | 'emoji' | 'symbol' | 'upload';
const TAB_LABELS: Record<PickerTab, string> = { tech: 'Logos', emoji: 'Emoji', symbol: 'Icons', upload: 'Upload' };

/** The colours an icon can take, stored as `#rrggbb` with it (data, not theme: they travel with the icon). */
export const ICON_COLORS = [
  { hex: '#8a8f98', label: 'Gray' },
  { hex: '#a27b5c', label: 'Brown' },
  { hex: '#e2834b', label: 'Orange' },
  { hex: '#d9a62e', label: 'Yellow' },
  { hex: '#4cb782', label: 'Green' },
  { hex: '#3fb6c6', label: 'Teal' },
  { hex: '#4ea7fc', label: 'Blue' },
  { hex: '#5e6ad2', label: 'Iris' },
  { hex: '#a26be0', label: 'Purple' },
  { hex: '#e25c9d', label: 'Pink' },
  { hex: '#eb5757', label: 'Red' },
];

const PLACEHOLDERS: Record<PickerTab, string> = {
  tech: 'Search 3,000+ logos',
  emoji: 'Search emoji',
  symbol: 'Search icons',
  upload: '',
};

/** Logos shown first, before the alphabet: what services are made of. */
const FIRST = new Set(
  'react nextdotjs nestjs typescript javascript nodedotjs npm pnpm bun deno vite vitest jest storybook tauri rust go python django fastapi docker kubernetes postgresql mysql sqlite redis mongodb prisma drizzle graphql trpc tailwindcss svelte vuedotjs nuxt angular astro remix electron expo supabase firebase stripe vercel cloudflare github gitlab turborepo'.split(
    ' ',
  ),
);

/** The emoji groups of Unicode, each with the icon of its button at the bottom. */
const EMOJI_GROUPS: Record<string, { label: string; icon: LucideIcon }> = {
  'Smileys & Emotion': { label: 'Smileys', icon: Smile },
  'People & Body': { label: 'People', icon: Hand },
  'Animals & Nature': { label: 'Nature', icon: Leaf },
  'Food & Drink': { label: 'Food', icon: Pizza },
  'Travel & Places': { label: 'Travel', icon: Plane },
  Activities: { label: 'Activities', icon: Volleyball },
  Objects: { label: 'Objects', icon: Lightbulb },
  Symbols: { label: 'Symbols', icon: Heart },
  Flags: { label: 'Flags', icon: Flag },
};

/**
 * Lucide ships no categories: these sort its icons by the start of their names, the first match winning, the rest
 * under More. Good enough to jump near what you look for; search finds the rest.
 */
const SYMBOL_GROUPS: { label: string; icon: LucideIcon; match: RegExp }[] = [
  {
    label: 'People',
    icon: User,
    match:
      /^(User|Users|Person|Baby|Smile|Frown|Meh|Laugh|Angry|Annoyed|Hand|Accessibility|Contact|Ghost|Skull|Ear|Eye|Brain|Heart|Footprints|Shirt|Glasses|Speech|Venus|Mars|Bot)/,
  },
  {
    label: 'Nature',
    icon: Leaf,
    match:
      /^(Sun|Moon|Cloud|Leaf|Tree|Flower|Sprout|Mountain|Waves|Snow|Wind|Droplet|Flame|Bird|Cat|Dog|Fish|Bug|Rabbit|Squirrel|Turtle|Shell|Feather|PawPrint|Rainbow|Tornado|Thermometer|Umbrella|Shrub|Clover|Earth|Globe|Rat|Snail|Worm|Panda|Bone|Haze|Sunrise|Sunset|Zap)/,
  },
  {
    label: 'Food',
    icon: Pizza,
    match:
      /^(Pizza|Coffee|Cup|Beer|Wine|Martini|Milk|Cake|Cookie|Croissant|Sandwich|Salad|Soup|Egg|Beef|Drumstick|Ham|Carrot|Citrus|Banana|Grape|Apple|Cherry|Popcorn|Candy|Lollipop|IceCream|Utensils|ChefHat|CookingPot|Wheat|Vegan|Dessert|Donut|Hamburger|GlassWater|Bottle|Bean|Nut)/,
  },
  {
    label: 'Activity',
    icon: Trophy,
    match:
      /^(Trophy|Medal|Award|Dumbbell|Bike|Volleyball|Gamepad|Dice|Puzzle|Music|Guitar|Drum|Piano|Mic|Headphones|Film|Clapperboard|Camera|Palette|Brush|Paintbrush|Tent|Goal|Swords|Target|Ticket|PartyPopper|Gift|Club|Spade|Joystick|Drama|Crown|Gem)/,
  },
  {
    label: 'Travel',
    icon: Plane,
    match:
      /^(Plane|Car|Bus|Train|Tram|Ship|Sailboat|Rocket|Truck|Fuel|Map|Navigation|Compass|Building|House|Home|Hotel|Hospital|School|Store|Castle|Church|Landmark|Factory|Warehouse|Anchor|TrafficCone|Signpost|Route|Milestone|Luggage|Ambulance|Caravan|Tractor|Forklift|Bed|Armchair|Sofa|Lamp)/,
  },
  {
    label: 'Work',
    icon: Briefcase,
    match:
      /^(Briefcase|Calendar|Clock|Timer|Alarm|Hourglass|Clipboard|File|Folder|Book|Notebook|Newspaper|Pen|Pencil|Highlighter|Eraser|Paperclip|Pin|Archive|Inbox|Mail|Send|Phone|Message|Presentation|Chart|Kanban|Table|Calculator|Banknote|Wallet|CreditCard|Receipt|Coins|DollarSign|Euro|Scale|Stamp|Signature|Printer|Library|GraduationCap|Flag|Bookmark|Tag)/,
  },
  {
    label: 'Tech',
    icon: Cpu,
    match:
      /^(Monitor|Laptop|Smartphone|Tablet|Server|Database|Cpu|HardDrive|Keyboard|Mouse|Wifi|Bluetooth|Battery|Plug|Cable|Terminal|Code|Git|Binary|Braces|Brackets|Webhook|Network|Router|Satellite|Radio|Tv|Watch|Usb|Gpu|MemoryStick|Container|Blocks|Box|Package|Shield|Lock|Key|Fingerprint|Scan|QrCode|Sparkles|Bolt|Cog|Settings|Wrench|Hammer|Drill)/,
  },
  {
    label: 'Shapes',
    icon: Shapes,
    match:
      /^(Circle|Square|Triangle|Hexagon|Octagon|Pentagon|Diamond|Star|Shapes|Cone|Cylinder|Torus|Pyramid|Spline|Asterisk|Hash|Infinity|Plus|Minus|Check|Arrow|Chevron|Move|Corner)/,
  },
];

const WIDTH = 392;
const HEIGHT = 432;
const CELL = 34;
const HEADER = 30;
const COLUMNS = Math.floor((WIDTH - 16) / CELL);

type Cell = { key: string; label: string; icon: PickedIcon; render: ReactNode };
type Group = { label: string | null; icon?: LucideIcon; cells: Cell[] };
type Row = { kind: 'header'; label: string } | { kind: 'cells'; cells: Cell[] };

function rows(groups: Group[]): Row[] {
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

/** A picture cropped to its middle square and made 128 px, as a PNG data URL: small enough to keep in `ava.json`. */
async function squarePicture(file: Blob): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const side = Math.min(bitmap.width, bitmap.height);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('No canvas');
  context.imageSmoothingQuality = 'high';
  context.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, 128, 128);
  bitmap.close();
  return canvas.toDataURL('image/png');
}

/**
 * The one icon picker, as Notion's: tabs (logos, emoji, icons, upload, as the caller allows), a search, a shuffle, a
 * colour for icons, the categories at the bottom, and Remove. The grid is virtual: thousands of cells stay fast.
 * Picking an emoji or a picture closes it; an icon or a logo leaves it open, to try its colours.
 */
export function IconPicker({
  anchor,
  current,
  tabs,
  label = 'Choose an icon',
  removeLabel = 'Remove',
  onPick,
  onClose,
}: {
  anchor: HTMLElement;
  current: PickedIcon | null;
  tabs: PickerTab[];
  label?: string;
  /** What Remove brings back, said in its tooltip: the favicon, the stack's logo. */
  removeLabel?: string;
  onPick: (icon: PickedIcon | null) => void;
  onClose: () => void;
}) {
  const initial: PickerTab = current?.kind === 'image' ? 'upload' : (current?.kind ?? tabs[0] ?? 'emoji');
  const [tab, setTab] = useState<PickerTab>(tabs.includes(initial) ? initial : (tabs[0] ?? 'emoji'));
  const [query, setQuery] = useState('');
  const [color, setColor] = useState<string | null>(
    current?.kind === 'symbol' || current?.kind === 'tech' ? current.color : null,
  );
  const [colors, setColors] = useState(false);
  const [scrollTop, setScrollTop] = useState(0);
  const [dropping, setDropping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const upload = useRef<HTMLInputElement>(null);
  const [position, setPosition] = useState({ top: 0, left: 0 });

  const logoSet = useLoaded(tab === 'tech' ? loadLogos : null);
  const emojiSet = useLoaded(tab === 'emoji' ? loadEmojis : null);
  const symbolSet = useLoaded(tab === 'symbol' ? loadSymbols : null);

  useLayoutEffect(() => {
    const r = anchor.getBoundingClientRect();
    const below = r.bottom + 6 + HEIGHT <= window.innerHeight;
    const top = below ? r.bottom + 6 : Math.max(8, Math.min(r.top - HEIGHT - 6, window.innerHeight - HEIGHT - 8));
    setPosition({ top, left: Math.max(8, Math.min(r.left, window.innerWidth - WIDTH - 8)) });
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

  const pick = (icon: PickedIcon | null, keepOpen = false) => {
    onPick(icon);
    if (!keepOpen && icon?.kind !== 'tech' && icon?.kind !== 'symbol') onClose();
  };

  const groups = useMemo<Group[]>(() => {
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
      return [{ label: null, cells }];
    }
    if (tab === 'emoji' && emojiSet) {
      return emojiSet.map((g) => ({
        label: q ? null : (EMOJI_GROUPS[g.name]?.label ?? g.name),
        icon: EMOJI_GROUPS[g.name]?.icon,
        cells: g.emojis
          .filter((e) => !q || e.name.includes(q))
          .map((e) => ({
            key: e.emoji,
            label: e.name,
            icon: { kind: 'emoji' as const, value: e.emoji, color: null },
            render: <span className="text-[21px] leading-none">{e.emoji}</span>,
          })),
      }));
    }
    if (tab === 'symbol' && symbolSet) {
      const flat = q.replaceAll(' ', '');
      const sorted: Group[] = [
        ...SYMBOL_GROUPS.map((g) => ({ label: g.label, icon: g.icon, cells: [] as Cell[] })),
        { label: 'More', icon: Ellipsis, cells: [] },
      ];
      for (const [name, Symbol] of Object.entries(symbolSet)) {
        if (flat && !name.toLowerCase().includes(flat)) continue;
        const at = SYMBOL_GROUPS.findIndex((g) => g.match.test(name));
        sorted[at === -1 ? SYMBOL_GROUPS.length : at]?.cells.push({
          key: name,
          label: name.replace(/([a-z])([A-Z0-9])/g, '$1 $2'),
          icon: { kind: 'symbol', value: name, color },
          render: <Symbol className="size-[18px]" style={{ color: color ?? undefined }} />,
        });
      }
      // A search shows one list: the categories would only split the few results.
      return q ? [{ label: null, cells: sorted.flatMap((g) => g.cells) }] : sorted;
    }
    return [];
  }, [tab, query, color, logoSet, emojiSet, symbolSet]);
  const list = useMemo(() => rows(groups), [groups]);

  const virtual = useVirtualizer({
    count: list.length,
    getScrollElement: () => scroller.current,
    estimateSize: (i) => (list[i]?.kind === 'header' ? HEADER : CELL),
    overscan: 6,
  });

  useEffect(() => {
    scroller.current?.scrollTo({ top: 0 });
    setScrollTop(0);
  }, [tab, query]);

  // Where each category starts, and the one the scroll is in: its button at the bottom is lit.
  const starts = useMemo(() => {
    const out: { label: string; index: number; top: number }[] = [];
    let top = 0;
    list.forEach((row, index) => {
      if (row.kind === 'header') out.push({ label: row.label, index, top });
      top += row.kind === 'header' ? HEADER : CELL;
    });
    return out;
  }, [list]);
  const here = [...starts].reverse().find((s) => s.top <= scrollTop + 8)?.label ?? starts[0]?.label;
  const categories = groups.filter((g) => g.label && g.icon && g.cells.length > 0);

  const loading = (tab === 'tech' && !logoSet) || (tab === 'emoji' && !emojiSet) || (tab === 'symbol' && !symbolSet);
  const selected = current?.value;
  const tinted = tab === 'symbol' || tab === 'tech';
  const tabOptions: TabOption<PickerTab>[] = tabs.map((id) => ({ id, label: TAB_LABELS[id] }));

  function shuffle() {
    const cells = groups.flatMap((g) => g.cells);
    const cell = cells[Math.floor(Math.random() * cells.length)];
    if (cell) pick(cell.icon, true);
  }

  function chooseColor(next: string | null) {
    setColor(next);
    search.current?.focus();
    // The icon already chosen takes the new colour at once.
    if (current && (current.kind === 'symbol' || current.kind === 'tech') && current.kind === tab) {
      onPick({ ...current, color: next });
    }
  }

  async function takePicture(file: Blob | null | undefined) {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setError('This file is not an image.');
      return;
    }
    try {
      setError(null);
      pick({ kind: 'image', value: await squarePicture(file), color: null });
    } catch {
      setError('AVA can’t read this image. Try a PNG, a JPEG or an SVG.');
    }
  }

  const dropProps = {
    onDragOver: (e: DragEvent) => {
      if (![...e.dataTransfer.types].includes('Files')) return;
      e.preventDefault();
      setDropping(true);
    },
    onDragLeave: (e: DragEvent) => {
      if (e.currentTarget === e.target) setDropping(false);
    },
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      setDropping(false);
      setTab('upload');
      void takePicture(e.dataTransfer.files[0]);
    },
  };

  useEffect(() => {
    if (tab !== 'upload') return undefined;
    const paste = (e: ClipboardEvent) => {
      const file = [...(e.clipboardData?.files ?? [])].find((f) => f.type.startsWith('image/'));
      if (!file) return;
      e.preventDefault();
      void takePicture(file);
    };
    window.addEventListener('paste', paste);
    return () => window.removeEventListener('paste', paste);
  });

  return createPortal(
    <div
      ref={panel}
      role="dialog"
      aria-label={label}
      style={{ top: position.top, left: position.left, width: WIDTH, height: HEIGHT }}
      className="glass fixed z-50 flex origin-top-left animate-lift flex-col overflow-hidden rounded-glass glass-strong"
      {...dropProps}
    >
      <div className="flex h-11 shrink-0 items-center gap-1 px-2.5">
        <Tabs
          label="Kind of icon"
          value={tab}
          options={tabOptions}
          onChange={(next) => {
            setTab(next);
            setQuery('');
            setColors(false);
            setError(null);
            // Typing goes on searching in the new tab.
            requestAnimationFrame(() => search.current?.focus());
          }}
        />
        {current && (
          <button
            type="button"
            title={removeLabel}
            onClick={() => pick(null)}
            className="ml-auto rounded-control px-2 py-1 text-[13px] text-muted transition-colors duration-[120ms] hover:bg-hover hover:text-foreground"
          >
            Remove
          </button>
        )}
      </div>

      {tab !== 'upload' && (
        <div className="flex shrink-0 flex-col gap-2 px-2.5 pb-2">
          <div className="flex items-center gap-1.5">
            <label className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-control bg-panel px-2.5 shadow-[inset_0_0_0_1px_var(--color-border-strong)] transition-shadow duration-[120ms] focus-within:shadow-[inset_0_0_0_1px_var(--color-accent),0_0_0_3px_color-mix(in_oklab,var(--color-accent)_20%,transparent)]">
              <Search className="size-3.5 shrink-0 text-faint" />
              <input
                ref={search}
                // oxlint-disable-next-line jsx-a11y/no-autofocus -- the picker opens to search
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  const first = groups.flatMap((g) => g.cells)[0];
                  if (e.key === 'Enter' && first) pick(first.icon);
                }}
                placeholder={PLACEHOLDERS[tab]}
                aria-label={PLACEHOLDERS[tab]}
                spellCheck={false}
                className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-faint"
              />
            </label>
            <IconButton label="Shuffle" className="size-8!" disabled={loading} onClick={shuffle}>
              <Shuffle className="size-4" />
            </IconButton>
            {tinted && (
              <IconButton
                label="Colour"
                aria-expanded={colors}
                className={`size-8! ${colors ? 'bg-hover' : ''}`}
                onClick={() => setColors((c) => !c)}
              >
                <span
                  className="size-4 rounded-full shadow-[inset_0_0_0_1px_var(--color-border-strong)]"
                  style={{
                    // A logo's own colours, or the text colour.
                    background:
                      color ??
                      (tab === 'tech'
                        ? 'conic-gradient(var(--color-danger), var(--color-warning), var(--color-success), var(--color-accent), var(--color-danger))'
                        : 'var(--color-foreground)'),
                  }}
                />
              </IconButton>
            )}
          </div>
          {tinted && colors && (
            <div role="radiogroup" aria-label="Colour" className="flex animate-fade items-center gap-1.5 px-0.5">
              <button
                type="button"
                role="radio"
                aria-checked={color === null}
                onClick={() => chooseColor(null)}
                className={`flex h-6 items-center rounded-chip px-1.5 text-[11px] text-muted transition-colors duration-[120ms] hover:text-foreground ${color === null ? 'bg-active text-foreground' : ''}`}
              >
                {tab === 'tech' ? 'Brand' : 'Default'}
              </button>
              {ICON_COLORS.map((c) => (
                <button
                  key={c.hex}
                  type="button"
                  role="radio"
                  aria-checked={color === c.hex}
                  aria-label={c.label}
                  title={c.label}
                  onClick={() => chooseColor(c.hex)}
                  style={{ background: c.hex }}
                  className={`size-[18px] press rounded-full ring-offset-2 ring-offset-panel ${color === c.hex ? 'ring-2 ring-foreground/70' : 'hover:scale-110'}`}
                />
              ))}
            </div>
          )}
        </div>
      )}

      {tab === 'upload' ? (
        <UploadPane
          current={current?.kind === 'image' ? current.value : null}
          dropping={dropping}
          error={error}
          onChoose={() => upload.current?.click()}
        />
      ) : (
        <div
          ref={scroller}
          onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
          className="min-h-0 flex-1 overflow-y-auto px-2 pb-2"
        >
          {loading && (
            <div aria-busy="true" aria-label="Loading icons" className="grid grid-cols-10 gap-1 p-1.5">
              {Array.from({ length: 40 }, (_, i) => (
                <Skeleton key={i} className="size-[30px] rounded-control" />
              ))}
            </div>
          )}
          {!loading && list.length === 0 && (
            <p className="p-6 text-center text-[13px] text-muted">Nothing matches “{query}”.</p>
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
                      <span className="px-1.5 pt-1.5 text-xs font-medium text-faint">{row.label}</span>
                    ) : (
                      row.cells.map((cell) => (
                        <button
                          key={cell.key}
                          type="button"
                          title={cell.label}
                          aria-label={cell.label}
                          onClick={() => pick(cell.icon)}
                          style={{ width: CELL, height: CELL } satisfies CSSProperties}
                          className={`flex shrink-0 press items-center justify-center rounded-control hover:bg-hover ${
                            selected === cell.key
                              ? 'bg-accent/15 shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--color-accent)_55%,transparent)]'
                              : ''
                          }`}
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
      )}

      {tab !== 'upload' && !query && categories.length > 1 && (
        <nav
          aria-label="Categories"
          className="flex h-11 shrink-0 items-center justify-between px-2 shadow-[0_-1px_0_var(--color-border)]"
        >
          {categories.map((g) => {
            const Icon = g.icon ?? Ellipsis;
            const on = g.label === here;
            return (
              <button
                key={g.label}
                type="button"
                title={g.label ?? ''}
                aria-label={g.label ?? ''}
                aria-current={on ? 'true' : undefined}
                onClick={() => {
                  const start = starts.find((s) => s.label === g.label);
                  if (start) virtual.scrollToIndex(start.index, { align: 'start' });
                }}
                className={`grid size-8 press place-items-center rounded-control transition-colors duration-[120ms] ${
                  on ? 'bg-hover text-foreground' : 'text-faint hover:bg-hover hover:text-muted'
                }`}
              >
                <Icon className="size-4" />
              </button>
            );
          })}
        </nav>
      )}

      <input
        ref={upload}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e: ChangeEvent<HTMLInputElement>) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          void takePicture(file);
        }}
      />
    </div>,
    document.body,
  );
}

/** Upload: the current picture if there is one, then where a new one comes from (a file, a drop, a paste). */
function UploadPane({
  current,
  dropping,
  error,
  onChoose,
}: {
  current: string | null;
  dropping: boolean;
  error: string | null;
  onChoose: () => void;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col p-2.5 pt-0.5">
      <div
        className={`flex flex-1 flex-col items-center justify-center gap-3 rounded-plate border border-dashed px-6 text-center transition-colors duration-[120ms] ${
          dropping ? 'border-accent bg-accent/8' : 'border-border-strong bg-panel/60'
        }`}
      >
        {current ? (
          <img src={current} alt="The current picture" className="size-16 squircle object-cover shadow-sm" />
        ) : (
          <span className="grid size-12 place-items-center rounded-full bg-hover text-muted">
            <ImageUp className="size-5" />
          </span>
        )}
        <div className="flex flex-col gap-1">
          <p className="font-medium">{dropping ? 'Drop it to use it' : 'Use your own picture'}</p>
          <p className="max-w-[30ch] text-xs text-pretty text-muted">
            Drop an image here or paste one with {keyLabel('⌘V')}. It is cropped to a square and kept small.
          </p>
        </div>
        <Button onClick={onChoose}>{current ? 'Choose another image…' : 'Choose an image…'}</Button>
        {error && (
          <p role="alert" className="text-xs text-danger">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
