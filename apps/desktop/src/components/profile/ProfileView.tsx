import {
  ArrowsClockwiseIcon,
  BuildingOfficeIcon,
  CalendarDotsIcon,
  CheckIcon,
  CopyIcon,
  GearIcon,
  GlobeIcon,
  ImageIcon,
  MapPinIcon,
  PaletteIcon,
  PencilSimpleIcon,
  UsersIcon,
} from '@getnothing/icons';
import { openUrl } from '@tauri-apps/plugin-opener';
import { type CSSProperties, type ReactNode, useCallback, useEffect, useState } from 'react';

import {
  type GitHubProfile,
  type GitLabAccount,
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
import { keyLabel } from '@/lib/platform';
import {
  BLOCKS,
  EMPTY_PROFILE,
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
  accountProfile,
  siteOf,
} from '@/lib/profile';
import type { GitHub } from '@/lib/useGitHub';

import { CoverPicker } from '../CoverPicker';
import { GitHubMark } from '../GitHubMark';
import { GitLabMark } from '../GitLabMark';
import { useOverlay } from '../Overlay';
import { COLORS, PatternArt } from '../ProjectBanner';
import { SideLayout } from '../SideLayout';
import { Skeleton } from '../Skeleton';
import { TitleBarSlot } from '../TitleBar';
import { Button, IconButton } from '../ui';
import { EditBar, useLayoutEditor } from './LayoutEditor';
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

const EMPTY = EMPTY_PROFILE;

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
  // Without GitHub, the first linked GitLab account fills the page (undefined until known).
  const [gitlab, setGitlab] = useState<GitLabAccount | null | undefined>(undefined);
  const gitlabHost = account ? null : (gitlab?.host ?? null);
  const [gh, setGh] = useState<GitHubProfile | null>(() => peek('profile.github'));
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const { confirm, openMenu } = useOverlay();

  // The page is already shown as changed; a failure puts back what is saved, and Retry saves this one again.
  const editor = useLayoutEditor<Profile>(
    (next, load) =>
      void optimistic({
        call: () => api.saveProfile(next),
        commit: (done) => keep('profile', done),
        rollback: () => void api.profile().then((answer) => load(keep('profile', filledProfile(answer)))),
        error: 'Couldn’t save your page',
        id: 'profile',
      }),
    (() => {
      const cached = peek<Profile>('profile');
      return cached && filledProfile(cached);
    })(),
  );
  const { doc: profile, latest, load, change, undo, editing, startEditing, finish, selected, setSelected } = editor;
  const { sheet, setSheet } = editor;

  useEffect(() => {
    api.profile().then(
      (answer) => load(keep('profile', filledProfile(answer))),
      (e) => {
        setError(errorMessage(e));
        load(latest.current ?? EMPTY);
      },
    );
  }, [latest, load]);

  useEffect(() => {
    if (account !== null) return;
    let alive = true;
    void api.gitLabAccounts().then(
      (list) => alive && setGitlab(list[0] ?? null),
      () => alive && setGitlab(null),
    );
    return () => {
      alive = false;
    };
  }, [account]);

  const loadGitHub = useCallback(
    (force: boolean) => {
      if (!force && Date.now() - fetchedAt < STALE_MS) return;
      setLoading(true);
      (gitlabHost ? accountProfile(gitlabHost) : api.gitHubProfile())
        .then(
          (p) => {
            fetchedAt = Date.now();
            setError(null);
            setGh(keep('profile.github', p));
          },
          (e) => setError(errorMessage(e)),
        )
        .finally(() => setLoading(false));
    },
    [gitlabHost],
  );

  // A page cached from the other site is read again.
  const matches = (p: GitHubProfile | null) => Boolean(p) && (p?.provider === 'gitlab') === Boolean(gitlabHost);
  useEffect(() => {
    if (account || gitlabHost) loadGitHub(!matches(gh));
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- `matches` reads gitlabHost, already a dependency.
  }, [account, gitlabHost, gh, loadGitHub]);

  if (!profile) return <ProfileSkeleton />;

  const blocks = blocksOf(profile);
  const shown = gh && (account || gitlabHost) && matches(gh) ? gh : null;
  const login = account?.login ?? gitlab?.login ?? shown?.login ?? 'you';
  const linked = Boolean(account || gitlabHost);
  const site = gitlabHost ? 'GitLab' : 'GitHub';
  const SiteMark = gitlabHost ? GitLabMark : GitHubMark;
  const setBlocks = (next: ProfileBlock[]) => change((p) => ({ ...p, blocks: next }));
  const updateBlock = (id: string, patch: Partial<ProfileBlock>) =>
    change((p) => ({ ...p, blocks: patchBlock(blocksOf(p), id, patch) }));
  const connect = () => (github.cli === 'ready' ? void github.connect() : onOpenSettings());

  // A removal can be undone: the notice offers it, and so do the toolbar and ⌘Z.
  function removeBlock(block: ProfileBlock) {
    if (selected === block.id) setSelected(null);
    change((p) => ({ ...p, blocks: withoutBlock(blocksOf(p), block.id) }));
    editor.setRemoved({ label: block.title ?? BLOCKS[block.kind].label, key: Date.now() });
  }

  const selectedBlock = selected && !sheet ? findBlock(blocks, selected) : null;
  editor.removeSelected.current = selectedBlock ? () => removeBlock(selectedBlock) : null;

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

  const ownUrl = account ? `https://github.com/${account.login}` : null;
  const githubUrl = shown?.url ?? ownUrl ?? (gitlabHost && gitlab ? gitlab.webUrl : null);
  const settingsBlock = typeof sheet === 'object' && sheet ? findBlock(blocks, sheet.block) : null;

  return (
    <div className="flex min-h-0 flex-1" style={accentStyle(profile.accent, login)}>
      <TitleBarSlot>
        <span className="ml-2 font-medium">Profile</span>
        <div className="ml-auto flex items-center gap-0.5">
          {linked && (
            <IconButton label={`Read ${site} again`} onClick={() => loadGitHub(true)} disabled={loading}>
              <ArrowsClockwiseIcon className={`size-4 ${loading ? 'animate-spin' : ''}`} />
            </IconButton>
          )}
          {githubUrl && (
            <>
              <IconButton
                label={copied ? 'Copied' : `Copy the link to your ${site} page`}
                onClick={() => {
                  void navigator.clipboard.writeText(githubUrl);
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1400);
                }}
              >
                {copied ? <CheckIcon className="size-4" /> : <CopyIcon className="size-4" />}
              </IconButton>
              <IconButton label={`Open on ${site}`} onClick={() => void openUrl(githubUrl)}>
                <SiteMark className="size-4" />
              </IconButton>
            </>
          )}
          <span className="mx-1 h-4 w-px bg-border" />
          {!editing && (
            <Button variant="secondary" onClick={startEditing} title={keyLabel('Edit the page (⌘E)')}>
              <PencilSimpleIcon /> Edit
            </Button>
          )}
          <IconButton label="Settings" onClick={onOpenSettings}>
            <GearIcon className="size-4" />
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
          {!linked && account !== undefined && gitlab !== undefined && (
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

          <PageBody
            split={profile.layout !== 'centered'}
            className={`mx-auto max-w-[1240px] px-8 ${editing ? 'pb-40' : 'pb-16'}`}
            identity={
              <Header
                profile={profile}
                gh={shown}
                avatar={account?.avatarUrl ?? (gitlabHost ? (gitlab?.avatarUrl ?? null) : null)}
                login={account?.login ?? (gitlabHost ? (gitlab?.login ?? null) : null)}
                centered={profile.layout === 'centered'}
                editing={editing}
                onEdit={() => {
                  setSelected(null);
                  setSheet('page');
                }}
              />
            }
          >
            <ProfileGrid
              columns={profile.columns}
              cards={profile.cards}
              className={profile.layout === 'split' ? 'mt-6' : ''}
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
          </PageBody>
        </div>

        {editing && (
          <EditBar
            label="Edit the page"
            removed={editor.removed}
            canUndo={editor.canUndo}
            onUndo={undo}
            onAdd={() => setSheet('gallery')}
            onDone={finish}
          >
            <Button
              variant="ghost"
              onClick={() => {
                setSelected(null);
                setSheet('page');
              }}
            >
              <PaletteIcon /> Page
            </Button>
          </EditBar>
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
      className={`group/aside relative flex flex-col ${align} ${centered ? 'mx-auto max-w-xl gap-4' : ''} ${
        editing ? 'cursor-pointer' : ''
      }`}
      onClick={editing ? onEdit : undefined}
    >
      {editing && (
        <span className="pointer-events-none absolute -inset-3 top-10 rounded-2xl border border-dashed border-border-strong opacity-0 transition-opacity duration-100 group-hover/aside:opacity-100" />
      )}
      <div className={`flex w-full flex-col gap-4 ${align}`}>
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
        {gh?.company && <Meta icon={<BuildingOfficeIcon />}>{gh.company}</Meta>}
        {location && <Meta icon={<MapPinIcon />}>{location}</Meta>}
        {website && (
          <Meta icon={<GlobeIcon />}>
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
          <Meta icon={<UsersIcon />}>
            <span>
              <b className="font-medium text-foreground tabular-nums">{formatCount(gh.followers)}</b> followers ·{' '}
              <b className="font-medium text-foreground tabular-nums">{formatCount(gh.following)}</b> following
            </span>
          </Meta>
        )}
        {gh && (
          <Meta icon={<CalendarDotsIcon />}>
            Joined {siteOf(gh)} in{' '}
            {new Date(gh.createdAt).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}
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

/**
 * The page under the cover: the identity column beside the blocks, sticking while they scroll (its avatar over the
 * cover), or above them, centred.
 */
function PageBody({
  split,
  identity,
  children,
  className,
}: {
  split: boolean;
  identity: ReactNode;
  children: ReactNode;
  className: string;
}) {
  if (!split)
    return (
      <div className={`flex flex-col gap-8 ${className}`}>
        {identity}
        {children}
      </div>
    );
  return (
    <SideLayout
      sidePosition="left"
      sideWidth={280}
      minWidth={0}
      gap={48}
      top={24}
      bottom={24}
      bleed={16}
      lift={56}
      sideLabel="About you"
      className={className}
      side={identity}
    >
      {children}
    </SideLayout>
  );
}
