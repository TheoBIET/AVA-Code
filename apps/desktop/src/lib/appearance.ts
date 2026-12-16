import { type MotionChoice, setMotion } from '@ava/ui/Motion.tsx';
import { createContext, useContext, useSyncExternalStore } from 'react';

import { type SettingsFile, type VsCodeTheme, api } from './api';
import type { AppIconChoice } from './appIcon';
import { appIconOf, applyIcon } from './avaIcon';
import { loadKeybindings } from './keybindings';
import { optimistic } from './optimistic';
import { isWindows } from './platform';
import { THEME_VARIABLES, isVsCodeTheme, schemeOf, themeTokens } from './vscodeTheme';

/** The themes in `packages/theme/themes.css`; `system` follows macOS between the preferred light and dark themes. */
export const THEMES = [
  { id: 'system', name: 'System', scheme: 'auto', swatch: ['#17181c', '#ffffff', '#5a5fe4'] },
  { id: 'dark', name: 'AVA Dark', scheme: 'dark', swatch: ['#17181c', '#ececef', '#5a5fe4'] },
  { id: 'light', name: 'AVA Light', scheme: 'light', swatch: ['#ffffff', '#16171a', '#5a5fe4'] },
  { id: 'github-dark', name: 'GitHub Dark', scheme: 'dark', swatch: ['#0d1117', '#e6edf3', '#2f81f7'] },
  { id: 'github-light', name: 'GitHub Light', scheme: 'light', swatch: ['#ffffff', '#1f2328', '#0969da'] },
  { id: 'veles-dark', name: 'Veles Dark', scheme: 'dark', swatch: ['#151720', '#a6accd', '#717cb4'] },
  { id: 'palenight', name: 'Palenight (Mild Contrast)', scheme: 'dark', swatch: ['#292d3e', '#bfc7d5', '#7e57c2'] },
  { id: 'catppuccin-mocha', name: 'Catppuccin Mocha', scheme: 'dark', swatch: ['#1e1e2e', '#cdd6f4', '#cba6f7'] },
  {
    id: 'catppuccin-macchiato',
    name: 'Catppuccin Macchiato',
    scheme: 'dark',
    swatch: ['#24273a', '#cad3f5', '#c6a0f6'],
  },
  { id: 'catppuccin-frappe', name: 'Catppuccin Frappé', scheme: 'dark', swatch: ['#303446', '#c6d0f5', '#ca9ee6'] },
  { id: 'catppuccin-latte', name: 'Catppuccin Latte', scheme: 'light', swatch: ['#eff1f5', '#4c4f69', '#8839ef'] },
  { id: 'dracula', name: 'Dracula', scheme: 'dark', swatch: ['#282a36', '#f8f8f2', '#bd93f9'] },
  { id: 'one-dark', name: 'One Dark Pro', scheme: 'dark', swatch: ['#282c34', '#abb2bf', '#61afef'] },
  { id: 'tokyo-night', name: 'Tokyo Night', scheme: 'dark', swatch: ['#1a1b26', '#c0caf5', '#7aa2f7'] },
  { id: 'nord', name: 'Nord', scheme: 'dark', swatch: ['#2e3440', '#d8dee9', '#88c0d0'] },
  { id: 'rose-pine', name: 'Rosé Pine', scheme: 'dark', swatch: ['#1f1d2e', '#e0def4', '#c4a7e7'] },
  { id: 'gruvbox-dark', name: 'Gruvbox Dark', scheme: 'dark', swatch: ['#282828', '#ebdbb2', '#fe8019'] },
  { id: 'monokai', name: 'Monokai', scheme: 'dark', swatch: ['#272822', '#f8f8f2', '#a6e22e'] },
  { id: 'solarized-dark', name: 'Solarized Dark', scheme: 'dark', swatch: ['#002b36', '#93a1a1', '#268bd2'] },
  { id: 'solarized-light', name: 'Solarized Light', scheme: 'light', swatch: ['#fdf6e3', '#586e75', '#268bd2'] },
] as const;

