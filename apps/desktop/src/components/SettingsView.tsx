import {
  ArrowSquareOutIcon,
  ArrowsClockwiseIcon,
  CaretUpDownIcon,
  ChartBarIcon,
  CheckIcon,
  ClockCounterClockwiseIcon,
  CodeIcon,
  CopyIcon,
  DeviceMobileIcon,
  DownloadSimpleIcon,
  FolderIcon,
  GitCommitIcon,
  GlobeIcon,
  InfoIcon,
  KanbanIcon,
  KeyboardIcon,
  MagnifyingGlassIcon,
  MicrophoneIcon,
  PaletteIcon,
  PawPrintIcon,
  PlugIcon,
  RobotIcon,
  ScrollIcon,
  SignOutIcon,
  SlidersHorizontalIcon,
  SmileyIcon,
  SparkleIcon,
  TerminalWindowIcon,
  UserCircleIcon,
  UsersIcon,
  XIcon,
} from '@getnothing/icons';
import { getVersion } from '@tauri-apps/api/app';
import { openUrl } from '@tauri-apps/plugin-opener';
import DOMPurify from 'dompurify';
import { marked } from 'marked';
import { type ComponentType, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';

import { type ForgeAccount, accountSite } from '@/lib/accounts';
import {
  AGENT_NAMES,
  type AppRelease,
  type BranchBuild,
  type GitHubProfile,
  type KeepAwakeStatus,
  type MacosPermission,
  type WslDistros,
  type WslStatus,
  type MacosPermissionId,
  type MacosPermissionStatus,
  type Project,
  type SharedRole,
  type SpeechStatus,
  api,
  errorMessage,
} from '@/lib/api';
import { AUTOFETCH_KEY, useSettingValue, useSettingsFile, useUserSettingValue } from '@/lib/appearance';
import { DiscordIcon, RailwayIcon } from '@/lib/brandIcons';
import { shortcutLabel } from '@/lib/commands';
import { DICTATION_LANGUAGE_KEY, DICTATION_MODEL_KEY, setupDictation, useDictation } from '@/lib/dictation';
import { formatAgo, shortPath } from '@/lib/format';
import { COMMIT_AGENT_KEY, quickAgent } from '@/lib/gitmoji';
import type { IconComponent } from '@/lib/icons';
import { notify } from '@/lib/notify';
import { optimistic } from '@/lib/optimistic';
import { keyLabel, isMac, isWindows, MACHINE, SYSTEM } from '@/lib/platform';
import { repoServices } from '@/lib/repos';
import {
  AGENT_KEY,
  CLAUDE_MODES,
  CLAUDE_PERMISSIONS_KEY,
  CODEX_APPROVAL_KEY,
  CODEX_MODES,
  sessionAgent,
} from '@/lib/sessionAgent';
import { connecting, refreshShared, useShared } from '@/lib/shared';
import { BRANCH_KEY, CHANNEL_KEY, ON_LAUNCH_KEY, updateChannel } from '@/lib/updates';
import { useAccounts } from '@/lib/useAccounts';
import type { Agents } from '@/lib/useAgents';
import type { GitHub } from '@/lib/useGitHub';
import { useGitLab } from '@/lib/useGitLab';
import { DEFAULT_RUNTIME_KEY, MEMBER_RUNTIMES, defaultRuntime, modelKey } from '@/lib/workforce';

import { AgentSettings, SESSION_AGENTS, SessionSettings } from './AgentSettings';
import { AiSettings } from './AiSettings';
import { AppearanceSettings, SettingsFileBanner } from './AppearanceSettings';
import { SelectedAppIcon } from './AppIconImage';
import { AvaSkillsCard } from './AvaSkillsCard';
import { BoardAccessGraph } from './BoardAccessGraph';
import { BoardsMcpCard } from './BoardsMcpCard';
import { BrowserSettings } from './BrowserSettings';
import { CommitSettings, CommitWriting } from './CommitSettings';
import { CompanionSettings } from './companion/CompanionSettings';
import { DiscordSettings } from './DiscordSettings';
import { EditorSettings } from './EditorSettings';
import { ErrorBoundary } from './ErrorBoundary';
import { GitHubMark } from './GitHubMark';
import { GitLabMark, ProviderMark } from './GitLabMark';
import { IntegrationsSettings } from './IntegrationsSettings';
import { KeyboardSettings } from './KeyboardSettings';
import { LoginAvatar } from './LoginAvatar';
import { ModelField } from './ModelField';
import { reducesMotion } from './Motion';
import { useOverlay } from './Overlay';
import { DataSourcesSettings } from './pages/DataSources';
import { ProjectHistory } from './ProjectHistory';
import { ProjectLogo } from './ProjectLogo';
import { PropertySettings } from './PropertySettings';
import { RailwayLink } from './RailwayView';
import { Card, FieldSelect, Row, Section, Toggle, ToggleRow, save } from './SettingsParts';
import { SimulatorSettings } from './SimulatorSettings';
import { Skeleton } from './Skeleton';
import { SprintSettings } from './SprintSettings';
import { MODES } from './statusbar/KeepAwakeSegment';
import { SyncAccountRow, useSyncSession } from './SyncSignIn';
import { Tabs } from './Tabs';
import { TerminalSettings } from './TerminalSettings';
import { Button, IconButton, Input } from './ui';
import { UsageStats } from './UsageStats';
import { WorkflowSettings } from './WorkflowSettings';

export type SettingsSection =
  | 'project'
  | 'projectIntegrations'
  | 'allIntegrations'
  | 'history'
  | 'general'
  | 'appearance'
  | 'companion'
  | 'shortcuts'
  | 'agents'
  | 'sessions'
  | 'usage'
  | 'integrations'
  | 'editor'
  | 'ai'
  | 'terminal'
  | 'git'
  | 'gitmoji'
  | 'browser'
  | 'simulator'
  | 'dictation'
  | 'accounts'
  | 'railway'
  | 'discord'
  | 'updates'
  | 'patchNotes'
  | 'about';

type NavItem = {
  id: SettingsSection;
  label: string;
  /** One line under the page's title: what it holds. */
  detail?: ReactNode;
  icon: IconComponent | ComponentType<{ className?: string }>;
  /** Other words people search the page by. */
  keywords: string;
  /**
   * The page's settings as their rows and sections name them, each with its synonyms after a `|`: the search lists
   * the ones that match and scrolls to the one picked.
   */
  settings: string[];
  /**
   * Forms flow in two columns when the page is wide enough, sections side by side; galleries, tables and charts keep
   * the one column of the whole width.
   */
  columns?: boolean;
};

/** Sections side by side once the page has the room (a container query on the scroll area); `Section wide` spans both. */
const PAGE_COLUMNS =
  'flex flex-col gap-8 @4xl:block @4xl:columns-2 @4xl:gap-x-10 @4xl:*:mb-8 @4xl:*:break-inside-avoid @4xl:[&>[data-span]]:[column-span:all] @4xl:[&>[data-span]:not(:first-child)]:pt-8';

/** The pages, in the order people look for them, as Orca sorts its own. */
const NAV: { group: string; items: NavItem[] }[] = [
  {
    group: 'App',
    items: [
      {
        id: 'general',
        columns: true,
        label: 'General',
        detail: `Where your settings live, keeping this ${MACHINE} awake, and the access AVA needs.`,
        icon: SlidersHorizontalIcon,
        keywords: 'settings.json mac system',
        settings: [
          `Keep this ${MACHINE} awake|sleep caffeinate awake`,
          ...(isMac
            ? ['macOS permissions|accessibility screen recording microphone full disk access automation privacy tcc']
            : []),
        ],
      },
      {
        id: 'appearance',
        label: 'Appearance',
        detail: (
          <>
            How AVA looks. Saved in <span className="font-mono text-xs">settings.json</span>.
          </>
        ),
        icon: PaletteIcon,
        keywords: 'look',
        settings: [
          'Theme|dark light mode colours colors system',
          `When ${SYSTEM} is light|preferred theme`,
          `When ${SYSTEM} is dark|preferred theme`,
          'Editor themes|github dracula nord catppuccin monokai solarized tokyo',
          'Accent|colour color highlight',
          'Project light|wash glow tint project colour',
          'Translucency|glass blur transparency solid subtle',
          'Motion|animations animate reduce motion effects',
          'Density|compact comfortable rows spacing',
          'Interface font|typeface',
          'Text size|font size bigger smaller',
          'Zoom|scale',
          'Code font|monospace',
          'Code size',
          'Ligatures',
          'App icon|dock',
        ],
      },
      {
        id: 'companion',
        label: 'Companion',
        detail: 'AVA in the corner, and what it does.',
        icon: PawPrintIcon,
        keywords: 'pet buddy mascot ava animation',
        settings: [
          'Show the companion|corner',
          'Size',
          'What AVA does|states animations coding reading sleeping',
          "Agents' AVAs|team members",
        ],
      },
      {
        id: 'shortcuts',
        label: 'Keyboard',
        detail: 'Every command and its keys, VS Code’s keymap imported. Saved in keybindings.json.',
        icon: KeyboardIcon,
        keywords: 'keybindings hotkeys keys keyboard shortcuts vscode cursor keymap when record conflicts',
        settings: [
          'Keyboard shortcuts|keybindings.json record change remove reset conflicts',
          'Import from VS Code|cursor windsurf keybindings.json keymap',
        ],
      },
    ],
  },
  {
    group: 'Agents',
    items: [
      {
        id: 'agents',
        label: 'Agents',
        detail: `The coding agents on this ${MACHINE}, the one a session starts with, and how it shows.`,
        icon: RobotIcon,
        keywords: 'claude code codex cursor antigravity kilo coding agents',
        settings: [
          'Default agent|session agent',
          'Start it when a project opens|launch',
          'Terminal or chat|interface cli chat view',
          'Per agent|interface',
          'Installed agents|accounts login sign in quota',
          "AVA's servers for agents|mcp servers add-ons ava-board memory design",
        ],
      },
      {
        id: 'sessions',
        columns: true,
        label: 'Sessions',
        detail:
          'What agents may do without asking, what the inbox shows, when they wait for resources, and what happens after a crash.',
        icon: TerminalWindowIcon,
        keywords: 'worktree watchdog',
        settings: [
          'Permissions|approvals ask yolo bypass dangerously',
          'Claude Code permissions',
          'Codex permissions|approvals sandbox',
          'Play a sound when an agent finishes|chime notification sound',
          'Notify me when something needs me|inbox notifications macos alert',
          'Count on the Dock icon|inbox badge dock',
          'Inbox|needs you fyi quiet hidden kinds ci billing priority',
          'Count FYI too|inbox badge fyi',
          'Resource watchdog|cpu memory ram swap queue overload',
          'Hold agent starts when resources run short|watchdog queue',
          'Most agents at once|concurrent limit max',
          'Memory threshold|ram watchdog',
          'CPU threshold|watchdog',
          'Resume automatically when a limit resets|usage limit quota reset continue',
          'After a crash or restart|resume restart',
          'Resume message|prompt',
        ],
      },
      {
        id: 'usage',
        label: 'Usage and costs',
        detail: 'What the agents spent, from their own logs, at API prices.',
        icon: ChartBarIcon,
        keywords: 'tokens spend cost limits quota money',
        settings: [],
      },
      {
        id: 'integrations',
        label: 'Boards and skills',
        detail: 'The task boards and skills your agents use.',
        icon: KanbanIcon,
        keywords: 'mcp boards tasks server skills draft memory',
        settings: ['Task boards for agents|mcp server', 'Who writes where|access linked boards', 'Skills for agents'],
      },
    ],
  },
  {
    group: 'Code',
    items: [
      {
        id: 'editor',
        columns: true,
        label: 'Editor',
        detail: 'The Code tab: saving, indentation, what the editor shows.',
        icon: CodeIcon,
        keywords: 'code tab',
        settings: [
          'Auto save',
          'Format on save|prettier formatter',
          'Trim trailing spaces|whitespace',
          'End files with a new line|final newline',
          'Tab size|indent width',
          'Indent with spaces|tabs',
          'Detect indentation',
          'Word wrap|wrap lines',
          'Line numbers',
          'Indent guides',
          'Show spaces and tabs|whitespace render',
          'Rulers|column',
          'Block cursor',
          'Blinking cursor',
          'Close brackets and quotes|auto close',
          'Suggestions as you type|autocomplete intellisense quick suggestions',
          'Explorer side|left right file explorer',
          'Reveal the open file|explorer',
          'Sort order|explorer',
          'File icons|material icon theme',
          'Update imports when moving files|rename',
          'Change markers|git gutter diff decorations',
          'Inline blame|git blame',
          'Open in another editor|vscode cursor zed external',
        ],
      },
      {
        id: 'ai',
        columns: true,
        label: 'AI completion',
        detail: 'Suggestions as you type and inline edits, and where they come from.',
        icon: SparkleIcon,
        keywords: 'ai copilot cursor',
        settings: [
          'Tab completion|ghost text autocomplete inline suggestions copilot',
          'Suggestions from',
          'Delay',
          'Timeout',
          'Ollama model|local offline',
          'Inline edit (Ctrl+K)|ctrl+k cmd+k edit',
          'Provider|cursor copilot claude codex',
          'Backup provider|fallback',
          'Accounts|sign in copilot cursor',
          `What leaves your ${MACHINE}|privacy data`,
        ],
      },
      {
        id: 'terminal',
        columns: true,
        label: 'Terminal',
        detail: "Font, cursor, shell and keys of AVA's terminals.",
        icon: TerminalWindowIcon,
        keywords: 'console shell',
        settings: [
          'Font',
          'Font size',
          'Line height',
          'Cursor shape',
          'Blinking cursor',
          'Shell|zsh bash fish',
          'Scrollback|history lines',
          'Scroll speed|sensitivity',
          'Copy on select|clipboard',
          'Use Option as Meta|alt key',
          'Shift+Enter adds a new line',
          'Warn before pasting several lines|paste multiline',
          'Bell',
        ],
      },
      {
        id: 'git',
        columns: true,
        label: 'Git',
        detail: 'Fetching, and commit messages written by an agent.',
        icon: GitCommitIcon,
        keywords: 'commits source control',
        settings: [
          'Fetch automatically|autofetch remote',
          'Commit messages|ai write commit',
          'Model',
          'Commit rules|skill',
          'Prompt',
        ],
      },
      {
        id: 'gitmoji',
        label: 'Gitmoji',
        detail: 'The emoji each kind of commit starts with.',
        icon: SmileyIcon,
        keywords: 'emoji commit convention reference',
        settings: [],
      },
      {
        id: 'browser',
        columns: true,
        label: 'Browser',
        detail: "The built-in browser's home page, search and links.",
        icon: GlobeIcon,
        keywords: 'web',
        settings: ['Home page|new tab', 'Search engine|google duckduckgo', 'Open terminal links in AVA|links'],
      },
      {
        id: 'simulator',
        columns: true,
        label: 'Simulator',
        detail: 'iOS and Android simulators beside the code.',
        icon: DeviceMobileIcon,
        keywords: 'ios iphone ipad android emulator mobile xcode',
        settings: [
          'Xcode|ios',
          'Android SDK|emulator adb android_home',
          'Simulator app',
          'Device|iphone default',
          'Address to open|localhost url',
          'Screen refresh|fps frame rate',
        ],
      },
      {
        id: 'dictation',
        columns: true,
        label: 'Dictation',
        detail: `Speech to text on this ${MACHINE}, with whisper.cpp.`,
        icon: MicrophoneIcon,
        keywords: 'voice speech to text stt microphone',
        settings: ['Dictation|whisper', 'whisper.cpp|install homebrew', 'Language', 'Speech model|whisper model'],
      },
    ],
  },
  {
    group: 'Integrations',
    items: [
      {
        id: 'allIntegrations',
        label: 'Services',
        detail: 'Services every project can connect to.',
        icon: PlugIcon,
        keywords:
          'integrations connect all projects global railway supabase linear notion sentry stripe vercel mcp keys tokens',
        settings: [],
      },
      {
        id: 'accounts',
        columns: true,
        label: 'GitHub & GitLab',
        detail: 'Your GitHub and GitLab accounts, through their CLIs, and the primary one.',
        icon: UserCircleIcon,
        keywords: 'accounts github gitlab gh glab token login sign in self-hosted primary main profile you',
        settings: [
          'Primary account|main account shown you sidebar profile',
          'GitHub account|gh cli sign in',
          'GitLab accounts|glab cli sign in self-hosted instance',
        ],
      },
      {
        id: 'railway',
        columns: true,
        label: 'Railway',
        detail: 'Railway projects linked to yours, for deploys.',
        icon: RailwayIcon,
        keywords: 'deploy hosting link',
        settings: ['Link a project|railway project', 'Linked projects'],
      },
      {
        id: 'discord',
        columns: true,
        label: 'Discord',
        detail: 'What Discord shows while you work.',
        icon: DiscordIcon,
        keywords: 'rich presence status',
        settings: [
          'Discord status',
          'Show my activity on Discord',
          'Hide names|privacy',
          'Status text|lines placeholders',
          'Hide for|ignore',
        ],
      },
    ],
  },
  {
    group: 'AVA Code',
    items: [
      {
        id: 'updates',
        columns: true,
        label: 'Updates',
        detail: 'How AVA updates itself, and from which channel.',
        icon: DownloadSimpleIcon,
        keywords: 'upgrade new version',
        settings: [
          'Update when AVA opens|auto update',
          'Channel|stable experimental release candidate beta',
          'Branch|develop',
        ],
      },
      {
        id: 'patchNotes',
        label: 'Patch notes',
        detail: 'What changed in each version.',
        icon: ScrollIcon,
        keywords: 'changelog releases what is new versions',
        settings: [],
      },
      {
        id: 'about',
        label: 'About',
        detail: 'AVA Code, its version and where it comes from.',
        icon: InfoIcon,
        keywords: 'version',
        settings: [],
      },
    ],
  },
];

type Hit = { item: NavItem; settings: string[] };

/** The pages that match the search, each with the settings of it that match. */
function search(groups: { group: string; items: NavItem[] }[], query: string) {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (text: string) => words.every((w) => text.toLowerCase().includes(w));
  return groups.flatMap(({ group, items }) => {
    const hits: Hit[] = items.flatMap((item) => {
      const settings = item.settings.filter((s) => matches(s)).map((s) => s.split('|')[0] ?? s);
      const page = matches(`${item.label} ${item.keywords} ${group}`);
      return page || settings.length ? [{ item, settings }] : [];
    });
    return hits.length ? [{ group, hits }] : [];
  });
}

/** Scrolls to a setting of the page shown and makes it blink once, once the page has drawn it. */
function useReveal(section: SettingsSection, target: string | null) {
  useEffect(() => {
    if (!target) return undefined;
    let tries = 0;
    let timer = 0;
    const find = () => {
      const all = document.querySelectorAll<HTMLElement>('[data-setting]');
      const element = [...all].find((e) => e.dataset.setting?.toLowerCase() === target.toLowerCase());
      if (!element) {
        if (++tries < 20) timer = window.setTimeout(find, 50);
        return;
      }
      element.scrollIntoView({ block: 'center', behavior: 'smooth' });
      element.animate(
        [
          { backgroundColor: 'color-mix(in srgb, var(--color-accent) 14%, transparent)' },
          { backgroundColor: 'transparent' },
        ],
        { duration: 1400, easing: 'ease-out' },
      );
    };
    timer = window.setTimeout(find, 30);
    return () => window.clearTimeout(timer);
  }, [section, target]);
}

/**
 * Settings, as Discord shows them: a modal over nearly the whole window, the pages on the left with a search that
 * finds single settings, the chosen page on the right. Escape or the close button leave it.
 */
export function SettingsModal({
  github,
  agents,
  projects,
  project = null,
  initial = 'general',
  onClose,
  onRepos,
}: {
  github: GitHub;
  agents: Agents;
  projects: Project[];
  /** The open project: its own settings get a page. */
  project?: Project | null;
  initial?: SettingsSection;
  onClose: () => void;
  /** Repositories to add, an organization to follow, a parent folder: on the project's overview. */
  onRepos: (projectId: string, request: RepoRequest) => void;
}) {
  const [section, setSection] = useState<SettingsSection>(initial);
  const [target, setTarget] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  // The project whose pages show: the open one at first, any other picked from the list.
  const [chosenId, setChosenId] = useState(project?.id ?? projects[0]?.id ?? null);
  const chosen = projects.find((p) => p.id === chosenId) ?? null;
  useReveal(section, target);
  // The sheet leaves in 150 ms before it goes; at once when the Mac asks for less motion.
  const [leaving, setLeaving] = useState(false);
  const close = useCallback(() => {
    if (reducesMotion()) {
      onClose();
      return;
    }
    setLeaving(true);
    window.setTimeout(onClose, 150);
  }, [onClose]);

  const searchField = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
      // ⌘F finds a setting, as it finds text elsewhere.
      if (e.key === 'f' && (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        searchField.current?.focus();
        searchField.current?.select();
      }
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [close]);

  const nav = chosen
    ? [
        {
          group: chosen.id === project?.id ? 'This project' : 'Project',
          items: [
            {
              id: 'project' as const,
              columns: true,
              label: chosen.name,
              detail: 'Defaults for this project: its agent, accounts, permissions and commit messages.',
              icon: FolderIcon,
              keywords: `${chosen.name} this project override own`,
              settings: [
                'Default agent|session agent',
                'Claude Code account',
                'Codex account',
                'Claude Code permissions',
                'Codex permissions|approvals',
                'Commit messages',
                'Railway project|deploy link',
                'Data sources|prometheus grafana postgresql postgres database sql monitoring metrics thanos mimir victoriametrics',
              ],
            },
            {
              id: 'projectIntegrations' as const,
              label: 'Integrations',
              detail: 'The services this project connects to, and their keys.',
              icon: PlugIcon,
              keywords: `${chosen.name} connect railway supabase linear notion sentry stripe vercel mcp keys tokens`,
              settings: [],
            },
            {
              id: 'history' as const,
              label: 'History',
              detail: 'Who changed what in this project, and when.',
              icon: ClockCounterClockwiseIcon,
              keywords: `${chosen.name} audit log activity who changed what when`,
              settings: [],
            },
          ],
        },
        ...NAV,
      ]
    : NAV;
  const results = query.trim() ? search(nav, query) : null;
  const current = nav.flatMap((g) => g.items).find((i) => i.id === section);
  const inProject = section === 'project' || section === 'projectIntegrations' || section === 'history';
  const title =
    inProject && chosen && section !== 'project' ? `${chosen.name} › ${current?.label ?? ''}` : (current?.label ?? '');
  const open = (id: SettingsSection, setting: string | null = null) => {
    setSection(id);
    setTarget(setting);
  };

  const pageButton = ({ id, label, icon: Icon }: NavItem) => (
    <button
      key={id}
      type="button"
      aria-current={section === id ? 'page' : undefined}
      onClick={() => open(id)}
      className={`flex h-7 w-full items-center gap-2.5 rounded-[7px] px-2 text-left transition-colors duration-[120ms] ${
        section === id
          ? 'bg-selected text-foreground shadow-[0_1px_2px_var(--ava-sel-drop),inset_0_0.5px_0_var(--ava-sel-rim)]'
          : 'text-muted hover:bg-hover hover:text-foreground'
      }`}
    >
      <Icon className="size-4 shrink-0" />
      <span className="truncate">{label}</span>
    </button>
  );
  const groupLabel = (text: string) => (
    <span className="px-2 pt-3 pb-1 text-[11px] font-medium text-faint">{text}</span>
  );

  return (
    <div
      className={`fixed inset-0 z-50 flex items-center justify-center bg-black/25 p-[max(24px,4vh)_max(24px,4vw)] backdrop-blur-[6px] dark:bg-black/45 ${leaving ? 'animate-fade-out' : 'animate-fade'}`}
      onMouseDown={(e) => e.target === e.currentTarget && close()}
    >
      {/* A glass sheet: the pages on the glass, the chosen one on an opaque plate inside it. */}
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
        className={`glass relative flex size-full max-h-[860px] max-w-[1280px] gap-2 rounded-sheet p-2 ${leaving ? 'animate-sheet-out' : 'animate-sheet'}`}
      >
        <nav aria-label="Settings sections" className="flex w-[232px] shrink-0 flex-col gap-1.5 px-0.5 pt-1.5">
          <div className="relative flex h-[30px] items-center rounded-control bg-well shadow-[inset_0_0_0_1px_var(--color-border)] focus-within:shadow-[inset_0_0_0_1px_var(--color-accent)]">
            <MagnifyingGlassIcon aria-hidden className="pointer-events-none absolute left-2 size-4 text-faint" />
            <input
              ref={searchField}
              aria-label="Search settings"
              placeholder="Search settings"
              className="h-full min-w-0 flex-1 bg-transparent pr-2 pl-8 text-[13px] text-foreground outline-none placeholder:text-faint"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                // Enter opens the first match.
                const first = results?.[0]?.hits[0];
                if (e.key === 'Enter' && first) open(first.item.id, first.settings[0] ?? null);
              }}
            />
            {!query && (
              <kbd className="pointer-events-none pr-2 font-sans text-[11px] text-faint">{shortcutLabel('mod+f')}</kbd>
            )}
          </div>
          <div className="flex min-h-0 flex-1 flex-col gap-px overflow-y-auto pb-2">
            {results?.length === 0 && (
              <p className="px-2 pt-2 text-[13px] text-muted">No setting matches "{query.trim()}".</p>
            )}
            {results
              ? results.map(({ group, hits }) => (
                  <div key={group} className="flex flex-col gap-px">
                    {groupLabel(group)}
                    {hits.map(({ item, settings }) => (
                      <div key={item.id} className="flex flex-col gap-px">
                        {pageButton(item)}
                        {settings.map((setting) => (
                          <button
                            key={setting}
                            type="button"
                            onClick={() => open(item.id, setting)}
                            className="ml-[26px] truncate rounded-[7px] px-2 py-1 text-left text-[13px] text-muted transition-colors duration-[120ms] hover:bg-hover hover:text-foreground"
                          >
                            {setting}
                          </button>
                        ))}
                      </div>
                    ))}
                  </div>
                ))
              : nav.map((group) => (
                  <div key={group.group} className="flex flex-col gap-px">
                    {groupLabel(group.group)}
                    {group.items.map((item) =>
                      item.id === 'project' && chosen ? (
                        <ProjectNavItem
                          key={item.id}
                          projects={projects}
                          chosen={chosen}
                          selected={section === 'project'}
                          onOpen={() => open('project')}
                          onPick={setChosenId}
                        />
                      ) : (
                        pageButton(item)
                      ),
                    )}
                  </div>
                ))}
          </div>
        </nav>

        {/* Forms never sit on glass: the page is an opaque plate. */}
        <div className="relative z-[2] flex min-w-0 flex-1 flex-col overflow-hidden rounded-glass bg-panel shadow-[inset_0_0_0_1px_var(--color-border)]">
          <header className="flex shrink-0 items-start gap-4 pt-[22px] pr-4 pb-5 pl-8">
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <h2 className="text-title font-semibold">{title}</h2>
              {current?.detail && <p className="text-[13px] text-muted">{current.detail}</p>}
            </div>
            <IconButton label="Close settings (Esc)" onClick={close}>
              <XIcon className="size-4" />
            </IconButton>
          </header>
          <div
            key={`${section}:${inProject ? chosenId : ''}`}
            className="@container min-h-0 flex-1 animate-enter overflow-y-auto"
          >
            {/* A hair of room at the top, so a selected card's ring is never cut. */}
            <div className={`px-8 pt-1 pb-8 ${current?.columns ? PAGE_COLUMNS : 'flex flex-col gap-8'}`}>
              <ErrorBoundary label={current?.label ?? 'This page'}>
                {section === 'project' && chosen && (
                  <ProjectSettingsPage
                    project={chosen}
                    agents={agents}
                    onLeft={onClose}
                    onRepos={(id, request) => {
                      onClose();
                      onRepos(id, request);
                    }}
                  />
                )}
                {section === 'projectIntegrations' && chosen && <IntegrationsSettings project={chosen} />}
                {section === 'history' && chosen && <ProjectHistory project={chosen} />}
                {section === 'allIntegrations' && <IntegrationsSettings project={null} />}
                {section === 'general' && <GeneralSettings />}
                {section === 'appearance' && <AppearanceSettings />}
                {section === 'companion' && <CompanionSettings projects={projects} />}
                {section === 'shortcuts' && <KeyboardSettings />}
                {section === 'agents' && <AgentSettings agents={agents} projects={projects} project={project} />}
                {section === 'sessions' && <SessionSettings />}
                {section === 'usage' && <UsageStats agents={agents.overview?.agents ?? []} projects={projects} />}
                {section === 'integrations' && <BoardsMcp projects={projects} />}
                {section === 'editor' && <EditorSettings />}
                {section === 'ai' && <AiSettings />}
                {section === 'terminal' && <TerminalSettings />}
                {section === 'git' && <GitSettings />}
                {section === 'gitmoji' && <CommitSettings />}
                {section === 'browser' && <BrowserSettings />}
                {section === 'simulator' && <SimulatorSettings />}
                {section === 'dictation' && <DictationSettings />}
                {section === 'accounts' && (
                  <>
                    <PrimaryAccountSettings />
                    <GitHubSettings github={github} />
                    <GitLabSettings />
                  </>
                )}
                {section === 'railway' && <RailwaySettings project={project} projects={projects} />}
                {section === 'discord' && <DiscordSettings />}
                {section === 'updates' && <UpdateSettings />}
                {section === 'patchNotes' && <PatchNotes />}
                {section === 'about' && <About />}
              </ErrorBoundary>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Settings › General: where the settings live, keeping the Mac awake, and the privacy access AVA needs. */
function GeneralSettings() {
  const file = useSettingsFile();
  return (
    <>
      <SettingsFileBanner path={file?.path ?? null} error={file?.error ?? null} />
      <KeepAwakeSettings />
      {isMac && <MacosPermissionsSettings />}
      {isWindows && <WslSettings />}
    </>
  );
}

function mirroredLabel(status: WslStatus | null): string {
  return status?.mirrored ? 'On' : 'Off';
}

/** settings.json's distro AVA runs its tools in; empty or missing: WSL's default one. Read at launch. */
const WSL_DISTRO_KEY = 'wsl.distro';

/** Windows: AVA runs projects, terminals, git and agents in WSL; this says in which distro, and what is missing. */
function WslSettings() {
  const [status, setStatus] = useState<WslStatus | null>(null);
  const [distros, setDistros] = useState<WslDistros | null>(null);
  const [loading, setLoading] = useState(true);
  const value = useUserSettingValue(WSL_DISTRO_KEY);
  const chosen = typeof value === 'string' ? value.trim() : '';
  const refresh = () => {
    setLoading(true);
    void api.wslStatus().then(
      (next) => {
        setStatus(next);
        setLoading(false);
      },
      () => setLoading(false),
    );
    void api.wslDistros().then(setDistros, () => setDistros(null));
  };
  // The distro this launch runs in differs from the one chosen since: it switches at the next launch (to WSL's default
  // when the chosen one is not installed).
  const wanted = (chosen && distros?.names.includes(chosen) ? chosen : null) ?? distros?.default;
  const pending = Boolean(status?.distro && wanted && wanted !== status.distro);
  useEffect(refresh, []);
  return (
    <Section
      title="WSL"
      detail="On Windows, AVA runs your projects, terminals, git and agents in WSL. Open project folders under \\wsl.localhost\<distro>\."
      action={
        <Button onClick={refresh} disabled={loading}>
          <ArrowsClockwiseIcon className={`size-3.5 ${loading ? 'animate-spin' : ''}`} />
          Check again
        </Button>
      }
    >
      <Card>
        <Row
          label="Distro"
          detail={
            status?.distro
              ? `Home: ${status.home ?? '?'}`
              : 'No WSL distro found. Install one in PowerShell with wsl --install, then restart AVA.'
          }
        >
          <span className={`text-[13px] ${status?.distro ? 'text-success' : 'text-warning'}`}>
            {status === null && loading ? '…' : (status?.distro ?? 'Missing')}
          </span>
        </Row>
        <Row
          label="Run in"
          detail={
            pending
              ? `Restart AVA to switch to ${wanted}.`
              : 'The distro for terminals and agents; a project runs in the distro it lives in. Takes effect when AVA restarts.'
          }
        >
          <FieldSelect
            aria-label="WSL distro"
            value={chosen}
            disabled={!distros?.names.length}
            onChange={(e) => save(WSL_DISTRO_KEY, e.target.value || null)}
          >
            <option value="">{distros?.default ? `WSL's default (${distros.default})` : "WSL's default"}</option>
            {distros?.names.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
            {chosen && distros && !distros.names.includes(chosen) && (
              <option value={chosen}>{chosen} (not installed)</option>
            )}
          </FieldSelect>
        </Row>
        <Row
          label="Mirrored networking"
          detail="Agents in WSL reach AVA's boards and editor on 127.0.0.1 only with it. Add networkingMode=mirrored under [wsl2] in %UserProfile%\.wslconfig, then run wsl --shutdown."
        >
          <span className={`text-[13px] ${status?.mirrored ? 'text-success' : 'text-warning'}`}>
            {status === null && loading ? '…' : mirroredLabel(status)}
          </span>
        </Row>
      </Card>
    </Section>
  );
}

/**
 * Who the user is in AVA when GitHub and GitLab are both connected (or several GitLabs): the sidebar's foot, `you` on
 * the boards, Home and the Profile page show the primary account. With one account, it is that one.
 */
function PrimaryAccountSettings() {
  const { accounts, primary, choosable, setPrimary } = useAccounts();
  if (!primary) return null;
  return (
    <Section
      title="Primary account"
      detail={
        choosable
          ? 'You in AVA: the sidebar, “you” on the boards, Home and your page show this account. Repositories from every account stay one click away, the primary one’s first.'
          : 'You in AVA: the sidebar, “you” on the boards, Home and your page show this account. Connect another one below to choose.'
      }
    >
      <div className="rounded-lg border border-border [&>*+*]:border-t [&>*+*]:border-border">
        {accounts.map((account) => (
          <AccountRow key={account.key} account={account}>
            {account.key === primary.key ? (
              <span className="ml-auto flex items-center gap-1 rounded-full bg-accent/12 px-2 py-0.5 text-xs font-medium text-accent-text">
                <CheckIcon className="size-3" variant="bold" /> Primary
              </span>
            ) : (
              <Button className="ml-auto" onClick={() => setPrimary(account.key)}>
                Make primary
              </Button>
            )}
          </AccountRow>
        ))}
      </div>
    </Section>
  );
}

/** A connected account: its face, its name, and where it lives (`@login · GitLab · host`). */
function AccountRow({ account, children }: { account: ForgeAccount; children?: ReactNode }) {
  return (
    <div className="flex h-16 items-center gap-3 px-4">
      {account.avatarUrl ? (
        <img src={account.avatarUrl} alt="" className="size-8 squircle" />
      ) : (
        <ProviderMark provider={account.forge} className="size-8 p-1.5" />
      )}
      <div className="flex min-w-0 flex-col">
        <span className="truncate font-medium">{account.name ?? account.login}</span>
        <span className="flex min-w-0 items-center gap-1 text-muted">
          <ProviderMark provider={account.forge} className="size-3 shrink-0" />
          <span className="truncate">
            @{account.login} · {accountSite(account)}
          </span>
        </span>
      </div>
      {children}
    </div>
  );
}

function GitHubSettings({ github }: { github: GitHub }) {
  return (
    <>
      <Section
        title="GitHub account"
        detail="AVA uses the GitHub CLI's login and stores no token. Repositories, READMEs, releases and activity on GitHub come from this account."
      >
        <div className="rounded-lg border border-border">
          <GitHubAccountRow github={github} />
        </div>
      </Section>
      {github.account && <GitHubAccountDetails />}
    </>
  );
}

/** What the connected account has on GitHub: its numbers and organizations, beside the account itself. */
function GitHubAccountDetails() {
  const [profile, setProfile] = useState<GitHubProfile | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    void api.gitHubProfile().then(setProfile, () => setFailed(true));
  }, []);
  if (failed) return null;
  if (!profile) {
    return (
      <Section title="On GitHub">
        <Skeleton className="h-40" />
      </Section>
    );
  }
  const figures: [string, string][] = [
    ['Repositories', String(profile.repositories)],
    ['Stars received', String(profile.stars)],
    ['Followers', String(profile.followers)],
    ['Contributions, last year', String(profile.contributions.total)],
    ['Member since', new Date(profile.createdAt).toLocaleDateString(undefined, { year: 'numeric', month: 'long' })],
  ];
  return (
    <>
      <Section title="On GitHub" detail="What the account has, as GitHub reports it.">
        <Card>
          {figures.map(([label, value]) => (
            <Row key={label} label={label}>
              <span className="tabular-nums">{value}</span>
            </Row>
          ))}
        </Card>
      </Section>
      {profile.orgs.length > 0 && (
        <Section title="Organizations" detail="The ones this account belongs to.">
          <Card>
            {profile.orgs.map((org) => (
              <div
                key={org.login}
                className="flex min-h-row-setting items-center gap-3 border-b border-border py-2.5 last:border-b-0"
              >
                <img src={org.avatarUrl} alt="" className="size-6 squircle" />
                <span className="min-w-0 flex-1 truncate font-medium">{org.name ?? org.login}</span>
                <span className="text-muted">@{org.login}</span>
                <IconButton label={`Open ${org.login} on GitHub`} onClick={() => void openUrl(org.url)}>
                  <ArrowSquareOutIcon className="size-3.5" />
                </IconButton>
              </div>
            ))}
          </Card>
        </Section>
      )}
    </>
  );
}

