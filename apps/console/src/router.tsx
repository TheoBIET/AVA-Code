import { type AnchorHTMLAttributes, type MouseEvent, useSyncExternalStore } from 'react';

/**
 * A small router on the History API: the server serves the console's page at `/` and under `/console/`, the page reads
 * the path itself. `/` is the overview; every other page is under `/console/`.
 */

export type Route =
  | { page: 'overview' }
  | { page: 'projects' }
  | { page: 'project'; id: string }
  | { page: 'people' }
  | { page: 'costs' }
  | { page: 'activity' }
  | { page: 'settings' }
  | { page: 'missing' };

const NAVIGATE = 'ava:navigate';

function subscribe(listener: () => void): () => void {
  window.addEventListener('popstate', listener);
  window.addEventListener(NAVIGATE, listener);
  return () => {
    window.removeEventListener('popstate', listener);
    window.removeEventListener(NAVIGATE, listener);
  };
}

const location = () => `${window.location.pathname}${window.location.search}`;

export function useLocation(): { path: string; search: URLSearchParams } {
  const href = useSyncExternalStore(subscribe, location);
  const url = new URL(href, window.location.origin);
  return { path: url.pathname, search: url.searchParams };
}

export function parse(path: string): Route {
  const clean = path.replace(/\/+$/, '') || '/';
  if (clean === '/' || clean === '/console') return { page: 'overview' };
  const match = /^\/console\/([^/]+)(?:\/([^/]+))?$/.exec(clean);
  if (!match) return { page: 'missing' };
  const [, section, id] = match;
  if (section === 'projects' && id) return { page: 'project', id: decodeURIComponent(id) };
  if (id) return { page: 'missing' };
  switch (section) {
    case 'projects':
    case 'people':
    case 'costs':
    case 'activity':
    case 'settings':
      return { page: section };
    default:
      return { page: 'missing' };
  }
}

export function useRoute(): Route {
  return parse(useLocation().path);
}

export function navigate(to: string, { replace = false } = {}) {
  if (to === location()) return;
  if (replace) window.history.replaceState(null, '', to);
  else window.history.pushState(null, '', to);
  window.dispatchEvent(new Event(NAVIGATE));
  if (!replace) window.scrollTo({ top: 0 });
}

/** The URL of a page; `query` leaves out empty values. */
export function href(path: string, query: Record<string, string | null | undefined> = {}): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value) params.set(key, value);
  const search = params.toString();
  return search ? `${path}?${search}` : path;
}

export const paths = {
  overview: '/',
  projects: '/console/projects',
  project: (id: string) => `/console/projects/${encodeURIComponent(id)}`,
  people: '/console/people',
  costs: '/console/costs',
  activity: '/console/activity',
  settings: '/console/settings',
};

/** A link inside the console: a plain click moves without reloading; with a modifier key, the browser's own way. */
export function Link({ to, onClick, ...props }: AnchorHTMLAttributes<HTMLAnchorElement> & { to: string }) {
  function click(event: MouseEvent<HTMLAnchorElement>) {
    onClick?.(event);
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    event.preventDefault();
    navigate(to);
  }
  return <a href={to} onClick={click} {...props} />;
}