export type ThemeId = (typeof THEMES)[number]['id'];

/** A theme imported from VS Code (`themes/<id>.json` beside settings.json), as settings.json names it. */
export type ImportedThemeId = `vscode:${string}`;

/** A bundled theme or an imported one. */
export type ThemeChoice = ThemeId | ImportedThemeId;

export const isImported = (id: string): id is ImportedThemeId => id.startsWith('vscode:') && id.length > 7;

/** The themes of one scheme: the choices for following macOS in light or in dark. */
export const themesOf = (scheme: 'light' | 'dark') => THEMES.filter((t) => t.scheme === scheme);

/** Fonts that ship with AVA, under the name settings.json uses; any other name is a font of this Mac. */
export const BUNDLED_FONTS = {
  ui: [
    { name: 'Geist', family: 'Geist Variable', note: 'Default' },
    { name: 'Inter', family: 'Inter Variable', note: 'Neutral' },
    { name: 'Schibsted Grotesk', family: 'Schibsted Grotesk Variable', note: 'Grotesk' },
    { name: 'Space Grotesk', family: 'Space Grotesk Variable', note: 'Quirky' },
  ],
  code: [
    { name: 'Geist Mono', family: 'Geist Mono Variable', note: 'Default · plain' },
    { name: 'Fira Code', family: 'Fira Code Variable', note: 'Ligatures' },
    { name: 'JetBrains Mono', family: 'JetBrains Mono Variable', note: 'Ligatures' },
  ],
} as const;

export type Appearance = {
  theme: ThemeChoice;
  /** With `system`, the theme while macOS is dark, and while it is light (VS Code's preferred color themes). */
  darkTheme: ThemeChoice;
  lightTheme: ThemeChoice;
  uiFont: string;
  codeFont: string;
  /** The interface's text size in pixels: 13 is AVA's own; the whole interface scales with it. */
  textSize: number;
  /** The editor's text size in pixels. */
  codeSize: number;
  ligatures: boolean;
  /** ⌘+ and ⌘−, on top of the text size: 1 is 100%. */
  zoom: number;
  /** The icon in the Dock while AVA runs: an icon's id, an AVA preset's, or an AVA recipe. */
  appIcon: AppIconChoice;
  /** One of `ACCENTS` in place of the theme's own accent; '' keeps the theme's. */
  accent: string;
  /** Glass behind what floats, a denser frost (`subtle`), or every pane solid, as macOS's Reduce transparency does. */
  translucency: Translucency;
  /** The window takes a soft wash of the current project's colour. */
  projectLight: boolean;
  /** Row heights and paddings app-wide: compact fits more rows on the board and in the explorer. */
  density: Density;
  /** VS Code's Reduce motion: `on` reduces it, `off` keeps it, `auto` follows the system (on a Mac). */
  motion: MotionChoice;
};

export type Translucency = 'glass' | 'subtle' | 'solid';
export type Density = 'comfortable' | 'compact';

/** Accents to put in place of the theme's: iris is AVA's own. */
export const ACCENTS = [
  { id: '', name: 'Iris', color: '#5a5fe4' },
  { id: 'teal', name: 'Teal', color: '#12998b' },
  { id: 'amber', name: 'Amber', color: '#c27c0e' },
  { id: 'rose', name: 'Rose', color: '#d6457f' },
  { id: 'graphite', name: 'Graphite', color: '#62646e' },
] as const;

export const DEFAULTS: Appearance = {
  theme: 'system',
  darkTheme: 'dark',
  lightTheme: 'light',
  uiFont: 'Geist',
  codeFont: 'Geist Mono',
  textSize: 13,
  codeSize: 12.5,
  ligatures: true,
  zoom: 1,
  appIcon: 'default',
  accent: '',
  translucency: 'glass',
  projectLight: true,
  density: 'comfortable',
  motion: 'auto',
};

