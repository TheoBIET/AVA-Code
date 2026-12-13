import { CalendarCheckIcon, MapPinIcon, MusicNotesIcon, PlayIcon } from '@getnothing/icons';
import { useEffect, useRef, useState } from 'react';
import { siSpotify, siYoutube } from 'simple-icons';

import type { ProfileBlock } from '@/lib/api';
import { shownScheme, useAppearance } from '@/lib/appearance';
import { useInterval } from '@/lib/interval';
import { coordsOf, isBare, shortUrl, spotifyKind, youtubeId } from '@/lib/profile';

import { type BlockProps, BlockBody, BrandMark } from './ProfileBlocks';
import { useOpen } from './ProfileKit';

function reducedMotion() {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Whether the page is drawn in a dark theme: the map picks its tiles from it. */
function useDark() {
  const [appearance] = useAppearance();
  return shownScheme(appearance) === 'dark';
}

/** A brand's mark as a bare glyph in its colour. */
function Glyph({ path, hex, className = '' }: { path: string; hex: string; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className={className} fill={`#${hex}`}>
      <path d={path} />
    </svg>
  );
}

/** A placeholder in the tile's own shape, telling what the panel asks for. */
function Empty({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="flex h-full flex-col items-start justify-between p-4">
      <span className="grid size-10 place-items-center bg-hover squircle text-muted [&>svg]:size-[18px]">{icon}</span>
      <p className="text-xs text-muted">{children}</p>
    </div>
  );
}

// Music: a Spotify link as a player, the cover from Spotify's oEmbed answer.

/** Three bars that dance while the pointer is on the card, as a now-playing mark. */
function Bars() {
  return (
    <span aria-hidden="true" className="flex h-3 items-end gap-[2px]">
      {[0, 180, 90].map((delay) => (
        <span
          key={delay}
          className="profile-eq h-full w-[3px] origin-bottom scale-y-[0.35] rounded-full bg-current"
          style={{ animationDelay: `${delay}ms` }}
        />
      ))}
    </span>
  );
}

function Cover({ src, className = '' }: { src: string | null; className?: string }) {
  const [failed, setFailed] = useState<string | null>(null);
  if (!src || failed === src)
    return (
      <span className={`grid place-items-center bg-hover text-faint ${className}`}>
        <MusicNotesIcon className="size-1/3" />
      </span>
    );
  return (
    <img src={src} alt="" draggable={false} onError={() => setFailed(src)} className={`object-cover ${className}`} />
  );
}

function PlayButton({ size = 'size-9' }: { size?: string }) {
  return (
    <span
      aria-hidden="true"
      className={`grid shrink-0 place-items-center rounded-full text-black transition-transform duration-150 ease-[var(--ease-out-soft)] group-hover/music:scale-105 ${size}`}
      style={{ background: `#${siSpotify.hex}` }}
    >
      <PlayIcon variant="fill" className="size-[42%] translate-x-[6%]" />
    </span>
  );
}

export function MusicTile({ block, editing }: BlockProps) {
  const open = useOpen(editing);
  if (!block.url) return <Empty icon={<MusicNotesIcon />}>Paste a Spotify link in the panel.</Empty>;
  const url = block.url;
  const kind = spotifyKind(url) ?? 'Spotify';
  const title = block.title ?? 'On Spotify';
  const by = block.text;
  const label = (
    <span className="flex items-center gap-1.5 text-[11px] font-medium text-muted">
      <Glyph path={siSpotify.path} hex={siSpotify.hex} className="size-3.5" />
      {kind}
      <span className="ml-auto text-faint opacity-0 transition-opacity duration-100 group-hover/music:opacity-100">
        <Bars />
      </span>
    </span>
  );
  const words = (lines: string) => (
    <span className="flex min-w-0 flex-col gap-0.5">
      <span className={`font-semibold tracking-[-0.01em] ${lines}`}>{title}</span>
      {by && <span className="truncate text-xs text-muted">{by}</span>}
    </span>
  );
  let body;
  if (block.w === 1 && block.h === 1)
    body = (
      <div className="flex h-full flex-col gap-2.5 p-3">
        <div className="flex items-start justify-between">
          <Cover src={block.image} className="size-[68px] rounded-lg" />
          <Glyph path={siSpotify.path} hex={siSpotify.hex} className="size-5" />
        </div>
        <div className="mt-auto">{words('truncate text-[13px]')}</div>
      </div>
    );
  else if (block.h === 1)
    body = (
      <div className="flex h-full gap-4 p-3">
        <Cover src={block.image} className="aspect-square h-full shrink-0 rounded-xl" />
        <div className="flex min-w-0 flex-1 flex-col justify-between py-1 pr-1">
          {label}
          {words('line-clamp-2 text-[15px] leading-snug')}
          <span className="flex items-center gap-2">
            <PlayButton size="size-8" />
            <span className="truncate text-[11px] text-faint">{shortUrl(url).split('/')[0]}</span>
          </span>
        </div>
      </div>
    );
  else
    body = (
      <div className="flex h-full flex-col gap-3 p-3">
        <Cover src={block.image} className="min-h-0 w-full flex-1 rounded-xl" />
        <div className="flex items-center gap-3 px-1 pb-1">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            {label}
            {words('truncate text-[16px]')}
          </div>
          <PlayButton size="size-10" />
        </div>
      </div>
    );
  return (
    <button
      type="button"
      onClick={() => open(url)}
      aria-label={`${title}${by ? `, ${by}` : ''}, on Spotify`}
      className="group/music block size-full text-left"
    >
      {body}
    </button>
  );
}

// Video: a YouTube video's thumbnail with a play mark; it opens on YouTube.

export function VideoTile({ block, editing }: BlockProps) {
  const open = useOpen(editing);
  const id = youtubeId(block.url);
  if (!block.url || !id) return <Empty icon={<PlayIcon />}>Paste a YouTube link in the panel.</Empty>;
  const url = block.url;
  const thumb = block.image ?? `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
  const small = block.w === 1 && block.h === 1;
  return (
    <button
      type="button"
      onClick={() => open(url)}
      aria-label={`${block.title ?? 'Video'}, on YouTube`}
      className="group/video relative block size-full overflow-hidden bg-black text-left"
    >
      <img
        src={thumb}
        alt=""
        draggable={false}
        className="size-full object-cover transition-[scale] duration-500 ease-[var(--ease-out-soft)] group-hover/video:scale-[1.03]"
      />
      <span className="absolute inset-0 grid place-items-center">
        <svg
          viewBox="0 0 68 48"
          aria-hidden="true"
          className={`${small ? 'w-10' : 'w-14'} drop-shadow-[0_2px_8px_rgb(0_0_0/0.35)] transition-transform duration-150 group-hover/video:scale-110`}
        >
          <path
            d="M66.5 7.7a8.5 8.5 0 0 0-6-6C55.2.3 34 .3 34 .3s-21.2 0-26.5 1.4a8.5 8.5 0 0 0-6 6C.1 13 .1 24 .1 24s0 11 1.4 16.3a8.5 8.5 0 0 0 6 6C12.8 47.7 34 47.7 34 47.7s21.2 0 26.5-1.4a8.5 8.5 0 0 0 6-6C67.9 35 67.9 24 67.9 24s0-11-1.4-16.3Z"
            fill={`#${siYoutube.hex}`}
          />
          <path d="M27 34l18-10-18-10z" fill="#fff" />
        </svg>
      </span>
      {block.title && !small && (
        <span className="absolute inset-x-2 bottom-2 flex">
          <span className="truncate rounded-lg bg-black/70 px-2.5 py-1.5 text-xs font-medium text-white">
            {block.title}
          </span>
        </span>
      )}
    </button>
  );
}

