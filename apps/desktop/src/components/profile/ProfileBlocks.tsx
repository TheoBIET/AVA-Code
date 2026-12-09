import { openUrl } from '@tauri-apps/plugin-opener';
import DOMPurify from 'dompurify';
import { ExternalLink, GitFork, Globe, Lock, Mail, MapPin, Star } from 'lucide-react';
import { Marked } from 'marked';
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
import { brandOf, githubSocials, shortUrl, streaks } from '@/lib/profile';
import { isStarted } from '@/lib/tasks';
import { localDay } from '@/lib/timeTracking';

import { ProjectLogo } from '../ProjectLogo';
import { Skeleton } from '../Skeleton';
import { useInterval } from '../statusbar/Segment';

export type BlockProps = {
  block: ProfileBlock;
  /** `null` while loading or without a linked account. */
  gh: GitHubProfile | null;
  /** Whether a GitHub account is linked (its data may still be loading). */
  linked: boolean;
  profile: Profile;
  projects: Project[];
  onOpenProject: (id: string) => void;
  onConnect: () => void;
  /** Links do not open while the page is being arranged. */
  editing: boolean;
};

/** Opens a link, unless the page is being arranged. */
function useOpen(editing: boolean) {
  return (url: string) => {
    if (!editing) void openUrl(url);
  };
}

export function BlockBody(props: BlockProps) {
  switch (props.block.kind) {
    case 'stats':
      return <GitHubOnly {...props}>{(gh) => <Stats gh={gh} block={props.block} />}</GitHubOnly>;
    case 'contributions':
      return <GitHubOnly {...props}>{(gh) => <Contributions gh={gh} block={props.block} />}</GitHubOnly>;
    case 'pinned':
      return <GitHubOnly {...props}>{(gh) => <Pinned {...props} gh={gh} />}</GitHubOnly>;
    case 'activeRepos':
      return <GitHubOnly {...props}>{(gh) => <ActiveRepos {...props} gh={gh} />}</GitHubOnly>;
    case 'languages':
      return <GitHubOnly {...props}>{(gh) => <Languages gh={gh} block={props.block} />}</GitHubOnly>;
    case 'orgs':
      return <GitHubOnly {...props}>{(gh) => <Orgs {...props} gh={gh} />}</GitHubOnly>;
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
  }
}