/** Each appearance field's key in settings.json. */
export const KEYS: Record<keyof Appearance, string> = {
  theme: 'theme',
  darkTheme: 'theme.dark',
  lightTheme: 'theme.light',
  uiFont: 'font.ui',
  codeFont: 'font.code',
  textSize: 'font.size',
  codeSize: 'editor.fontSize',
  ligatures: 'editor.ligatures',
  zoom: 'zoom',
  appIcon: 'appIcon',
  accent: 'theme.accent',
  translucency: 'window.translucency',
  projectLight: 'window.projectLight',
  density: 'appearance.density',
  motion: 'workbench.reduceMotion',
};

const FIELDS: (keyof Appearance)[] = [
  'theme',
  'darkTheme',
  'lightTheme',
  'uiFont',
  'codeFont',
  'textSize',
  'codeSize',
  'ligatures',
  'zoom',
  'appIcon',
  'accent',
  'translucency',
  'projectLight',
  'density',
  'motion',
];

/** VS Code's steps, roughly: 50% to 200%. */
const ZOOM_STEPS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];

type State = { appearance: Appearance; file: SettingsFile | null };

let state: State = { appearance: cached(), file: null };
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

function publish(next: State) {
  state = next;
  // The last values, so the next launch paints with them before the file is read.
  localStorage.setItem('ava.appearance', JSON.stringify(state.appearance));
  applyAppearance(state.appearance);
  notify();
}

function cached(): Appearance {
  try {
    const value: unknown = JSON.parse(localStorage.getItem('ava.appearance') ?? 'null');
    if (typeof value !== 'object' || value === null) return DEFAULTS;
    const values: Record<string, unknown> = {};
    for (const field of FIELDS) values[KEYS[field]] = Reflect.get(value, field);
    return parse(values);
  } catch {
    return DEFAULTS;
  }
}

/** The appearance from settings.json's values, each one checked; a wrong value gives the default. */
function parse(values: Record<string, unknown>): Appearance {
  const num = (key: string, fallback: number, min: number, max: number) => {
    const v = values[key];
    return typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
  };
  const str = (key: string, fallback: string) => {
    const v = values[key];
    return typeof v === 'string' && v.trim() ? v.trim() : fallback;
  };
  const bool = (key: string, fallback: boolean) => {
    const v = values[key];
    return typeof v === 'boolean' ? v : fallback;
  };
  return {
    theme: THEMES.find((t) => t.id === values[KEYS.theme])?.id ?? imported(values[KEYS.theme]) ?? DEFAULTS.theme,
    darkTheme:
      themesOf('dark').find((t) => t.id === values[KEYS.darkTheme])?.id ??
      imported(values[KEYS.darkTheme]) ??
      DEFAULTS.darkTheme,
    lightTheme:
      themesOf('light').find((t) => t.id === values[KEYS.lightTheme])?.id ??
      imported(values[KEYS.lightTheme]) ??
      DEFAULTS.lightTheme,
    uiFont: str(KEYS.uiFont, DEFAULTS.uiFont),
    codeFont: str(KEYS.codeFont, DEFAULTS.codeFont),
    textSize: num(KEYS.textSize, DEFAULTS.textSize, 9, 24),
    codeSize: num(KEYS.codeSize, DEFAULTS.codeSize, 8, 32),
    ligatures: bool(KEYS.ligatures, DEFAULTS.ligatures),
    zoom: num(KEYS.zoom, DEFAULTS.zoom, 0.5, 2),
    appIcon: appIconOf(values[KEYS.appIcon]),
    accent: ACCENTS.find((a) => a.id === values[KEYS.accent])?.id ?? DEFAULTS.accent,
    translucency: translucencyOf(values[KEYS.translucency]),
    projectLight: bool(KEYS.projectLight, DEFAULTS.projectLight),
    density: values[KEYS.density] === 'compact' ? 'compact' : 'comfortable',
    motion: motionOf(values[KEYS.motion]),
  };
}

function imported(value: unknown): ImportedThemeId | null {
  return typeof value === 'string' && isImported(value) ? value : null;
}

