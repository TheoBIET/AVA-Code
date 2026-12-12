import { useEffect } from 'react';

import { api } from '../api';

/** Families that are never fetched: CSS generics and the system stacks. */
const GENERIC = new Set([
  'ui-sans-serif',
  'ui-serif',
  'ui-monospace',
  'ui-rounded',
  'system-ui',
  'sans-serif',
  'serif',
  'monospace',
  'cursive',
  'fantasy',
  'emoji',
  'math',
  'fangsong',
  '-apple-system',
  'blinkmacsystemfont',
]);

let installed: Promise<Set<string>> | undefined;
const requested = new Set<string>();

/** The fonts this Mac has, lower-cased. */
function installedFonts(): Promise<Set<string>> {
  installed ??= api
    .listFonts()
    .then((fonts) => new Set(fonts.map((f) => f.name.toLowerCase())))
    .catch(() => new Set<string>());
  return installed;
}

/** The first family of a CSS font list, without quotes. */
function firstFamily(family: string): string {
  return (family.split(',')[0] ?? '').trim().replace(/^['"]+|['"]+$/g, '');
}

/**
 * Loads the design's fonts: a family this Mac does not have gets one Google Fonts `css2` link in the document head
 * (weights 400 to 700). Offline the browser falls back silently.
 */
export function useDesignFonts(families: string[]) {
  const key = [...new Set(families.map(firstFamily).filter(Boolean))].sort().join('\n');
  useEffect(() => {
    const wanted = key ? key.split('\n') : [];
    let cancelled = false;
    void installedFonts().then((have) => {
      if (cancelled) return;
      for (const family of wanted) {
        const lower = family.toLowerCase();
        if (GENERIC.has(lower) || family.startsWith('var(') || have.has(lower) || requested.has(lower)) continue;
        requested.add(lower);
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.dataset.designFont = family;
        link.href = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(family).replace(/%20/g, '+')}:wght@400;500;600;700&display=swap`;
        document.head.appendChild(link);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [key]);
}
