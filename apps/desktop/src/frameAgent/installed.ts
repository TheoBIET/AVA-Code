// A frame shown as an installed app (a PWA opened from the home screen): the page is told so through what it can ask,
// `display-mode` in its style sheets and in `matchMedia`, `navigator.standalone`, and the screen's safe areas
// (`env(safe-area-inset-*)`), which a browser gives no way to set. Nothing here touches the page's DOM.

const MODE = /\(\s*display-mode\s*:\s*([a-z-]+)\s*\)/gi;
const INSET = /env\(\s*safe-area-inset-(top|right|bottom|left)\s*(?:,[^()]*(?:\([^()]*\)[^()]*)*)?\)/gi;

/** A media query as it reads in an app installed `standalone`: always true for that mode, never for another. */
export function installedQuery(query: string): string {
  return query.replace(MODE, (_, mode: string) =>
    mode.toLowerCase() === 'standalone' ? '(min-width: 0px)' : '(max-width: 0px)',
  );
}

/** Declarations with the safe areas read from the agent's own variables. */
export function withInsets(css: string): string {
  return css.replace(INSET, (_, side: string) => `var(--ava-safe-${side.toLowerCase()}, 0px)`);
}

type Rule = {
  media?: { mediaText: string };
  style?: { cssText: string };
  cssRules?: ArrayLike<Rule>;
  styleSheet?: { cssRules: ArrayLike<Rule> } | null;
};

/** Rewrites what `rules` and the rules in them say of the display mode and the safe areas. */
export function installRules(rules: ArrayLike<Rule>): void {
  for (const rule of Array.from(rules)) {
    if (rule.media && /display-mode/i.test(rule.media.mediaText)) {
      rule.media.mediaText = installedQuery(rule.media.mediaText);
    }
    const css = rule.style?.cssText;
    if (rule.style && css && css.includes('safe-area-inset')) rule.style.cssText = withInsets(css);
    if (rule.cssRules) installRules(rule.cssRules);
    try {
      if (rule.styleSheet) installRules(rule.styleSheet.cssRules);
    } catch {
      // A sheet of another site: not ours to read.
    }
  }
}

/** What the page says of how it fills the screen. */
export type Fit = { cover: boolean; translucent: boolean };

/** From the page's `viewport` and `apple-mobile-web-app-status-bar-style` metas. */
export function fitOf(viewport: string | null, bar: string | null): Fit {
  return {
    cover: /viewport-fit\s*=\s*cover/i.test(viewport ?? ''),
    translucent: (bar ?? '').trim().toLowerCase() === 'black-translucent',
  };
}

/** Makes this page an installed app; `told` hears how it fills the screen, now and when that changes. */
export function install(areas: { top: number; bottom: number }, told: (fit: Fit) => void): void {
  const ask = window.matchMedia.bind(window);
  window.matchMedia = (query: string) => ask(installedQuery(String(query)));
  Object.defineProperty(navigator, 'standalone', { value: true, configurable: true });

  // The safe areas, in a sheet of the agent's own: the page's elements are left as React made them.
  const own = new CSSStyleSheet();
  let last = '';
  const fit = () => {
    const meta = (name: string) => document.querySelector(`meta[name="${name}"]`)?.getAttribute('content') ?? null;
    const now = fitOf(meta('viewport'), meta('apple-mobile-web-app-status-bar-style'));
    const top = now.cover && now.translucent ? areas.top : 0;
    const bottom = now.cover ? areas.bottom : 0;
    const css = `:root { --ava-safe-top: ${top}px; --ava-safe-bottom: ${bottom}px; }`;
    if (css !== last) {
      last = css;
      own.replaceSync(css);
    }
    if (!document.adoptedStyleSheets.includes(own)) {
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, own];
    }
    told(now);
  };

  const seen = new WeakMap<CSSStyleSheet, number>();
  const scan = () => {
    for (const sheet of [...Array.from(document.styleSheets), ...document.adoptedStyleSheets]) {
      if (sheet === own) continue;
      try {
        const rules = sheet.cssRules;
        if (seen.get(sheet) === rules.length) continue;
        installRules(rules as ArrayLike<Rule>);
        seen.set(sheet, rules.length);
      } catch {
        // Another site's sheet, or one still loading.
      }
    }
    for (const el of document.querySelectorAll<HTMLElement>('[style*="safe-area-inset"]')) {
      el.style.cssText = withInsets(el.style.cssText);
    }
  };
  const both = () => {
    try {
      fit();
      scan();
    } catch {
      // The page goes on as it is.
    }
  };

  both();
  // A style sheet that came: before the page is drawn with it.
  document.addEventListener('load', both, true);
  document.addEventListener('DOMContentLoaded', both, { once: true });
  window.addEventListener('load', both, { once: true });
  const styled = (node: Node) => /^(style|link|meta|head)$/i.test(node.nodeName);
  new MutationObserver((records) => {
    if (records.some((r) => styled(r.target) || Array.from(r.addedNodes).some(styled))) both();
  }).observe(document, { childList: true, subtree: true });
}