/** VS Code's `workbench.reduceMotion`: `on`, `off`, else `auto`. */
function motionOf(value: unknown): MotionChoice {
  return value === 'on' || value === 'off' ? value : 'auto';
}

/** Translucency as settings.json holds it: a word, or the switch it was at first (true: glass, false: solid). */
function translucencyOf(value: unknown): Translucency {
  if (value === false || value === 'solid') return 'solid';
  if (value === 'subtle') return 'subtle';
  return 'glass';
}

/** The CSS font stack of a font name: a bundled family, or the Mac's. */
export function fontStack(name: string, kind: 'ui' | 'code'): string {
  const bundled = BUNDLED_FONTS[kind].find((f) => f.name.toLowerCase() === name.toLowerCase());
  const family = `'${(bundled?.family ?? name).replace(/'/g, '')}'`;
  return kind === 'ui' ? `${family}, ui-sans-serif, system-ui, sans-serif` : `${family}, ui-monospace, monospace`;
}

/** Puts the appearance on the page: the theme's tokens, the fonts, the scale. */
export function applyAppearance(appearance: Appearance = state.appearance) {
  const root = document.documentElement;
  const shown = shownTheme(appearance);
  const theme = isImported(shown) ? importedTheme(shown) : null;
  // An imported theme sits on the bundled base of its scheme (charts, steps), its colours over it.
  // Not read yet (the first paint before `themes/` is): AVA's own of the scheme macOS is in.
  const base = darkScheme.matches ? 'dark' : 'light';
  root.dataset.theme = isImported(shown) ? base : shown;
  if (theme) root.dataset.theme = schemeOf(theme) === 'light' ? 'github-light' : 'github-dark';
  const vars = theme ? themeTokens(theme).vars : {};
  for (const name of THEME_VARIABLES) {
    const value = vars[name];
    if (value) root.style.setProperty(name, value);
    else root.style.removeProperty(name);
  }
  root.style.setProperty('--ava-font-sans', fontStack(appearance.uiFont, 'ui'));
  root.style.setProperty('--ava-font-mono', fontStack(appearance.codeFont, 'code'));
  root.style.setProperty('--ava-code-size', `${appearance.codeSize}px`);
  root.style.setProperty('--ava-code-ligatures', appearance.ligatures ? 'normal' : 'none');
  applyAccent(ACCENTS.find((a) => a.id === appearance.accent && a.id !== '')?.color ?? null, vars);
  // Glass needs both the setting and macOS not asking for less transparency (Windows' switch is ignored, as for motion).
  root.dataset.translucency = macReducesTransparency ? 'solid' : appearance.translucency;
  root.dataset.projectLight = appearance.projectLight ? 'on' : 'off';
  root.dataset.density = appearance.density;
  // Windows turns its animation effects off for speed (VMs, remote sessions, the best-performance preset), not as an
  // accessibility wish as macOS's Reduce motion is: on `auto` AVA keeps its own motion there.
  setMotion(appearance.motion === 'auto' && isWindows ? 'off' : appearance.motion);
  void setScale((appearance.textSize / DEFAULTS.textSize) * appearance.zoom);
  void applyIcon(appearance.appIcon);
}

/** An accent in place of the theme's: its hover one step deeper, its text tone readable in light and dark. */
function applyAccent(color: string | null, theme: Record<string, string>) {
  const root = document.documentElement;
  const values: [string, string][] = color
    ? [
        ['--ava-accent', color],
        ['--ava-accent-hover', `color-mix(in oklab, ${color} 88%, black)`],
        [
          '--ava-accent-text',
          `light-dark(color-mix(in oklab, ${color} 82%, black), color-mix(in oklab, ${color} 62%, white))`,
        ],
      ]
    : [];
  for (const name of ['--ava-accent', '--ava-accent-hover', '--ava-accent-text']) {
    const value = values.find(([n]) => n === name)?.[1] ?? theme[name];
    if (value) root.style.setProperty(name, value);
    else root.style.removeProperty(name);
  }
}

