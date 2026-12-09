import { invoke, isTauri } from '@tauri-apps/api/core';
import { useEffect, useRef, useSyncExternalStore } from 'react';

import { useSettingsFile } from './appearance';
import { useProblems } from './diagnostics';
import { formatBytes } from './format';
import { version } from './updates';

/**
 * Discord Rich Presence, as vscord does it for VS Code: the project, the file and the session one works on show on
 * one's Discord profile. Every part is a template in settings.json (`discord.*`); placeholders in braces:
 * {project} {session} {branch} {file} {file_name} {file_extension} {folder} {language} {line} {column} {problems}
 * {errors} {warnings} {view} {agent} {app} {lang} {language_icon} {file_size} {total_lines}.
 */

/** What AVA shows right now, told by the views. */
export type Activity = {
  project: string | null;
  session: string | null;
  branch: string | null;
  /** The tab: Overview, Tasks, Code… */
  view: string | null;
  /** The file on screen, relative to the project. */
  file: string | null;
  language: string | null;
  line: number | null;
  /** The file's length, in lines and bytes. */
  lines: number | null;
  size: number | null;
  column: number | null;
  /** The file has unsaved changes: editing rather than viewing. */
  editing: boolean;
  /** A terminal tab: its agent (Claude Code, Codex) if it runs one. */
  terminal: { agent: string | null } | null;
  browser: boolean;
  repository: string | null;
};

const EMPTY: Activity = {
  project: null,
  session: null,
  branch: null,
  view: null,
  file: null,
  language: null,
  line: null,
  lines: null,
  size: null,
  column: null,
  editing: false,
  terminal: null,
  browser: false,
  repository: null,
};

let activity: Activity = EMPTY;
const listeners = new Set<() => void>();

/** A view tells what is on screen; the rest stays as it was. */
export function reportActivity(change: Partial<Activity>) {
  const next = { ...activity, ...change };
  if (JSON.stringify(next) === JSON.stringify(activity)) return;
  activity = next;
  for (const listener of listeners) listener();
}

function useActivity() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => activity,
  );
}

/** vscord's icons (MIT): one PNG per language or tool, which Discord shows from a link. */
const ICONS = 'https://raw.githubusercontent.com/leonardssh/vscord/main/assets/icons';
const LOGO = 'https://raw.githubusercontent.com/TheoBIET/AVA-Code/main/apps/desktop/brand/logo-1024.png';

/** A file's icon among vscord's, by its name first (package.json, Cargo.toml…), then its extension. */
const ICON_NAMES: [RegExp, string][] = [
  [/(^|\/)package\.json$|\.npmrc$/, 'npm'],
  [/(^|\/)cargo\.(toml|lock)$/i, 'cargo'],
  [/(^|\/)(docker-compose\.ya?ml|dockerfile)$/i, 'docker'],
  [/(^|\/)\.env(\..*)?$/, 'env'],
  [/(^|\/)\.git(ignore|attributes|modules)$/, 'git'],
  [/(^|\/)yarn\.lock$/, 'yarn'],
  [/(^|\/)makefile$/i, 'makefile'],
  [/(^|\/)tailwind\.config\.\w+$/, 'tailwind'],
  [/(^|\/)\.prettierrc/, 'prettier'],
  [/(^|\/)(\.eslintrc|eslint\.config)/, 'eslint'],
  [/\.tsx$/, 'tsx'],
  [/\.(ts|mts|cts)$/, 'ts'],
  [/\.jsx$/, 'jsx'],
  [/\.(js|mjs|cjs)$/, 'js'],
  [/\.rs$/, 'rust'],
  [/\.py$/, 'python'],
  [/\.go$/, 'go'],
  [/\.swift$/, 'swift'],
  [/\.kts?$/, 'kotlin'],
  [/\.java$/, 'java'],
  [/\.rb$/, 'ruby'],
  [/\.php$/, 'php'],
  [/\.cs$/, 'csharp'],
  [/\.(cpp|cc|hpp)$/, 'cpp'],
  [/\.(c|h)$/, 'c'],
  [/\.vue$/, 'vue'],
  [/\.svelte$/, 'svelte'],
  [/\.astro$/, 'astro'],
  [/\.dart$/, 'dart'],
  [/\.zig$/, 'zig'],
  [/\.exs?$/, 'elixir'],
  [/\.hs$/, 'haskell'],
  [/\.scala$/, 'scala'],
  [/\.lua$/, 'lua'],
  [/\.nix$/, 'nix'],
  [/\.tf$/, 'terraform'],
  [/\.prisma$/, 'prisma'],
  [/\.(graphql|gql)$/, 'graphql'],
  [/\.jsonc?$/, 'json'],
  [/\.mdx?$/, 'markdown'],
  [/\.scss$/, 'scss'],
  [/\.css$/, 'css'],
  [/\.html?$/, 'html'],
  [/\.ya?ml$/, 'yaml'],
  [/\.toml$/, 'toml'],
  [/\.(sh|bash|zsh)$/, 'shell'],
  [/\.sql$/, 'sql'],
  [/\.xml$/, 'xml'],
  [/\.svg$/, 'svg'],
];

