import { useEffect } from 'react';

import { api } from '../api';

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

/**
 * Loads the design's fonts (names from `fontFamiliesOf`): a family this Mac does not have gets a Google Fonts `css2`
 * link of its own in the document head, plain (`family=Name`) so a family without every weight still loads. Offline
 * the browser falls back silently.
 */
export function useDesignFonts(families: string[]) {
  const key = families.join('\n');
  useEffect(() => {
    const wanted = key ? key.split('\n') : [];
    let cancelled = false;
    void installedFonts().then((have) => {
      if (cancelled) return;
      for (const family of wanted) {
        const lower = family.toLowerCase();
        if (have.has(lower) || requested.has(lower)) continue;
        requested.add(lower);
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.dataset.designFont = family;
        link.href = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(family).replace(/%20/g, '+')}&display=swap`;
        // A failed request (offline, unknown family) may be tried again on the next call.
        link.onerror = () => {
          requested.delete(lower);
          link.remove();
        };
        document.head.appendChild(link);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [key]);
}
