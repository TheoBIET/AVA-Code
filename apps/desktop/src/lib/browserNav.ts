import { getSetting } from './appearance';

/** Search engines the address bar can use when the text is not a URL. */
export const SEARCH_ENGINES = [
  { id: 'duckduckgo', label: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=' },
  { id: 'google', label: 'Google', url: 'https://www.google.com/search?q=' },
  { id: 'brave', label: 'Brave', url: 'https://search.brave.com/search?q=' },
  { id: 'kagi', label: 'Kagi', url: 'https://kagi.com/search?q=' },
  { id: 'bing', label: 'Bing', url: 'https://www.bing.com/search?q=' },
] as const;

export type SearchEngineId = (typeof SEARCH_ENGINES)[number]['id'];

export const DEFAULT_HOME_PAGE = 'https://duckduckgo.com';
export const DEFAULT_SEARCH_ENGINE: SearchEngineId = 'duckduckgo';

/** Home page / new-tab address from settings.json. */
export function browserHomePage(value: unknown = getSetting('browser.homePage')): string {
  if (typeof value === 'string' && value.trim()) return value.trim();
  return DEFAULT_HOME_PAGE;
}

export function searchEngineId(value: unknown = getSetting('browser.searchEngine')): SearchEngineId {
  return SEARCH_ENGINES.find((e) => e.id === value)?.id ?? DEFAULT_SEARCH_ENGINE;
}

function encodeQuery(text: string): string {
  return encodeURIComponent(text).replace(/%20/g, '+');
}

/** Turns an address-bar value into a navigable URL (scheme, host, or a search). */
export function resolveBrowserUrl(raw: string, engine: SearchEngineId = searchEngineId()): string {
  const url = raw.trim();
  if (!url) return browserHomePage();
  if (url.includes('://') || url.startsWith('about:')) return url;
  if (url.startsWith('localhost') || url.startsWith('127.0.0.1')) return `http://${url}`;
  if (url.includes('.') && !url.includes(' ')) return `https://${url}`;
  const prefix = SEARCH_ENGINES.find((e) => e.id === engine)?.url ?? SEARCH_ENGINES[0].url;
  return `${prefix}${encodeQuery(url)}`;
}

/** Whether links printed in a terminal open in AVA's browser or the system one. */
export function terminalLinksInBrowser(value: unknown = getSetting('browser.openTerminalLinks')): boolean {
  return value !== 'system';
}
