import {
  ArchiveIcon,
  ArrowClockwiseIcon,
  EyeIcon,
  GitForkIcon,
  GitPullRequestIcon,
  GlobeIcon,
  LockIcon,
  RecordIcon,
  ScalesIcon,
  StarIcon,
  TagIcon,
} from '@getnothing/icons';
import { openUrl } from '@tauri-apps/plugin-opener';
import { type MouseEvent, useCallback, useEffect, useMemo, useState } from 'react';

import {
  type ProfileReadme,
  type RepoOverview,
  type RepoProvider,
  type RepoSummary,
  api,
  errorMessage,
} from '@/lib/api';
import { changeNoun, commonForge, forgeName, forgeOfProvider } from '@/lib/forge';
import { formatCount } from '@/lib/format';
import { timeAgo } from '@/lib/time';

import { ProviderMark, providerName } from './GitLabMark';
import { Roll } from './Motion';
import { PLATE } from './Plates';

/** Overviews are kept for the session and read again after ten minutes, or on demand. */
const cache = new Map<string, { at: number; value: RepoOverview }>();
const STALE = 10 * 60_000;

export type RepoState = {
  overview: RepoOverview | null;
  error: string | null;
  loading: boolean;
  syncedAt: number | null;
  reload: () => void;
};

export function useRepoOverview(path: string | null): RepoState {
  const cached = path ? cache.get(path) : undefined;
  const [state, setState] = useState<{ path: string | null; value: RepoOverview | null; at: number | null }>({
    path,
    value: cached?.value ?? null,
    at: cached?.at ?? null,
  });
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(
    async (force: boolean) => {
      if (!path) return;
      const hit = cache.get(path);
      if (hit) setState({ path, value: hit.value, at: hit.at });
      if (!force && hit && Date.now() - hit.at < STALE) return;
      setLoading(true);
      try {
        const value = await api.repoOverview(path);
        const at = Date.now();
        cache.set(path, { at, value });
        setState({ path, value, at });
        setError(null);
        // GitHub computes the weekly counts on first request: ask again once it has had a moment.
        if (value.activity === null) {
          setTimeout(() => {
            cache.delete(path);
            void api.repoOverview(path).then((v) => {
              cache.set(path, { at: Date.now(), value: v });
              setState((s) => (s.path === path ? { path, value: v, at: Date.now() } : s));
            });
          }, 4000);
        }
      } catch (e) {
        setError(errorMessage(e));
      } finally {
        setLoading(false);
      }
    },
    [path],
  );

  useEffect(() => {
    void load(false);
  }, [load]);

  const current = state.path === path;
  return {
    overview: current ? state.value : null,
    error,
    loading,
    syncedAt: current ? state.at : null,
    reload: () => void load(true),
  };
}

/** A repository's pages on its host: GitHub's paths, or GitLab's (`/-/merge_requests`, `/-/tags/…`). */
export function repoPages(repo: { provider?: RepoProvider; url: string }) {
  const gitlab = repo.provider === 'gitlab';
  const at = (github: string, gitlabPath: string) => `${repo.url}/${gitlab ? gitlabPath : github}`;
  return {
    pulls: at('pulls', '-/merge_requests'),
    issues: at('issues', '-/issues'),
    stars: at('stargazers', '-/starrers'),
    forks: at('forks', '-/forks'),
    watchers: at('watchers', ''),
    releases: at('releases', '-/releases'),
    tag: (tag: string) => at(`releases/tag/${encodeURIComponent(tag)}`, `-/tags/${encodeURIComponent(tag)}`),
    contributors: (branch: string) => at('graphs/contributors', `-/graphs/${branch}`),
    commits: (branch: string) => at(`commits/${branch}`, `-/commits/${branch}`),
    blob: (branch: string, path: string) => at(`blob/${branch}/${path}`, `-/blob/${branch}/${path}`),
    /** A topic's page: GitHub's, or the instance's explore page. */
    topic: (topic: string) =>
      gitlab
        ? `${new URL(repo.url).origin}/explore/projects/topics/${encodeURIComponent(topic)}`
        : `https://github.com/topics/${topic}`,
  };
}