/** macOS's Accessibility › Display › Reduce transparency, read at launch and when AVA comes to the front. */
let macReducesTransparency = !isWindows && window.matchMedia('(prefers-reduced-transparency: reduce)').matches;

async function readReduceTransparency() {
  try {
    const reduce = await api.reduceTransparency();
    if (reduce === macReducesTransparency) return;
    macReducesTransparency = reduce;
    applyAppearance();
  } catch {
    // Keeps the media query's answer.
  }
}

const darkScheme = window.matchMedia('(prefers-color-scheme: dark)');
// macOS switching between light and dark: `system` follows it.
darkScheme.addEventListener('change', () => {
  if (state.appearance.theme === 'system') applyAppearance();
});

/** The theme on screen: the chosen one, or with `system` the preferred one for macOS's scheme now. */
export function shownTheme(appearance: Appearance): ThemeChoice {
  if (appearance.theme !== 'system') return appearance.theme;
  return darkScheme.matches ? appearance.darkTheme : appearance.lightTheme;
}

/** Whether the theme on screen is dark. */
export function shownScheme(appearance: Appearance): 'light' | 'dark' {
  const shown = shownTheme(appearance);
  if (isImported(shown)) {
    const theme = importedTheme(shown);
    if (theme) return schemeOf(theme);
    return darkScheme.matches ? 'dark' : 'light';
  }
  const scheme = THEMES.find((t) => t.id === shown)?.scheme;
  if (scheme === 'light' || scheme === 'dark') return scheme;
  return darkScheme.matches ? 'dark' : 'light';
}

/** The themes imported from VS Code, as `themes/` holds them; the one on screen kept for the next launch's paint. */
let importedThemes: VsCodeTheme[] = cachedThemes();
const themeListeners = new Set<() => void>();

function cachedThemes(): VsCodeTheme[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem('ava.importedTheme') ?? 'null');
    return isVsCodeTheme(value) ? [value] : [];
  } catch {
    return [];
  }
}

function importedTheme(id: ImportedThemeId): VsCodeTheme | null {
  return importedThemes.find((t) => `vscode:${t.id}` === id) ?? null;
}

/** Reads `themes/` again: after an import or a removal, and at launch. */
export async function loadImportedThemes() {
  try {
    importedThemes = await api.customThemes();
  } catch {
    return;
  }
  const shown = shownTheme(state.appearance);
  const theme = isImported(shown) ? importedTheme(shown) : null;
  if (theme) localStorage.setItem('ava.importedTheme', JSON.stringify(theme));
  else localStorage.removeItem('ava.importedTheme');
  applyAppearance();
  for (const listener of themeListeners) listener();
}

export function useImportedThemes(): VsCodeTheme[] {
  return useSyncExternalStore(
    (listener) => {
      themeListeners.add(listener);
      return () => {
        themeListeners.delete(listener);
      };
    },
    () => importedThemes,
  );
}

let appliedScale = 0;

/** How many window points a CSS pixel of the page takes: native views laid over the page (browser tabs) need it. */
export function pageScale(): number {
  return appliedScale || 1;
}

/** The webview's own zoom in the app (it scales pixel sizes too); CSS zoom in a browser. */
async function setScale(scale: number) {
  if (scale === appliedScale) return;
  appliedScale = scale;
  if ('__TAURI_INTERNALS__' in window) {
    try {
      const { getCurrentWebview } = await import('@tauri-apps/api/webview');
      await getCurrentWebview().setZoom(scale);
      return;
    } catch {
      // Falls back to CSS below.
    }
  }
  document.documentElement.style.setProperty('zoom', String(scale));
}

/** How Markdown files open in the Code tab: `split` (source and preview), `code` or `preview`. */
export const MARKDOWN_VIEW_KEY = 'markdown.view';

/** The columns the board's list shows, in their order: ids of `TaskList`'s columns. */
export const TASK_LIST_COLUMNS_KEY = 'tasks.listColumns';

