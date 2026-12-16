import {
  ArrowSquareOutIcon,
  EnvelopeSimpleIcon,
  GitForkIcon,
  GlobeIcon,
  LockIcon,
  MapPinIcon,
  StarIcon,
} from '@getnothing/icons';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import type { SimpleIcon } from 'simple-icons';
import { encode } from 'uqr';

import {
  type GitHubProfile,
  type GitHubRepoCard,
  type Profile,
  type ProfileBlock,
  type Project,
  type RepoOverview,
  api,
} from '@/lib/api';
import { keep, peek } from '@/lib/cache';
import { formatCount } from '@/lib/format';
import { useInterval } from '@/lib/interval';
import { BLOCKS, brandOf, callOf, githubSocials, shortUrl, streaks } from '@/lib/profile';
import { isStarted } from '@/lib/tasks';
import { localDay } from '@/lib/timeTracking';

import { ErrorBoundary } from '../ErrorBoundary';
import { HomeBlock } from '../home/HomeWidgets';
import { PageBlock } from '../pages/PageBlocks';
import { ProjectLogo } from '../ProjectLogo';
import { LANGUAGE_COLORS } from '../RepoOverview';
import { Skeleton } from '../Skeleton';
import { Markdown, Title, useOpen } from './ProfileKit';
import { BookingTile, MapTile, MusicTile, PostTile, StackTile, VideoTile } from './ProfileSocial';
import { Carousel, Level, Now, Quote, Rings } from './ProfileWidgets';

export { Markdown };

export type BlockProps = {
  block: ProfileBlock;
  /** `null` while loading or without a linked account. */
  gh: GitHubProfile | null;
  /** Whether an account (GitHub or GitLab) is linked (its data may still be loading). */
  linked: boolean;
  profile: Profile;
  projects: Project[];
  onOpenProject: (id: string) => void;
  onConnect: () => void;
  /** Links do not open while the page is being arranged. */
  editing: boolean;
  /** The block picked in edit mode: a quote then turns to an editor. */
  selected: boolean;
  onUpdate: (patch: Partial<ProfileBlock>) => void;
};

/** A kind saved by another version may be unknown here. */
const labelOf = (kind: string) => (BLOCKS as Partial<Record<string, { label: string }>>)[kind]?.label ?? 'This widget';

/** A block's content; one that fails to render says so in its tile, the page around it stays. */
export function BlockBody(props: BlockProps) {
  return (
    <ErrorBoundary label={labelOf(props.block.kind)} compact>
      <BlockContent {...props} />
    </ErrorBoundary>
  );
}

function BlockContent(props: BlockProps) {
  switch (props.block.kind) {
    case 'stats':
      return <AccountOnly {...props}>{(gh) => <Stats gh={gh} block={props.block} />}</AccountOnly>;
    case 'contributions':
      return <AccountOnly {...props}>{(gh) => <Contributions gh={gh} block={props.block} />}</AccountOnly>;
    case 'pinned':
      return <AccountOnly {...props}>{(gh) => <Pinned {...props} gh={gh} />}</AccountOnly>;
    case 'activeRepos':
      return <AccountOnly {...props}>{(gh) => <ActiveRepos {...props} gh={gh} />}</AccountOnly>;
    case 'languages':
      return <AccountOnly {...props}>{(gh) => <Languages gh={gh} block={props.block} />}</AccountOnly>;
    case 'orgs':
      return <AccountOnly {...props}>{(gh) => <Orgs {...props} gh={gh} />}</AccountOnly>;
    case 'repo':
      return <RepoTile {...props} />;
    case 'link':
      return <LinkTile {...props} />;
    case 'links':
      return <LinkList {...props} />;
    case 'socials':
      return <Socials {...props} />;
    case 'note':
      return <Note block={props.block} />;
    case 'taskList':
    case 'taskChart':
    case 'taskCount':
    case 'services':
    case 'metricSeries':
    case 'metricStat':
    case 'metricGauge':
    case 'metricTable':
      return <PageBlock {...props} />;
    case 'heading':
      return <SectionTitle block={props.block} />;
    case 'image':
      return <ImageTile {...props} />;
    case 'location':
      return <Location {...props} />;
    case 'qr':
      return <Qr {...props} />;
    case 'projects':
      return <Projects {...props} />;
    case 'time':
      return <Time {...props} />;
    case 'carousel':
      return <Carousel {...props} />;
    case 'level':
      return <Level {...props} />;
    case 'now':
      return <Now {...props} />;
    case 'ring':
      return <Rings {...props} />;
    case 'quote':
      return <Quote {...props} />;
    case 'map':
      return <MapTile {...props} />;
    case 'music':
      return <MusicTile {...props} />;
    case 'video':
      return <VideoTile {...props} />;
    case 'post':
      return <PostTile {...props} />;
    case 'booking':
      return <BookingTile {...props} />;
    case 'stack':
      return <StackTile {...props} />;
    default:
      return <HomeBlock {...props} />;
  }
}