export function languageIcon(path: string): string {
  return ICON_NAMES.find(([pattern]) => pattern.test(path))?.[1] ?? 'text';
}

/** `*` within a folder, `**` across folders, `?` one character; a pattern without `/` matches the file's name. */
export function globMatches(pattern: string, path: string): boolean {
  const source = pattern
    .trim()
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*\/?/g, '\u0000')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]')
    .replaceAll('\u0000', '.*');
  const subject = pattern.includes('/') ? path : (path.split('/').pop() ?? path);
  return new RegExp(`^${source}$`, 'i').test(subject);
}

/** A repository link's host and owner: `github.com` and `acme` for https://github.com/acme/shop. */
function hostAndOwner(url: string | null): { host: string; owner: string } | null {
  const match = url?.match(/^(?:https?:\/\/|git@)([^/:]+)[/:]([^/]+)/);
  return match ? { host: match[1]?.toLowerCase() ?? '', owner: match[2]?.toLowerCase() ?? '' } : null;
}

/** Why the presence is hidden for what is on screen, by the user's ignore rules; null when it shows. */
export function ignoredBy(
  now: Pick<Activity, 'project' | 'file' | 'repository'>,
  rules: { projects: string[]; files: string[]; gitHosts: string[]; organizations: string[] },
): string | null {
  if (now.project && rules.projects.includes(now.project)) return 'project';
  if (now.file && rules.files.some((glob) => glob.trim() && globMatches(glob, now.file ?? ''))) return 'file';
  const repo = hostAndOwner(now.repository);
  if (repo && rules.gitHosts.some((host) => host.trim().toLowerCase() === repo.host)) return 'gitHost';
  if (repo && rules.organizations.some((org) => org.trim().toLowerCase() === repo.owner)) return 'organization';
  return null;
}

export const DEFAULT_APP_ID = '1580012135210160291';

/** The defaults, as settings.json keys: vscord's, in AVA's terms. */
export const PRESENCE_DEFAULTS: Record<string, string | number | boolean | string[]> = {
  'discord.enabled': true,
  'discord.appId': DEFAULT_APP_ID,
  'discord.privacyMode': false,
  'discord.showElapsedTime': true,
  'discord.resetElapsedTimePerProject': true,
  'discord.resetElapsedTimePerFile': false,
  'discord.idle.enabled': true,
  'discord.idle.timeout': 300,
  'discord.idle.clear': false,
  'discord.problems.enabled': true,
  'discord.problems.text': ' · {problems} problems',
  'discord.details.editing': '{project} · {branch}',
  'discord.state.editing': 'Editing {file_name}:{line}:{column}{problems}',
  'discord.details.viewing': '{project} · {branch}',
  'discord.state.viewing': 'Reading {file_name}',
  'discord.details.terminal': '{project} · {branch}',
  'discord.state.terminal': 'In the terminal',
  'discord.state.agent': 'Working with {agent}',
  'discord.state.browser': 'In the browser',
  'discord.details.project': '{project}',
  'discord.state.project': '{view}',
  'discord.details.home': 'Choosing a project',
  'discord.state.home': '',
  'discord.details.idle': 'Idle',
  'discord.state.idle': '{project}',
  'discord.largeImage': LOGO,
  'discord.largeImageText': '{app}',
  // Per situation, over the two above: editing, viewing, terminal, agent, browser, project, home, idle.
  'discord.largeImage.editing': '{language_icon}',
  'discord.largeImageText.editing': 'Editing a {language} file',
  'discord.largeImage.viewing': '{language_icon}',
  'discord.largeImageText.viewing': 'Reading a {language} file',
  'discord.smallImage': LOGO,
  'discord.smallImageText': '{app}',
  'discord.smallImage.idle': `${ICONS}/idle.png`,
  'discord.smallImageText.idle': 'Away',
  'discord.swapImages': false,
  'discord.languageIconUrl': `${ICONS}/{icon}.png`,
  'discord.buttons.repository': false,
  'discord.buttons.repository.label': 'View repository',
  'discord.buttons.custom.label': '',
  'discord.buttons.custom.url': '',
  'discord.ignore.projects': [],
  'discord.ignore.files': [],
  'discord.ignore.gitHosts': [],
  'discord.ignore.organizations': [],
};