/**
 * Preferences this Mac's localStorage held before settings.json had them: moved once, at the first read of the file
 * (unless the file has its own value already), then taken out of localStorage.
 */
const FROM_LOCAL_STORAGE: { from: string; to: string; value: (text: string) => unknown }[] = [
  {
    from: 'ava.markdown.mode',
    to: MARKDOWN_VIEW_KEY,
    value: (text) => (text === 'code' || text === 'preview' || text === 'split' ? text : undefined),
  },
  {
    from: 'taskList.columns',
    to: TASK_LIST_COLUMNS_KEY,
    value: (text) => {
      const list: unknown = JSON.parse(text);
      return Array.isArray(list) ? list.filter((id) => typeof id === 'string') : undefined;
    },
  },
  { from: 'ava.simulator.device', to: 'simulator.device', value: (text) => text || undefined },
];

async function moveFromLocalStorage(file: SettingsFile): Promise<SettingsFile> {
  let current = file;
  // Without a file, its values are the defaults: a value moved is the user's own.
  const fresh = file.modified === 0;
  for (const { from, to, value } of FROM_LOCAL_STORAGE) {
    const text = localStorage.getItem(from);
    if (text === null) continue;
    let next: unknown;
    try {
      next = value(text);
    } catch {
      // A broken value is not moved.
    }
    if (next !== undefined && (fresh || !(to in current.values))) current = await api.setSetting(to, next);
    localStorage.removeItem(from);
  }
  return current;
}

/** Reads settings.json again, if it changed since the last read. */
export async function loadSettings() {
  try {
    let file = await api.settingsFile();
    const before = state.file;
    if (before && file.modified === before.modified && file.error === before.error) return;
    // Never written over while it does not parse.
    if (!before && !file.error) file = await moveFromLocalStorage(file);
    publish({ file, appearance: file.error ? state.appearance : parse(file.values) });
    // Keep awake, quota tracking and agent accounts follow the file too.
    if (before && !file.error) void api.syncSettings().catch(() => {});
  } catch {
    // Keeps what is shown.
  }
}

/** Follows settings.json: read at launch, when AVA comes to the front, and every few seconds while it is. */
export function watchSettings() {
  void loadSettings();
  void loadImportedThemes();
  void loadKeybindings();
  void readReduceTransparency();
  window.addEventListener('focus', () => {
    void loadSettings();
    void loadKeybindings();
    void readReduceTransparency();
  });
  setInterval(() => {
    if (!document.hasFocus()) return;
    void loadSettings();
    void loadKeybindings();
  }, 2000);
}

/** Writes appearance settings to settings.json; shown at once, before the file is written. */
export function setAppearance(change: Partial<Appearance>) {
  const before = state.appearance;
  void optimistic({
    apply: () => publish({ ...state, appearance: { ...state.appearance, ...change } }),
    call: async () => {
      for (const field of FIELDS) {
        if (field in change) state = { ...state, file: await api.setSetting(KEYS[field], change[field]) };
      }
    },
    commit: notify,
    // Back to what was shown, but for what another change set meanwhile.
    rollback: () => {
      const back = { ...state.appearance };
      for (const field of FIELDS) if (field in change) Object.assign(back, { [field]: before[field] });
      publish({ ...state, appearance: back });
    },
    error: 'Couldn’t save the appearance',
    id: 'appearance',
  });
}

/** Writes one setting to settings.json (null removes it). */
export function setSetting(key: string, value: unknown): Promise<boolean> {
  const before = state.file?.values[key];
  const had = state.file ? key in state.file.values : false;
  // Only this key, so a change made meanwhile to another one stays.
  const put = (present: boolean, next: unknown) => {
    if (!state.file) return;
    const values = Object.fromEntries(Object.entries(state.file.values).filter(([k]) => k !== key));
    if (present) values[key] = next;
    state = { ...state, file: { ...state.file, values } };
    notify();
  };
  return optimistic({
    apply: () => put(value !== null && value !== undefined, value),
    call: () => api.setSetting(key, value),
    commit: (file) => {
      state = { ...state, file };
      notify();
    },
    rollback: () => put(had, before),
    error: 'Couldn’t save the setting',
    id: `setting:${key}`,
  });
}

