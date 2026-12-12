import { useVirtualizer } from '@tanstack/react-virtual';
import { openUrl } from '@tauri-apps/plugin-opener';
import { Check, Download, ExternalLink, FolderSearch, PawPrint, Search, Star } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { api, type Bot, errorMessage, type Pet, type Project } from '@/lib/api';
import { setSetting } from '@/lib/appearance';
import { optimistic } from '@/lib/optimistic';
import {
  AVA_COMPANION,
  COMPANION_ENABLED_KEY,
  COMPANION_ROAM_KEY,
  COMPANION_SIZE_KEY,
  COMPANION_SIZES,
  companionName,
  companionSlug,
  installPet,
  petName,
  setCompanionPet,
  setFavourite,
  useCompanion,
  useCompanionSettings,
  useInstalledPets,
  usePetFor,
} from '@/lib/pets';
import { FILE_MANAGER } from '@/lib/platform';
import { botOf, useBots } from '@/lib/workforce';

import { AvaRig } from '../ava/AvaRig';
import { Card, Row, Section, Stepper, Toggle } from '../SettingsParts';
import { Skeleton } from '../Skeleton';
import { Tabs } from '../Tabs';
import { BotAvatar } from '../team/BotAvatar';
import { Button, IconButton, Input } from '../ui';
import { PetSprite } from './PetSprite';

type Shelf = 'installed' | 'favourites' | 'browse';

/**
 * Settings › Companion: the companion in the corner (AVA, or a pet), a gallery of the pets installed for Codex (`~/.codex/pets`) and of
 * petdex.dev's catalogue, and the pets each agent got. Starred pets are the ones agents and sessions draw theirs from.
 */
export function CompanionSettings({ projects }: { projects: Project[] }) {
  const companion = useCompanion();
  const { pets, reload } = useInstalledPets();
  const favourites = companion?.favourites ?? [];
  const [shelf, setShelf] = useState<Shelf>('installed');
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const matches = (pet: Pet) => !q || `${pet.displayName} ${pet.description} ${pet.slug}`.toLowerCase().includes(q);
  let shown = pets ?? [];
  if (shelf === 'favourites') shown = shown.filter((p) => favourites.includes(p.slug));
  shown = shown.filter(matches);

  return (
    <>
      <Hero pets={pets} chosen={companion ? companionSlug(companion) : null} />

      <Section
        title="Pets"
        detail="Pets use Codex's format and live in Codex's pets folder. Star the ones you like: each agent and session picks one of your favourites."
      >
        <div className="flex flex-wrap items-center gap-3">
          <Tabs
            label="Pets to show"
            value={shelf}
            onChange={setShelf}
            options={[
              { id: 'installed', label: pets ? `Installed · ${pets.length}` : 'Installed' },
              { id: 'favourites', label: `Favourites · ${favourites.length}` },
              { id: 'browse', label: 'Browse petdex.dev' },
            ]}
          />
          <div className="relative ml-auto w-72">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-faint" />
            <Input
              aria-label="Search pets"
              placeholder={shelf === 'browse' ? 'Search petdex.dev' : 'Search your pets'}
              className="w-full pl-8"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
        </div>
        {shelf === 'browse' ? (
          <Catalog query={query} installed={pets?.map((p) => p.slug) ?? []} onInstalled={reload} />
        ) : (
          <Gallery
            pets={pets === null ? null : shown}
            empty={emptyLine(shelf, q, pets?.length ?? 0)}
            favourites={favourites}
            chosen={companion?.pet ?? null}
            onBrowse={() => setShelf('browse')}
          />
        )}
      </Section>

      <AgentPets projects={projects} pets={pets} />
    </>
  );
}

function emptyLine(shelf: Shelf, query: string, installed: number): string {
  if (query) return `No pet matches "${query}".`;
  if (installed === 0) return 'No pet in Codex’s pets folder yet. Browse petdex.dev to install one.';
  return shelf === 'favourites' ? 'No favourite yet. Star a pet to add it.' : 'No pet yet.';
}