/** GitLab accounts, one per host (gitlab.com and self-hosted instances), through the GitLab CLI's logins. */
function GitLabSettings() {
  const gitlab = useGitLab();
  const [other, setOther] = useState('');
  const linked = gitlab.accounts ?? [];
  const waiting = (gitlab.cli?.hosts ?? []).filter((h) => !linked.some((a) => a.host === h.host));
  return (
    <Section
      title="GitLab accounts"
      detail="AVA uses the GitLab CLI's login (glab) for each host, gitlab.com or your company's own, and stores no token. Repositories, READMEs, releases and groups come from these accounts."
    >
      <div className="rounded-lg border border-border [&>*+*]:border-t [&>*+*]:border-border">
        {linked.map((account) => (
          <div key={account.host} className="flex h-16 items-center gap-3 px-4">
            {account.avatarUrl ? (
              <img src={account.avatarUrl} alt="" className="size-8 squircle" />
            ) : (
              <GitLabMark className="size-8 p-1.5" />
            )}
            <div className="flex min-w-0 flex-col">
              <span className="truncate font-medium">{account.name ?? account.login}</span>
              <span className="truncate text-muted">
                @{account.login} · {account.host}
              </span>
            </div>
            <Button className="ml-auto" disabled={gitlab.busy} onClick={() => void gitlab.disconnect(account.host)}>
              Disconnect
            </Button>
          </div>
        ))}
        {gitlab.cli === null && (
          <div className="px-4 py-3">
            <Skeleton className="h-3 w-48" />
          </div>
        )}
        {gitlab.cli && !gitlab.cli.installed && waiting.every((h) => !h.signedIn) && (
          <div className="flex items-center gap-3 px-4 py-3">
            <GitLabMark className="size-5 shrink-0" />
            <span className="min-w-0 flex-1 text-muted">
              The GitLab CLI (<code className="font-mono text-xs">glab</code>) is not installed. Install it, sign in
              with <code className="font-mono text-xs">glab auth login</code>, then check again.
            </span>
            <Button onClick={() => void openUrl('https://gitlab.com/gitlab-org/cli#installation')}>Install</Button>
          </div>
        )}
        {gitlab.cli &&
          (gitlab.cli.installed || waiting.some((h) => h.signedIn)) &&
          waiting.map((h) => (
            <div key={h.host} className="flex items-center gap-3 px-4 py-3">
              <GitLabMark className="size-5 shrink-0" />
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="font-medium">{h.host}</span>
                {h.signedIn ? (
                  <span className="text-muted">The GitLab CLI is signed in. Connect to use its account in AVA.</span>
                ) : (
                  <span className="text-muted">
                    Signed out. Run <code className="font-mono text-xs">glab auth login --hostname {h.host}</code> in a
                    terminal, then check again.
                  </span>
                )}
              </div>
              {h.signedIn && (
                <Button variant="primary" disabled={gitlab.busy} onClick={() => void gitlab.connect(h.host)}>
                  Connect
                </Button>
              )}
            </div>
          ))}
        <form
          className="flex items-center gap-2 px-4 py-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (other.trim()) void gitlab.connect(other.trim()).then((ok) => ok && setOther(''));
          }}
        >
          <Input
            aria-label="Another GitLab instance"
            placeholder="gitlab.company.com"
            value={other}
            onChange={(e) => setOther(e.target.value)}
            className="max-w-64"
          />
          <Button type="submit" disabled={gitlab.busy || !other.trim()}>
            Connect
          </Button>
          <Button variant="ghost" className="ml-auto" disabled={gitlab.busy} onClick={() => void gitlab.checkCli()}>
            {gitlab.busy ? 'Checking…' : 'Check again'}
          </Button>
        </form>
      </div>
      {gitlab.error && <p className="text-danger">{gitlab.error}</p>}
    </Section>
  );
}

