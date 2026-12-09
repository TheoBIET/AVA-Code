import { useVirtualizer } from '@tanstack/react-virtual';
import { openUrl } from '@tauri-apps/plugin-opener';
import { Check, ExternalLink, FolderSearch, Search, Star } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';

import { api, errorMessage, type Pet } from '@/lib/api';
import { setSetting } from '@/lib/appearance';
import {
  COMPANION_ENABLED_KEY,
  COMPANION_SIZE_KEY,
  COMPANION_SIZES,
  installPet,
  petName,
  setCompanionPet,
  setFavourite,
  useCompanion,
  useCompanionSettings,
  useInstalledPets,
} from '@/lib/pets';

import { Row, Stepper, Toggle } from '../AppearanceSettings';
import { Skeleton } from '../Skeleton';
import { Button, Input } from '../ui';
import { PetSprite } from './PetSprite';

function Section({ title, detail, children }: { title: string; detail?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h3 className="text-[15px] font-semibold">{title}</h3>
        {detail && <p className="max-w-[65ch] text-muted">{detail}</p>}
      </div>
      {children}
    </section>
  );
}

/**
 * Settings › Companion: a pet that sits above the status bar and follows what the agents do. Pets are Codex's own
 * (`~/.codex/pets`) or come from petdex.dev; the starred ones are where agents and sessions get theirs.
 */
export function CompanionSettings() {
  const companion = useCompanion();
  const { enabled, size } = useCompanionSettings();
  const { pets, reload } = useInstalledPets();
  const favourites = companion?.favourites ?? [];

  return (
    <>
      <Section title="Companion">
        <div className="rounded-lg border border-border px-4">
          <Row label="Show the companion" detail="Bottom right, above the status bar. It reacts to your agents.">
            <Toggle
              label="Show the companion"
              on={enabled}
              onChange={(on) => void setSetting(COMPANION_ENABLED_KEY, on)}
            />
          </Row>
          <Row label="Size" detail="Its height on screen.">
            <Stepper
              label="companion"
              value={size}
              min={COMPANION_SIZES.min}
              max={COMPANION_SIZES.max}
              step={8}
              onChange={(value) => void setSetting(COMPANION_SIZE_KEY, value)}
            />
          </Row>
        </div>
      </Section>

      <Section
        title="Your companion"
        detail="The one in the corner, and the one counting the time you spend together on Home."
      >
        {favourites.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border px-4 py-5 text-center text-muted">
            Star a pet below, or install one from petdex.dev.
          </p>
        ) : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(96px,1fr))] gap-2">
            {favourites.map((slug) => (
              <PetTile
                key={slug}
                slug={slug}
                name={petName(pets, slug)}
                chosen={companion?.pet === slug}
                onClick={() => void setCompanionPet(slug)}
              />
            ))}
          </div>
        )}
      </Section>

      <Section
        title="Favourites"
        detail="Pets installed for Codex. Each agent and each session of a project gets a favourite of its own, drawn at random and kept."
      >
        {pets?.length === 0 && (
          <p className="rounded-lg border border-dashed border-border px-4 py-5 text-center text-muted">
            No pet in Codex’s pets folder yet. Install one below.
          </p>
        )}
        {pets !== null && pets.length > 0 && (
          <ul className="rounded-lg border border-border">
            {pets.map((pet) => (
              <FavouriteRow key={pet.slug} pet={pet} starred={favourites.includes(pet.slug)} />
            ))}
          </ul>
        )}
      </Section>

      <Section
        title="Browse petdex.dev"
        detail={
          <>
            Community pets in Codex’s format. Installing writes the pet to Codex’s pets folder, as{' '}
            <code className="font-mono text-[12px]">npx petdex install</code> does, and stars it.{' '}
            <button
              type="button"
              onClick={() => void openUrl('https://petdex.dev').catch(() => {})}
              className="inline-flex items-center gap-1 text-accent hover:underline"
            >
              petdex.dev <ExternalLink className="size-3" />
            </button>
          </>
        }
      >
        <Catalog installed={pets?.map((p) => p.slug) ?? []} onInstalled={reload} />
      </Section>
    </>
  );
}

/** A pet on a tile: still, and idle while the pointer is over it. */
function PetTile({
  slug,
  name,
  chosen,
  onClick,
}: {
  slug: string;
  name: string;
  chosen: boolean;
  onClick: () => void;
}) {
  const [hover, setHover] = useState(false);
  return (
    <button
      type="button"
      aria-pressed={chosen}
      onClick={onClick}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onFocus={() => setHover(true)}
      onBlur={() => setHover(false)}
      className="flex flex-col items-center gap-1 rounded-lg border border-border px-2 pt-2.5 pb-2 transition-colors duration-100 hover:border-border-strong hover:bg-hover/40 aria-pressed:border-accent aria-pressed:ring-1 aria-pressed:ring-accent"
    >
      <PetSprite slug={slug} name={name} size={72} paused={!hover} />
      <span className="flex max-w-full items-center gap-1 text-xs">
        {chosen && <Check className="size-3 shrink-0 text-accent" />}
        <span className="truncate">{name}</span>
      </span>
    </button>
  );
}