/** The numbers and links under the project's name: one quiet row, each a link to its page on GitHub (or GitLab). */
export function RepoStats({
  repo,
  state,
  onBrowse,
  website = null,
}: {
  repo: RepoOverview;
  state: RepoState;
  /** The project's own website, shown already: the repository's homepage is not repeated when it is the same. */
  website?: string | null;
  /** Opens a page in AVA's built-in browser. */
  onBrowse?: (url: string, title: string) => void;
}) {
  const site = (url: string, title: string) => (onBrowse ? () => onBrowse(url, title) : () => void openUrl(url));
  const pages = repoPages(repo);
  const host = providerName(repo.provider);
  const requests = repo.provider === 'gitlab' ? 'Merge requests' : 'Pull requests';
  const items: { icon: typeof StarIcon; label: string; title: string; href: string }[] = [
    { icon: GitPullRequestIcon, label: requests, title: requests, href: pages.pulls },
  ];
  return (
    <div className="contents">
      <Chip href={repo.url} title={`Open ${repo.path} on ${host}`}>
        <ProviderMark provider={repo.provider} className="size-3.5" />
        <span className="font-mono text-[11.5px]">{repo.path}</span>
        {repo.private && <LockIcon className="size-3.5" title="Private" />}
        {repo.archived && <ArchiveIcon className="size-3.5" title="Archived" />}
      </Chip>
      {items.map(({ icon: Icon, label, title, href }) => (
        <Chip key={title} href={href} title={title}>
          <Icon className="size-3.5" />
          <span className="num">{label}</span>
        </Chip>
      ))}
      {repo.pages && (
        <Chip href={repo.pages} title="Open its GitHub Pages site in AVA" onClick={site(repo.pages, 'GitHub Pages')}>
          <GlobeIcon className="size-3.5" />
          GitHub Pages
        </Chip>
      )}
      {repo.homepage && repo.homepage !== repo.pages && siteKey(repo.homepage) !== siteKey(website) && (
        <Chip href={repo.homepage} title={`Open ${repo.homepage} in AVA`} onClick={site(repo.homepage, 'Website')}>
          <GlobeIcon className="size-3.5" />
          <span className="max-w-48 truncate">{repo.homepage.replace(/^https?:\/\//, '').replace(/\/$/, '')}</span>
        </Chip>
      )}
      {repo.license && (
        <Chip href={pages.blob(repo.defaultBranch, 'LICENSE')} title="License">
          <ScalesIcon className="size-3.5" />
          {repo.license}
        </Chip>
      )}
      <span className="flex items-center gap-1 text-faint">
        {repo.pushedAt && <>Pushed {timeAgo(repo.pushedAt)}</>}
        <button
          type="button"
          title={state.syncedAt ? `Synced with ${host} ${timeAgo(new Date(state.syncedAt).toISOString())}` : 'Sync'}
          aria-label={`Sync with ${host}`}
          onClick={state.reload}
          className="grid size-5 place-items-center rounded-chip text-faint transition-colors duration-[120ms] hover:bg-hover hover:text-foreground"
        >
          <ArrowClockwiseIcon className={`size-3.5 ${state.loading ? 'animate-spin' : ''}`} />
        </button>
      </span>
    </div>
  );
}

/** `https://www.acme.dev/` and `acme.dev` are one site. */
const siteKey = (url: string | null) =>
  url
    ?.replace(/^https?:\/\/(www\.)?/, '')
    .replace(/\/$/, '')
    .toLowerCase() ?? null;

function Chip({
  href,
  title,
  children,
  onClick,
}: {
  href: string;
  title: string;
  children: React.ReactNode;
  onClick?: () => void;
}) {
  return (
    <button
      type="button"
      title={title}
      onClick={onClick ?? (() => void openUrl(href))}
      className="-mx-1 flex h-6 items-center gap-1.5 rounded-chip px-1 transition-colors duration-[120ms] hover:bg-hover hover:text-foreground"
    >
      {children}
    </button>
  );
}

export function Topics({ topics, repo }: { topics: string[]; repo?: { provider?: RepoProvider; url: string } }) {
  if (topics.length === 0) return null;
  const page = repo ? repoPages(repo).topic : (t: string) => `https://github.com/topics/${t}`;
  return (
    <div className="flex flex-wrap gap-1.5">
      {topics.map((t) => (
        <button
          key={t}
          type="button"
          onClick={() => void openUrl(page(t))}
          className="flex h-[22px] items-center rounded-chip bg-hover px-[7px] text-xs text-muted transition-colors duration-[120ms] hover:bg-active hover:text-foreground"
        >
          {t}
        </button>
      ))}
    </div>
  );
}

/** What a README needs: its HTML, and where it is, for its relative links (a repository's, or an account's profile). */
type ReadmeSource = Pick<RepoOverview, 'path' | 'url' | 'defaultBranch' | 'readmePath'> & {
  readmeHtml: string | null;
  /** GitHub when absent (an account's profile). */
  provider?: RepoProvider;
};

/** The README as GitHub renders it, cleaned of anything active, with its relative links pointed at GitHub. */
export function Readme({ repo }: { repo: ReadmeSource }) {
  const html = useMemo(() => (repo.readmeHtml ? clean(repo.readmeHtml, repo) : null), [repo]);
  if (!html) return null;

  function onClick(event: MouseEvent) {
    const link = event.target instanceof Element ? event.target.closest('a') : null;
    if (!link) return;
    event.preventDefault();
    const href = link.getAttribute('href') ?? '';
    if (href.startsWith('#')) {
      const id = decodeURIComponent(href.slice(1));
      event.currentTarget
        .querySelector(`[id="user-content-${CSS.escape(id)}"], [id="${CSS.escape(id)}"]`)
        ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else if (/^https?:/.test(href)) void openUrl(href);
  }

  return (
    <article
      className="readme"
      onClick={onClick}
      // Sanitised by `clean`: no scripts, frames, forms, styles or event handlers survive.
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

function clean(source: string, repo: ReadmeSource): string {
  const doc = new DOMParser().parseFromString(source, 'text/html');
  doc
    .querySelectorAll('script, style, iframe, object, embed, form, link, meta, base, frame, frameset')
    .forEach((e) => e.remove());
  // GitHub puts a heading's id on the permalink next to it: move it to the heading, so the table of contents works.
  doc.querySelectorAll('a.anchor').forEach((anchor) => {
    const heading =
      anchor.closest('.markdown-heading')?.querySelector('h1, h2, h3, h4, h5, h6') ??
      anchor.closest('h1, h2, h3, h4, h5, h6');
    if (heading && anchor.id && !heading.id) heading.id = anchor.id;
    anchor.remove();
  });
  const dir = repo.readmePath?.includes('/') ? repo.readmePath.replace(/\/[^/]*$/, '/') : '';
  const absolute = (url: string, raw: boolean) => {
    if (/^(https?:|mailto:|#|data:image\/)/i.test(url)) return url;
    if (/^[a-z]+:/i.test(url)) return null;
    const path = url.startsWith('/') ? url.slice(1) : dir + url;
    if (repo.provider === 'gitlab') return `${repo.url}/-/${raw ? 'raw' : 'blob'}/${repo.defaultBranch}/${path}`;
    if (repo.provider === 'githubEnterprise')
      return `${repo.url}/${raw ? 'raw' : 'blob'}/${repo.defaultBranch}/${path}`;
    return raw
      ? `https://raw.githubusercontent.com/${repo.path}/${repo.defaultBranch}/${path}`
      : `${repo.url}/blob/${repo.defaultBranch}/${path}`;
  };
  doc.body.querySelectorAll('*').forEach((el) => {
    for (const attr of [...el.attributes]) {
      if (attr.name.startsWith('on') || attr.name === 'style' || attr.name === 'srcdoc') el.removeAttribute(attr.name);
    }
    if (el instanceof HTMLAnchorElement) {
      const href = absolute(el.getAttribute('href') ?? '', false);
      if (href) el.setAttribute('href', href);
      else el.removeAttribute('href');
    }
    if (el instanceof HTMLImageElement || el instanceof HTMLSourceElement) {
      for (const name of ['src', 'srcset']) {
        const value = el.getAttribute(name);
        if (!value) continue;
        const next = absolute(value, true);
        if (next) el.setAttribute(name, next);
        else el.removeAttribute(name);
      }
      el.setAttribute('loading', 'lazy');
    }
  });
  return doc.body.innerHTML;
}

/** A side card: a small title, then its content. */
export function Card({
  title,
  aside,
  children,
}: {
  title: string;
  aside?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className={`${PLATE} flex flex-col gap-3 px-4 py-3.5`}>
      <h3 className="flex items-baseline gap-2 text-xs text-muted">
        {title}
        {aside && <span className="ml-auto font-normal text-faint">{aside}</span>}
      </h3>
      {children}
    </section>
  );
}

/** The repository's figures as tiles: stars, forks, watchers, open issues. */
export function RepoNumbers({ repo }: { repo: RepoOverview }) {
  const pages = repoPages(repo);
  const host = providerName(repo.provider);
  return (
    <NumberTiles
      host={host}
      tiles={[
        { icon: StarIcon, label: 'Stars', value: repo.stars, href: pages.stars },
        { icon: GitForkIcon, label: 'Forks', value: repo.forks, href: pages.forks },
        // GitLab does not count watchers: its tile is left out.
        ...(repo.provider === 'gitlab'
          ? []
          : [{ icon: EyeIcon, label: 'Watching', value: repo.watchers, href: pages.watchers }]),
        { icon: RecordIcon, label: 'Open issues', value: repo.openIssues, href: pages.issues },
      ]}
    />
  );
}

type Tile = { icon: typeof StarIcon; label: string; value: number; href: string; title?: string };

function NumberTiles({ tiles, host = 'GitHub' }: { tiles: Tile[]; host?: string }) {
  return (
    <div className="grid grid-cols-2 gap-2">
      {tiles.map(({ icon: Icon, label, value, href, title }) => (
        <button
          key={label}
          type="button"
          title={title ?? `${value} ${label.toLowerCase()} on ${host}`}
          onClick={() => void openUrl(href)}
          className={`${PLATE} plate-lift group/tile flex flex-col items-start gap-1 px-3.5 py-3 text-left`}
        >
          <span className="flex items-center gap-1.5 text-[11px] text-muted">
            <Icon className="size-3.5 text-faint transition-colors duration-[120ms] group-hover/tile:text-muted" />
            {label}
          </span>
          <Roll value={formatCount(value)} className="text-[17px] leading-6 font-semibold" />
        </button>
      ))}
    </div>
  );
}

/** Commits per week over a year: one bar a week, the hovered week named below. */
export function Activity({ repo }: { repo: RepoOverview }) {
  const [hover, setHover] = useState<number | null>(null);
  const weeks = repo.activity;
  if (weeks === null) {
    return (
      <Card title="Activity">
        <p className="text-xs text-muted">
          {repo.provider === 'gitlab' ? 'GitLab' : 'GitHub'} is counting the commits; they show in a moment.
        </p>
      </Card>
    );
  }
  const max = Math.max(1, ...weeks.map((w) => w.total));
  const total = weeks.reduce((sum, w) => sum + w.total, 0);
  const recent = weeks.slice(-4).reduce((sum, w) => sum + w.total, 0);
  const shown = hover === null ? null : weeks[hover];
  return (
    <Card
      title="Activity"
      aside={
        <>
          <Roll value={formatCount(total)} /> commits this year
        </>
      }
    >
      <figure className="flex flex-col gap-2">
        <div
          role="img"
          aria-label={`${total} commits over the last 52 weeks, ${recent} in the last 4.`}
          className="flex h-14 items-end gap-px"
          onMouseLeave={() => setHover(null)}
        >
          {weeks.map((w, i) => (
            <span key={w.week} onMouseEnter={() => setHover(i)} className="flex h-full flex-1 items-end">
              <span
                className={`draw-y w-full rounded-t-[2px] ${barColor(w.total, hover === i)} ${hover !== null && hover !== i ? 'opacity-45' : ''}`}
                style={{
                  height: w.total ? `${Math.max(8, (w.total / max) * 100)}%` : 2,
                  // The year draws in from the left in under a second.
                  '--draw-i': i / 3,
                }}
              />
            </span>
          ))}
        </div>
        <figcaption className="flex justify-between text-[11px] text-faint tabular-nums">
          {shown ? (
            <span className="text-muted">
              Week of {weekLabel(shown.week)}: {shown.total} {shown.total === 1 ? 'commit' : 'commits'}
            </span>
          ) : (
            <>
              <span>{weeks[0] ? weekLabel(weeks[0].week) : ''}</span>
              <span>{recent} in the last 4 weeks</span>
            </>
          )}
        </figcaption>
      </figure>
    </Card>
  );
}

/** A week's bar: ink when it has commits, darker under the pointer; a hairline when it has none. */
function barColor(total: number, hovered: boolean): string {
  if (!total) return 'bg-border';
  return hovered ? 'bg-foreground/80' : 'bg-foreground/45';
}

const weekLabel = (seconds: number) =>
  new Date(seconds * 1000).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

/** GitHub's own colours for the common languages, so a repository looks as it does there. */
export const LANGUAGE_COLORS: Record<string, string> = {
  TypeScript: '#3178c6',
  JavaScript: '#f1e05a',
  Rust: '#dea584',
  Python: '#3572a5',
  Go: '#00add8',
  Java: '#b07219',
  Kotlin: '#a97bff',
  Swift: '#f05138',
  'C++': '#f34b7d',
  C: '#555555',
  'C#': '#178600',
  Ruby: '#701516',
  PHP: '#4f5d95',
  HTML: '#e34c26',
  CSS: '#663399',
  SCSS: '#c6538c',
  Vue: '#41b883',
  Svelte: '#ff3e00',
  Astro: '#ff5a03',
  Shell: '#89e051',
  Dockerfile: '#384d54',
  Lua: '#000080',
  Dart: '#00b4ab',
  MDX: '#fcb32c',
};

export function Languages({ languages }: { languages: RepoOverview['languages'] }) {
  const total = languages.reduce((sum, l) => sum + l.bytes, 0);
  if (total === 0) return null;
  // Under 1% folds into "Other".
  const major = languages.filter((l) => l.bytes / total >= 0.01);
  const other = total - major.reduce((sum, l) => sum + l.bytes, 0);
  const parts = [...major, ...(other > 0 ? [{ name: 'Other', bytes: other }] : [])];
  const color = (name: string) => LANGUAGE_COLORS[name] ?? 'var(--color-faint)';
  return (
    <Card title="Languages">
      <div className="draw-x flex h-2 gap-0.5 overflow-hidden rounded-full">
        {parts.map((l) => (
          <span key={l.name} style={{ flexGrow: l.bytes, background: color(l.name) }} title={l.name} />
        ))}
      </div>
      <ul className="flex flex-col gap-1 text-xs">
        {parts.map((l) => (
          <li key={l.name} className="flex items-center gap-1.5">
            <span className="size-2 shrink-0 rounded-full" style={{ background: color(l.name) }} />
            <span className="truncate">{l.name}</span>
            <span className="ml-auto text-muted tabular-nums">{((l.bytes / total) * 100).toFixed(1)}%</span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

export function Releases({ repo }: { repo: RepoOverview }) {
  const [latest, ...older] = repo.releases
    .filter((r) => !r.prerelease)
    .concat(repo.releases.filter((r) => r.prerelease));
  if (!latest) {
    if (repo.tags.length === 0) return null;
    return (
      <Card title="Tags">
        <div className="flex flex-wrap gap-1.5">
          {repo.tags.map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => void openUrl(repoPages(repo).tag(t))}
              className="flex items-center gap-1 rounded-chip bg-hover px-1.5 py-0.5 font-mono text-[11px] text-muted hover:bg-active hover:text-foreground"
            >
              <TagIcon className="size-3.5" />
              {t}
            </button>
          ))}
        </div>
      </Card>
    );
  }
  return (
    <Card
      title="Releases"
      aside={
        <button type="button" className="hover:text-foreground" onClick={() => void openUrl(repoPages(repo).releases)}>
          All
        </button>
      }
    >
      <button
        type="button"
        onClick={() => void openUrl(latest.url)}
        className="flex items-center gap-2.5 rounded-control bg-plate-2 px-3 py-2 text-left transition-colors duration-[120ms] hover:bg-hover"
      >
        <TagIcon className="size-4 shrink-0 text-success" />
        <span className="flex min-w-0 flex-col">
          <span className="flex items-center gap-2">
            <span className="font-mono text-[13px] font-medium">{latest.tag}</span>
            <span className="rounded-chip bg-success/12 px-1.5 text-[10px] font-medium text-success">Latest</span>
          </span>
          <span className="truncate text-xs text-muted">
            {[latest.name, latest.publishedAt && timeAgo(latest.publishedAt)].filter(Boolean).join(' · ')}
          </span>
        </span>
      </button>
      {older.length > 0 && (
        <ul className="flex flex-col gap-1 text-xs">
          {older.slice(0, 4).map((r) => (
            <li key={r.tag}>
              <button
                type="button"
                onClick={() => void openUrl(r.url)}
                className="flex w-full items-center gap-2 text-muted hover:text-foreground"
              >
                <span className="font-mono">{r.tag}</span>
                {r.prerelease && <span className="text-[10px] text-warning">pre-release</span>}
                <span className="ml-auto text-faint">{r.publishedAt && timeAgo(r.publishedAt)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

export function Contributors({ repo }: { repo: RepoOverview }) {
  if (repo.contributors.length === 0) return null;
  const shown = repo.contributors.slice(0, 8);
  return (
    <Card
      title="Contributors"
      aside={
        <button
          type="button"
          className="hover:text-foreground"
          onClick={() => void openUrl(repoPages(repo).contributors(repo.defaultBranch))}
        >
          {repo.contributors.length >= 12 ? '12+' : repo.contributors.length}
        </button>
      }
    >
      <ul className="flex flex-col gap-1.5">
        {shown.map((c) => (
          <li key={c.login}>
            <button
              type="button"
              onClick={() => void openUrl(c.url)}
              className="group/person flex w-full items-center gap-2 text-left text-xs hover:text-foreground"
            >
              {c.avatar ? (
                <img
                  src={c.avatar}
                  alt=""
                  className="size-5 shrink-0 squircle transition-transform duration-300 ease-spring group-hover/person:scale-110"
                  loading="lazy"
                />
              ) : (
                <span className="size-5 shrink-0 bg-active squircle" />
              )}
              <span className="truncate">{c.login}</span>
              <span className="ml-auto text-faint tabular-nums">{formatCount(c.contributions)}</span>
            </button>
          </li>
        ))}
      </ul>
    </Card>
  );
}

export function Commits({ repo }: { repo: RepoOverview }) {
  if (repo.commits.length === 0) return null;
  return (
    <Card
      title="Recent commits"
      aside={
        <button
          type="button"
          className="hover:text-foreground"
          onClick={() => void openUrl(repoPages(repo).commits(repo.defaultBranch))}
        >
          {repo.defaultBranch}
        </button>
      }
    >
      <ul className="flex flex-col gap-2.5">
        {repo.commits.slice(0, 6).map((c) => (
          <li key={c.sha}>
            <button
              type="button"
              onClick={() => void openUrl(c.url)}
              className="group flex w-full items-start gap-2 text-left"
            >
              {c.avatar ? (
                <img src={c.avatar} alt="" className="mt-0.5 size-4 shrink-0 squircle" loading="lazy" />
              ) : (
                <span className="mt-0.5 size-4 shrink-0 bg-active squircle" />
              )}
              <span className="flex min-w-0 flex-col">
                <span className="truncate text-xs group-hover:underline">{c.title}</span>
                <span className="truncate text-[11px] text-faint">
                  {c.author}
                  {c.date && ` · ${timeAgo(c.date)}`} · <span className="font-mono">{c.sha.slice(0, 7)}</span>
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </Card>
  );
}

type Kept<T> = Map<string, { at: number; value: T }>;

export type KeptRead<T> = {
  value: T | null;
  error: string | null;
  loading: boolean;
  syncedAt: number | null;
  reload: () => void;
};

/** A read of GitHub kept for the session, like the overviews: read again after ten minutes, or on demand. */
function useKept<T>(key: string | null, read: (key: string) => Promise<T>, cache: Kept<T>): KeptRead<T> {
  const [state, setState] = useState<{ key: string | null; value: T | null; at: number | null }>(() => {
    const hit = key ? cache.get(key) : undefined;
    return { key, value: hit?.value ?? null, at: hit?.at ?? null };
  });
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const load = useCallback(
    async (force: boolean) => {
      if (!key) return;
      const hit = cache.get(key);
      if (hit) setState({ key, value: hit.value, at: hit.at });
      if (!force && hit && Date.now() - hit.at < STALE) return;
      setLoading(true);
      try {
        const value = await read(key);
        const at = Date.now();
        cache.set(key, { at, value });
        setState({ key, value, at });
        setError(null);
      } catch (e) {
        setError(errorMessage(e));
      } finally {
        setLoading(false);
      }
    },
    [key, read, cache],
  );
  useEffect(() => {
    void load(false);
  }, [load]);
  const current = state.key === key;
  return {
    value: current ? state.value : null,
    error: key ? error : null,
    loading,
    syncedAt: current ? state.at : null,
    reload: () => void load(true),
  };
}

const summaries: Kept<RepoSummary[]> = new Map();
const readSummaries = (key: string) => api.reposSummary(key.split(','));

/** A few numbers of each repository, in one query; nothing is read while `paths` is null. */
export const useReposSummary = (paths: string[] | null) =>
  useKept(paths && paths.length > 0 ? paths.join(',') : null, readSummaries, summaries);

const profiles: Kept<ProfileReadme | null> = new Map();
const readProfile = (login: string) => api.profileReadme(login);

/** The profile README of a GitHub organization or user; nothing is read while `login` is null. */
export const useProfileReadme = (login: string | null) => useKept(login, readProfile, profiles);

/**
 * A GitHub search of open issues or pull requests in these repositories; GitLab's are left out of it (with GitLab
 * repositories alone, the first one's page).
 */
function searchOpen(repos: RepoSummary[], kind: 'issue' | 'pr'): string {
  const github = repos.filter((r) => r.provider === 'github');
  const first = repos[0];
  if (github.length === 0 && first) return kind === 'pr' ? repoPages(first).pulls : repoPages(first).issues;
  return `https://github.com/${kind === 'pr' ? 'pulls' : 'issues'}?q=${encodeURIComponent(
    [`is:open is:${kind}`, ...github.map((r) => `repo:${r.path}`)].join(' '),
  )}`;
}

const each = (repos: RepoSummary[], pick: (r: RepoSummary) => number) =>
  repos.map((r) => `${r.path}: ${formatCount(pick(r))}`).join('\n');

/**
 * "All repositories" under the project's name: their open pull requests together, the last push, and a sync button;
 * without an organization to link to, each repository on a line of its own below.
 */
export function AllReposStats({ repos, state }: { repos: RepoSummary[]; state: KeptRead<RepoSummary[]> }) {
  const pulls = repos.reduce((n, r) => n + r.openPullRequests, 0);
  const pushed = repos
    .flatMap((r) => (r.pushedAt ? [r.pushedAt] : []))
    .sort()
    .at(-1);
  return (
    <div className="contents">
      <Chip href={searchOpen(repos, 'pr')} title={each(repos, (r) => r.openPullRequests)}>
        <GitPullRequestIcon className="size-3.5" />
        <span className="num">
          {pulls} open pull {pulls === 1 ? 'request' : 'requests'}
        </span>
      </Chip>
      <span className="flex items-center gap-1 text-faint">
        {pushed && <>Pushed {timeAgo(pushed)}</>}
        <button
          type="button"
          title={state.syncedAt ? `Synced ${timeAgo(new Date(state.syncedAt).toISOString())}` : 'Sync'}
          aria-label="Sync the repositories"
          onClick={state.reload}
          className="grid size-5 place-items-center rounded-chip text-faint transition-colors duration-[120ms] hover:bg-hover hover:text-foreground"
        >
          <ArrowClockwiseIcon className={`size-3.5 ${state.loading ? 'animate-spin' : ''}`} />
        </button>
      </span>
    </div>
  );
}

/** Each repository in a line: its link, its last push, its open pull requests. */
export function RepoList({ repos }: { repos: RepoSummary[] }) {
  return (
    <ul aria-label="Repositories" className="flex flex-col text-xs text-muted">
      {repos.map((r) => (
        <li key={r.path} className="flex items-center gap-3">
          <Chip href={r.url} title={`Open ${r.path} on ${providerName(r.provider)}`}>
            <ProviderMark provider={r.provider} className="size-3.5" />
            <span className="font-mono text-[11.5px]">{r.path}</span>
            {r.private && <LockIcon className="size-3.5" title="Private" />}
            {r.archived && <ArchiveIcon className="size-3.5" title="Archived" />}
          </Chip>
          {r.pushedAt && <span className="text-faint">Pushed {timeAgo(r.pushedAt)}</span>}
          <Chip
            href={repoPages(r).pulls}
            title={`Open ${r.provider === 'gitlab' ? 'merge' : 'pull'} requests of ${r.path}`}
          >
            <GitPullRequestIcon className="size-3.5" />
            <span className="num">{r.openPullRequests}</span>
          </Chip>
        </li>
      ))}
    </ul>
  );
}

/** "All repositories": their figures added up, each repository's in the tooltip. */
export function AllRepoNumbers({ repos }: { repos: RepoSummary[] }) {
  const sum = (pick: (r: RepoSummary) => number) => repos.reduce((n, r) => n + pick(r), 0);
  const github = repos.filter((r) => r.provider === 'github');
  const listed =
    github.length > 0 || !repos[0]
      ? `https://github.com/search?type=repositories&q=${encodeURIComponent(github.map((r) => `repo:${r.path}`).join(' '))}`
      : repos[0].url;
  const forge = commonForge(repos.map((r) => forgeOfProvider(r.provider)));
  return (
    <NumberTiles
      host={forge ? forgeName(forge) : 'GitHub and GitLab'}
      tiles={[
        {
          icon: StarIcon,
          label: 'Stars',
          value: sum((r) => r.stars),
          href: listed,
          title: each(repos, (r) => r.stars),
        },
        {
          icon: GitForkIcon,
          label: 'Forks',
          value: sum((r) => r.forks),
          href: listed,
          title: each(repos, (r) => r.forks),
        },
        {
          icon: RecordIcon,
          label: 'Open issues',
          value: sum((r) => r.openIssues),
          href: searchOpen(repos, 'issue'),
          title: each(repos, (r) => r.openIssues),
        },
        {
          icon: GitPullRequestIcon,
          label: changeNoun(forge, { plural: true, capital: true }),
          value: sum((r) => r.openPullRequests),
          href: searchOpen(repos, 'pr'),
          title: each(repos, (r) => r.openPullRequests),
        },
      ]}
    />
  );
}

/** Every repository's languages, added up by name. */
export function allLanguages(repos: RepoSummary[]): RepoOverview['languages'] {
  const bytes = new Map<string, number>();
  for (const r of repos) for (const l of r.languages) bytes.set(l.name, (bytes.get(l.name) ?? 0) + l.bytes);
  return [...bytes].map(([name, n]) => ({ name, bytes: n })).sort((a, b) => b.bytes - a.bytes);
}

/** Each repository's latest release, the newest first. */
export function LatestReleases({ repos, onOpen }: { repos: RepoSummary[]; onOpen: () => void }) {
  const released = repos
    .flatMap((r) => (r.latestRelease ? [{ repo: r, release: r.latestRelease }] : []))
    .sort((a, b) => (b.release.publishedAt ?? '').localeCompare(a.release.publishedAt ?? ''));
  if (released.length === 0) return null;
  return (
    <Card
      title="Latest releases"
      aside={
        <button type="button" className="hover:text-foreground" onClick={onOpen}>
          All
        </button>
      }
    >
      <ul className="flex flex-col gap-1.5 text-xs">
        {released.map(({ repo, release }) => (
          <li key={repo.path}>
            <button
              type="button"
              title={`${release.tag} of ${repo.path} on ${providerName(repo.provider)}`}
              onClick={() => void openUrl(release.url)}
              className="flex w-full items-center gap-2 text-left text-muted hover:text-foreground"
            >
              <TagIcon className="size-3.5 shrink-0 text-faint" />
              <span className="truncate">{repo.path.slice(repo.path.lastIndexOf('/') + 1)}</span>
              <span className="font-mono text-foreground">{release.tag}</span>
              <span className="ml-auto shrink-0 text-faint">{release.publishedAt && timeAgo(release.publishedAt)}</span>
            </button>
          </li>
        ))}
      </ul>
    </Card>
  );
}