// Post: a post on X or Bluesky, its words on the tile.

/** `https://x.com/jules/status/1` gives `@jules`; a Bluesky profile path gives its handle. */
function handleOf(url: string): string | null {
  const match = /(?:x|twitter)\.com\/([^/?#]+)|bsky\.app\/profile\/([^/?#]+)/.exec(url);
  const handle = match?.[1] ?? match?.[2];
  return handle ? `@${handle}` : null;
}

export function PostTile({ block, editing }: BlockProps) {
  const open = useOpen(editing);
  if (!block.url) return <Empty icon={<PlayIcon />}>Paste the address of a post on X or Bluesky in the panel.</Empty>;
  const url = block.url;
  const handle = handleOf(url);
  return (
    <button type="button" onClick={() => open(url)} className="group flex h-full w-full flex-col gap-3 text-left">
      <span className="flex min-w-0 items-center gap-2.5">
        <BrandMark url={url} className="size-9" />
        <span className="flex min-w-0 flex-col leading-tight">
          <span className="truncate font-medium">{block.title ?? handle ?? shortUrl(url)}</span>
          {handle && block.title && <span className="truncate text-xs text-muted">{handle}</span>}
        </span>
      </span>
      {block.text ? (
        <p
          className={`min-h-0 overflow-hidden leading-[1.5] text-pretty whitespace-pre-line ${
            block.h > 1 ? 'line-clamp-[9]' : 'line-clamp-3'
          } ${block.h > 1 && block.w > 1 ? 'text-[18px] leading-snug tracking-[-0.01em]' : 'text-[14px]'}`}
        >
          {block.text}
        </p>
      ) : (
        <p className="text-xs text-muted">The post’s words show once its address is read.</p>
      )}
      <span className="mt-auto text-[11px] text-faint group-hover:text-muted">View the post</span>
    </button>
  );
}

// Booking: a link to book a call, with the days ahead.

function nextDays(count: number): Date[] {
  const days: Date[] = [];
  const day = new Date();
  while (days.length < count) {
    day.setDate(day.getDate() + 1);
    if (day.getDay() !== 0 && day.getDay() !== 6) days.push(new Date(day));
  }
  return days;
}

/** Today as a calendar's icon: the month over the day, as on an iPhone. */
function DateMark() {
  const today = new Date();
  return (
    <span className="flex size-10 shrink-0 flex-col items-center overflow-hidden border border-border bg-panel squircle leading-none">
      <span className="mt-1.5 text-[8px] font-semibold tracking-[0.06em] text-danger uppercase">
        {today.toLocaleDateString(undefined, { month: 'short' })}
      </span>
      <span className="mt-0.5 text-[17px] font-semibold tracking-[-0.02em] tabular-nums">{today.getDate()}</span>
    </span>
  );
}

export function BookingTile({ block, editing }: BlockProps) {
  const open = useOpen(editing);
  if (!block.url) return <Empty icon={<CalendarCheckIcon />}>Paste your Calendly or Cal.com link in the panel.</Empty>;
  const url = block.url;
  const small = block.w === 1;
  const days = nextDays(block.h > 1 ? 15 : 5);
  return (
    <button type="button" onClick={() => open(url)} className="group flex h-full w-full flex-col gap-3 text-left">
      <span className="flex items-start gap-3">
        <DateMark />
        <span className={`flex min-w-0 flex-1 flex-col ${small ? 'hidden' : ''}`}>
          <span className="truncate font-medium">{block.title ?? 'Book a call'}</span>
          <span className="truncate text-xs text-muted">{block.text ?? shortUrl(url)}</span>
        </span>
        <span className="ml-auto shrink-0 rounded-full bg-foreground px-2.5 py-1 text-xs font-medium text-panel transition-opacity duration-100 group-hover:opacity-85">
          Book
        </span>
      </span>
      {small ? (
        <span className="mt-auto flex min-w-0 flex-col">
          <span className="truncate font-medium">{block.title ?? 'Book a call'}</span>
          <span className="truncate text-xs text-muted">{block.text ?? shortUrl(url)}</span>
        </span>
      ) : (
        <span
          className={`mt-auto grid grid-cols-5 gap-1.5 ${block.h > 1 ? 'min-h-0 flex-1 grid-rows-3' : ''}`}
          aria-label="The days ahead"
        >
          {days.map((d) => (
            <span
              key={d.toDateString()}
              className="flex flex-col items-center justify-center rounded-lg border border-border py-1.5 leading-tight transition-colors duration-100 group-hover:border-border-strong"
            >
              <span className="text-[10px] text-muted uppercase">
                {d.toLocaleDateString(undefined, { weekday: 'short' }).slice(0, 3)}
              </span>
              <span className="text-[14px] font-medium tabular-nums">{d.getDate()}</span>
            </span>
          ))}
        </span>
      )}
    </button>
  );
}

// Map: Esri's quiet grey canvas (OpenStreetMap data), which needs no key; the place is kept as an OpenStreetMap link.

/** Tiles are drawn at half their size, a zoom level deeper: sharp on a Retina screen. */
const TILE = 128;

function tileOf(lat: number, lon: number, zoom: number) {
  const n = 2 ** zoom;
  const rad = (lat * Math.PI) / 180;
  const x = ((lon + 180) / 360) * n;
  const y = ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n;
  return { x, y, n };
}

export function MapTile({ block, profile, gh, editing }: BlockProps) {
  const open = useOpen(editing);
  const dark = useDark();
  const [now, setNow] = useState(() => new Date());
  useInterval(() => setNow(new Date()), 30_000);
  const coords = coordsOf(block.url);
  const place = block.text ?? profile.location ?? gh?.location ?? null;
  if (!coords || !block.url)
    return <Empty icon={<MapPinIcon />}>Name a place in the panel and it shows on a map.</Empty>;
  const url = block.url;
  const zoom = (block.w * block.h >= 4 ? 12 : 11) + 1;
  const { x, y, n } = tileOf(coords.lat, coords.lon, zoom);
  const tx = Math.floor(x);
  const ty = Math.floor(y);
  const fx = (x - tx) * TILE;
  const fy = (y - ty) * TILE;
  const style = dark ? 'World_Dark_Gray_Base' : 'World_Light_Gray_Base';
  const tiles: { key: string; src: string; left: number; top: number }[] = [];
  for (let dy = -3; dy <= 3; dy++)
    for (let dx = -4; dx <= 4; dx++) {
      const row = ty + dy;
      if (row < 0 || row >= n) continue;
      const col = (((tx + dx) % n) + n) % n;
      tiles.push({
        key: `${dx}:${dy}`,
        src: `https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/${style}/MapServer/tile/${zoom}/${row}/${col}`,
        left: dx * TILE - fx,
        top: dy * TILE - fy,
      });
    }
  return (
    <button
      type="button"
      onClick={() => open(url)}
      aria-label={`${place ?? 'Location'} on OpenStreetMap`}
      className="group/map relative block size-full overflow-hidden bg-hover text-left"
    >
      <span aria-hidden="true" className="absolute top-1/2 left-1/2">
        {tiles.map((t) => (
          <img
            key={t.key}
            src={t.src}
            alt=""
            draggable={false}
            className="absolute max-w-none select-none"
            style={{ left: t.left, top: t.top, width: TILE, height: TILE }}
          />
        ))}
      </span>
      <span aria-hidden="true" className="absolute top-1/2 left-1/2 grid -translate-1/2 place-items-center">
        <span className="absolute size-10 rounded-full bg-accent/20 motion-safe:animate-ping" />
        <span className="relative size-4 rounded-full border-[3px] border-white bg-accent shadow-[0_2px_6px_rgb(0_0_0/0.35)]" />
      </span>
      <span className="absolute bottom-2.5 left-2.5 flex max-w-[calc(100%-1.25rem)] items-center gap-2 rounded-lg border border-border bg-panel px-2.5 py-1.5 shadow-[0_2px_8px_rgb(0_0_0/0.12)]">
        <span className="truncate text-xs font-medium">{place ?? 'Here'}</span>
        <span className="shrink-0 text-xs text-muted tabular-nums">
          {now.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}
        </span>
      </span>
      <span
        className={`absolute top-1.5 right-2 text-[9px] opacity-0 transition-opacity duration-100 group-hover/map:opacity-100 ${
          dark ? 'text-white/60' : 'text-black/55'
        }`}
      >
        © Esri · OpenStreetMap
      </span>
    </button>
  );
}

// Stack: widgets on one tile, as iOS's Smart Stacks. A swipe (or the dots) turns them; they turn on their own too.

const TURN_MS = 7000;

export function StackTile(props: BlockProps) {
  const { block, editing } = props;
  const items = block.items;
  const scroller = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState(0);
  const [paused, setPaused] = useState(false);
  const count = items.length;

  const go = (to: number) => {
    const el = scroller.current;
    if (!el || count === 0) return;
    const index = (to + count) % count;
    el.scrollTo({ left: index * el.clientWidth, behavior: reducedMotion() ? 'auto' : 'smooth' });
  };

  useEffect(() => {
    if (editing || paused || count < 2 || reducedMotion()) return;
    const timer = setTimeout(() => {
      const el = scroller.current;
      if (!el) return;
      const index = (at + 1) % count;
      el.scrollTo({ left: index * el.clientWidth, behavior: 'smooth' });
    }, TURN_MS);
    return () => clearTimeout(timer);
  }, [at, count, editing, paused]);

  // A widget taken out of the stack can leave the shown index past the end.
  useEffect(() => {
    if (at >= count && count > 0) setAt(count - 1);
  }, [at, count]);

  const patchItem = (item: ProfileBlock, patch: Partial<ProfileBlock>) =>
    props.onUpdate({ items: items.map((i) => (i.id === item.id ? { ...i, ...patch } : i)) });

  return (
    <div className="relative size-full" onPointerEnter={() => setPaused(true)} onPointerLeave={() => setPaused(false)}>
      <div
        ref={scroller}
        className="flex size-full snap-x snap-mandatory [scrollbar-width:none] overflow-x-auto overflow-y-hidden overscroll-x-contain"
        onScroll={(e) => {
          const el = e.currentTarget;
          setAt(Math.round(el.scrollLeft / Math.max(1, el.clientWidth)));
        }}
      >
        {items.map((item, i) => (
          <div
            key={item.id}
            aria-hidden={i !== at}
            className={`relative size-full shrink-0 snap-start snap-always overflow-hidden ${isBare(item.kind) ? '' : 'p-4'}`}
          >
            <BlockBody
              {...props}
              block={{ ...item, w: block.w, h: block.h }}
              selected={false}
              onUpdate={(patch) => patchItem(item, patch)}
            />
          </div>
        ))}
      </div>
      {count > 1 && (
        <div
          role="tablist"
          aria-label="Widgets in the stack"
          className="absolute top-1/2 right-1.5 flex -translate-y-1/2 flex-col gap-1 rounded-full bg-panel/85 p-[3px]"
        >
          {items.map((item, i) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={i === at}
              aria-label={`Widget ${i + 1} of ${count}`}
              onClick={(e) => {
                e.stopPropagation();
                go(i);
              }}
              className={`w-1.5 rounded-full transition-[height,background-color] duration-200 ease-[var(--ease-out-soft)] ${
                i === at ? 'h-3 bg-foreground/75' : 'h-1.5 bg-foreground/25 hover:bg-foreground/45'
              }`}
            />
          ))}
        </div>
      )}
    </div>
  );
}