/** The companion in the corner: big and moving, AVA or the pet, with its switch and its size. */
function Hero({ pets, chosen }: { pets: Pet[] | null; chosen: string | null }) {
  const { enabled, size, roam } = useCompanionSettings();
  const pet = pets?.find((p) => p.slug === chosen);
  const ava = chosen === AVA_COMPANION;
  let detail = pet?.description || 'It sits in the corner and reacts to what your agents do. Pick one below.';
  if (ava) {
    detail =
      'AVA as you dressed it in Appearance. Click it, pet it, pick it up and drop it; it naps when you are away.';
  }
  return (
    <div className="flex flex-wrap items-stretch gap-4">
      <div className="flex min-w-72 flex-1 items-center gap-5 rounded-lg border border-border bg-window/60 px-5 py-4">
        <span className="grid size-32 shrink-0 place-items-center">
          {ava && <AvaRig size={104} label="AVA, your companion" />}
          {!ava && chosen && <PetSprite slug={chosen} name={pet?.displayName} size={120} />}
          {!chosen && <PawPrint className="size-10 text-faint" />}
        </span>
        <div className="flex min-w-0 flex-col items-start gap-1">
          <span className="text-xs text-muted">Your companion</span>
          <span className="truncate text-xl font-semibold tracking-tight">
            {chosen ? companionName(pets, chosen) : 'None yet'}
          </span>
          <span className="line-clamp-2 text-[13px] text-muted">{detail}</span>
          {chosen && !ava && (
            <Button className="mt-1.5 h-7 px-2 text-xs" onClick={() => void setCompanionPet(AVA_COMPANION)}>
              Make AVA your companion
            </Button>
          )}
        </div>
      </div>
      <div className="min-w-72 flex-1">
        <Card>
          <Row label="Show the companion" detail="Bottom right of AVA’s window, above the status bar.">
            <Toggle
              label="Show the companion"
              on={enabled}
              onChange={(on) => void setSetting(COMPANION_ENABLED_KEY, on)}
            />
          </Row>
          <Row
            label="Roam the desktop"
            detail="Out of AVA’s window, above every app, on the Dock’s line. Drop it anywhere."
          >
            <Toggle label="Roam the desktop" on={roam} onChange={(on) => void setSetting(COMPANION_ROAM_KEY, on)} />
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
        </Card>
      </div>
    </div>
  );
}

const GRID = 'grid grid-cols-[repeat(auto-fill,minmax(176px,1fr))] gap-3';

function Gallery({
  pets,
  empty,
  favourites,
  chosen,
  onBrowse,
}: {
  pets: Pet[] | null;
  empty: string;
  favourites: string[];
  chosen: string | null;
  onBrowse: () => void;
}) {
  if (pets === null) {
    return (
      <div aria-busy="true" aria-label="Loading your pets" className={GRID}>
        {Array.from({ length: 4 }, (_, i) => (
          <Skeleton key={i} className="h-56" />
        ))}
      </div>
    );
  }
  if (pets.length === 0) {
    return (
      <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed border-border px-4 py-10 text-center">
        <PawPrint className="size-6 text-faint" />
        <p className="text-muted">{empty}</p>
        <Button onClick={onBrowse}>Browse petdex.dev</Button>
      </div>
    );
  }
  return (
    <ul className={GRID}>
      {pets.map((pet) => (
        <PetCard key={pet.slug} pet={pet} starred={favourites.includes(pet.slug)} chosen={chosen === pet.slug} />
      ))}
    </ul>
  );
}