const MACOS_PERMISSIONS: {
  id: MacosPermissionId;
  label: string;
  detail: string;
}[] = [
  {
    id: 'accessibility',
    label: 'Accessibility',
    detail: 'Lets agents control other apps.',
  },
  {
    id: 'screenRecording',
    label: 'Screen Recording',
    detail: 'Lets agents take screenshots of your screen.',
  },
  {
    id: 'microphone',
    label: 'Microphone',
    detail: 'For dictation, which runs on your Mac.',
  },
  {
    id: 'fullDiskAccess',
    label: 'Full Disk Access',
    detail: "Lets AVA read agents' and other apps' data on this Mac.",
  },
  {
    id: 'automation',
    label: 'Automation',
    detail: 'Lets AVA open files and folders in Terminal and Finder.',
  },
];

function permissionStatusLabel(status: MacosPermissionStatus | undefined): string {
  if (status === 'granted') return 'Granted';
  if (status === 'notGranted') return 'Not granted';
  return 'Unknown';
}

function permissionStatusClass(status: MacosPermissionStatus | undefined): string {
  if (status === 'granted') return 'text-success';
  if (status === 'notGranted') return 'text-warning';
  return 'text-muted';
}

function MacosPermissionsSettings() {
  const [list, setList] = useState<MacosPermission[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const refresh = () => {
    setLoading(true);
    setError(null);
    void api.macosPermissions().then(
      (next) => {
        setList(next);
        setLoading(false);
      },
      (e: unknown) => {
        setError(errorMessage(e));
        setLoading(false);
      },
    );
  };
  useEffect(refresh, []);
  const byId = new Map((list ?? []).map((p) => [p.id, p.status]));
  return (
    <Section
      title="macOS permissions"
      detail="Some features need your permission in macOS. Turn it on in System Settings, then check again."
      action={
        <Button onClick={refresh} disabled={loading}>
          <ArrowsClockwiseIcon className={`size-3.5 ${loading ? 'animate-spin' : ''}`} />
          Check again
        </Button>
      }
    >
      <Card>
        {MACOS_PERMISSIONS.map((permission) => {
          const status = byId.get(permission.id);
          return (
            <Row key={permission.id} label={permission.label} detail={permission.detail}>
              <span className={`text-[13px] ${permissionStatusClass(status)}`}>
                {list === null && loading ? '…' : permissionStatusLabel(status)}
              </span>
              <Button
                onClick={() =>
                  void optimistic({
                    call: () => api.openMacosPermission(permission.id),
                    error: 'Couldn’t open System Settings',
                  })
                }
              >
                Open System Settings
              </Button>
            </Row>
          );
        })}
      </Card>
      {error && <p className="text-[13px] text-warning">{error}</p>}
    </Section>
  );
}

function KeepAwakeSettings() {
  const [status, setStatus] = useState<KeepAwakeStatus | null>(null);
  useEffect(() => {
    void api.keepAwakeStatus().then(setStatus, () => {});
  }, []);
  return (
    <Section
      title={`Keep this ${MACHINE} awake`}
      detail={`Agents stop working when the ${MACHINE} goes to sleep. AVA can keep it awake; the screen still turns off as usual.`}
    >
      <div role="radiogroup" aria-label={`Keep this ${MACHINE} awake`} className="grid gap-2.5">
        {MODES.map(({ mode, label, detail }) => (
          <button
            key={mode}
            type="button"
            role="radio"
            aria-checked={status?.mode === mode}
            onClick={() => {
              const before = status;
              void optimistic({
                apply: () => setStatus((s) => (s ? { ...s, mode } : s)),
                call: () => api.setKeepAwake(mode),
                commit: setStatus,
                rollback: () => setStatus(before),
                error: 'Couldn’t change keep awake',
                id: 'keep-awake',
              });
            }}
            className="flex items-start gap-3 rounded-lg border border-border px-3.5 py-3 text-left transition-colors duration-100 hover:border-border-strong aria-checked:border-accent aria-checked:ring-1 aria-checked:ring-accent"
          >
            <span className="flex flex-1 flex-col gap-0.5">
              <span className="font-medium">{label}</span>
              <span className="text-[13px] leading-snug text-muted">{detail}.</span>
              {status?.mode === mode && mode !== 'off' && (
                <span className={`text-xs ${status.active ? 'text-success' : 'text-muted'}`}>
                  {status.active ? 'Awake now' : 'Waiting'}
                </span>
              )}
            </span>
            <span
              className={`mt-0.5 grid size-4 shrink-0 place-items-center rounded-full border ${status?.mode === mode ? 'border-accent' : 'border-border-strong'}`}
            >
              {status?.mode === mode && <span className="size-2 rounded-full bg-accent" />}
            </span>
          </button>
        ))}
      </div>
    </Section>
  );
}

const LANGUAGES = [
  { id: 'auto', label: 'Detect automatically' },
  { id: 'fr', label: 'French' },
  { id: 'en', label: 'English' },
  { id: 'es', label: 'Spanish' },
  { id: 'de', label: 'German' },
];

/** Dictation: whisper.cpp, the models on this Mac, the language. */
function DictationSettings() {
  const [status, setStatus] = useState<SpeechStatus | null>(null);
  const [progress, setProgress] = useState<{ model: string; part: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const chosen = useUserSettingValue(DICTATION_MODEL_KEY);
  const model = typeof chosen === 'string' ? chosen : 'base';
  const language = useUserSettingValue(DICTATION_LANGUAGE_KEY);
  const refresh = () => void api.sttStatus().then(setStatus, (e: unknown) => setError(errorMessage(e)));
  useEffect(refresh, []);
  const set = save;
  // The one-click set-up (whisper.cpp, then the chosen model), shared with the pill ⌘⇧D shows.
  const dictation = useDictation();
  const step = dictation.phase === 'setup' ? dictation.setup.step : null;
  const settingUp = step === 'installing' || step === 'downloading';
  const installing = step === 'installing';
  const chosenModel = status?.models.find((m) => m.id === model);
  const missing = status !== null && (!status.program || (chosenModel !== undefined && !chosenModel.downloaded));
  let setupDetail = `Installs whisper.cpp with Homebrew and downloads the ${model} model, in one go.`;
  if (dictation.phase === 'setup' && dictation.setup.step === 'installing')
    setupDetail = dictation.setup.line ?? 'Installing whisper.cpp with Homebrew…';
  if (dictation.phase === 'setup' && dictation.setup.step === 'downloading')
    setupDetail = `Downloading the ${model} model… ${Math.round(dictation.setup.part * 100)} %`;
  if (dictation.phase === 'setup' && dictation.setup.step === 'failed') setupDetail = dictation.setup.error;
  const setUp = () => {
    setError(null);
    void setupDictation().then(refresh);
  };
  const download = (id: string) => {
    setError(null);
    setProgress({ model: id, part: 0 });
    void api
      .sttDownload(id, (done, total) => setProgress({ model: id, part: total ? done / total : 0 }))
      .then(
        () => {
          set(DICTATION_MODEL_KEY, id);
          refresh();
        },
        (e: unknown) => notify.error('Couldn’t download the model', e, { retry: () => download(id) }),
      )
      .finally(() => setProgress(null));
  };
  return (
    <>
      <Section
        title="Dictation"
        detail={keyLabel(
          'Press ⌘⇧D, speak, then press ⌘⇧D again: AVA types what you said where the cursor is, in a terminal, the editor or any field. Whisper runs on this computer, so nothing is sent anywhere.',
        )}
      >
        <Card>
          {missing && isMac && (
            <Row label="Set up dictation" detail={setupDetail}>
              <Button variant="primary" disabled={settingUp} onClick={setUp}>
                {settingUp ? 'Setting up…' : 'Set up'}
              </Button>
            </Row>
          )}
          <Row
            label="whisper.cpp"
            detail={
              status?.program ??
              (isMac
                ? 'Installs with Homebrew: brew install whisper-cpp.'
                : 'Not available on Linux yet: build whisper.cpp and put whisper-cli on your PATH.')
            }
          >
            {status?.program ? (
              <span className="text-[13px] text-success">Installed</span>
            ) : (
              isMac && (
                <Button disabled={settingUp} onClick={setUp}>
                  {installing ? 'Installing…' : 'Install'}
                </Button>
              )
            )}
          </Row>
          <Row label="Language" detail="Picking your language is faster and more accurate than detecting it.">
            <FieldSelect
              aria-label="Dictation language"
              value={typeof language === 'string' ? language : 'auto'}
              onChange={(e) => set(DICTATION_LANGUAGE_KEY, e.target.value === 'auto' ? null : e.target.value)}
            >
              {LANGUAGES.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.label}
                </option>
              ))}
            </FieldSelect>
          </Row>
        </Card>
      </Section>
      <Section
        title="Speech model"
        detail="Larger models are more accurate but slower. Each downloads once from Hugging Face."
      >
        <div className="flex flex-col gap-2">
          {status?.models.map((m) => {
            const active = m.downloaded && m.id === model;
            const loading = progress?.model === m.id;
            return (
              <div
                key={m.id}
                className={`flex items-center gap-3 rounded-lg border px-4 py-3 ${active ? 'border-accent/60 bg-accent/5' : 'border-border'}`}
              >
                <div className="min-w-0 flex-1">
                  <div className="text-[13px] font-medium text-foreground">
                    {m.id} <span className="font-normal text-faint">· {m.sizeMb} MB</span>
                  </div>
                  <div className="text-[13px] text-muted">{m.detail}</div>
                  {loading && (
                    <div className="mt-2 h-1 overflow-hidden rounded-full bg-hover">
                      <div
                        className="h-full bg-accent transition-[width]"
                        style={{ width: `${progress.part * 100}%` }}
                      />
                    </div>
                  )}
                </div>
                {active && <span className="text-[13px] text-accent">In use</span>}
                {m.downloaded && !active && <Button onClick={() => set(DICTATION_MODEL_KEY, m.id)}>Use</Button>}
                {!m.downloaded && (
                  <Button disabled={progress !== null} onClick={() => download(m.id)}>
                    {loading ? `${Math.round(progress.part * 100)} %` : 'Download'}
                  </Button>
                )}
              </div>
            );
          })}
        </div>
        {error && <p className="text-[13px] text-warning">{error}</p>}
      </Section>
    </>
  );
}