/** GitLab gives no colours: GitHub's for the common languages, else a quiet one. */
const languageColor = (name: string | null | undefined) => (name && LANGUAGE_COLORS[name]) ?? 'var(--color-faint)';

function AccountOnly({
  gh,
  linked,
  onConnect,
  block,
  children,
}: BlockProps & { children: (gh: GitHubProfile) => ReactNode }) {
  if (gh) return children(gh);
  if (linked)
    return (
      <div className="flex h-full flex-col gap-3">
        <Skeleton className="h-3 w-24" />
        <Skeleton className="w-full flex-1" />
      </div>
    );
  return (
    <div className="flex h-full flex-col items-start justify-center gap-2">
      <p className="text-xs text-muted">{block.title ?? 'This block'} reads your GitHub or GitLab account.</p>
      <button type="button" onClick={onConnect} className="text-xs font-medium text-accent hover:underline">
        Connect an account
      </button>
    </div>
  );
}

function Stats({ gh, block }: { gh: GitHubProfile; block: ProfileBlock }) {
  const { current, longest } = streaks(gh.contributions.days);
  const tiles = [
    { label: 'Contributions', value: formatCount(gh.contributions.total), hint: 'in the last year' },
    { label: 'Stars', value: formatCount(gh.stars), hint: 'on your repositories' },
    { label: 'Followers', value: formatCount(gh.followers), hint: `${formatCount(gh.following)} following` },
    { label: 'Streak', value: `${current} d`, hint: `longest ${longest} days` },
    {
      label: 'Repositories',
      value: formatCount(gh.repositories),
      hint: `${gh.gists} ${gh.provider === 'gitlab' ? 'snippets' : 'gists'}`,
    },
    {
      label: gh.provider === 'gitlab' ? 'Merge requests' : 'Pull requests',
      value: formatCount(gh.contributions.pullRequests),
      hint: 'opened this year',
    },
  ];
  const cols = [2, 2, 3][block.w] ?? 6;
  const shown = tiles.slice(0, block.w === 1 && block.h === 1 ? 4 : cols * Math.max(block.h, block.w >= 3 ? 1 : 2));
  return (
    <div className="grid h-full content-center gap-x-4 gap-y-3" style={{ gridTemplateColumns: `repeat(${cols}, 1fr)` }}>
      {shown.map((t) => (
        <div key={t.label} title={`${t.label}: ${t.hint}`} className="flex min-w-0 flex-col">
          <span className="truncate text-[11px] text-muted">{t.label}</span>
          <span className="text-xl font-semibold tracking-[-0.01em] tabular-nums">{t.value}</span>
        </div>
      ))}
    </div>
  );
}

