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
  Undo2,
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
import { optimistic } from '@/lib/optimistic';
import {
  BLOCKS,
  blocksOf,
  filledProfile,
  findBlock,
  githubSocials,
  newBlock,
  patchBlock,
  shortUrl,
  stackOnto,
  toUrl,
  unstack,
  withoutBlock,
} from '@/lib/profile';
import type { GitHub } from '@/lib/useGitHub';

import { CoverPicker } from '../CoverPicker';
import { GitHubMark } from '../GitHubMark';
import { useOverlay } from '../Overlay';
import { COLORS, PatternArt } from '../ProjectBanner';
import { Skeleton } from '../Skeleton';
import { TitleBarSlot } from '../TitleBar';
import { Button, IconButton } from '../ui';
import { BlockBody, BrandMark, Markdown } from './ProfileBlocks';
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
  const [profile, setProfile] = useState<Profile | null>(() => {
    const cached = peek<Profile>('profile');
    return cached && filledProfile(cached);
  });
  // The profile as last changed, for changes that land after an await (a link's icon).
  const latest = useRef<Profile | null>(profile);
  // Edit mode keeps the page as it was before each change, for Undo (⌘Z).
  const history = useRef<Profile[]>([]);
  const [canUndo, setCanUndo] = useState(false);
  const [gh, setGh] = useState<GitHubProfile | null>(() => peek('profile.github'));
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const editingRef = useRef(false);
  const [selected, setSelected] = useState<string | null>(null);
  // The sheet over the page: the gallery, the page's settings or one block's.
  const [sheet, setSheet] = useState<'gallery' | 'page' | { block: string } | null>(null);
  // The widget just removed, offered back for a few seconds.
  const [removed, setRemoved] = useState<{ label: string; key: number } | null>(null);
  const [copied, setCopied] = useState(false);
  const { confirm, openMenu } = useOverlay();

  useEffect(() => {
    api.profile().then(
      (answer) => {
        const p = filledProfile(answer);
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

  // The page is already shown as changed; a failure puts back what is saved, and Retry saves this one again.
  const persist = useCallback((next: Profile) => {
    void optimistic({
      call: () => api.saveProfile(next),
      commit: (done) => keep('profile', done),
      rollback: () =>
        void api.profile().then((answer) => {
          const p = filledProfile(answer);
          latest.current = keep('profile', p);
          setProfile(p);
        }),
      error: 'Couldn’t save your page',
      id: 'profile',
    });
  }, []);

  // While arranging, saves wait for a pause, so a drag or a resize is one write; leaving the page saves at once.
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flush = useCallback(() => {
    if (!pending.current) return;
    clearTimeout(pending.current);
    pending.current = null;
    if (latest.current) persist(latest.current);
  }, [persist]);
  const schedule = useCallback(() => {
    if (pending.current) clearTimeout(pending.current);
    pending.current = setTimeout(() => {
      pending.current = null;
      if (latest.current) persist(latest.current);
    }, 600);
  }, [persist]);
  useEffect(() => flush, [flush]);

  // Every change shows at once and is saved; in edit mode the page before it is kept for Undo.
  const change = useCallback(
    (update: (profile: Profile) => Profile) => {
      const before = latest.current ?? EMPTY;
      const next = update(before);
      if (next === before) return;
      latest.current = next;
      setProfile(next);
      if (editingRef.current) {
        history.current = [...history.current.slice(-49), before];
        setCanUndo(true);
        schedule();
      } else persist(next);
    },
    [persist, schedule],
  );

  const undo = useCallback(() => {
    const before = history.current.pop();
    setCanUndo(history.current.length > 0);
    setRemoved(null);
    if (!before) return;
    latest.current = before;
    setProfile(before);
    schedule();
  }, [schedule]);

  const startEditing = useCallback(() => {
    if (editingRef.current) return;
    history.current = [];
    setCanUndo(false);
    editingRef.current = true;
    setEditing(true);
  }, []);
  const finish = useCallback(() => {
    if (!editingRef.current) return;
    editingRef.current = false;
    setEditing(false);
    setSelected(null);
    setSheet(null);
    setRemoved(null);
    history.current = [];
    setCanUndo(false);
    flush();
  }, [flush]);

  // Delete or Backspace removes the selected block, as in a design tool.
  const removeSelected = useRef<(() => void) | null>(null);

  // ⌘E turns edit mode on and off; ⌘Z undoes the last change of edit mode, outside text fields.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && e.target.closest('input, [contenteditable="true"]');
      if ((e.key === 'Backspace' || e.key === 'Delete') && !typing && editingRef.current && removeSelected.current) {
        e.preventDefault();
        removeSelected.current();
        return;
      }
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === 'e' && !e.shiftKey) {
        e.preventDefault();
        if (editingRef.current) finish();
        else startEditing();
      } else if (k === 'z' && !e.shiftKey && editingRef.current) {
        if (typing) return;
        e.preventDefault();
        undo();
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [finish, startEditing, undo]);

  // The removal notice goes after a while; Undo stays in the toolbar.
  useEffect(() => {
    if (!removed) return;
    const timer = setTimeout(() => setRemoved(null), 5000);
    return () => clearTimeout(timer);
  }, [removed]);

  // The identity column fills the height below the cover and sticks while the blocks scroll: its height follows the
  // scroll, set straight on the element so a scroll never re-renders the page.
  const scroller = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const aside = useRef<HTMLElement>(null);
  const split = profile?.layout !== 'centered';
  const ready = profile !== null;
  useEffect(() => {
    const el = scroller.current;
    const side = aside.current;
    const wrap = body.current;
    if (!el || !side || !wrap) return;
    if (!split) {
      side.style.height = '';
      return;
    }
    const fit = () => {
      // The column starts 56px above the grid (the avatar overlaps the cover) and sticks 24px from the top.
      const top = Math.max(24, wrap.offsetTop - 56 - el.scrollTop);
      side.style.height = `${Math.max(320, el.clientHeight - top - 24)}px`;
    };
    fit();
    el.addEventListener('scroll', fit, { passive: true });
    const observer = new ResizeObserver(fit);
    observer.observe(el);
    observer.observe(wrap);
    return () => {
      el.removeEventListener('scroll', fit);
      observer.disconnect();
    };
  }, [split, ready, error, account]);

  if (!profile) return <ProfileSkeleton />;

  const blocks = blocksOf(profile);
  const shown = gh && account ? gh : null;
  const login = account?.login ?? shown?.login ?? 'you';
  const linked = Boolean(account);
  const setBlocks = (next: ProfileBlock[]) => change((p) => ({ ...p, blocks: next }));
  const updateBlock = (id: string, patch: Partial<ProfileBlock>) =>
    change((p) => ({ ...p, blocks: patchBlock(blocksOf(p), id, patch) }));
  const connect = () => (github.cli === 'ready' ? void github.connect() : onOpenSettings());

  // A removal can be undone: the notice offers it, and so do the toolbar and ⌘Z.
  function removeBlock(block: ProfileBlock) {
    if (selected === block.id) setSelected(null);
    change((p) => ({ ...p, blocks: withoutBlock(blocksOf(p), block.id) }));
    setRemoved({ label: block.title ?? BLOCKS[block.kind].label, key: Date.now() });
  }

  const selectedBlock = selected && !sheet ? findBlock(blocks, selected) : null;
  removeSelected.current = selectedBlock ? () => removeBlock(selectedBlock) : null;

  function stack(draggedId: string, targetId: string, order: ProfileBlock[]) {
    change((p) => {
      const next = stackOnto(order, draggedId, targetId);
      return next ? { ...p, blocks: next } : p;
    });
    setSelected(null);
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
  const settingsBlock = typeof sheet === 'object' && sheet ? findBlock(blocks, sheet.block) : null;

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
          ref={scroller}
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
            ref={body}
            className={`mx-auto max-w-[1240px] px-8 ${editing ? 'pb-40' : 'pb-16'} ${
              profile.layout === 'split' ? 'grid grid-cols-[280px_minmax(0,1fr)] gap-12' : 'flex flex-col gap-8'
            }`}
          >
            <Header
              asideRef={aside}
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
              onStack={stack}
              onSettings={(b) => setSheet({ block: b.id })}
              onLongPress={startEditing}
              onMenu={(e, block) =>
                openMenu(e, [
                  ...(editing ? [] : [{ label: 'Edit the page', onSelect: startEditing }, 'separator' as const]),
                  {
                    label: 'Settings…',
                    onSelect: () => {
                      setSelected(null);
                      setSheet({ block: block.id });
                    },
                  },
                  {
                    label: block.hidden ? 'Show on the page' : 'Hide from the page',
                    onSelect: () => updateBlock(block.id, { hidden: !block.hidden }),
                  },
                  // A removal is undone from edit mode's notice, toolbar or ⌘Z.
                  ...(editing
                    ? ['separator' as const, { label: 'Remove', danger: true, onSelect: () => removeBlock(block) }]
                    : []),
                ])
              }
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
          <div className="pointer-events-none absolute inset-x-0 bottom-5 z-30 flex flex-col items-center gap-2">
            {removed && (
              <div
                key={removed.key}
                role="status"
                className="pointer-events-auto flex animate-sheet items-center gap-3 rounded-xl border border-border-strong bg-panel py-1.5 pr-1.5 pl-3.5 text-[13px] shadow-[0_8px_28px_rgb(0_0_0/0.18)]"
              >
                <span>
                  Removed <b className="font-medium">{removed.label}</b>
                </span>
                <Button variant="ghost" onClick={undo}>
                  <Undo2 /> Undo
                </Button>
              </div>
            )}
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
              <IconButton label="Undo (⌘Z)" onClick={undo} disabled={!canUndo}>
                <Undo2 className="size-4" />
              </IconButton>
              <Button variant="primary" onClick={finish} title="Done arranging (⌘E)">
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
          onOpen={(id) => setSheet({ block: id })}
          onUnstack={(id) => change((p) => ({ ...p, blocks: unstack(blocksOf(p), id) }))}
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

/**
 * The identity column: who the user is at the top, where to find them at the bottom. Beside the grid it fills the
 * height and stays while the blocks scroll; centred, it sits above them.
 */
function Header({
  asideRef,
  profile,
  gh,
  avatar,
  login,
  centered,
  editing,
  onEdit,
}: {
  asideRef: React.RefObject<HTMLElement | null>;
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
  // The accounts GitHub knows, then the ones added to a socials widget.
  const socials = (() => {
    const all = [
      ...(gh ? githubSocials(gh) : []).map((l) => ({ ...l, icon: null as string | null })),
      ...blocksOf(profile)
        .flatMap((b) => [b, ...b.items])
        .filter((b) => b.kind === 'socials')
        .flatMap((b) => b.links.map((l) => ({ label: l.label || shortUrl(l.url), url: l.url, icon: l.icon }))),
    ];
    const seen = new Set<string>();
    return all.filter((l) => !seen.has(l.url) && seen.add(l.url)).slice(0, 12);
  })();
  return (
    <header
      ref={asideRef}
      className={`group/aside relative flex flex-col ${align} ${
        centered ? 'mx-auto max-w-xl gap-4' : 'sticky top-6 -mt-14 self-start'
      } ${editing ? 'cursor-pointer' : ''}`}
      onClick={editing ? onEdit : undefined}
    >
      {editing && (
        <span className="pointer-events-none absolute -inset-3 top-10 rounded-2xl border border-dashed border-border-strong opacity-0 transition-opacity duration-100 group-hover/aside:opacity-100" />
      )}
      <div className={`flex min-h-0 w-full flex-col gap-4 ${align} ${centered ? '' : 'overflow-y-auto pb-4'}`}>
        <div className={`relative bg-panel squircle p-1 ${centered ? '-mt-14' : ''}`}>
          {avatar ? (
            <img src={avatar} alt="" className="size-[120px] squircle object-cover" draggable={false} />
          ) : (
            <span className="grid size-[120px] place-items-center bg-active squircle text-4xl font-semibold uppercase">
              {name[0]}
            </span>
          )}
        </div>
        <div className={`flex flex-col gap-1 ${align}`}>
          <h1 className="text-[28px] leading-tight font-semibold tracking-[-0.025em] text-balance">{name}</h1>
          {login && <span className="text-[14px] text-muted">@{login}</span>}
          {profile.headline && <p className="mt-1 text-[15px] leading-snug text-pretty">{profile.headline}</p>}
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
              <span className="flex items-center gap-1.5 rounded-full bg-success/12 px-2.5 py-1 text-xs font-medium text-success">
                <span className="relative flex size-1.5">
                  <span className="absolute inline-flex size-full animate-ping rounded-full bg-success opacity-50" />
                  <span className="relative inline-flex size-1.5 rounded-full bg-success" />
                </span>
                Open to work
              </span>
            )}
          </div>
        )}
        {bio ? (
          <Markdown text={bio} className="profile-bio max-w-[65ch] text-[14px] text-muted" />
        ) : (
          editing && <p className="text-muted">Click here, then write a bio.</p>
        )}
        {socials.length > 0 && (
          <ul className={`flex flex-wrap gap-1.5 ${centered ? 'justify-center' : ''}`} aria-label="Elsewhere">
            {socials.map((l) => (
              <li key={l.url}>
                <button
                  type="button"
                  title={l.label}
                  aria-label={l.label}
                  onClick={(e) => {
                    if (editing) return;
                    e.stopPropagation();
                    void openUrl(l.url);
                  }}
                  className="block rounded-[10px] transition-transform duration-150 ease-[var(--ease-out-soft)] hover:-translate-y-0.5 focus-visible:outline-2 focus-visible:outline-accent"
                >
                  <BrandMark url={l.url} icon={l.icon} className="size-9" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <ul
        className={`flex w-full shrink-0 flex-col gap-2 text-[13px] text-muted ${
          centered ? 'items-center' : 'mt-auto border-t border-border pt-4'
        }`}
      >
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
