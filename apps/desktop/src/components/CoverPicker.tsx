import { MagnifyingGlassIcon } from '@getnothing/icons';
import { openUrl } from '@tauri-apps/plugin-opener';
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from 'react';

import { type Banner, type Cover, api, errorMessage } from '@/lib/api';

import { COLORS, PATTERNS, PatternArt, inkFor } from './ProjectBanner';
import { type TabOption, Tabs } from './Tabs';
import { Button, Input } from './ui';

type Tab = 'patterns' | 'images' | 'link';

const TABS: TabOption<Tab>[] = [
  { id: 'patterns', label: 'Patterns' },
  { id: 'images', label: 'Images' },
  { id: 'link', label: 'Link' },
];

const SUGGESTIONS = ['mountains', 'ocean', 'forest', 'architecture', 'abstract', 'texture', 'space', 'city'];

/** Like Notion's cover menu: a pattern and its colour, an image found on Openverse, or an image's address. */
export function CoverPicker({
  seed,
  current,
  onPick,
  onClose,
  footer,
}: {
  /** What the automatic colour is drawn from: the project id, the GitHub login. */
  seed: string;
  current: Banner;
  onPick: (banner: Banner | null) => void;
  onClose: () => void;
  /** A line under the choices, such as where the cover shows. */
  footer?: ReactNode;
}) {
  const [tab, setTab] = useState<Tab>(current.kind === 'image' ? 'images' : 'patterns');
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const outside = (e: MouseEvent) => {
      // The toggle button lives next to the picker: its own click closes it.
      if (e.target instanceof Node && !ref.current?.parentElement?.contains(e.target)) onClose();
    };
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('mousedown', outside);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('mousedown', outside);
      document.removeEventListener('keydown', key);
    };
  }, [onClose]);

  return (
    <div
      ref={ref}
      role="dialog"
      aria-label="Change cover"
      className="glass absolute top-9 right-0 z-30 flex w-[440px] origin-top-right animate-lift flex-col rounded-plate glass-strong"
    >
      <div className="flex h-10 items-center gap-1 border-b border-border px-2">
        <Tabs label="Cover" value={tab} options={TABS} onChange={setTab} />
        <Button variant="ghost" className="ml-auto" onClick={() => onPick(null)}>
          Reset
        </Button>
      </div>
      {tab === 'patterns' && <Patterns seed={seed} current={current} onPick={onPick} />}
      {tab === 'images' && <Images onPick={onPick} />}
      {tab === 'link' && <Link current={current} onPick={onPick} />}
      {footer && <div className="border-t border-border px-3 py-2.5">{footer}</div>}
    </div>
  );
}

function Patterns({ seed, current, onPick }: { seed: string; current: Banner; onPick: (banner: Banner) => void }) {
  const pattern = current.kind === 'pattern' ? current.pattern : 'rings';
  const color = current.kind === 'pattern' ? current.color : 'auto';
  return (
    <div className="flex flex-col gap-4 p-3">
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 text-xs text-muted">Colour</legend>
        <div className="flex flex-wrap gap-1.5">
          {COLORS.map((c) => (
            <button
              key={c.id}
              type="button"
              title={c.label}
              aria-label={c.label}
              aria-pressed={color === c.id}
              onClick={() => onPick({ kind: 'pattern', pattern, color: c.id })}
              className={`size-7 overflow-hidden rounded-md ring-offset-2 ring-offset-panel transition-shadow duration-100 ${color === c.id ? 'ring-2 ring-accent' : 'ring-1 ring-border hover:ring-border-strong'}`}
            >
              <span
                className="grid size-full place-items-center text-[11px] font-semibold text-white/80"
                style={{ background: inkFor(c.id, seed)(70) }}
              >
                {c.id === 'auto' ? 'A' : ''}
              </span>
            </button>
          ))}
        </div>
      </fieldset>
      <fieldset className="flex flex-col">
        <legend className="mb-2 text-xs text-muted">Pattern</legend>
        <div className="grid grid-cols-3 gap-2">
          {PATTERNS.map((p) => (
            <button
              key={p}
              type="button"
              aria-label={p}
              aria-pressed={pattern === p}
              onClick={() => onPick({ kind: 'pattern', pattern: p, color })}
              className={`flex flex-col gap-1 rounded-md p-1 text-left text-xs capitalize transition-colors duration-100 ${pattern === p ? 'bg-active text-foreground' : 'text-muted hover:bg-hover'}`}
            >
              <PatternArt pattern={p} color={color} seed={seed} className="block h-12 w-full rounded" />
              {p}
            </button>
          ))}
        </div>
      </fieldset>
    </div>
  );
}