/** A year of contributions, a square a day, in the accent: the darker, the more. */
function Contributions({ gh, block }: { gh: GitHubProfile; block: ProfileBlock }) {
  const [hover, setHover] = useState<{ date: string; count: number } | null>(null);
  const days = gh.contributions.days;
  // Whole weeks from the first Sunday; a narrow block shows the latest ones.
  const weeks: { date: string; count: number }[][] = [];
  for (const d of days) {
    const day = new Date(`${d.date}T00:00:00`).getDay();
    if (day === 0 || weeks.length === 0) weeks.push([]);
    weeks.at(-1)?.push(d);
  }
  const shownWeeks = weeks.slice(-Math.min(53, Math.max(13, block.w * 14)));
  const max = Math.max(1, ...days.map((d) => d.count));
  const level = (count: number) => (count === 0 ? 0 : Math.min(4, Math.ceil((count / max) * 4)));
  const fills = [
    'var(--color-hover)',
    'color-mix(in oklch, var(--color-accent) 35%, var(--color-panel))',
    'color-mix(in oklch, var(--color-accent) 60%, var(--color-panel))',
    'color-mix(in oklch, var(--color-accent) 82%, var(--color-panel))',
    'var(--color-accent)',
  ];
  const { current } = streaks(days);
  const cell = 11;
  const gap = 3;
  // Month names over the first week of each month, as on GitHub, once the block is tall enough to read them.
  const roomy = block.h > 1;
  const head = roomy ? 16 : 0;
  const months: { x: number; label: string }[] = [];
  shownWeeks.forEach((week, x) => {
    const first = week[0];
    if (!first) return;
    const date = new Date(`${first.date}T00:00:00`);
    const prev = shownWeeks[x - 1]?.[0];
    if (prev && new Date(`${prev.date}T00:00:00`).getMonth() === date.getMonth()) return;
    if (x > shownWeeks.length - 3) return;
    months.push({ x: x * (cell + gap), label: date.toLocaleDateString(undefined, { month: 'short' }) });
  });
  return (
    <div className="flex h-full flex-col gap-2">
      <Title
        aside={
          hover
            ? `${hover.count} on ${new Date(`${hover.date}T00:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`
            : `${current} day streak`
        }
      >
        {block.title ?? `${formatCount(gh.contributions.total)} contributions in the last year`}
      </Title>
      <svg
        role="img"
        aria-label={`${gh.contributions.total} contributions in the last year`}
        viewBox={`0 -${head} ${shownWeeks.length * (cell + gap) - gap} ${7 * (cell + gap) - gap + head}`}
        preserveAspectRatio="xMidYMid meet"
        className="min-h-0 w-full flex-1"
        onMouseLeave={() => setHover(null)}
      >
        {roomy &&
          months.map((m) => (
            <text key={m.x} x={m.x} y={-5} className="fill-muted text-[10px]">
              {m.label}
            </text>
          ))}
        {shownWeeks.map((week, x) =>
          week.map((d) => {
            const y = new Date(`${d.date}T00:00:00`).getDay();
            return (
              <rect
                key={d.date}
                x={x * (cell + gap)}
                y={y * (cell + gap)}
                width={cell}
                height={cell}
                rx={2.5}
                fill={fills[level(d.count)]}
                className={hover?.date === d.date ? 'stroke-foreground/60' : ''}
                strokeWidth={1}
                onMouseEnter={() => setHover(d)}
              />
            );
          }),
        )}
      </svg>
      {roomy && (
        <span className="flex shrink-0 items-center justify-end gap-1 text-[11px] text-muted">
          Less
          {fills.map((f) => (
            <span key={f} className="size-2.5 rounded-[3px]" style={{ background: f }} />
          ))}
          More
        </span>
      )}
    </div>
  );
}

function RepoCardView({
  repo,
  onOpen,
  lines,
}: {
  repo: GitHubRepoCard;
  onOpen: (url: string) => void;
  /** Lines of description that fit. */
  lines: 1 | 2;
}) {
  return (
    <button
      type="button"
      onClick={() => onOpen(repo.url)}
      className="flex min-h-0 min-w-0 flex-col gap-1 rounded-lg border border-border px-3 py-2.5 text-left transition-colors duration-100 hover:border-border-strong hover:bg-hover/50"
    >
      <span className="flex items-center gap-1.5 font-medium">
        <span className="truncate">{repo.name}</span>
        {repo.private && <LockIcon className="size-3 shrink-0 text-faint" />}
      </span>
      {repo.description && (
        <span className={`text-xs text-muted ${lines === 1 ? 'truncate' : 'line-clamp-2'}`}>{repo.description}</span>
      )}
      <RepoMeta repo={repo} />
    </button>
  );
}

function RepoMeta({ repo }: { repo: GitHubRepoCard }) {
  return (
    <span className="mt-auto flex items-center gap-3 pt-0.5 text-[11px] text-muted tabular-nums">
      {repo.language && (
        <span className="flex min-w-0 items-center gap-1">
          <span
            className="size-2 shrink-0 rounded-full"
            style={{ background: repo.languageColor ?? languageColor(repo.language) }}
          />
          <span className="truncate">{repo.language}</span>
        </span>
      )}
      <span className="flex items-center gap-0.5">
        <StarIcon className="size-3" />
        {formatCount(repo.stars)}
      </span>
      {repo.forks > 0 && (
        <span className="flex items-center gap-0.5">
          <GitForkIcon className="size-3" />
          {formatCount(repo.forks)}
        </span>
      )}
    </span>
  );
}

function Pinned({ gh, block, editing }: BlockProps & { gh: GitHubProfile }) {
  const open = useOpen(editing);
  const repos = gh.pinned.length > 0 ? gh.pinned : gh.topRepos;
  const cols = Math.min(block.w, 3);
  // Rows grow to fill the block when there are few repositories.
  const rows = Math.max(1, Math.min([1, 1, 3][block.h] ?? 4, Math.ceil(repos.length / cols)));
  return (
    <div className="flex h-full flex-col gap-2.5">
      <Title aside={gh.pinned.length > 0 && gh.provider !== 'gitlab' ? null : 'most starred'}>
        {block.title ?? (gh.provider === 'gitlab' ? 'Projects' : 'Pinned')}
      </Title>
      {repos.length === 0 ? (
        <p className="text-xs text-muted">
          {gh.provider === 'gitlab'
            ? 'Your public GitLab projects show here.'
            : 'Pin repositories on your GitHub page and they show here.'}
        </p>
      ) : (
        <div
          className="grid min-h-0 flex-1 gap-2"
          style={{
            gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
            gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))`,
          }}
        >
          {repos.slice(0, cols * rows).map((r) => (
            <RepoCardView key={r.fullName} repo={r} onOpen={open} lines={rows > 2 || block.h === 1 ? 1 : 2} />
          ))}
        </div>
      )}
    </div>
  );
}