/** Back to the defaults: the keys leave settings.json. */
export function resetAppearance(fields: (keyof Appearance)[]) {
  const before = state.appearance;
  void optimistic({
    apply: () => {
      const appearance = { ...state.appearance };
      for (const field of fields) Object.assign(appearance, { [field]: DEFAULTS[field] });
      publish({ ...state, appearance });
    },
    call: async () => {
      for (const field of fields) state = { ...state, file: await api.setSetting(KEYS[field], null) };
    },
    commit: notify,
    rollback: () => {
      const back = { ...state.appearance };
      for (const field of fields) Object.assign(back, { [field]: before[field] });
      publish({ ...state, appearance: back });
    },
    error: 'Couldn’t reset the appearance',
    id: 'appearance',
  });
}

export function zoom(direction: 1 | -1 | 0) {
  if (direction === 0) {
    setAppearance({ zoom: 1 });
    return;
  }
  const z = state.appearance.zoom;
  const next =
    direction > 0 ? ZOOM_STEPS.find((s) => s > z + 0.001) : [...ZOOM_STEPS].reverse().find((s) => s < z - 0.001);
  if (next) setAppearance({ zoom: next });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useAppearance(): [Appearance, (change: Partial<Appearance>) => void] {
  const value = useSyncExternalStore(subscribe, () => state.appearance);
  return [value, setAppearance];
}

/** settings.json as last read: its path, and why it does not parse. */
export function useSettingsFile(): SettingsFile | null {
  return useSyncExternalStore(subscribe, () => state.file);
}

/** Shows a font for a moment, while the picker hovers it; `null` puts the chosen one back. */
export function previewFont(kind: 'ui' | 'code', name: string | null) {
  const chosen = kind === 'ui' ? state.appearance.uiFont : state.appearance.codeFont;
  document.documentElement.style.setProperty(
    kind === 'ui' ? '--ava-font-sans' : '--ava-font-mono',
    fontStack(name ?? chosen, kind),
  );
}

/** The open project's own settings, over the user's (`Project.settings`): every view inside a project reads them. */
export const ProjectSettings = createContext<Readonly<Record<string, unknown>> | null>(null);

/** One value of settings.json as last read, without React; undefined when it is not set. */
export function getSetting(key: string): unknown {
  return state.file?.values[key];
}

/** A setting: the open project's own value, else the user's from settings.json. */
export function useSettingValue(key: string): unknown {
  const own = useContext(ProjectSettings);
  const user = useSyncExternalStore(subscribe, () => state.file?.values[key]);
  return own && key in own ? own[key] : user;
}

/** A setting as the user set it, whatever the open project says. */
export function useUserSettingValue(key: string): unknown {
  return useSyncExternalStore(subscribe, () => state.file?.values[key]);
}

/** Who changed the cursor's line, faint at its end: on unless settings.json says `false`. */
export const INLINE_BLAME_KEY = 'git.blame.inline';
/** VS Code's name for it, still read when `git.blame.inline` is not set. */
const VSCODE_INLINE_BLAME_KEY = 'git.blame.editorDecoration.enabled';

export function useInlineBlame(): boolean {
  const own = useSettingValue(INLINE_BLAME_KEY);
  const vscode = useSettingValue(VSCODE_INLINE_BLAME_KEY);
  return (own ?? vscode) !== false;
}

export function inlineBlameOn(): boolean {
  return (getSetting(INLINE_BLAME_KEY) ?? getSetting(VSCODE_INLINE_BLAME_KEY)) !== false;
}

/** The Ollama model that completes code as you type; unset: no autocomplete. */
export const AUTOCOMPLETE_KEY = 'editor.autocomplete';

/** Fetch the open project's remotes every few minutes, as VS Code's `git.autofetch`. */
export const AUTOFETCH_KEY = 'git.autofetch';