/** The situations a template or an image can be set for. */
type Situation = 'editing' | 'viewing' | 'terminal' | 'agent' | 'browser' | 'project' | 'home' | 'idle';

function fill(template: string, values: Record<string, string>): string {
  return template
    .replace(/\{(\w+)\}/g, (_, name: string) => values[name] ?? '')
    .replace(/\s*·\s*$/, '')
    .replace(/^\s*·\s*/, '')
    .trim();
}

/** Discord wants 2 to 128 characters. */
function field(text: string): string | undefined {
  if (text.length < 2) return undefined;
  return text.length > 128 ? `${text.slice(0, 127)}…` : text;
}

/** Sends the presence while AVA runs: called once, in the app's root. */
export function usePresence() {
  const file = useSettingsFile();
  const now = useActivity();
  const problems = useProblems();
  const lastInput = useRef(Date.now());
  const started = useRef({ at: Date.now(), project: null as string | null, file: null as string | null });

  // Input, for idle.
  useEffect(() => {
    const touch = () => {
      lastInput.current = Date.now();
    };
    window.addEventListener('keydown', touch);
    window.addEventListener('mousedown', touch);
    window.addEventListener('wheel', touch, { passive: true });
    return () => {
      window.removeEventListener('keydown', touch);
      window.removeEventListener('mousedown', touch);
      window.removeEventListener('wheel', touch);
    };
  }, []);

  const values = file?.values ?? {};
  // A setting, or its default when absent or of another type.
  const setting = (key: string): unknown => {
    const value = values[key];
    const fallback = PRESENCE_DEFAULTS[key];
    return typeof value === typeof fallback ? value : fallback;
  };
  const get = (key: string): string => {
    const value = setting(key);
    return typeof value === 'string' ? value : '';
  };
  const on = (key: string): boolean => setting(key) === true;

  useEffect(() => {
    if (!isTauri()) return;
    const send = () => {
      const appId = get('discord.appId') || DEFAULT_APP_ID;
      const list = (key: string): string[] => {
        const value = setting(key);
        return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
      };
      const ignored = ignoredBy(now, {
        projects: list('discord.ignore.projects'),
        files: list('discord.ignore.files'),
        gitHosts: list('discord.ignore.gitHosts'),
        organizations: list('discord.ignore.organizations'),
      });
      if (!on('discord.enabled') || ignored) {
        void invoke('discord_presence', { appId, activity: null });
        return;
      }
      const idleFor = (Date.now() - lastInput.current) / 1000;
      const idle = on('discord.idle.enabled') && idleFor > Number(setting('discord.idle.timeout'));
      if (idle && on('discord.idle.clear')) {
        void invoke('discord_presence', { appId, activity: null });
        return;
      }

      // The elapsed time restarts with another project or file, if so chosen.
      const s = started.current;
      if (
        (on('discord.resetElapsedTimePerProject') && s.project !== now.project) ||
        (on('discord.resetElapsedTimePerFile') && s.file !== now.file)
      ) {
        s.at = Date.now();
      }
      s.project = now.project;
      s.file = now.file;

      const privacy = on('discord.privacyMode');
      const name = now.file?.split('/').pop() ?? '';
      const dot = name.lastIndexOf('.');
      const count = problems && problems.path === now.file ? problems.errors + problems.warnings : 0;
      const placeholders: Record<string, string> = {
        project: privacy ? 'a project' : (now.project ?? ''),
        session: privacy ? '' : (now.session ?? ''),
        branch: privacy ? '' : (now.branch ?? ''),
        file: privacy ? 'a file' : (now.file ?? ''),
        file_name: privacy ? 'a file' : name,
        file_extension: dot > 0 ? name.slice(dot) : '',
        folder: privacy ? '' : (now.file?.split('/').slice(-2, -1)[0] ?? ''),
        language: now.language ?? '',
        line: String(now.line ?? ''),
        column: String(now.column ?? ''),
        errors: String(problems?.errors ?? 0),
        warnings: String(problems?.warnings ?? 0),
        view: now.view ?? '',
        agent: now.terminal?.agent ?? '',
        app: `AVA Code ${version}`,
        lang: (now.language ?? '').toLowerCase(),
        language_icon: now.file ? get('discord.languageIconUrl').replace('{icon}', languageIcon(now.file)) : '',
        file_size: now.size === null ? '' : formatBytes(now.size),
        total_lines: now.lines === null ? '' : String(now.lines),
      };
      placeholders.problems =
        on('discord.problems.enabled') && count > 0
          ? get('discord.problems.text').replace('{problems}', String(count))
          : '';

      let situation: Situation = 'project';
      if (idle) situation = 'idle';
      else if (!now.project) situation = 'home';
      else if (now.terminal) situation = now.terminal.agent ? 'agent' : 'terminal';
      else if (now.browser) situation = 'browser';
      else if (now.file) situation = now.editing ? 'editing' : 'viewing';
      // The agent and the browser share the terminal's first line.
      const detailsKey = situation === 'agent' || situation === 'browser' ? 'terminal' : situation;
      const details = get(`discord.details.${detailsKey}`);
      const state = get(`discord.state.${situation}`);
      // An image for this situation, else the general one; a template, filled like the lines.
      const image = (key: string) => {
        const own = values[`${key}.${situation}`];
        const template = (typeof own === 'string' && own) || get(`${key}.${situation}`) || get(key);
        return fill(template, placeholders);
      };
      let large = { image: image('discord.largeImage'), text: image('discord.largeImageText') };
      let small = { image: image('discord.smallImage'), text: image('discord.smallImageText') };
      if (on('discord.swapImages')) [large, small] = [small, large];
      if (!large.image) [large, small] = [small, { image: '', text: '' }];
      // The same picture twice says nothing.
      if (small.image === large.image) small = { image: '', text: '' };

      const buttons: { label: string; url: string }[] = [];
      if (on('discord.buttons.repository') && now.repository && !privacy) {
        buttons.push({ label: get('discord.buttons.repository.label'), url: now.repository });
      }
      const custom = { label: get('discord.buttons.custom.label'), url: get('discord.buttons.custom.url') };
      if (custom.label && /^https?:\/\//.test(custom.url)) buttons.push(custom);

      const presence = {
        details: field(fill(details, placeholders)),
        state: field(fill(state, placeholders)),
        timestamps: on('discord.showElapsedTime') && !idle ? { start: Math.floor(s.at / 1000) } : undefined,
        assets: {
          large_image: large.image || undefined,
          large_text: field(large.text),
          small_image: small.image || undefined,
          small_text: field(small.text),
        },
        buttons: buttons.length > 0 ? buttons.slice(0, 2) : undefined,
      };
      void invoke('discord_presence', { appId, activity: JSON.parse(JSON.stringify(presence)) }).catch(() => {});
    };
    send();
    // Idle comes with time, not with a change.
    const timer = window.setInterval(send, 30_000);
    return () => window.clearInterval(timer);
    // `get` reads `values`.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [now, problems, values]);
}
