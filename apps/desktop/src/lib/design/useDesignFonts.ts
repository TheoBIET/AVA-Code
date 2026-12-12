import { useEffect } from 'react';

import { api } from '../api';
import { googleFontsUrl } from './fonts';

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

/** Links `href` in the head for `family`; `failed` runs when the stylesheet does not load. */
function linkFont(family: string, href: string, failed: (link: HTMLLinkElement) => void) {
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.dataset.designFont = family;
  link.href = href;
  link.onerror = () => failed(link);
  document.head.appendChild(link);
}

/**
 * Loads the design's fonts (names from `fontFamiliesOf`): a family this Mac does not have gets a Google Fonts `css2`
 * link of its own in the document head, with weights 400 to 700 so bold text is not faked; a family without all of
 * them is refused whole by Google, and is asked again plain. Offline the browser falls back silently.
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
        linkFont(family, googleFontsUrl(family, true), (weighted) => {
          weighted.remove();
          // A failed plain request (offline, unknown family) may be tried again on the next call.
          linkFont(family, googleFontsUrl(family, false), (plain) => {
            requested.delete(lower);
            plain.remove();
          });
        });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [key]);
}
