import { invoke, isTauri } from '@tauri-apps/api/core';
import { useEffect, useRef, useSyncExternalStore } from 'react';

import { useSettingsFile } from './appearance';
import { useProblems } from './diagnostics';
import { version } from './updates';

/**
 * Discord Rich Presence, as vscord does it for VS Code: the project, the file and the session one works on show on
 * one's Discord profile. Every part is a template in settings.json (`discord.*`); placeholders in braces:
 * {project} {session} {branch} {file} {file_name} {file_extension} {folder} {language} {line} {column} {problems}
 * {errors} {warnings} {view} {agent} {app}.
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
  'discord.largeImage': 'https://raw.githubusercontent.com/TheoBIET/AVA-Code/main/apps/desktop/brand/logo-1024.png',
  'discord.largeImageText': '{app}',
  'discord.buttons.repository': false,
  'discord.buttons.repository.label': 'View repository',
  'discord.buttons.custom.label': '',
  'discord.buttons.custom.url': '',
  'discord.ignore.projects': [],
};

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
      const ignoredList = setting('discord.ignore.projects');
      const ignored = Array.isArray(ignoredList) && ignoredList.includes(now.project ?? '');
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
      };
      placeholders.problems =
        on('discord.problems.enabled') && count > 0
          ? get('discord.problems.text').replace('{problems}', String(count))
          : '';

      let details: string;
      let state: string;
      if (idle) {
        details = get('discord.details.idle');
        state = get('discord.state.idle');
      } else if (!now.project) {
        details = get('discord.details.home');
        state = get('discord.state.home');
      } else if (now.terminal) {
        details = get('discord.details.terminal');
        state = now.terminal.agent ? get('discord.state.agent') : get('discord.state.terminal');
      } else if (now.browser) {
        details = get('discord.details.terminal');
        state = get('discord.state.browser');
      } else if (now.file) {
        details = get(now.editing ? 'discord.details.editing' : 'discord.details.viewing');
        state = get(now.editing ? 'discord.state.editing' : 'discord.state.viewing');
      } else {
        details = get('discord.details.project');
        state = get('discord.state.project');
      }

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
          large_image: get('discord.largeImage') || undefined,
          large_text: field(fill(get('discord.largeImageText'), placeholders)),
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