function FavouriteRow({ pet, starred }: { pet: Pet; starred: boolean }) {
  return (
    <li className="flex items-center gap-3 border-b border-border px-3 py-2 last:border-b-0">
      <PetSprite slug={pet.slug} name={pet.displayName} size={40} paused />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex items-center gap-2">
          <span className="truncate font-medium">{pet.displayName}</span>
          <span className="rounded bg-hover px-1.5 py-px text-[11px] text-muted">In Codex</span>
        </span>
        {pet.description && <span className="truncate text-xs text-muted">{pet.description}</span>}
      </span>
      <Button variant="ghost" onClick={() => void api.petReveal(pet.slug).catch(() => {})}>
        <FolderSearch /> Reveal
      </Button>
      <button
        type="button"
        role="switch"
        aria-checked={starred}
        aria-label={starred ? `Remove ${pet.displayName} from favourites` : `Add ${pet.displayName} to favourites`}
        title={starred ? 'Favourite' : 'Make a favourite'}
        onClick={() => void setFavourite(pet.slug, !starred)}
        className="grid size-7 place-items-center rounded-md text-muted hover:bg-hover hover:text-foreground"
      >
        <Star className={`size-4 ${starred ? 'fill-warning text-warning' : ''}`} />
      </button>
    </li>
  );
}

const COLUMNS = 4;
const TILE = 132;

/** petdex.dev's catalogue: search, then a grid of thumbnails that loads 60 more as you scroll. */
function Catalog({ installed, onInstalled }: { installed: string[]; onInstalled: () => void }) {
  const [query, setQuery] = useState('');
  const [pets, setPets] = useState<Pet[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const loading = useRef(false);
  const scroller = useRef<HTMLDivElement>(null);
  const done = useRef(new Set<string>());

  async function load(search: string, offset: number) {
    if (loading.current) return;
    loading.current = true;
    try {
      const page = await api.petdexCatalog(search, offset);
      setError(null);
      setTotal(page.total);
      setPets((old) => (offset === 0 ? page.pets : [...old, ...page.pets]));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      loading.current = false;
    }
  }

  useEffect(() => {
    const timer = window.setTimeout(
      () => {
        scroller.current?.scrollTo({ top: 0 });
        void load(query, 0);
      },
      query ? 250 : 0,
    );
    return () => window.clearTimeout(timer);
  }, [query]);

  const rows = Math.ceil(pets.length / COLUMNS);
  const virtual = useVirtualizer({
    count: rows,
    getScrollElement: () => scroller.current,
    estimateSize: () => TILE,
    overscan: 3,
  });
  const items = virtual.getVirtualItems();
  const last = items.at(-1)?.index ?? 0;
  useEffect(() => {
    if (total !== null && pets.length < total && last >= rows - 3) void load(query, pets.length);
  }, [last, rows, pets.length, total, query]);

  async function install(pet: Pet) {
    setBusy(pet.slug);
    try {
      await installPet(pet.slug);
      done.current.add(pet.slug);
      onInstalled();
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="flex flex-col gap-2.5">
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-faint" />
        <Input
          aria-label="Search petdex.dev"
          placeholder="Search pets"
          className="w-full pl-8"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
      <div ref={scroller} className="h-[400px] overflow-y-auto rounded-lg border border-border">
        {total === 0 && <p className="px-4 py-8 text-center text-muted">No pet matches “{query}”.</p>}
        {total === null && !error && (
          <div aria-busy="true" aria-label="Loading petdex.dev" className="flex flex-col gap-3 p-4">
            {Array.from({ length: 5 }, (_, i) => (
              <div key={i} className="flex items-center gap-3">
                <Skeleton className="size-10 shrink-0 rounded-md" />
                <div className="flex flex-1 flex-col gap-2">
                  <Skeleton className="h-3 w-1/3" />
                  <Skeleton className="h-3 w-1/2" />
                </div>
              </div>
            ))}
          </div>
        )}
        <div style={{ height: virtual.getTotalSize() }} className="relative">
          {items.map((row) => (
            <div
              key={row.key}
              className="absolute inset-x-0 grid grid-cols-4 gap-2 px-2 py-1"
              style={{ top: row.start, height: row.size }}
            >
              {pets.slice(row.index * COLUMNS, (row.index + 1) * COLUMNS).map((pet) => {
                const have = installed.includes(pet.slug);
                return (
                  <div
                    key={pet.slug}
                    className="flex flex-col items-center gap-1 rounded-lg border border-border px-1.5 pt-2 pb-1.5"
                  >
                    <img
                      src={pet.thumbUrl}
                      alt=""
                      loading="lazy"
                      className="size-[60px] rounded-md bg-hover object-contain"
                    />
                    <span className="max-w-full truncate text-xs" title={pet.displayName}>
                      {pet.displayName}
                    </span>
                    {have ? (
                      <span className="flex h-6 items-center gap-1 text-[11px] text-muted">
                        <Check className="size-3" /> Installed
                      </span>
                    ) : (
                      <Button
                        className="h-6 px-2 text-[11px]"
                        disabled={busy !== null}
                        onClick={() => void install(pet)}
                      >
                        {busy === pet.slug ? 'Installing…' : 'Install & star'}
                      </Button>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      </div>
      {total !== null && total > 0 && (
        <p className="text-xs text-muted tabular-nums">
          {pets.length} of {total.toLocaleString('en-US')} pets
        </p>
      )}
    </div>
  );
}
