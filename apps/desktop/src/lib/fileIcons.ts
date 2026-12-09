import { useSyncExternalStore } from 'react';

import { useSettingValue } from './appearance';

/**
 * File and folder icons from Material Icon Theme (MIT), the VS Code extension: its 1,261 icons and its own mappings
 * by file name, extension, language and folder name, resolved the way VS Code resolves them. settings.json can add
 * mappings, with the extension's own keys:
 *
 *   "icons.theme": "material" | "minimal",
 *   "icons.files.associations": { "*.proto": "proto", "Justfile": "makefile" },
 *   "icons.folders.associations": { "infra": "terraform" }
 *
 * A file value is an icon's name (see `iconNames()`); a folder value drops the `folder-` prefix, as in the extension.
 */

type Mapping = Record<string, string>;
type Manifest = {
  file: string;
  folder: string;
  folderExpanded: string;
  rootFolder: string;
  rootFolderExpanded: string;
  fileExtensions: Mapping;
  fileNames: Mapping;
  languageIds: Mapping;
  folderNames: Mapping;
  folderNamesExpanded: Mapping;
  light: {
    fileExtensions: Mapping;
    fileNames: Mapping;
    languageIds: Mapping;
    folderNames: Mapping;
    folderNamesExpanded: Mapping;
  };
};

// Each icon is its own file, fetched the first time it shows.
const urls = import.meta.glob<string>('../../node_modules/material-icon-theme/icons/*.svg', {
  query: '?url',
  import: 'default',
  eager: true,
});
const ICONS = new Map<string, string>();
for (const [path, url] of Object.entries(urls)) ICONS.set(path.slice(path.lastIndexOf('/') + 1, -4), url);

let manifest: Manifest | null = null;
const listeners = new Set<() => void>();
void import('material-icon-theme/dist/material-icons.json').then((module: { default: unknown }) => {
  if (!isManifest(module.default)) return;
  manifest = module.default;
  for (const listener of listeners) listener();
});

function isManifest(value: unknown): value is Manifest {
  return (
    typeof value === 'object' &&
    value !== null &&
    'fileExtensions' in value &&
    'folderNames' in value &&
    'light' in value
  );
}

function useManifest() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => manifest,
  );
}

/** Extensions VS Code knows by language rather than by the theme's extension list. */
const LANGUAGES: Mapping = {
  yml: 'yaml',
  xml: 'xml',
  java: 'java',
  scss: 'scss',
  sass: 'sass',
  less: 'less',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  cc: 'cpp',
  hpp: 'cpp',
  cs: 'csharp',
  php: 'php',
  rb: 'ruby',
  swift: 'swift',
  kt: 'kotlin',
  lua: 'lua',
  sql: 'sql',
  pl: 'perl',
  r: 'r',
  dart: 'dart',
  scala: 'scala',
  ex: 'elixir',
  erl: 'erlang',
  hs: 'haskell',
  clj: 'clojure',
  fs: 'fsharp',
  vue: 'vue',
  bat: 'bat',
  ps1: 'powershell',
  diff: 'diff',
  ini: 'ini',
  jsonc: 'jsonc',
};

export type IconTheme = 'material' | 'minimal';

/** Whether the page is light: a light theme, or the system's light mode under `System`. */
function isLight() {
  const scheme = getComputedStyle(document.documentElement).colorScheme;
  if (scheme === 'light') return true;
  if (scheme === 'dark') return false;
  return !window.matchMedia('(prefers-color-scheme: dark)').matches;
}

function pick(maps: Mapping[], key: string): string | undefined {
  for (const map of maps) {
    const value = map[key];
    if (value) return value;
  }
  return undefined;
}

/** A file's icon name: its name, then its extensions from the longest (`test.ts` before `ts`), then its language. */
export function fileIconName(name: string, m: Manifest, custom: Mapping, light: boolean): string {
  const lower = name.toLowerCase();
  const own = Object.entries(custom);
  for (const [pattern, icon] of own) if (!pattern.startsWith('*') && pattern.toLowerCase() === lower) return icon;
  const names = light ? [m.light.fileNames, m.fileNames] : [m.fileNames];
  const byName = pick(names, lower) ?? pick(names, name);
  if (byName) return byName;
  const extensions = light ? [m.light.fileExtensions, m.fileExtensions] : [m.fileExtensions];
  const parts = lower.split('.');
  for (let i = 1; i < parts.length; i++) {
    const extension = parts.slice(i).join('.');
    const custom = own.find(([pattern]) => pattern.toLowerCase() === `*.${extension}`)?.[1];
    if (custom) return custom;
    const icon = pick(extensions, extension);
    if (icon) return icon;
  }
  const language = LANGUAGES[parts[parts.length - 1] ?? ''];
  const byLanguage = language && pick(light ? [m.light.languageIds, m.languageIds] : [m.languageIds], language);
  return byLanguage || m.file;
}

export function folderIconName(name: string, open: boolean, m: Manifest, custom: Mapping, light: boolean): string {
  const lower = name.toLowerCase();
  const own = custom[name] ?? custom[lower];
  if (own) return `folder-${own}${open ? '-open' : ''}`;
  const base = open ? m.folderNamesExpanded : m.folderNames;
  const lightMap = open ? m.light.folderNamesExpanded : m.light.folderNames;
  const maps = light ? [lightMap, base] : [base];
  return pick(maps, lower) ?? (open ? m.folderExpanded : m.folder);
}

function mapping(value: unknown): Mapping {
  if (typeof value !== 'object' || value === null) return {};
  return Object.fromEntries(Object.entries(value).filter((e): e is [string, string] => typeof e[1] === 'string'));
}

export function iconUrl(icon: string): string | undefined {
  return ICONS.get(icon);
}

/** Every icon name, for settings.json. */
export function iconNames(): string[] {
  return [...ICONS.keys()].sort();
}

/** The icon of a file or folder, or null while the mappings load or when the theme is `minimal`. */
export function useIconUrl(name: string, kind: 'file' | 'folder', open = false): string | null {
  const m = useManifest();
  const theme = useSettingValue('icons.theme');
  const files = mapping(useSettingValue('icons.files.associations'));
  const folders = mapping(useSettingValue('icons.folders.associations'));
  if (!m || theme === 'minimal') return null;
  const light = isLight();
  const icon = kind === 'file' ? fileIconName(name, m, files, light) : folderIconName(name, open, m, folders, light);
  return iconUrl(icon) ?? iconUrl(kind === 'file' ? m.file : m.folder) ?? null;
}