/** An installed pet: still until the pointer is over it, its star, and the button that makes it the companion. */
function PetCard({ pet, starred, chosen }: { pet: Pet; starred: boolean; chosen: boolean }) {
  const [hover, setHover] = useState(false);
  return (
    <li
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onFocus={() => setHover(true)}
      onBlur={() => setHover(false)}
      className={`relative flex flex-col overflow-hidden rounded-lg border transition-colors duration-100 ${
        chosen ? 'border-accent ring-1 ring-accent' : 'border-border hover:border-border-strong'
      }`}
    >
      <div className="relative grid h-36 place-items-center bg-window/60">
        <PetSprite slug={pet.slug} name={pet.displayName} size={112} paused={!hover && !chosen} />
        {chosen && (
          <span className="absolute top-2 left-2 flex items-center gap-1 rounded bg-accent px-1.5 py-px text-[11px] font-medium text-on-accent">
            <Check className="size-3" strokeWidth={3} /> Companion
          </span>
        )}
        <button
          type="button"
          role="switch"
          aria-checked={starred}
          aria-label={starred ? `Remove ${pet.displayName} from favourites` : `Add ${pet.displayName} to favourites`}
          title={starred ? 'Favourite' : 'Add to favourites'}
          onClick={() => void setFavourite(pet.slug, !starred)}
          className="absolute top-1.5 right-1.5 grid size-7 place-items-center rounded-md text-muted hover:bg-hover hover:text-foreground"
        >
          <Star className={`size-4 ${starred ? 'fill-warning text-warning' : ''}`} />
        </button>
      </div>
      <div className="flex flex-1 flex-col gap-0.5 border-t border-border px-3 pt-2.5 pb-2">
        <span className="truncate font-medium">{pet.displayName}</span>
        <span className="line-clamp-2 min-h-[2lh] text-xs text-muted">{pet.description || 'No description.'}</span>
        <div className="mt-2 flex items-center gap-1">
          <Button className="h-7 flex-1 px-2 text-xs" disabled={chosen} onClick={() => void setCompanionPet(pet.slug)}>
            {chosen ? 'Your companion' : 'Make companion'}
          </Button>
          <IconButton
            label={`Show in ${FILE_MANAGER}`}
            onClick={() =>
              void optimistic({
                call: () => api.petReveal(pet.slug),
                error: `Couldn’t show the pet in ${FILE_MANAGER}`,
              })
            }
          >
            <FolderSearch className="size-3.5" />
          </IconButton>
        </div>
      </div>
    </li>
  );
}

const TILE = 208;
const MIN_TILE_WIDTH = 168;

