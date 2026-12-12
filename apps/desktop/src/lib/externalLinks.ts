import { openUrl } from '@tauri-apps/plugin-opener';

import { errorMessage, logUiError } from './api';
import { native } from './native';
import { notify } from './notify';

/**
 * Links AVA does not control open in the system browser, never in the app's own page: a click on a release note's
 * VirusTotal link used to load VirusTotal in place of AVA. Components that handle a link themselves call
 * `preventDefault` and are left alone; the built-in browser opens its pages explicitly. The backend refuses any
 * navigation of the app's page off the app as a last guard (`external_links` in `lib.rs`).
 */

/** An address off the app: the web, mail, or any app's scheme; not the app's own page nor a local server. */
export function isExternal(href: string): boolean {
  let url: URL;
  try {
    url = new URL(href, window.location.href);
  } catch {
    return false;
  }
  if (url.origin === window.location.origin) return false;
  if (url.protocol === 'mailto:' || url.protocol === 'tel:') return true;
  return url.protocol === 'http:' || url.protocol === 'https:';
}

/** Opens an address in the system browser (a new tab, in the browser preview); says so when it can't. */
export function openExternal(href: string) {
  if (native)
    void openUrl(href).catch((e: unknown) => {
      logUiError(`Couldn’t open ${href}: ${errorMessage(e)}`);
      notify.error('Couldn’t open the link', e);
    });
  else window.open(href, '_blank', 'noopener');
}

/** Installs the guards once, for the whole page: clicks on links, middle clicks, and `window.open`. */
export function guardExternalLinks() {
  const onClick = (event: MouseEvent) => {
    if (event.defaultPrevented || (event.button !== 0 && event.button !== 1)) return;
    const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
    const href = link?.getAttribute('href');
    if (!href || !isExternal(href)) return;
    event.preventDefault();
    openExternal(new URL(href, window.location.href).href);
  };
  // Bubbling, after React's handlers: a component that handled the link has prevented the default by then.
  document.addEventListener('click', onClick);
  document.addEventListener('auxclick', onClick);
  if (!native) return;
  const original = window.open.bind(window);
  window.open = (url?: string | URL, target?: string, features?: string) => {
    const href = url?.toString() ?? '';
    if (href && isExternal(href)) {
      void openUrl(new URL(href, window.location.href).href);
      return null;
    }
    return original(url, target, features);
  };
}
