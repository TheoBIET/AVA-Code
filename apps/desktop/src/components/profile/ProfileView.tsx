import { openUrl } from '@tauri-apps/plugin-opener';
import {
  Building2,
  CalendarDays,
  Check,
  Copy,
  Globe,
  ImageIcon,
  MapPin,
  Palette,
  Pencil,
  Plus,
  RefreshCw,
  Settings,
  Users,
} from 'lucide-react';
import { type CSSProperties, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';

import {
  type GitHubProfile,
  type Profile,
  type ProfileBlock,
  type ProfileBlockKind,
  type Project,
  api,
  errorMessage,
} from '@/lib/api';
import { keep, peek } from '@/lib/cache';
import { formatCount } from '@/lib/format';
import { blocksOf, newBlock, shortUrl, toUrl } from '@/lib/profile';
import type { GitHub } from '@/lib/useGitHub';

import { CoverPicker } from '../CoverPicker';
import { GitHubMark } from '../GitHubMark';
import { useOverlay } from '../Overlay';
import { COLORS, PatternArt } from '../ProjectBanner';
import { Skeleton } from '../Skeleton';
import { TitleBarSlot } from '../TitleBar';
import { Button, IconButton } from '../ui';
import { BlockBody, Markdown } from './ProfileBlocks';
import { ProfileGrid } from './ProfileGrid';
import { ProfileInspector } from './ProfileInspector';
import { WidgetGallery } from './WidgetGallery';

type Props = {
  github: GitHub;
  projects: Project[];
  onOpenProject: (id: string) => void;
  onOpenSettings: () => void;
};

/** GitHub's answer is read again after this long, or with the refresh button. */
const STALE_MS = 10 * 60_000;
let fetchedAt = 0;

const EMPTY: Profile = {
  name: null,
  headline: null,
  bio: null,
  location: null,
  cover: null,
  accent: null,
  layout: 'split',
  columns: 4,
  cards: 'outline',
  blocks: null,
};

declare module 'react' {
  interface CSSProperties {
    '--ava-accent'?: string;
    '--ava-accent-hover'?: string;
    '--color-accent'?: string;
    '--color-accent-hover'?: string;
  }
}

/** The accent of the page, from one of the cover colours; `auto` draws it from the login, as covers do. */
function accentStyle(accent: string | null, seed: string): CSSProperties | undefined {
  if (!accent) return undefined;
  const choice = COLORS.find((c) => c.id === accent)?.hue ?? null;
  let hue = choice;
  if (hue === null) {
    let hash = 0x811c9dc5;
    for (let i = 0; i < seed.length; i++) hash = Math.imul(hash ^ seed.charCodeAt(i), 0x01000193);
    hue = (hash >>> 0) % 360;
  }
  const chroma = hue === -1 ? 0 : 0.15;
  const h = Math.max(hue, 0);
  const color = `oklch(0.58 ${chroma} ${h})`;
  const hover = `oklch(0.64 ${chroma} ${h})`;
  // Tailwind's utilities read the theme's variable, inline styles the colour token: both are set.
  return {
    '--ava-accent': color,
    '--ava-accent-hover': hover,
    '--color-accent': color,
    '--color-accent-hover': hover,
  };
}

/**
 * The user's page, opened from the avatar: a header from GitHub (or the user's own words) and a grid of blocks, as
 * Bento's. "Edit" (or ⌘E, or a long press) edits it in place, as an iPhone's home screen: the grid shows, blocks are
 * dragged and resized, widgets come from a gallery sheet, and "Done" saves.
 */
export function ProfileView({ github, projects, onOpenProject, onOpenSettings }: Props) {
  const account = github.account;
  const [profile, setProfile] = useState<Profile | null>(() => peek('profile'));
  // The profile as last changed, for changes that land after an await (a link's icon).
  const latest = useRef<Profile | null>(profile);
  // What was saved when edit mode began, which "Cancel" goes back to.
  const saved = useRef<Profile | null>(null);
  const [gh, setGh] = useState<GitHubProfile | null>(() => peek('profile.github'));
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const editingRef = useRef(false);
  const [selected, setSelected] = useState<string | null>(null);
  // The sheet over the page: the gallery, the page's settings or one block's.
  const [sheet, setSheet] = useState<'gallery' | 'page' | { block: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const { confirm } = useOverlay();

  useEffect(() => {
    api.profile().then(
      (p) => {
        latest.current = keep('profile', p);
        setProfile(p);
      },
      (e) => {
        setError(errorMessage(e));
        latest.current ??= EMPTY;
        setProfile(latest.current);
      },
    );
  }, []);

  const loadGitHub = useCallback((force: boolean) => {
    if (!force && Date.now() - fetchedAt < STALE_MS) return;
    setLoading(true);
    api
      .gitHubProfile()
      .then(
        (p) => {
          fetchedAt = Date.now();
          setError(null);
          setGh(keep('profile.github', p));
        },
        (e) => setError(errorMessage(e)),
      )
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    if (account) loadGitHub(gh === null);
  }, [account, gh, loadGitHub]);

  const persist = useCallback((next: Profile) => {
    api.saveProfile(next).then(
      (done) => {
        keep('profile', done);
        setError(null);
      },
      (e) => {
        setError(errorMessage(e));
        void api.profile().then((p) => {
          latest.current = keep('profile', p);
          setProfile(p);
        });
      },
    );
  }, []);

  // Changes show at once. Outside edit mode they are saved at once; in it they are a draft that "Done" saves and
  // "Cancel" drops.
  const change = useCallback(
    (update: (profile: Profile) => Profile) => {
      const next = update(latest.current ?? EMPTY);
      latest.current = next;
      setProfile(next);
      if (!editingRef.current) persist(next);
    },
    [persist],
  );

  const startEditing = useCallback(() => {
    if (editingRef.current) return;
    saved.current = latest.current;
    editingRef.current = true;
    setEditing(true);
  }, []);
  const finish = useCallback(
    (keepChanges: boolean) => {
      if (!editingRef.current) return;
      editingRef.current = false;
      setEditing(false);
      setSelected(null);
      setSheet(null);
      if (keepChanges) {
        if (latest.current) persist(latest.current);
      } else if (saved.current) {
        latest.current = saved.current;
        setProfile(saved.current);
      }
    },
    [persist],
  );

  // ⌘E turns edit mode on and off.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'e') return;
      e.preventDefault();
      if (editingRef.current) finish(true);
      else startEditing();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [finish, startEditing]);

  if (!profile) return <ProfileSkeleton />;

  const blocks = blocksOf(profile);
  const shown = gh && account ? gh : null;
  const login = account?.login ?? shown?.login ?? 'you';
  const linked = Boolean(account);
  const setBlocks = (next: ProfileBlock[]) => change((p) => ({ ...p, blocks: next }));
  const updateBlock = (id: string, patch: Partial<ProfileBlock>) =>
    change((p) => ({ ...p, blocks: blocksOf(p).map((b) => (b.id === id ? { ...b, ...patch } : b)) }));
  const connect = () => (github.cli === 'ready' ? void github.connect() : onOpenSettings());

  // A removal is part of the draft: "Cancel" brings the block back.
  function removeBlock(block: ProfileBlock) {
    if (selected === block.id) setSelected(null);
    change((p) => ({ ...p, blocks: blocksOf(p).filter((b) => b.id !== block.id) }));
  }

  function addBlock(kind: ProfileBlockKind, w: number, h: number) {
    const block = newBlock(kind, { w, h });
    change((p) => ({ ...p, blocks: [...blocksOf(p), block] }));
    setSheet(null);
    setSelected(block.id);
    setTimeout(
      () =>
        document.querySelector(`[data-block="${block.id}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }),
      80,
    );
  }

  const githubUrl = shown?.url ?? (account ? `https://github.com/${account.login}` : null);
  const settingsBlock = typeof sheet === 'object' && sheet ? (blocks.find((b) => b.id === sheet.block) ?? null) : null;

  return (
    <div className="flex min-h-0 flex-1" style={accentStyle(profile.accent, login)}>
      <TitleBarSlot>
        <span className="ml-2 font-medium">Profile</span>
        <div className="ml-auto flex items-center gap-0.5">
          {linked && (
            <IconButton label="Read GitHub again" onClick={() => loadGitHub(true)} disabled={loading}>
              <RefreshCw className={`size-4 ${loading ? 'animate-spin' : ''}`} />
            </IconButton>
          )}
          {githubUrl && (
            <>
              <IconButton
                label={copied ? 'Copied' : 'Copy the link to your GitHub page'}
                onClick={() => {
                  void navigator.clipboard.writeText(githubUrl);
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1400);
                }}
              >
                {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
              </IconButton>
              <IconButton label="Open on GitHub" onClick={() => void openUrl(githubUrl)}>
                <GitHubMark className="size-4" />
              </IconButton>
            </>
          )}
          <span className="mx-1 h-4 w-px bg-border" />
          {!editing && (
            <Button variant="secondary" onClick={startEditing} title="Edit the page (⌘E)">
              <Pencil /> Edit
            </Button>
          )}
          <IconButton label="Settings" onClick={onOpenSettings}>
            <Settings className="size-4" />
          </IconButton>
        </div>
      </TitleBarSlot>

      <div className="relative min-w-0 flex-1">
        <div
          data-scroll
          className="absolute inset-0 overflow-y-auto"
          onClick={(e) => {
            if (editing && e.target === e.currentTarget) setSelected(null);
          }}
        >
          <Cover
            profile={profile}
            seed={login}
            editing={editing}
            onChange={(cover) => change((p) => ({ ...p, cover }))}
          />

          {error && (
            <p
              role="alert"
              className="mx-auto mt-3 max-w-[1200px] px-8 text-xs text-danger"
              onClick={() => setError(null)}
            >
              {error}
            </p>
          )}
          {!linked && account !== undefined && (
            <div className="mx-auto mt-4 flex max-w-[1200px] items-center gap-3 px-8">
              <div className="flex flex-1 items-center gap-3 rounded-lg border border-border px-4 py-3">
                <GitHubMark className="size-5 shrink-0" />
                <p className="flex-1 text-muted">
                  Link your GitHub account and this page fills itself: bio, contributions, pinned repositories,
                  languages.
                </p>
                <Button variant="primary" onClick={connect} disabled={github.busy}>
                  Link GitHub
                </Button>
              </div>
            </div>
          )}

          <div
            className={`mx-auto max-w-[1200px] px-8 ${editing ? 'pb-40' : 'pb-16'} ${
              profile.layout === 'split' ? 'grid grid-cols-[260px_minmax(0,1fr)] gap-10' : 'flex flex-col gap-8'
            }`}
          >
            <Header
              profile={profile}
              gh={shown}
              avatar={account?.avatarUrl ?? null}
              login={account?.login ?? null}
              centered={profile.layout === 'centered'}
              editing={editing}
              onEdit={() => {
                setSelected(null);
                setSheet('page');
              }}
            />
            <ProfileGrid
              profile={profile}
              blocks={blocks}
              editing={editing}
              selected={selected}
              onSelect={setSelected}
              onReorder={setBlocks}
              onUpdate={updateBlock}
              onRemove={removeBlock}
              onSettings={(b) => setSheet({ block: b.id })}
              onLongPress={startEditing}
              render={(block, isSelected) => (
                <BlockBody
                  block={block}
                  gh={shown}
                  linked={linked}
                  profile={profile}
                  projects={projects}
                  onOpenProject={onOpenProject}
                  onConnect={connect}
                  editing={editing}
                  selected={isSelected}
                  onUpdate={(patch) => updateBlock(block.id, patch)}
                />
              )}
            />
          </div>
        </div>

        {editing && (
          <div className="pointer-events-none absolute inset-x-0 bottom-5 z-30 flex justify-center">
            <div
              role="toolbar"
              aria-label="Edit the page"
              className="pointer-events-auto flex animate-sheet items-center gap-1 rounded-2xl border border-border-strong bg-panel p-1.5 shadow-[0_12px_40px_rgb(0_0_0/0.22)]"
            >
              <Button onClick={() => setSheet('gallery')}>
                <Plus /> Add widget
              </Button>
              <Button
                variant="ghost"
                onClick={() => {
                  setSelected(null);
                  setSheet('page');
                }}
              >
                <Palette /> Page
              </Button>
              <span className="mx-1 h-4 w-px bg-border" />
              <Button variant="ghost" onClick={() => finish(false)}>
                Cancel
              </Button>
              <Button variant="primary" onClick={() => finish(true)} title="Save the page (⌘E)">
                <Check /> Done
              </Button>
            </div>
          </div>
        )}
      </div>

      {sheet === 'gallery' && (
        <WidgetGallery
          columns={profile.columns}
          blocks={blocks}
          cards={profile.cards}
          preview={{
            gh: shown,
            linked,
            profile,
            projects,
            onOpenProject,
            onConnect: connect,
          }}
          onAdd={addBlock}
          onShow={(id) => {
            updateBlock(id, { hidden: false });
            setSheet(null);
            setSelected(id);
          }}
          onClose={() => setSheet(null)}
        />
      )}
      {(sheet === 'page' || settingsBlock) && (
        <ProfileInspector
          profile={profile}
          gh={shown}
          blocks={blocks}
          selected={settingsBlock}
          onChange={change}
          onUpdate={updateBlock}
          onRemove={removeBlock}
          onClose={() => setSheet(null)}
          onReset={async () => {
            const ok = await confirm({
              title: 'Reset the page?',
              body: 'The blocks go back to the default layout. Your name, bio and look stay.',
              confirmLabel: 'Reset layout',
              danger: true,
            });
            if (ok) {
              setSelected(null);
              setSheet(null);
              change((p) => ({ ...p, blocks: null }));
            }
          }}
        />
      )}
    </div>
  );
}

function ProfileSkeleton() {
  return (
    <div className="flex flex-1 flex-col">
      <Skeleton className="h-40 w-full rounded-none" />
      <div className="mx-auto flex w-full max-w-[1200px] gap-10 px-8">
        <div className="-mt-12 flex w-[260px] flex-col gap-3">
          <Skeleton className="size-24 squircle" />
          <Skeleton className="h-6 w-40" />
          <Skeleton className="h-3 w-28" />
          <Skeleton className="h-16 w-full" />
        </div>
        <div className="mt-6 grid flex-1 grid-cols-4 gap-3">
          {Array.from({ length: 8 }, (_, i) => (
            <Skeleton key={i} className={`h-[148px] rounded-xl ${i % 3 === 0 ? 'col-span-2' : ''}`} />
          ))}
        </div>
      </div>
    </div>
  );
}

function Cover({
  profile,
  seed,
  editing,
  onChange,
}: {
  profile: Profile;
  seed: string;
  editing: boolean;
  onChange: (cover: Profile['cover']) => void;
}) {
  const [picking, setPicking] = useState(false);
  const cover = profile.cover ?? { kind: 'pattern' as const, pattern: 'waves', color: profile.accent ?? 'auto' };
  return (
    <div className="group relative h-40 shrink-0">
      {cover.kind === 'image' ? (
        <img src={cover.url} alt="" className="block size-full object-cover" draggable={false} />
      ) : (
        <PatternArt pattern={cover.pattern} color={cover.color} seed={seed} className="block size-full" />
      )}
      {editing && (
        <div className="absolute top-3 right-3">
          <button
            type="button"
            aria-expanded={picking}
            onClick={() => setPicking((p) => !p)}
            className="flex h-7 items-center gap-1.5 rounded-md bg-panel/85 px-2.5 text-[13px] text-muted shadow-sm backdrop-blur hover:text-foreground"
          >
            <ImageIcon className="size-3.5" /> Change cover
          </button>
          {picking && <CoverPicker seed={seed} current={cover} onPick={onChange} onClose={() => setPicking(false)} />}
        </div>
      )}
    </div>
  );
}

function Header({
  profile,
  gh,
  avatar,
  login,
  centered,
  editing,
  onEdit,
}: {
  profile: Profile;
  gh: GitHubProfile | null;
  avatar: string | null;
  login: string | null;
  centered: boolean;
  editing: boolean;
  onEdit: () => void;
}) {
  const name = profile.name ?? gh?.name ?? login ?? 'Your name';
  const bio = profile.bio ?? gh?.bio ?? null;
  const location = profile.location ?? gh?.location ?? null;
  const website = gh?.website ?? null;
  const status = gh?.status ?? null;
  const align = centered ? 'items-center text-center' : 'items-start';
  return (
    <header
      className={`flex flex-col gap-3 ${align} ${centered ? 'mx-auto max-w-xl' : 'sticky top-0 self-start pt-0'} ${
        editing ? 'cursor-pointer rounded-xl' : ''
      }`}
      onClick={editing ? onEdit : undefined}
    >
      <div className="-mt-14 bg-panel squircle p-1">
        {avatar ? (
          <img src={avatar} alt="" className="size-28 squircle object-cover" draggable={false} />
        ) : (
          <span className="grid size-28 place-items-center bg-active squircle text-3xl font-semibold uppercase">
            {name[0]}
          </span>
        )}
      </div>
      <div className={`flex flex-col gap-0.5 ${align}`}>
        <h1 className="text-2xl font-semibold tracking-[-0.02em]">{name}</h1>
        {login && <span className="text-muted">@{login}</span>}
        {profile.headline && <p className="mt-1 text-[15px]">{profile.headline}</p>}
      </div>
      {(status?.message || status?.emoji || status?.emojiUrl || gh?.hireable) && (
        <div className={`flex flex-wrap gap-1.5 ${centered ? 'justify-center' : ''}`}>
          {(status?.message || status?.emoji || status?.emojiUrl) && (
            <span className="flex max-w-full items-center gap-1.5 rounded-full border border-border px-2.5 py-1 text-xs">
              {status.emojiUrl ? (
                <img src={status.emojiUrl} alt="" className="size-4" />
              ) : (
                status.emoji && <span>{status.emoji}</span>
              )}
              {status.message && <span className="truncate">{status.message}</span>}
            </span>
          )}
          {gh?.hireable && (
            <span className="flex items-center gap-1.5 rounded-full bg-accent/12 px-2.5 py-1 text-xs font-medium text-accent">
              <span className="size-1.5 rounded-full bg-accent" />
              Open to work
            </span>
          )}
        </div>
      )}
      {bio ? (
        <Markdown text={bio} className="profile-bio text-[14px]" />
      ) : (
        editing && <p className="text-muted">Click here, then write a bio in the panel.</p>
      )}
      <ul className={`flex flex-col gap-1.5 text-[13px] text-muted ${centered ? 'items-center' : ''}`}>
        {gh?.company && <Meta icon={<Building2 />}>{gh.company}</Meta>}
        {location && <Meta icon={<MapPin />}>{location}</Meta>}
        {website && (
          <Meta icon={<Globe />}>
            <button
              type="button"
              className="truncate hover:text-foreground hover:underline"
              onClick={() => !editing && void openUrl(toUrl(website))}
            >
              {shortUrl(website)}
            </button>
          </Meta>
        )}
        {gh && (
          <Meta icon={<Users />}>
            <span>
              <b className="font-medium text-foreground tabular-nums">{formatCount(gh.followers)}</b> followers ·{' '}
              <b className="font-medium text-foreground tabular-nums">{formatCount(gh.following)}</b> following
            </span>
          </Meta>
        )}
        {gh && (
          <Meta icon={<CalendarDays />}>
            Joined GitHub in {new Date(gh.createdAt).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}
          </Meta>
        )}
      </ul>
    </header>
  );
}

function Meta({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <li className="flex max-w-full min-w-0 items-center gap-2 [&>svg]:size-3.5 [&>svg]:shrink-0 [&>svg]:text-faint">
      {icon}
      <span className="min-w-0 truncate">{children}</span>
    </li>
  );
}