/** The small title at the top of a block. */
function Title({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  return (
    <h3 className="flex shrink-0 items-baseline gap-2 text-xs font-medium text-muted">
      <span className="truncate">{children}</span>
      {aside && <span className="ml-auto shrink-0 font-normal text-faint tabular-nums">{aside}</span>}
    </h3>
  );
}

function GitHubOnly({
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
      <p className="text-xs text-muted">{block.title ?? 'This block'} reads your GitHub account.</p>
      <button type="button" onClick={onConnect} className="text-xs font-medium text-accent hover:underline">
        Link GitHub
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
    { label: 'Repositories', value: formatCount(gh.repositories), hint: `${gh.gists} gists` },
    { label: 'Pull requests', value: formatCount(gh.contributions.pullRequests), hint: 'opened this year' },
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
        viewBox={`0 0 ${shownWeeks.length * (cell + gap) - gap} ${7 * (cell + gap) - gap}`}
        preserveAspectRatio="xMidYMid meet"
        className="min-h-0 w-full flex-1"
        onMouseLeave={() => setHover(null)}
      >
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
                onMouseEnter={() => setHover(d)}
              />
            );
          }),
        )}
      </svg>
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
        {repo.private && <Lock className="size-3 shrink-0 text-faint" />}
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
            style={{ background: repo.languageColor ?? 'var(--color-faint)' }}
          />
          <span className="truncate">{repo.language}</span>
        </span>
      )}
      <span className="flex items-center gap-0.5">
        <Star className="size-3" />
        {formatCount(repo.stars)}
      </span>
      {repo.forks > 0 && (
        <span className="flex items-center gap-0.5">
          <GitFork className="size-3" />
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
      <Title aside={gh.pinned.length > 0 ? null : 'most starred'}>{block.title ?? 'Pinned'}</Title>
      {repos.length === 0 ? (
        <p className="text-xs text-muted">Pin repositories on your GitHub page and they show here.</p>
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
                {repo.private && <Lock className="size-3 shrink-0 text-faint" />}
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
            style={{ flexGrow: l.bytes, background: l.color ?? 'var(--color-faint)' }}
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
            <span className="size-2 shrink-0 rounded-full" style={{ background: l.color ?? 'var(--color-faint)' }} />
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
      <Title aside={gh.orgs.length || null}>{block.title ?? 'Organizations'}</Title>
      {gh.orgs.length === 0 && <p className="text-xs text-muted">You belong to no organization on GitHub.</p>}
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
        ? [...gh.pinned, ...gh.topRepos, ...gh.active.map((a) => a.repo)].find(
            (r) => r.fullName.toLowerCase() === path.toLowerCase(),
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
        {repo.private && <Lock className="ml-auto size-3.5 text-faint" />}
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
  const Icon = url.startsWith('mailto:') ? Mail : Globe;
  return (
    <span className={`grid shrink-0 place-items-center bg-hover squircle text-muted ${className}`}>
      <Icon className="size-[50%]" />
    </span>
  );
}

function LinkTile({ block, editing }: BlockProps) {
  const open = useOpen(editing);
  if (!block.url)
    return <p className="grid h-full place-items-center text-xs text-muted">Add the link’s address in the panel.</p>;
  const url = block.url;
  const wide = block.w > 1 && block.h === 1;
  return (
    <button
      type="button"
      onClick={() => open(url)}
      className={`group flex h-full w-full text-left ${wide ? 'items-center gap-4' : 'flex-col gap-2'}`}
    >
      <BrandMark url={url} icon={block.icon} className={block.h > 1 ? 'size-12' : 'size-10'} />
      <span className={`flex min-w-0 flex-col ${wide ? '' : 'mt-auto'}`}>
        <span className="truncate font-medium">{block.title ?? shortUrl(url)}</span>
        <span className="flex items-center gap-1 truncate text-xs text-muted">
          <span className="truncate">{shortUrl(url)}</span>
          <ExternalLink className="size-3 shrink-0 opacity-0 transition-opacity duration-100 group-hover:opacity-100" />
        </span>
      </span>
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

function Socials({ block, gh, editing }: BlockProps) {
  const open = useOpen(editing);
  const links = [...(gh ? githubSocials(gh) : []), ...block.links.map((l) => ({ label: l.label, url: l.url }))];
  const seen = new Set<string>();
  const unique = links.filter((l) => !seen.has(l.url) && seen.add(l.url));
  return (
    <div className="flex h-full flex-col gap-2.5">
      <Title>{block.title ?? 'Elsewhere'}</Title>
      <div className="flex min-h-0 flex-wrap content-start gap-2 overflow-hidden">
        {unique.map((l) => (
          <button key={l.url} type="button" title={l.label} aria-label={l.label} onClick={() => open(l.url)}>
            <BrandMark
              url={l.url}
              icon={block.links.find((b) => b.url === l.url)?.icon}
              className="size-9 transition-transform duration-100 hover:-translate-y-0.5"
            />
          </button>
        ))}
        {unique.length === 0 && <p className="text-xs text-muted">Add your accounts in the panel.</p>}
      </div>
    </div>
  );
}

const marked = new Marked({ gfm: true, breaks: true });

/** Markdown as the README shows it: sanitised, links opened in the browser. */
export function Markdown({ text, className = '' }: { text: string; className?: string }) {
  const html = useMemo(() => DOMPurify.sanitize(marked.parse(text, { async: false })), [text]);
  return (
    <div
      className={`readme ${className}`}
      onClick={(e) => {
        const link = e.target instanceof Element ? e.target.closest('a') : null;
        if (!link) return;
        e.preventDefault();
        const href = link.getAttribute('href');
        if (href && /^(https?:|mailto:)/.test(href)) void openUrl(href);
      }}
      // Sanitised by DOMPurify.
      dangerouslySetInnerHTML={{ __html: html }}
    />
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
        <MapPin className="size-4" />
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
          const started = p.tasks.filter((t) => isStarted(t.status) && !t.archived).length;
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
