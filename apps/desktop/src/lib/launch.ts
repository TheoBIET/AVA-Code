import { useEffect } from 'react';

import { useAppearance } from './appearance';
import { avaRecipeOf, choiceKey, partUrl } from './avaIcon';
import { eyeCenter } from './avaRig';

/**
 * The launch screen, in `index.html`: AVA alone on the window's ground, breathing and blinking in CSS while the app
 * loads, then it fades and the app shows. It runs before any of the app's code, so the app keeps here what it needs
 * next time: the user's AVA (its layers) and the ground of the theme shown.
 */
const KEY = 'ava.launch';
/** Long enough to see AVA alive rather than a flash. */
const SHOWN_AT_LEAST = 900;

/** Fades the launch screen away, once it has been up long enough. */
export function dismissLaunch() {
  const screen = document.getElementById('ava-launch');
  if (!screen || screen.dataset.leaving !== undefined) return;
  screen.dataset.leaving = '';
  window.setTimeout(
    () => {
      screen.classList.add('ava-launch-out');
      screen.addEventListener('transitionend', () => screen.remove(), { once: true });
      // Without transitions (reduced motion), it goes at once.
      window.setTimeout(() => screen.remove(), 600);
    },
    Math.max(0, SHOWN_AT_LEAST - performance.now()),
  );
}

type Saved = {
  body: string;
  eyes: string;
  /** The eyes' middle, where they blink from, as a CSS transform origin. */
  origin: string;
  accessories: string[];
  /** The theme's ground: one for a theme of its own, one per macOS appearance when it follows the system. */
  canvas?: string;
  light?: string;
  dark?: string;
};

function saved(): Partial<Saved> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    return typeof value === 'object' && value !== null ? value : {};
  } catch {
    return {};
  }
}

/** Keeps the user's AVA and the shown theme's ground for the next launch. */
export function useRememberLaunch() {
  const [appearance] = useAppearance();
  const recipe = avaRecipeOf(appearance.appIcon);
  const key = choiceKey(recipe);
  const { theme, lightTheme, darkTheme } = appearance;

  useEffect(() => {
    const body = partUrl(recipe.body);
    const eyes = partUrl(recipe.eyes);
    if (!body || !eyes) return undefined;
    const accessories = recipe.accessories.flatMap((id) => partUrl(id) ?? []);
    let live = true;
    void eyeCenter(eyes).then(([x, y]) => {
      if (!live) return;
      // Read once the theme is painted.
      const ground = getComputedStyle(document.body).backgroundColor;
      const next: Saved = { ...saved(), body, eyes, origin: `${x * 100}% ${y * 100}%`, accessories };
      if (theme === 'system') {
        delete next.canvas;
        next[window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'] = ground;
      } else next.canvas = ground;
      try {
        localStorage.setItem(KEY, JSON.stringify(next));
      } catch {
        // Full: the launch screen keeps the designer's AVA.
      }
    });
    return () => {
      live = false;
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- the key stands for the recipe
  }, [key, theme, lightTheme, darkTheme]);
}