/** petdex.dev's catalogue: a grid of thumbnails, as many columns as fit, that loads 60 more as you scroll. */
function Catalog({ query, installed, onInstalled }: { query: string; installed: string[]; onInstalled: () => void }) {
  const [pets, setPets] = useState<Pet[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [columns, setColumns] = useState(4);
  const loading = useRef(false);
  const scroller = useRef<HTMLDivElement>(null);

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
        void load(query.trim(), 0);
      },
      query ? 250 : 0,
    );
    return () => window.clearTimeout(timer);
  }, [query]);

  // As many columns as the page is wide.
  useEffect(() => {
    const element = scroller.current;
    if (!element) return undefined;
    const observer = new ResizeObserver(() =>
      setColumns(Math.max(2, Math.floor((element.clientWidth - 16) / MIN_TILE_WIDTH))),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const rows = Math.ceil(pets.length / columns);
  const virtual = useVirtualizer({
    count: rows,
    getScrollElement: () => scroller.current,
    estimateSize: () => TILE,
    overscan: 3,
  });
  const items = virtual.getVirtualItems();
  const last = items.at(-1)?.index ?? 0;
  useEffect(() => {
    if (total !== null && pets.length < total && last >= rows - 3) void load(query.trim(), pets.length);
  }, [last, rows, pets.length, total, query]);

  async function install(pet: Pet) {
    setBusy(pet.slug);
    await optimistic({
      call: () => installPet(pet.slug),
      commit: onInstalled,
      error: `Couldn’t install ${pet.displayName}`,
    });
    setBusy(null);
  }

  return (
    <div className="flex flex-col gap-2.5">
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
      <div ref={scroller} className="h-[560px] overflow-y-auto rounded-lg border border-border">
        {total === 0 && <p className="px-4 py-8 text-center text-muted">No pet matches "{query}".</p>}
        {total === null && !error && (
          <div aria-busy="true" aria-label="Loading petdex.dev" className={`${GRID} p-2`}>
            {Array.from({ length: 8 }, (_, i) => (
              <Skeleton key={i} className="h-48" />
            ))}
          </div>
        )}
        <div style={{ height: virtual.getTotalSize() }} className="relative">
          {items.map((row) => (
            <div
              key={row.key}
              className="absolute inset-x-0 grid gap-2 px-2 py-1"
              style={{ top: row.start, height: row.size, gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
            >
              {pets.slice(row.index * columns, (row.index + 1) * columns).map((pet) => {
                const have = installed.includes(pet.slug);
                return (
                  <div key={pet.slug} className="flex flex-col overflow-hidden rounded-lg border border-border">
                    <div className="grid flex-1 place-items-center bg-window/60">
                      <img src={pet.thumbUrl} alt="" loading="lazy" className="size-24 object-contain" />
                    </div>
                    <div className="flex items-center gap-2 border-t border-border px-2.5 py-2">
                      <span className="min-w-0 flex-1 truncate text-[13px] font-medium" title={pet.displayName}>
                        {pet.displayName}
                      </span>
                      {have ? (
                        <span className="flex h-7 items-center gap-1 text-xs text-muted">
                          <Check className="size-3.5" /> Installed
                        </span>
                      ) : (
                        <Button
                          className="h-7 px-2 text-xs"
                          disabled={busy !== null}
                          title="Installs it in Codex's pets folder and adds it to your favourites"
                          onClick={() => void install(pet)}
                        >
                          <Download className="size-3.5" />
                          {busy === pet.slug ? 'Installing…' : 'Install'}
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      </div>
      <p className="flex items-center gap-2 text-xs text-muted">
        <span>
          {total !== null && total > 0 && `${pets.length} of ${total.toLocaleString('en-US')} pets. `}
          Installing a pet adds it to your favourites, as{' '}
          <code className="font-mono text-[11px]">npx petdex install</code> does.
        </span>
        <button
          type="button"
          onClick={() => void openUrl('https://petdex.dev').catch(() => {})}
          className="ml-auto inline-flex items-center gap-1 text-accent hover:underline"
        >
          petdex.dev <ExternalLink className="size-3" />
        </button>
      </p>
    </div>
  );
}

/** Each project's agents and the pet each one drew from the favourites. */
function AgentPets({ projects, pets }: { projects: Project[]; pets: Pet[] | null }) {
  const { bots } = useBots();
  const teams = projects.filter((p) => (p.team?.members.length ?? 0) > 0);
  if (teams.length === 0) return null;
  return (
    <Section
      title="Agents' pets"
      detail="Each agent on a project's team draws one of your favourites and keeps it. So does each session without an agent."
    >
      <div className="flex flex-col gap-3">
        {teams.map((project) => (
          <Card key={project.id}>
            <div className="flex flex-col gap-3 py-3.5">
              <span className="font-medium">{project.name}</span>
              <ul className="grid grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-2">
                {project.team?.members.map((member) => (
                  <AgentPet
                    key={member.id}
                    projectId={project.id}
                    memberId={member.id}
                    bot={botOf(project, bots ?? [], member)}
                    pets={pets}
                  />
                ))}
              </ul>
            </div>
          </Card>
        ))}
      </div>
    </Section>
  );
}

function AgentPet({
  projectId,
  memberId,
  bot,
  pets,
}: {
  projectId: string;
  memberId: string;
  bot: Bot | null;
  pets: Pet[] | null;
}) {
  const slug = usePetFor(projectId, `member:${memberId}`);
  return (
    <li className="flex items-center gap-3 rounded-md bg-window/60 px-2.5 py-2">
      <span className="grid size-11 shrink-0 place-items-center">
        {slug ? (
          <PetSprite slug={slug} name={petName(pets, slug)} size={44} paused />
        ) : (
          <PawPrint className="size-4 text-faint" />
        )}
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="flex min-w-0 items-center gap-1.5 text-[13px] font-medium">
          {bot && <BotAvatar bot={bot} size={16} />}
          <span className="truncate">{bot?.name ?? 'An agent'}</span>
        </span>
        <span className="truncate text-xs text-muted">{slug ? petName(pets, slug) : 'No favourite to draw from'}</span>
      </span>
    </li>
  );
}