/** Every release of AVA Code, from GitHub: what changed, version by version. */
function PatchNotes() {
  const [releases, setReleases] = useState<AppRelease[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [installed, setInstalled] = useState<string | null>(null);
  useEffect(() => {
    void api.appReleases().then(setReleases, (e: unknown) => setError(errorMessage(e)));
    void getVersion().then(setInstalled, () => setInstalled(null));
  }, []);
  // The channel AVA updates on picks the list shown first.
  const [kind, setKind] = useState<'stable' | 'experimental'>(
    updateChannel(useSettingValue(CHANNEL_KEY)) === 'stable' ? 'stable' : 'experimental',
  );
  const latest = releases?.find((r) => !r.prerelease)?.tag;
  const shown = releases?.filter((r) => r.prerelease === (kind === 'experimental'));
  const count = (experimental: boolean) => releases?.filter((r) => r.prerelease === experimental).length;
  return (
    <Section title="Patch notes" detail="What changed in each version of AVA Code, from its GitHub releases.">
      <Tabs
        label="Releases"
        className="self-start"
        value={kind}
        onChange={setKind}
        options={[
          { id: 'stable', label: releases ? `Stable · ${count(false)}` : 'Stable' },
          { id: 'experimental', label: releases ? `Experimental · ${count(true)}` : 'Experimental' },
        ]}
      />
      {error && <p className="text-[13px] text-warning">Couldn't load the releases: {error}</p>}
      {!releases && !error && (
        <div className="flex flex-col gap-3">
          <Skeleton className="h-28" />
          <Skeleton className="h-28" />
        </div>
      )}
      <div className="flex flex-col gap-3">
        {shown?.length === 0 && (
          <p className="text-[13px] text-muted">
            {kind === 'stable' ? 'No stable release yet.' : 'No experimental release yet.'}
          </p>
        )}
        {shown?.map((release) => (
          <ReleaseNote key={release.tag} release={release} latest={release.tag === latest} installed={installed} />
        ))}
      </div>
    </Section>
  );
}

/** One release's notes from GitHub, with its badges and a link to it. */
function ReleaseNote({
  release,
  latest,
  installed,
}: {
  release: AppRelease;
  latest: boolean;
  installed: string | null;
}) {
  const version = release.tag.replace(/^v/, '');
  const html = DOMPurify.sanitize(marked.parse(release.body || 'Bug fixes and improvements.', { async: false }));
  return (
    <article className="rounded-lg border border-border">
      <header className="flex items-center gap-2 border-b border-border px-4 py-2.5">
        <span className="font-medium">{version}</span>
        {latest && <span className="rounded bg-success/15 px-1.5 text-[11px] font-medium text-success">Latest</span>}
        {release.prerelease && (
          <span className="rounded bg-accent/15 px-1.5 text-[11px] font-medium text-accent">Experimental</span>
        )}
        {installed === version && (
          <span className="rounded border border-border px-1.5 text-[11px] text-muted">Installed</span>
        )}
        <span className="ml-auto text-xs text-muted">
          {release.publishedAt
            ? new Date(release.publishedAt).toLocaleDateString(undefined, { dateStyle: 'medium' })
            : ''}
        </span>
        <IconButton label="Open on GitHub" onClick={() => void openUrl(release.url)}>
          <ArrowSquareOutIcon className="size-3.5" />
        </IconButton>
      </header>
      <div className="readme px-4 py-3 text-[13px]" dangerouslySetInnerHTML={{ __html: html }} />
    </article>
  );
}

function About() {
  const [version, setVersion] = useState<string | null>(null);
  useEffect(() => {
    void getVersion().then(setVersion, () => setVersion(null));
  }, []);
  return (
    <>
      <Section title="AVA Code">
        <div className="flex items-center gap-4 rounded-lg border border-border px-4 py-4">
          <SelectedAppIcon className="size-10" />
          <div className="flex flex-col">
            <span className="font-medium">AVA Code</span>
            <span className="text-xs text-muted">{version ? `Version ${version}` : 'Development build'}</span>
          </div>
        </div>
        <p className="max-w-[65ch] text-muted">
          A desktop hub for the projects you run with coding agents: their services, tasks, sessions and code, and what
          the agents spend on them.
        </p>
      </Section>
    </>
  );
}

function GitHubAccountRow({ github }: { github: GitHub }) {
  const { account, busy, error } = github;

  if (account) {
    return (
      <div className="flex h-16 items-center gap-3 px-4">
        {account.avatarUrl ? (
          <img src={account.avatarUrl} alt="" className="size-8 squircle" />
        ) : (
          <GitHubMark className="size-8 p-1.5" />
        )}
        <div className="flex min-w-0 flex-col">
          <span className="truncate font-medium">{account.name ?? account.login}</span>
          <span className="truncate text-muted">@{account.login} · signed in with the GitHub CLI</span>
        </div>
        <Button className="ml-auto" disabled={busy} onClick={() => void github.disconnect()}>
          Disconnect
        </Button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3 p-4">
      <div className="flex items-center gap-3">
        <GitHubMark className="size-5 shrink-0" />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="font-medium">GitHub</span>
          <CliMessage github={github} />
        </div>
        <CliAction github={github} />
      </div>
      {error && <p className="text-danger">{error}</p>}
    </div>
  );
}

function CliMessage({ github }: { github: GitHub }) {
  switch (github.cli) {
    case 'ready':
      return <span className="text-muted">The GitHub CLI is signed in. Connect to use its account in AVA.</span>;
    case 'signedOut':
      return (
        <span className="text-muted">
          The GitHub CLI is installed but signed out. Run <code className="font-mono text-xs">gh auth login</code> in a
          terminal, then check again.
        </span>
      );
    case 'notInstalled':
      return (
        <span className="text-muted">
          The GitHub CLI (<code className="font-mono text-xs">gh</code>) is not installed. Install it, sign in with{' '}
          <code className="font-mono text-xs">gh auth login</code>, then check again.
        </span>
      );
    default:
      return <Skeleton className="h-3 w-48" />;
  }
}

function CliAction({ github }: { github: GitHub }) {
  const { cli, busy } = github;
  if (cli === null) return null;
  if (cli === 'ready') {
    return (
      <Button variant="primary" disabled={busy} onClick={() => void github.connect()}>
        {busy ? 'Connecting…' : 'Connect'}
      </Button>
    );
  }
  return (
    <div className="flex shrink-0 gap-2">
      {cli === 'notInstalled' && <Button onClick={() => void openUrl('https://cli.github.com')}>Install</Button>}
      <Button disabled={busy} onClick={() => void github.checkCli()}>
        {busy ? 'Checking…' : 'Check again'}
      </Button>
    </div>
  );
}

/** The task boards as an MCP server: agents read the board and move their tasks as they work. */
function BoardsMcp({ projects }: { projects: Project[] }) {
  return (
    <>
      <Section title="Task boards for agents">
        <BoardsMcpCard />
      </Section>
      <Section
        title="Who writes where"
        detail="An agent started in a project writes to that project's board. Drag from one project to another to let its agents write there too. Click an arrow to remove it."
      >
        <BoardAccessGraph projects={projects} />
      </Section>
      <Section title="Skills for agents">
        <AvaSkillsCard />
      </Section>
    </>
  );
}

/** Fetching, and the commit messages agents write. */
function GitSettings() {
  const autofetch = useSettingValue(AUTOFETCH_KEY) === true;
  return (
    <>
      <Section title="Fetching">
        <Card>
          <ToggleRow
            label="Fetch automatically"
            detail="Fetches the open project's remotes every three minutes, so you see when you're behind."
            on={autofetch}
            onChange={(on) => save(AUTOFETCH_KEY, on ? true : null)}
          />
        </Card>
      </Section>
      <CommitWriting />
    </>
  );
}

/** When AVA Code updates, and from which channel. */
function UpdateSettings() {
  const onLaunch = useSettingValue(ON_LAUNCH_KEY) !== false;
  const channel = updateChannel(useSettingValue(CHANNEL_KEY));
  return (
    <>
      <Section title="Updates">
        <Card>
          <ToggleRow
            label="Update when AVA opens"
            detail="Installs a new version at launch, before the window opens, like Discord. Off, the status bar still offers each new version."
            on={onLaunch}
            onChange={(on) => save(ON_LAUNCH_KEY, on ? null : false)}
          />
          <Row label="Channel" detail={CHANNEL_DETAILS[channel]}>
            <FieldSelect
              aria-label="Update channel"
              value={channel}
              onChange={(e) => {
                const next = updateChannel(e.target.value);
                save(CHANNEL_KEY, next === 'stable' ? null : next);
              }}
            >
              <option value="stable">Stable</option>
              <option value="rc">Release candidate</option>
              <option value="experimental">Experimental</option>
              <option value="develop">Develop (one branch)</option>
            </FieldSelect>
          </Row>
          {channel === 'develop' && <BranchPicker />}
        </Card>
      </Section>
      <LatestRelease channel={channel} />
    </>
  );
}

/** The newest version on the chosen channel and what it changed, beside the settings that pick the channel. */
function LatestRelease({ channel }: { channel: ReturnType<typeof updateChannel> }) {
  const [releases, setReleases] = useState<AppRelease[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [installed, setInstalled] = useState<string | null>(null);
  useEffect(() => {
    void api.appReleases().then(setReleases, () => setFailed(true));
    void getVersion().then(setInstalled, () => setInstalled(null));
  }, []);
  if (failed) return null;
  const stable = channel === 'stable' || channel === 'rc';
  const release = releases?.find((r) => r.prerelease !== stable);
  const newest = release?.tag.replace(/^v/, '');
  return (
    <>
      <Section title="Your version">
        <Card>
          <Row label="Installed">
            <span className="tabular-nums">{installed ?? 'Development build'}</span>
          </Row>
          <Row label={`Newest ${stable ? 'stable' : 'experimental'}`}>
            {releases ? (
              <>
                <span className="tabular-nums">{newest ?? 'None yet'}</span>
                {newest && newest === installed && <span className="text-success">Up to date</span>}
              </>
            ) : (
              <Skeleton className="h-3 w-16" />
            )}
          </Row>
        </Card>
      </Section>
      <Section title="Latest version" detail="What the newest version on this channel changed.">
        {!releases && <Skeleton className="h-40" />}
        {releases && !release && <p className="text-[13px] text-muted">No release on this channel yet.</p>}
        {release && <ReleaseNote release={release} latest={stable} installed={installed} />}
      </Section>
    </>
  );
}

const CHANNEL_DETAILS: Record<ReturnType<typeof updateChannel>, string> = {
  stable: 'Tested versions. Switching from another channel waits for a stable version newer than yours.',
  rc: 'The next stable version, a few days early.',
  experimental: 'The newest work, several times a week, before it reaches stable. It may break.',
  develop:
    "One branch's builds, to try a feature before it's merged. Every new build installs, even an older version. It may break.",
};

/** The branch the develop channel follows: one of those built, or a name typed before its first build. */
function BranchPicker() {
  const value = useSettingValue(BRANCH_KEY);
  const branch = typeof value === 'string' ? value : '';
  const [builds, setBuilds] = useState<BranchBuild[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void api.appBranchBuilds().then(setBuilds, (e: unknown) => setError(errorMessage(e)));
  }, []);
  const keep = (next: string) => save(BRANCH_KEY, next.trim() || null);
  const current = builds?.find((b) => b.branch === branch);
  let detail = "Built by the repository's maintainers, from its Actions tab (Branch build).";
  if (error) detail = `Couldn't list the builds: ${error}`;
  else if (current)
    detail = `${current.version ?? 'A build'}${current.publishedAt ? `, ${new Date(current.publishedAt).toLocaleString()}` : ''}.`;
  else if (branch) detail = "This branch has no build yet. It installs once there's one.";
  return (
    <Row label="Branch" detail={detail}>
      <Input
        key={branch}
        aria-label="Branch to follow"
        list="ava-branch-builds"
        defaultValue={branch}
        placeholder="feat/my-feature"
        spellCheck={false}
        onBlur={(e) => e.target.value.trim() !== branch && keep(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
        className="w-56 font-mono text-xs"
      />
      <datalist id="ava-branch-builds">
        {builds?.map((b) => (
          <option key={b.branch} value={b.branch}>
            {b.version ?? ''}
          </option>
        ))}
      </datalist>
    </Row>
  );
}

/**
 * The project's settings page in the list, under its name and logo; the arrows beside it pick another project, whose
 * pages then show.
 */
function ProjectNavItem({
  projects,
  chosen,
  selected,
  onOpen,
  onPick,
}: {
  projects: Project[];
  chosen: Project;
  selected: boolean;
  onOpen: () => void;
  onPick: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const close = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('keydown', close, true);
    return () => document.removeEventListener('keydown', close, true);
  }, [open]);
  return (
    <div className="group/project relative">
      <button
        type="button"
        aria-current={selected ? 'page' : undefined}
        onClick={onOpen}
        className={`flex h-7 w-full items-center gap-2.5 rounded-[7px] pr-8 pl-2 text-left transition-colors duration-[120ms] ${
          selected
            ? 'bg-selected text-foreground shadow-[0_1px_2px_var(--ava-sel-drop),inset_0_0.5px_0_var(--ava-sel-rim)]'
            : 'text-muted hover:bg-hover hover:text-foreground'
        }`}
      >
        <ProjectLogo project={chosen} className="size-4 text-[9px]" />
        <span className="min-w-0 flex-1 truncate">{chosen.name}</span>
      </button>
      {projects.length > 1 && (
        <button
          type="button"
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-label="Another project"
          title="Another project"
          onClick={() => setOpen((o) => !o)}
          className={`absolute top-1 right-1 grid size-5 place-items-center rounded-chip text-faint transition-opacity duration-[120ms] hover:bg-hover hover:text-foreground focus-visible:opacity-100 ${
            open || selected ? 'opacity-100' : 'opacity-0 group-hover/project:opacity-100'
          }`}
        >
          <CaretUpDownIcon className="size-3.5" />
        </button>
      )}
      {open && (
        <>
          <button
            type="button"
            aria-label="Close the project list"
            tabIndex={-1}
            className="fixed inset-0 z-10 cursor-default"
            onClick={() => setOpen(false)}
          />
          <div
            role="listbox"
            aria-label="Projects"
            className="glass absolute inset-x-0 top-8 z-20 flex max-h-72 animate-lift flex-col gap-px overflow-y-auto rounded-plate p-[5px] glass-strong"
          >
            {projects.map((p) => (
              <button
                key={p.id}
                type="button"
                role="option"
                aria-selected={p.id === chosen.id}
                onClick={() => {
                  onPick(p.id);
                  setOpen(false);
                }}
                className={`relative z-[2] flex h-7 items-center gap-2.5 rounded-[7px] px-2 text-left transition-colors duration-[120ms] ${
                  p.id === chosen.id ? 'bg-selected text-foreground' : 'text-muted hover:bg-hover hover:text-foreground'
                }`}
              >
                <ProjectLogo project={p} className="size-4 text-[9px]" />
                <span className="min-w-0 flex-1 truncate">{p.name}</span>
                {p.id === chosen.id && <CheckIcon className="size-3.5 shrink-0" />}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

/**
 * The open project's own settings, over the user's: an agent, its permissions, the accounts it launches with, the
 * agent that writes commit messages, and its Railway project. "Default" follows the user's setting.
 */
function ProjectSettingsPage({
  project,
  agents,
  onLeft,
  onRepos,
}: {
  project: Project;
  agents: Agents;
  /** The user left the shared project: it is gone from AVA, and its settings with it. */
  onLeft: () => void;
  onRepos: (projectId: string, request: RepoRequest) => void;
}) {
  const own = project.settings ?? {};
  const set = (key: string, value: string) =>
    void optimistic({
      call: () => api.setProjectSetting(project.id, key, value === '' ? null : value),
      error: 'Couldn’t save the project’s setting',
      id: `project-setting:${key}`,
    });
  const value = (key: string) => (typeof own[key] === 'string' ? own[key] : '');
  const user = {
    agent: sessionAgent(useUserSettingValue(AGENT_KEY)),
    claude: useUserSettingValue(CLAUDE_PERMISSIONS_KEY),
    codex: useUserSettingValue(CODEX_APPROVAL_KEY),
    commits: quickAgent(useUserSettingValue(COMMIT_AGENT_KEY)),
    runtime: defaultRuntime(null, useUserSettingValue(DEFAULT_RUNTIME_KEY)),
    opencodeModel: useUserSettingValue(modelKey('opencode')),
    kiloModel: useUserSettingValue(modelKey('kilo')),
  };
  const accounts = (kind: 'claude' | 'codex') => agents.overview?.agents.find((a) => a.kind === kind)?.accounts ?? [];
  const activeLabel = (kind: 'claude' | 'codex') => {
    const active = accounts(kind).find((a) => a.active);
    return active?.email ?? active?.label ?? 'your login';
  };
  const agentLabel = (id: string) => SESSION_AGENTS.find((a) => a.id === id)?.label ?? id;
  const overridden = Object.keys(own).filter((k) => k !== 'board.wipLimits').length;
  return (
    <>
      <Section
        title={`Settings for ${project.name}`}
        detail="These replace your own settings in this project only. Default uses your setting, shown in brackets."
      >
        <Card>
          <Row label="Default agent" detail="The agent that starts on main and in each session.">
            <FieldSelect
              aria-label="Default agent"
              value={value(AGENT_KEY)}
              onChange={(e) => set(AGENT_KEY, e.target.value)}
            >
              <option value="">Default ({agentLabel(user.agent)})</option>
              {SESSION_AGENTS.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.label}
                </option>
              ))}
            </FieldSelect>
          </Row>
          <Row label="Team runtime" detail="What its members run on when they have no runtime of their own.">
            <FieldSelect
              aria-label="Team runtime"
              value={value(DEFAULT_RUNTIME_KEY)}
              onChange={(e) => set(DEFAULT_RUNTIME_KEY, e.target.value)}
            >
              <option value="">Default ({user.runtime ? AGENT_NAMES[user.runtime] : 'each bot’s own'})</option>
              {MEMBER_RUNTIMES.map((kind) => (
                <option key={kind} value={kind}>
                  {AGENT_NAMES[kind]}
                </option>
              ))}
            </FieldSelect>
          </Row>
          <Row
            label="OpenCode model"
            detail="provider/model for its members here: a model of this project's own servers."
          >
            <ModelField
              kind="opencode"
              projectId={project.id}
              label="OpenCode model"
              value={value(modelKey('opencode')) || null}
              placeholder={typeof user.opencodeModel === 'string' ? `Default (${user.opencodeModel})` : undefined}
              onSave={(model) => set(modelKey('opencode'), model ?? '')}
            />
          </Row>
          <Row
            label="Kilo model"
            detail="provider/model, as Kilo lists them in this project: its kilo.json’s providers included. Kilo skips a project kilo.json that reads a key with {env:…}: put such a provider in ~/.config/kilo/kilo.jsonc or use kilo auth."
          >
            <ModelField
              kind="kilo"
              projectId={project.id}
              label="Kilo model"
              value={value(modelKey('kilo')) || null}
              placeholder={typeof user.kiloModel === 'string' ? `Default (${user.kiloModel})` : undefined}
              onSave={(model) => set(modelKey('kilo'), model ?? '')}
            />
          </Row>
          <Row label="Claude Code account" detail="The login Claude Code uses in this project.">
            <FieldSelect
              aria-label="Claude Code account"
              value={value('agents.claude.account')}
              onChange={(e) => set('agents.claude.account', e.target.value)}
            >
              <option value="">Default ({activeLabel('claude')})</option>
              {accounts('claude').map((a) => (
                <option key={a.id} value={a.id}>
                  {a.label}
                  {a.email ? ` · ${a.email}` : ''}
                </option>
              ))}
            </FieldSelect>
          </Row>
          <Row label="Codex account" detail="The login Codex uses in this project.">
            <FieldSelect
              aria-label="Codex account"
              value={value('agents.codex.account')}
              onChange={(e) => set('agents.codex.account', e.target.value)}
            >
              <option value="">Default ({activeLabel('codex')})</option>
              {accounts('codex').map((a) => (
                <option key={a.id} value={a.id}>
                  {a.label}
                  {a.email ? ` · ${a.email}` : ''}
                </option>
              ))}
            </FieldSelect>
          </Row>
          <Row label="Claude Code permissions" detail="What Claude Code may do here without asking.">
            <FieldSelect
              aria-label="Claude Code permissions"
              value={value(CLAUDE_PERMISSIONS_KEY)}
              onChange={(e) => set(CLAUDE_PERMISSIONS_KEY, e.target.value)}
            >
              <option value="">
                Default ({CLAUDE_MODES.find((m) => m.id === user.claude)?.label ?? 'Ask each time'})
              </option>
              {CLAUDE_MODES.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </FieldSelect>
          </Row>
          <Row label="Codex permissions" detail="What Codex may do here without asking.">
            <FieldSelect
              aria-label="Codex permissions"
              value={value(CODEX_APPROVAL_KEY)}
              onChange={(e) => set(CODEX_APPROVAL_KEY, e.target.value)}
            >
              <option value="">
                Default ({CODEX_MODES.find((m) => m.id === user.codex)?.label ?? 'Ask when needed'})
              </option>
              {CODEX_MODES.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </FieldSelect>
          </Row>
          <Row label="Commit messages" detail="The agent that writes commit messages here.">
            <FieldSelect
              aria-label="Commit messages agent"
              value={value(COMMIT_AGENT_KEY)}
              onChange={(e) => set(COMMIT_AGENT_KEY, e.target.value)}
            >
              <option value="">Default ({AGENT_NAMES[user.commits]})</option>
              <option value="claude">Claude Code</option>
              <option value="codex">Codex</option>
              <option value="cursor">Cursor</option>
            </FieldSelect>
          </Row>
        </Card>
        {overridden > 0 && (
          <p className="text-[13px] text-muted">
            {overridden === 1 ? 'One setting differs' : `${overridden} settings differ`} from yours here.
          </p>
        )}
      </Section>
      <RepositorySettings project={project} onRepos={onRepos} />
      <WorkflowSettings project={project} />
      <PropertySettings project={project} />
      <SprintSettings project={project} />
      <Section
        title="Link a Railway project"
        detail="Pick the Railway project this project deploys to. Its Railway tab then shows environments, services, usage and cost."
      >
        <Card>
          <Row label="Railway project" detail="From the account signed in to the Railway CLI.">
            <RailwayLink project={project} variant="select" />
          </Row>
        </Card>
      </Section>
      <DataSourcesSettings key={project.id} project={project} />
      <SharingSettings project={project} onLeft={onLeft} />
    </>
  );
}

/** What to do with the project's repositories, done on its overview (the pickers live there). */
export type RepoRequest = 'addRepos' | 'followOrg' | 'parentFolder' | 'unfollowOrg';

/**
 * The project's repositories: how many, how many on this Mac, the organization it follows, and its folder. A project
 * of one repository turns into one of several from here, or from its menu.
 */
function RepositorySettings({
  project,
  onRepos,
}: {
  project: Project;
  onRepos: (projectId: string, request: RepoRequest) => void;
}) {
  const repos = repoServices(project);
  const cloned = repos.filter((s) => s.folder).length;
  return (
    <Section
      title="Repositories"
      detail="A project holds any number of repositories, from anywhere; it can follow a GitHub organization or a GitLab group to offer its new ones."
    >
      <Card>
        <Row
          label="Repositories"
          detail={
            repos.length === 0
              ? 'None yet.'
              : `${repos.length === 1 ? 'One repository' : `${repos.length} repositories`}, ${cloned} on this ${MACHINE}.`
          }
        >
          <Button onClick={() => onRepos(project.id, 'addRepos')}>Add repositories…</Button>
        </Row>
        <Row
          label="Organization"
          detail={
            project.org
              ? `Follows ${project.org.provider === 'gitlab' ? `${project.org.host ?? 'gitlab.com'}/` : ''}${project.org.login}: the repositories it makes are suggested on the overview.`
              : 'Follow one to add its repositories in one go.'
          }
        >
          {project.org ? (
            <Button onClick={() => onRepos(project.id, 'unfollowOrg')}>Stop following</Button>
          ) : (
            <Button onClick={() => onRepos(project.id, 'followOrg')}>Follow…</Button>
          )}
        </Row>
        {project.path && (
          <Row
            label="Folder"
            detail={
              project.parentFolder
                ? `${shortPath(project.path)} holds the clones of its repositories.`
                : `${shortPath(project.path)} is one repository; a parent folder can hold them all.`
            }
          >
            {!project.parentFolder && (
              <Button onClick={() => onRepos(project.id, 'parentFolder')}>Use a parent folder…</Button>
            )}
          </Row>
        )}
      </Card>
    </Section>
  );
}

/** Settings › Railway: linking the open project, and the projects already linked. */
function RailwaySettings({ project, projects }: { project: Project | null; projects: Project[] }) {
  const linked = projects.filter((p) => p.railwayProjectId);
  return (
    <>
      <Section
        title="Link a project"
        detail="Each AVA project can follow one Railway project: its Railway tab shows the environments, services, deployments, usage and cost. AVA uses the Railway CLI's login and stores no token."
      >
        {project ? (
          <Card>
            <Row label={project.name} detail="The open project.">
              <RailwayLink project={project} variant="select" />
            </Row>
          </Card>
        ) : (
          <p className="rounded-lg border border-dashed border-border px-4 py-5 text-center text-muted">
            Open a project, then link it here, in its settings, or from its Railway tab.
          </p>
        )}
      </Section>
      {linked.length > 0 && (
        <Section title="Linked projects">
          <Card>
            {linked.map((p) => (
              <Row key={p.id} label={p.name}>
                <span className="font-mono text-xs text-muted">{p.railwayProjectId}</span>
              </Row>
            ))}
          </Card>
        </Section>
      )}
    </>
  );
}

/** Sharing the project's board with a team: the link, members and their roles, requests to join, leaving. */
function SharingSettings({ project, onLeft }: { project: Project; onLeft: () => void }) {
  const shared = useShared(project);
  const { confirm } = useOverlay();
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  // The sync server to share on: the user's, unless changed here.
  const [server, setServer] = useState<string | null>(null);
  const [defaultServer, setDefaultServer] = useState('');
  // What each request is approved as.
  const [approveAs, setApproveAs] = useState<Record<string, SharedRole>>({});
  const local = !project.shared;
  const syncServer = (project.shared?.server ?? server ?? defaultServer).trim();
  const [login, setLogin] = useSyncSession(syncServer, shared?.signIn);
  const signedIn = (next: string | null) => {
    setLogin(next);
    refreshShared(project.id);
  };
  useEffect(() => {
    if (!local) return;
    let alive = true;
    void api.sharingServer().then(
      (url) => alive && setDefaultServer(url),
      () => {},
    );
    return () => {
      alive = false;
    };
  }, [local]);
  // A failure says why in a toast, whose Retry runs it again.
  const act = async (work: () => Promise<unknown>, error = 'Couldn’t change the sharing') => {
    setBusy(true);
    try {
      return await optimistic({ call: work, commit: () => refreshShared(project.id), error });
    } finally {
      setBusy(false);
    }
  };

  async function leave() {
    const ok = await confirm({
      title: `Leave ${project.name}?`,
      body: `It goes from AVA, with its shared board; its folder stays on this ${MACHINE}.`,
      confirmLabel: 'Leave',
      danger: true,
    });
    if (ok && (await act(() => api.leaveShared(project.id), 'Couldn’t leave the project'))) onLeft();
  }

  if (local) {
    const url = (server ?? defaultServer).trim();
    return (
      <Section
        title="Sharing"
        detail="Put this board on the team's sync server: everyone who joins sees the same tasks live, and agents claim theirs so two never take the same one."
      >
        <div className="rounded-lg border border-border px-4">
          <Row label="Sync server" detail="Where the board lives. Your team runs it, or uses a shared one.">
            <Input
              aria-label="Sync server"
              placeholder="https://sync.example.com"
              className="w-64 font-mono text-xs"
              value={server ?? defaultServer}
              onChange={(e) => setServer(e.target.value)}
            />
          </Row>
          <SyncAccountRow server={url} login={login} onLogin={signedIn} />
        </div>
        <div className="flex items-center gap-3">
          <Button
            variant="secondary"
            disabled={busy || !url || !login}
            onClick={() => void act(() => api.shareProject(project.id, url), 'Couldn’t share the project')}
          >
            <UsersIcon className="size-4" />
            {busy ? 'Sharing…' : 'Share this project'}
          </Button>
        </div>
      </Section>
    );
  }
  const owner = shared?.role === 'owner';
  return (
    <Section
      title="Sharing"
      detail={
        shared && !shared.online && !connecting(shared)
          ? `Offline: ${shared.error ?? 'the sync server does not answer'}. The board is read-only until it reconnects.`
          : 'The board lives on the team’s sync server. Send the link to a teammate: an owner approves them.'
      }
    >
      <div className="rounded-lg border border-border px-4">
        <Row label="Link" detail={shared?.link ?? 'Connecting…'}>
          <Button
            variant="secondary"
            disabled={!shared}
            onClick={() => {
              if (!shared) return;
              void navigator.clipboard.writeText(shared.link).then(() => {
                setCopied(true);
                window.setTimeout(() => setCopied(false), 1500);
              });
            }}
          >
            {copied ? <CheckIcon className="size-4" /> : <CopyIcon className="size-4" />}
            {copied ? 'Copied' : 'Copy'}
          </Button>
        </Row>
        {project.shared && <SyncAccountRow server={project.shared.server} login={login} onLogin={signedIn} />}
        {shared?.collectsUsage && (
          <Row
            label="Agents’ usage"
            detail="The server’s admins see what your agents spend in this project: tokens and estimated cost per day, never what they write. AVA sends it every hour."
          >
            <span className="text-[13px] text-muted">Shared</span>
          </Row>
        )}
        {owner && (
          <Row label="Let people in at once" detail="Anyone who can push to the repository joins without approval.">
            <Toggle
              label="Let people in at once"
              on={shared.autoAccept}
              onChange={(on) => void act(() => api.setSharedAutoAccept(project.id, on))}
            />
          </Row>
        )}
      </div>
      {owner && shared.requests.length > 0 && (
        <div className="flex flex-col gap-2">
          <h4 className="text-[13px] font-medium text-muted">Asking to join</h4>
          <ul className="rounded-lg border border-border px-4">
            {shared.requests.map((r) => {
              const role = approveAs[r.login] ?? 'member';
              return (
                <li key={r.login} className="flex items-center gap-3 border-b border-border py-3 last:border-b-0">
                  <LoginAvatar login={r.login} />
                  <div className="flex min-w-0 flex-1 flex-col">
                    <span className="font-medium">{r.login}</span>
                    <span className="text-[13px] text-muted">
                      {r.canPush ? 'Can push to the repository' : 'Cannot push to the repository'} ·{' '}
                      {formatAgo(r.at / 1000)}
                    </span>
                  </div>
                  <Button
                    variant="ghost"
                    disabled={busy}
                    onClick={() => void act(() => api.declineSharedRequest(project.id, r.login))}
                  >
                    Decline
                  </Button>
                  <FieldSelect
                    aria-label={`Approve ${r.login} as`}
                    value={role}
                    disabled={busy}
                    onChange={(e) =>
                      setApproveAs((all) => ({ ...all, [r.login]: e.target.value === 'viewer' ? 'viewer' : 'member' }))
                    }
                  >
                    <option value="member">As member</option>
                    <option value="viewer">As viewer</option>
                  </FieldSelect>
                  <Button
                    variant="secondary"
                    disabled={busy}
                    onClick={() => void act(() => api.setSharedMember(project.id, r.login, role))}
                  >
                    Approve
                  </Button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {shared && shared.members.length > 0 && (
        <div className="flex flex-col gap-2">
          <h4 className="text-[13px] font-medium text-muted">Members</h4>
          <ul className="rounded-lg border border-border px-4">
            {shared.members.map((m) => (
              <li key={m.login} className="flex items-center gap-3 border-b border-border py-2.5 last:border-b-0">
                <LoginAvatar login={m.login} />
                <span className="min-w-0 flex-1 font-medium">
                  {m.login}
                  {m.login === shared.login && <span className="ml-1.5 font-normal text-muted">(you)</span>}
                </span>
                {owner && m.login !== shared.login ? (
                  <>
                    <FieldSelect
                      aria-label={`${m.login}'s role`}
                      value={m.role}
                      disabled={busy}
                      onChange={(e) =>
                        void act(() =>
                          api.setSharedMember(
                            project.id,
                            m.login,
                            ROLES.find((role) => role === e.target.value) ?? 'member',
                          ),
                        )
                      }
                    >
                      <option value="owner">Owner</option>
                      <option value="member">Member</option>
                      <option value="viewer">Viewer</option>
                    </FieldSelect>
                    <IconButton
                      label={`Remove ${m.login}`}
                      disabled={busy}
                      onClick={() => void act(() => api.setSharedMember(project.id, m.login, null))}
                    >
                      <XIcon className="size-4" />
                    </IconButton>
                  </>
                ) : (
                  <span className="text-[13px] text-muted">{ROLE_LABELS[m.role]}</span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="flex items-center gap-3">
        <Button variant="danger" disabled={busy} onClick={() => void leave()}>
          <SignOutIcon className="size-4" />
          Leave the shared project…
        </Button>
      </div>
    </Section>
  );
}

const ROLES: SharedRole[] = ['owner', 'member', 'viewer'];
const ROLE_LABELS: Record<SharedRole, string> = { owner: 'Owner', member: 'Member', viewer: 'Viewer' };