function Images({ onPick }: { onPick: (banner: Banner) => void }) {
  const [query, setQuery] = useState('');
  const [covers, setCovers] = useState<Cover[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);

  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setCovers(null);
      return;
    }
    let live = true;
    setSearching(true);
    const timer = setTimeout(() => {
      api
        .searchCovers(q)
        .then((found) => {
          if (!live) return;
          setCovers(found);
          setError(null);
        })
        .catch((e: unknown) => live && setError(errorMessage(e)))
        .finally(() => live && setSearching(false));
    }, 350);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [query]);

  return (
    <div className="flex flex-col gap-3 p-3">
      <div className="relative">
        <MagnifyingGlassIcon className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-faint" />
        <Input
          autoFocus
          aria-label="Search images"
          placeholder="Search openly licensed images"
          className="w-full pl-8"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      {error && <p className="text-danger">{error}</p>}
      {covers === null && (
        <div className="flex flex-wrap gap-1.5">
          {SUGGESTIONS.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => setQuery(s)}
              className="rounded-md border border-border px-2 py-1 text-xs text-muted transition-colors duration-100 hover:border-border-strong hover:text-foreground"
            >
              {s}
            </button>
          ))}
        </div>
      )}
      {covers?.length === 0 && !searching && <p className="text-muted">No image for “{query.trim()}”.</p>}
      {covers && covers.length > 0 && (
        <ul className={`grid max-h-72 grid-cols-2 gap-2 overflow-y-auto ${searching ? 'opacity-60' : ''}`}>
          {covers.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                title={[c.title, c.creator].filter(Boolean).join(' · ')}
                onClick={() =>
                  onPick({
                    kind: 'image',
                    url: c.url,
                    credit: [c.creator, c.license].filter(Boolean).join(' · ') || null,
                    creditUrl: c.landingUrl,
                  })
                }
                className="block h-20 w-full overflow-hidden rounded-md bg-active ring-accent hover:ring-2"
              >
                <img src={c.thumbnail} alt={c.title} loading="lazy" className="size-full object-cover" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="text-xs text-faint">
        Openly licensed images from{' '}
        <button
          type="button"
          className="hover:text-foreground hover:underline"
          onClick={() => void openUrl('https://openverse.org')}
        >
          Openverse
        </button>
        : Wikimedia Commons, Flickr and more. The author shows on the cover.
      </p>
    </div>
  );
}

function Link({ current, onPick }: { current: Banner; onPick: (banner: Banner) => void }) {
  const [url, setUrl] = useState(current.kind === 'image' ? current.url : '');
  function submit(event: FormEvent) {
    event.preventDefault();
    const address = url.trim();
    if (address) onPick({ kind: 'image', url: address, credit: null, creditUrl: null });
  }
  return (
    <form onSubmit={submit} className="flex flex-col gap-2 p-3">
      <Input
        autoFocus
        aria-label="Image address"
        placeholder="https://…"
        className="w-full"
        value={url}
        onChange={(e) => setUrl(e.target.value)}
      />
      <Button type="submit" variant="primary" className="self-start" disabled={!url.trim()}>
        Use this image
      </Button>
    </form>
  );
}