function ActiveRepos({ gh, block, editing }: BlockProps & { gh: GitHubProfile }) {
  const open = useOpen(editing);
  const most = Math.max(1, ...gh.active.map((a) => a.commits));
  const shown = gh.active.slice(0, block.h * 3 + (block.h - 1) * 2);
  return (
    <div className="flex h-full flex-col gap-2.5">
      <Title aside="commits this year">{block.title ?? 'Working on'}</Title>
      {shown.length === 0 && <p className="text-xs text-muted">No commits in the last year.</p>}
      <ul className="flex min-h-0 flex-col gap-1.5">
        {shown.map(({ repo, commits }) => (
          <li key={repo.fullName}>
            <button
              type="button"
              onClick={() => open(repo.url)}
              className="group flex w-full items-center gap-2 text-left"
              title={repo.fullName}
            >
              <span className="flex w-[40%] min-w-0 items-center gap-1 truncate text-[13px] group-hover:underline">
                <span className="truncate">{block.w >= 3 ? repo.fullName : repo.name}</span>
                {repo.private && <LockIcon className="size-3 shrink-0 text-faint" />}
              </span>
              <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-hover">
                <span className="block h-full rounded-full bg-accent" style={{ width: `${(commits / most) * 100}%` }} />
              </span>
              <span className="w-10 text-right text-xs text-muted tabular-nums">{formatCount(commits)}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Languages({ gh, block }: { gh: GitHubProfile; block: ProfileBlock }) {
  const total = gh.languages.reduce((sum, l) => sum + l.bytes, 0);
  if (total === 0)
    return (
      <div className="flex h-full flex-col gap-2.5">
        <Title>{block.title ?? 'Languages'}</Title>
        <p className="text-xs text-muted">No code in your own repositories yet.</p>
      </div>
    );
  const shown = gh.languages.slice(0, block.w * 3);
  return (
    <div className="flex h-full flex-col gap-3">
      <Title>{block.title ?? 'Languages'}</Title>
      <div className="flex h-2 shrink-0 gap-0.5 overflow-hidden rounded-full">
        {gh.languages.map((l) => (
          <span
            key={l.name}
            style={{ flexGrow: l.bytes, background: l.color ?? languageColor(l.name) }}
            title={`${l.name} ${((l.bytes / total) * 100).toFixed(1)}%`}
          />
        ))}
      </div>
      <ul
        className="grid gap-x-4 gap-y-1 text-xs"
        style={{ gridTemplateColumns: `repeat(${Math.min(block.w, 3)}, minmax(0, 1fr))` }}
      >
        {shown.map((l) => (
          <li key={l.name} className="flex min-w-0 items-center gap-1.5">
            <span className="size-2 shrink-0 rounded-full" style={{ background: l.color ?? languageColor(l.name) }} />
            <span className="truncate">{l.name}</span>
            <span className="ml-auto text-muted tabular-nums">{((l.bytes / total) * 100).toFixed(0)}%</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Orgs({ gh, block, editing }: BlockProps & { gh: GitHubProfile }) {
  const open = useOpen(editing);
  return (
    <div className="flex h-full flex-col gap-2.5">
      <Title aside={gh.orgs.length || null}>
        {block.title ?? (gh.provider === 'gitlab' ? 'Groups' : 'Organizations')}
      </Title>
      {gh.orgs.length === 0 && (
        <p className="text-xs text-muted">
          {gh.provider === 'gitlab' ? 'You belong to no group on GitLab.' : 'You belong to no organization on GitHub.'}
        </p>
      )}
      <div className="flex min-h-0 flex-wrap content-start gap-2 overflow-hidden">
        {gh.orgs.map((o) => (
          <button
            key={o.login}
            type="button"
            title={o.name ?? o.login}
            onClick={() => open(o.url)}
            className="flex items-center gap-2 rounded-lg border border-border py-1 pr-2.5 pl-1 transition-colors duration-100 hover:border-border-strong hover:bg-hover/50"
          >
            {o.avatarUrl ? (
              <img src={o.avatarUrl} alt="" className="size-6 squircle" draggable={false} />
            ) : (
              <span className="grid size-6 place-items-center bg-active squircle text-[11px] font-medium uppercase">
                {o.login[0]}
              </span>
            )}
            <span className="max-w-[10rem] truncate text-xs">{o.login}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

function RepoTile({ block, gh, editing }: BlockProps) {
  const open = useOpen(editing);
  const path = block.url;
  const known = useMemo(
    () =>
      path && gh
        ? [...gh.pinned, ...gh.topRepos, ...gh.active.map((a) => a.repo)].find((r) =>
            // A GitLab account's repositories are also named with their host, `gitlab.com/group/project`.
            [r.fullName, `${hostOf(gh.url)}/${r.fullName}`].some((name) => name.toLowerCase() === path.toLowerCase()),
          )
        : undefined,
    [gh, path],
  );
  const [fetched, setFetched] = useState<RepoOverview | null>(() => (path ? peek(`profile.repo.${path}`) : null));
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!path || known) return;
    let current = true;
    api.repoOverview(path).then(
      (r) => {
        if (!current) return;
        setFailed(false);
        // The README is left out: the tile never shows it, and the cache keeps small answers only.
        setFetched(keep(`profile.repo.${path}`, { ...r, readmeHtml: null }));
      },
      () => current && setFailed(true),
    );
    return () => {
      current = false;
    };
  }, [path, known]);

  if (!path)
    return <p className="grid h-full place-items-center text-xs text-muted">Pick a repository in the panel.</p>;
  const repo: GitHubRepoCard | null =
    known ??
    (fetched
      ? {
          name: fetched.path.split('/').pop() ?? fetched.path,
          fullName: fetched.path,
          description: fetched.description,
          url: fetched.url,
          stars: fetched.stars,
          forks: fetched.forks,
          language: fetched.languages[0]?.name ?? null,
          languageColor: null,
          private: fetched.private,
          pushedAt: fetched.pushedAt,
        }
      : null);
  if (!repo)
    return failed ? (
      <p className="grid h-full place-items-center text-xs text-muted">Could not read {path}.</p>
    ) : (
      <div className="flex h-full flex-col gap-2">
        <Skeleton className="h-4 w-28" />
        <Skeleton className="h-3 w-full" />
        <Skeleton className="mt-auto h-3 w-20" />
      </div>
    );
  return (
    <button type="button" onClick={() => open(repo.url)} className="flex h-full w-full flex-col gap-1.5 text-left">
      <span className="flex items-center gap-2">
        <BrandMark url="https://github.com" className="size-8" />
        {repo.private && <LockIcon className="ml-auto size-3.5 text-faint" />}
      </span>
      <span className="mt-1 truncate font-medium">{block.title ?? repo.name}</span>
      <span className="truncate font-mono text-[11px] text-faint">{repo.fullName}</span>
      {repo.description && (
        <span className={`text-xs text-muted ${block.h > 1 ? 'line-clamp-6' : 'line-clamp-1'}`}>
          {repo.description}
        </span>
      )}
      <RepoMeta repo={repo} />
    </button>
  );
}

/** Near-black logos (GitHub, X, Notion) take the text colour, so they show in dark mode too. */
function isDark(hex: string): boolean {
  const [r = 0, g = 0, b = 0] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.2;
}

/** A brand's logo in its colour on a tint of it, else the site's own icon, else a globe. */
export function BrandMark({ url, icon, className = '' }: { url: string; icon?: string | null; className?: string }) {
  const brand: SimpleIcon | null = brandOf(url);
  if (brand)
    return (
      <span
        className={`grid shrink-0 place-items-center squircle ${className}`}
        style={{
          background: isDark(brand.hex)
            ? 'var(--color-hover)'
            : `color-mix(in oklch, #${brand.hex} 14%, var(--color-panel))`,
        }}
      >
        <svg viewBox="0 0 24 24" className="size-[55%]" fill={isDark(brand.hex) ? 'currentColor' : `#${brand.hex}`}>
          <path d={brand.path} />
        </svg>
      </span>
    );
  if (icon)
    return (
      <span className={`grid shrink-0 place-items-center bg-hover squircle ${className}`}>
        <img src={icon} alt="" className="size-[60%] object-contain" draggable={false} />
      </span>
    );
  const Icon = url.startsWith('mailto:') ? EnvelopeSimpleIcon : GlobeIcon;
  return (
    <span className={`grid shrink-0 place-items-center bg-hover squircle text-muted ${className}`}>
      <Icon className="size-[50%]" />
    </span>
  );
}

/** What a brand's card offers (Follow, Listen, Book), as a small pill. */
function Call({ label }: { label: string }) {
  return (
    <span className="shrink-0 rounded-full border border-border-strong px-2.5 py-0.5 text-xs font-medium transition-colors duration-100 group-hover:bg-hover">
      {label}
    </span>
  );
}

/**
 * One link as a card, as on Bento: the site's mark, its title and address, what it offers (Follow, Listen), and the
 * page's own picture once the tile has room for it.
 */
function LinkTile({ block, editing }: BlockProps) {
  const open = useOpen(editing);
  if (!block.url)
    return (
      <div className="flex h-full flex-col justify-between">
        <span className="grid size-10 place-items-center bg-hover squircle text-muted">
          <GlobeIcon className="size-[18px]" />
        </span>
        <p className="text-xs text-muted">Add the link’s address in the panel.</p>
      </div>
    );
  const url = block.url;
  const host = shortUrl(url).split('/')[0] ?? shortUrl(url);
  const title = block.title ?? host;
  const call = callOf(url);
  const image = block.image;
  const tall = block.h > 1;
  const wide = block.w > 1;
  const mark = <BrandMark url={url} icon={block.icon} className={tall && wide ? 'size-11' : 'size-10'} />;
  const address = (
    <span className="flex min-w-0 items-center gap-1 text-xs text-muted">
      <span className="truncate">{shortUrl(url)}</span>
      <ArrowSquareOutIcon className="size-3 shrink-0 opacity-0 transition-opacity duration-100 group-hover:opacity-100" />
    </span>
  );

  let body;
  if (!tall && wide)
    body = (
      <span className="flex h-full gap-4">
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex items-start justify-between gap-2">
            {mark}
            {!image && call && <Call label={call} />}
          </span>
          <span className="mt-auto flex min-w-0 flex-col gap-0.5">
            <span className="line-clamp-1 font-medium">{title}</span>
            {!image && block.text ? <span className="line-clamp-1 text-xs text-muted">{block.text}</span> : address}
          </span>
        </span>
        {image && (
          <img
            src={image}
            alt=""
            draggable={false}
            onError={(e) => e.currentTarget.classList.add('invisible')}
            className="-my-1 -mr-1 aspect-[4/3] h-[calc(100%+0.5rem)] shrink-0 rounded-xl border border-border object-cover"
          />
        )}
      </span>
    );
  else if (tall && image)
    body = (
      <span className="flex h-full flex-col gap-3">
        <span className="flex items-start justify-between gap-2">
          {mark}
          {call && <Call label={call} />}
        </span>
        <span className="flex min-w-0 flex-col gap-1">
          <span className="line-clamp-2 text-[15px] leading-snug font-semibold tracking-[-0.01em]">{title}</span>
          {block.text && <span className="line-clamp-2 text-xs leading-relaxed text-muted">{block.text}</span>}
        </span>
        <img
          src={image}
          alt=""
          draggable={false}
          onError={(e) => e.currentTarget.classList.add('invisible')}
          className="min-h-0 w-full flex-1 rounded-xl border border-border object-cover"
        />
        {address}
      </span>
    );
  else if (tall)
    // No picture: the mark grows, and the words sit at the bottom, as a poster.
    body = (
      <span className="flex h-full flex-col">
        <span className="flex items-start justify-between gap-2">
          <BrandMark url={url} icon={block.icon} className="size-14" />
          {call && <Call label={call} />}
        </span>
        <span className="mt-auto flex min-w-0 flex-col gap-1">
          <span className="line-clamp-2 text-[18px] leading-snug font-semibold tracking-[-0.015em]">{title}</span>
          {block.text && <span className="line-clamp-3 text-[13px] leading-relaxed text-muted">{block.text}</span>}
          {address}
        </span>
      </span>
    );
  else
    body = (
      <span className="flex h-full flex-col">
        <span className="flex items-start justify-between gap-2">
          {mark}
          {call && <Call label={call} />}
        </span>
        <span className="mt-auto flex min-w-0 flex-col gap-0.5">
          <span className="line-clamp-2 leading-snug font-medium">{title}</span>
          <span className="truncate text-xs text-muted">{host}</span>
        </span>
      </span>
    );
  return (
    <button type="button" onClick={() => open(url)} className="group block size-full text-left">
      {body}
    </button>
  );
}

/** Buttons one above the other, as Linktree. */
function LinkList({ block, editing }: BlockProps) {
  const open = useOpen(editing);
  return (
    <div className="flex h-full flex-col gap-2.5">
      {block.title && <Title>{block.title}</Title>}
      {block.links.length === 0 && <p className="text-xs text-muted">Add links in the panel.</p>}
      <ul className="-mx-1 flex min-h-0 flex-col gap-2 overflow-y-auto px-1">
        {block.links.map((l) => (
          <li key={l.id}>
            <button
              type="button"
              onClick={() => open(l.url)}
              className="relative flex h-10 w-full items-center justify-center rounded-lg border border-border-strong px-12 font-medium transition-[background-color,transform] duration-100 hover:bg-hover active:scale-[0.99]"
            >
              <BrandMark url={l.url} icon={l.icon} className="absolute left-1.5 size-7" />
              <span className="truncate">{l.label || shortUrl(l.url)}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The accounts as brand marks: a cluster on a small tile, a row on a wide one, a list with names on a large one. */
function Socials({ block, gh, editing }: BlockProps) {
  const open = useOpen(editing);
  const links = [
    ...(gh ? githubSocials(gh) : []),
    ...block.links.map((l) => ({ label: l.label || shortUrl(l.url), url: l.url })),
  ];
  const seen = new Set<string>();
  const unique = links.filter((l) => !seen.has(l.url) && seen.add(l.url));
  const iconOf = (url: string) => block.links.find((b) => b.url === url)?.icon;
  if (unique.length === 0)
    return (
      <div className="flex h-full flex-col justify-between">
        <Title>{block.title ?? 'Elsewhere'}</Title>
        <p className="text-xs text-muted">Add your accounts in the panel.</p>
      </div>
    );
  if (block.h > 1 && block.w > 1)
    return (
      <div className="flex h-full flex-col gap-2">
        <Title aside={unique.length}>{block.title ?? 'Elsewhere'}</Title>
        <ul className="-mx-2 flex min-h-0 flex-col overflow-y-auto">
          {unique.map((l) => {
            const call = callOf(l.url);
            return (
              <li key={l.url}>
                <button
                  type="button"
                  onClick={() => open(l.url)}
                  className="group flex w-full items-center gap-3 rounded-lg px-2 py-1.5 text-left transition-colors duration-100 hover:bg-hover"
                >
                  <BrandMark url={l.url} icon={iconOf(l.url)} className="size-8" />
                  <span className="flex min-w-0 flex-1 flex-col leading-tight">
                    <span className="truncate text-[13px] font-medium">{l.label}</span>
                    <span className="truncate text-[11px] text-muted">{shortUrl(l.url).split('/')[0]}</span>
                  </span>
                  {call && <span className="shrink-0 text-xs text-muted group-hover:text-foreground">{call}</span>}
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    );
  const small = block.w === 1;
  const max = small ? 4 : block.w * 3;
  const shown = unique.slice(0, unique.length > max ? max - 1 : max);
  const more = unique.length - shown.length;
  return (
    <div className="flex h-full flex-col gap-3">
      {!small && <Title>{block.title ?? 'Elsewhere'}</Title>}
      <div
        className={`grid min-h-0 flex-1 place-content-center gap-2.5 ${small ? 'grid-cols-2' : ''}`}
        style={
          small ? undefined : { gridTemplateColumns: `repeat(${Math.min(shown.length + (more ? 1 : 0), max)}, auto)` }
        }
      >
        {shown.map((l) => (
          <button
            key={l.url}
            type="button"
            title={l.label}
            aria-label={l.label}
            onClick={() => open(l.url)}
            className="rounded-[14px] transition-transform duration-150 ease-[var(--ease-out-soft)] hover:-translate-y-0.5 focus-visible:outline-2 focus-visible:outline-accent"
          >
            <BrandMark url={l.url} icon={iconOf(l.url)} className={small ? 'size-12' : 'size-11'} />
          </button>
        ))}
        {more > 0 && (
          <span
            className={`grid place-items-center bg-hover squircle text-xs font-medium text-muted tabular-nums ${small ? 'size-12' : 'size-11'}`}
          >
            +{more}
          </span>
        )}
      </div>
    </div>
  );
}

function Note({ block }: { block: ProfileBlock }) {
  return (
    <div className="flex h-full flex-col gap-2">
      {block.title && <Title>{block.title}</Title>}
      {block.text ? (
        <Markdown text={block.text} className="profile-note min-h-0 overflow-y-auto" />
      ) : (
        <p className="text-xs text-muted">Write the note in the panel.</p>
      )}
    </div>
  );
}

function SectionTitle({ block }: { block: ProfileBlock }) {
  return (
    <h2 className="flex h-full items-end pb-1 text-base font-semibold tracking-[-0.01em]">
      {block.text ?? block.title ?? 'Section'}
    </h2>
  );
}

function ImageTile({ block, editing }: BlockProps) {
  const open = useOpen(editing);
  const target = block.links[0]?.url;
  if (!block.url)
    return <p className="grid h-full place-items-center text-xs text-muted">Add the image’s address in the panel.</p>;
  return (
    <button
      type="button"
      disabled={!target}
      onClick={() => target && open(target)}
      className="group relative block size-full overflow-hidden"
    >
      <img src={block.url} alt={block.title ?? ''} className="size-full object-cover" draggable={false} />
      {block.title && (
        <span className="absolute bottom-2 left-2 max-w-[calc(100%-1rem)] truncate rounded-md bg-black/55 px-2 py-1 text-xs text-white backdrop-blur">
          {block.title}
        </span>
      )}
    </button>
  );
}

function Location({ block, profile, gh }: BlockProps) {
  const [now, setNow] = useState(() => new Date());
  useInterval(() => setNow(new Date()), 30_000);
  const place = block.text ?? profile.location ?? gh?.location ?? null;
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const offset = -now.getTimezoneOffset() / 60;
  return (
    <div className="flex h-full flex-col">
      <span className="grid size-9 place-items-center bg-hover squircle text-muted">
        <MapPinIcon className="size-4" />
      </span>
      <span className="mt-auto truncate font-medium">{place ?? 'Somewhere'}</span>
      <span className="flex items-baseline gap-1.5 text-xs text-muted tabular-nums">
        <span className="text-[15px] font-medium text-foreground">
          {now.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}
        </span>
        <span className="truncate" title={zone}>
          UTC{offset >= 0 ? '+' : ''}
          {offset}
        </span>
      </span>
    </div>
  );
}

/** A QR code in the text colour, drawn as SVG squares. */
function Qr({ block, gh }: BlockProps) {
  const target = block.url ?? gh?.url ?? null;
  const qr = useMemo(() => (target ? encode(target, { border: 0, ecc: 'M' }) : null), [target]);
  if (!target || !qr)
    return <p className="grid h-full place-items-center text-xs text-muted">Add the link to encode in the panel.</p>;
  const cells: string[] = [];
  qr.data.forEach((row, y) =>
    row.forEach((on, x) => {
      if (on) cells.push(`M${x} ${y}h1v1h-1z`);
    }),
  );
  return (
    <div className="flex h-full flex-col items-center gap-2">
      <div className="flex min-h-0 w-full flex-1 justify-center">
        <svg
          role="img"
          aria-label={`QR code for ${target}`}
          viewBox={`-1 -1 ${qr.size + 2} ${qr.size + 2}`}
          className="aspect-square h-full max-w-full rounded-md bg-white text-black"
          shapeRendering="crispEdges"
        >
          <path d={cells.join('')} fill="currentColor" />
        </svg>
      </div>
      <span className="max-w-full shrink-0 truncate text-[11px] text-muted">{block.title ?? shortUrl(target)}</span>
    </div>
  );
}

function Projects({ block, projects, onOpenProject, editing }: BlockProps) {
  const rows = block.h * 3;
  const cols = Math.min(block.w, 2);
  return (
    <div className="flex h-full flex-col gap-2.5">
      <Title aside={projects.length || null}>{block.title ?? 'Projects'}</Title>
      {projects.length === 0 && <p className="text-xs text-muted">No projects in AVA yet.</p>}
      <ul className="grid min-h-0 gap-x-4 gap-y-1.5" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
        {projects.slice(0, rows * cols).map((p) => {
          const started = p.tasks.filter((t) => isStarted(p, t.status) && !t.archived).length;
          return (
            <li key={p.id}>
              <button
                type="button"
                onClick={() => !editing && onOpenProject(p.id)}
                className="group flex w-full items-center gap-2 text-left"
              >
                <ProjectLogo project={p} className="size-6 bg-active text-[11px]" />
                <span className="truncate text-[13px] group-hover:underline">{p.name}</span>
                <span className="ml-auto shrink-0 text-[11px] text-muted tabular-nums">
                  {started > 0 ? `${started} in progress` : `${p.services.length} services`}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function hours(seconds: number): string {
  if (seconds < 60) return '0 min';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return h > 0 ? `${h} h ${String(m).padStart(2, '0')}` : `${m} min`;
}

/** The time spent in AVA over every project, a bar a day. */
function Time({ block, projects }: BlockProps) {
  const count = block.w >= 3 ? 30 : 14;
  const days = Array.from({ length: count }, (_, i) => {
    const date = new Date();
    date.setDate(date.getDate() - (count - 1 - i));
    const day = localDay(date);
    return { day, seconds: projects.reduce((sum, p) => sum + (p.time?.[day] ?? 0), 0) };
  });
  const week = days.slice(-7).reduce((sum, d) => sum + d.seconds, 0);
  const most = Math.max(1, ...days.map((d) => d.seconds));
  return (
    <div className="flex h-full flex-col gap-2">
      <Title aside={`${hours(week)} this week`}>{block.title ?? 'Time in AVA'}</Title>
      <div
        className="flex min-h-0 flex-1 items-end gap-[3px]"
        role="img"
        aria-label={`Time per day over ${count} days`}
      >
        {days.map((d) => (
          <span
            key={d.day}
            title={`${d.day}: ${hours(d.seconds)}`}
            className={`flex-1 rounded-sm ${d.seconds > 0 ? 'bg-accent' : 'bg-hover'}`}
            style={{ height: `${Math.max(6, (d.seconds / most) * 100)}%` }}
          />
        ))}
      </div>
    </div>
  );
}

/** The host of an account's page, `gitlab.com`. */
const hostOf = (url: string) => /^https?:\/\/([^/]+)/.exec(url)?.[1] ?? '';
