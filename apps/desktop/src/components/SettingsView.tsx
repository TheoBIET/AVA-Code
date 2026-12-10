import { getVersion } from '@tauri-apps/api/app';
import { openUrl } from '@tauri-apps/plugin-opener';
import DOMPurify from 'dompurify';
import {
  Bot,
  ChartColumn,
  Check,
  Code2,
  Coffee,
  Copy,
  Download,
  ExternalLink,
  Globe,
  Mic,
  ScrollText,
  FolderCog,
  Gamepad2,
  GitCommitHorizontal,
  Info,
  Link2,
  LogOut,
  type LucideIcon,
  Palette,
  PawPrint,
  Plug,
  RefreshCw,
  Search,
  ShieldCheck,
  Smile,
  Sparkles,
  SquareKanban,
  SquareTerminal,
  Users,
  X,
  History,
} from 'lucide-react';
import { marked } from 'marked';
import { type ComponentProps, type ReactNode, useEffect, useState } from 'react';

import { CHAT_AGENTS, INTERFACE_KEY, agentInterface, interfaceKey } from '@/lib/agentInterface';
import {
  AGENT_NAMES,
  type AgentKind,
  type AppRelease,
  type BranchBuild,
  type KeepAwakeStatus,
  type MacosPermission,
  type MacosPermissionId,
  type MacosPermissionStatus,
  type Project,
  type SharedRole,
  type SpeechStatus,
  api,
  errorMessage,
  type RailwayCliStatus,
  type RailwayProject,
} from '@/lib/api';
import { AUTOFETCH_KEY, loadSettings, useSettingValue, useUserSettingValue } from '@/lib/appearance';
import { DICTATION_LANGUAGE_KEY, DICTATION_MODEL_KEY } from '@/lib/dictation';
import { formatAgo } from '@/lib/format';
import { COMMIT_AGENT_KEY, quickAgent } from '@/lib/gitmoji';
import { DEFAULT_RESUME_PROMPT, RESUME_MODE_KEY, RESUME_MODES, RESUME_PROMPT_KEY, resumeMode } from '@/lib/resume';
import { SOUND_KEY } from '@/lib/sessionActivity';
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
import type { Agents } from '@/lib/useAgents';
import type { GitHub } from '@/lib/useGitHub';

import { AgentList } from './AgentsView';
import { AiSettings } from './AiSettings';
import { AppearanceSettings, Toggle } from './AppearanceSettings';
import { AvaSkillsCard } from './AvaSkillsCard';
import { BoardAccessGraph } from './BoardAccessGraph';
import { BoardsMcpCard } from './BoardsMcpCard';
import { BrowserSettings } from './BrowserSettings';
import { CommitSettings, CommitWriting } from './CommitSettings';
import { DiscordSettings } from './DiscordSettings';
import { GitHubMark } from './GitHubMark';
import { IntegrationsSettings } from './IntegrationsSettings';
import { LoginAvatar } from './LoginAvatar';
import { Logo } from './Logo';
import { MarkdownEditor } from './MarkdownEditor';
import { useOverlay } from './Overlay';
import { CompanionSettings } from './pets/CompanionSettings';
import { ProjectHistory } from './ProjectHistory';
import { Skeleton } from './Skeleton';
import { MODES } from './statusbar/KeepAwakeSegment';
import { Tabs } from './Tabs';
import { TerminalSettings } from './TerminalSettings';
import { Button, IconButton, Input, Select } from './ui';
import { UsageStats } from './UsageStats';

export type SettingsSection =
  | 'project'
  | 'projectIntegrations'
  | 'history'
  | 'accounts'
  | 'agents'
  | 'sessions'
  | 'integrations'
  | 'usage'
  | 'editor'
  | 'ai'
  | 'terminal'
  | 'browser'
  | 'dictation'
  | 'git'
  | 'gitmoji'
  | 'appearance'
  | 'companion'
  | 'awake'
  | 'permissions'
  | 'discord'
  | 'updates'
  | 'patchNotes'
  | 'about';

type NavItem = { id: SettingsSection; label: string; icon: LucideIcon; keywords: string };

/** Short pages, one subject each; the search also reads their keywords. */
const NAV: { group: string; items: NavItem[] }[] = [
  { group: 'Account', items: [{ id: 'accounts', label: 'GitHub', icon: Link2, keywords: 'account gh token login' }] },
  {
    group: 'Agents',
    items: [
      { id: 'agents', label: 'Coding agents', icon: Bot, keywords: 'claude codex cursor accounts login quota' },
      {
        id: 'sessions',
        label: 'Sessions',
        icon: SquareTerminal,
        keywords: 'worktree permissions approvals resume crash',
      },
      {
        id: 'integrations',
        label: 'Boards and skills',
        icon: SquareKanban,
        keywords: 'mcp boards tasks server skills draft memory',
      },
      { id: 'usage', label: 'Usage and costs', icon: ChartColumn, keywords: 'tokens spend cost limits hermes' },
    ],
  },
  {
    group: 'Code',
    items: [
      { id: 'editor', label: 'Editor', icon: Code2, keywords: 'open files cursor vscode zed' },
      {
        id: 'ai',
        label: 'AI',
        icon: Sparkles,
        keywords: 'cursor github copilot ghost text autocomplete inline completion ctrl+k edit ollama provider',
      },
      {
        id: 'terminal',
        label: 'Terminal',
        icon: SquareTerminal,
        keywords: 'font shell cursor scrollback bell meta copy',
      },
      {
        id: 'browser',
        label: 'Browser',
        icon: Globe,
        keywords: 'home page search engine duckduckgo google links',
      },
      { id: 'dictation', label: 'Dictation', icon: Mic, keywords: 'voice speech to text stt whisper microphone' },
      { id: 'git', label: 'Git and commits', icon: GitCommitHorizontal, keywords: 'fetch commit message agent prompt' },
      { id: 'gitmoji', label: 'Gitmoji', icon: Smile, keywords: 'emoji convention commit reference' },
    ],
  },
  {
    group: 'App',
    items: [
      { id: 'appearance', label: 'Appearance', icon: Palette, keywords: 'theme dark light font zoom' },
      { id: 'companion', label: 'Companion', icon: PawPrint, keywords: 'pet petdex codex buddy mascot room' },
      { id: 'awake', label: 'Keep awake', icon: Coffee, keywords: 'sleep caffeinate' },
      {
        id: 'permissions',
        label: 'macOS permissions',
        icon: ShieldCheck,
        keywords: 'accessibility screen recording microphone full disk access automation privacy tcc',
      },
      { id: 'discord', label: 'Discord', icon: Gamepad2, keywords: 'presence status' },
      { id: 'updates', label: 'Updates', icon: Download, keywords: 'channel experimental stable release notes' },
      { id: 'patchNotes', label: 'Patch notes', icon: ScrollText, keywords: 'changelog releases what is new versions' },
      { id: 'about', label: 'About', icon: Info, keywords: 'version' },
    ],
  },
];

/**
 * Settings, as Discord shows them: a modal over nearly the whole window, the account and the sections on the left,
 * the chosen section on the right. Escape or the close button leave it.
 */
export function SettingsModal({
  github,
  agents,
  projects,
  project = null,
  initial = 'accounts',
  onClose,
}: {
  github: GitHub;
  agents: Agents;
  projects: Project[];
  /** The open project: its own settings get a page. */
  project?: Project | null;
  initial?: SettingsSection;
  onClose: () => void;
}) {
  const [section, setSection] = useState<SettingsSection>(initial);
  const [query, setQuery] = useState('');
  const { account } = github;

  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [onClose]);

  const q = query.trim().toLowerCase();
  const nav = project
    ? [
        {
          group: 'Project',
          items: [
            {
              id: 'project' as const,
              label: project.name,
              icon: FolderCog,
              keywords: 'this project override own default agent account',
            },
            {
              id: 'projectIntegrations' as const,
              label: 'Integrations',
              icon: Plug,
              keywords: 'connect railway supabase linear notion sentry stripe vercel mcp keys tokens hermes',
            },
            {
              id: 'history' as const,
              label: 'History',
              icon: History,
              keywords: 'audit log activity who changed what when',
            },
          ],
        },
        ...NAV,
      ]
    : NAV;
  const title = nav.flatMap((g) => g.items).find((i) => i.id === section)?.label ?? '';

  return (
    <div
      className="fixed inset-0 z-50 animate-fade bg-black/55 p-[max(24px,4vh)_max(24px,4vw)]"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
        className="flex size-full animate-pop overflow-hidden rounded-xl border border-border-strong bg-panel shadow-[0_24px_64px_rgb(0_0_0/0.4)]"
      >
        <nav
          aria-label="Settings sections"
          className="flex w-64 shrink-0 flex-col gap-3 border-r border-border bg-window/60 p-3"
        >
          <div className="flex items-center gap-3 px-1.5 py-1.5">
            {account?.avatarUrl ? (
              <img src={account.avatarUrl} alt="" className="size-10 squircle" />
            ) : (
              <span className="grid size-10 place-items-center bg-active squircle">
                <GitHubMark className="size-5" />
              </span>
            )}
            <span className="flex min-w-0 flex-col">
              <span className="truncate font-medium">
                {account ? (account.name ?? account.login) : 'Not connected'}
              </span>
              <button
                type="button"
                onClick={() => setSection('accounts')}
                className="truncate text-left text-xs text-muted hover:text-foreground"
              >
                {account ? `@${account.login}` : 'Connect GitHub'}
              </button>
            </span>
          </div>
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-faint" />
            <Input
              aria-label="Search settings"
              placeholder="Search"
              className="w-full pl-8"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto">
            {nav.map((group) => {
              const items = group.items.filter((i) => !q || `${i.label} ${i.keywords}`.toLowerCase().includes(q));
              if (items.length === 0) return null;
              return (
                <div key={group.group} className="flex flex-col gap-0.5">
                  <span className="px-2.5 pb-1 text-[11px] font-medium tracking-wide text-faint uppercase">
                    {group.group}
                  </span>
                  {items.map(({ id, label, icon: Icon }) => (
                    <button
                      key={id}
                      type="button"
                      aria-current={section === id ? 'page' : undefined}
                      onClick={() => setSection(id)}
                      className={`flex h-8 items-center gap-2.5 rounded-md px-2.5 text-left transition-colors duration-100 ${
                        section === id ? 'bg-active text-foreground' : 'text-muted hover:bg-hover hover:text-foreground'
                      }`}
                    >
                      <Icon className="size-4" />
                      {label}
                    </button>
                  ))}
                </div>
              );
            })}
          </div>
        </nav>

        <div className="flex min-w-0 flex-1 flex-col">
          <header className="flex h-12 shrink-0 items-center border-b border-border pr-3 pl-8">
            <h2 className="text-[15px] font-semibold">{title}</h2>
            <IconButton label="Close settings" className="ml-auto" onClick={onClose}>
              <X className="size-4" />
            </IconButton>
          </header>
          <div key={section} className="min-h-0 flex-1 animate-enter overflow-y-auto">
            <div
              className={`mx-auto flex flex-col gap-8 px-8 py-8 ${section === 'usage' || section === 'projectIntegrations' ? 'max-w-4xl' : 'max-w-2xl'}`}
            >
              {section === 'project' && project && (
                <ProjectSettingsPage project={project} agents={agents} onLeft={onClose} />
              )}
              {section === 'projectIntegrations' && project && <IntegrationsSettings project={project} />}
              {section === 'history' && project && <ProjectHistory project={project} />}
              {section === 'accounts' && (
                <Group
                  title="GitHub"
                  detail="Through the GitHub CLI: AVA Code stores no token, it asks gh for one each time. Repositories, READMEs and activity come from this account."
                >
                  <div className="rounded-lg border border-border">
                    <GitHubAccountRow github={github} />
                  </div>
                </Group>
              )}
              {section === 'agents' && (
                <Group
                  title="Coding agents"
                  detail="Claude Code, Codex, Cursor, Antigravity and Kilo as installed on this Mac. Add an account to switch between logins; each one signs in through its own CLI, in Terminal. Usage and limits are read for Claude Code and Codex."
                >
                  <AgentList agents={agents} />
                </Group>
              )}
              {section === 'sessions' && <SessionAgentSettings />}
              {section === 'integrations' && <BoardsMcp projects={projects} />}
              {section === 'usage' && <UsageStats agents={agents.overview?.agents ?? []} projects={projects} />}
              {section === 'awake' && <KeepAwakeSettings />}
              {section === 'permissions' && <MacosPermissionsSettings />}
              {section === 'editor' && <EditorSettings />}
              {section === 'ai' && <AiSettings />}
              {section === 'terminal' && <TerminalSettings />}
              {section === 'browser' && <BrowserSettings />}
              {section === 'dictation' && <DictationSettings />}
              {section === 'patchNotes' && <PatchNotes />}
              {section === 'appearance' && <AppearanceSettings />}
              {section === 'companion' && <CompanionSettings />}
              {section === 'git' && <GitSettings />}
              {section === 'gitmoji' && <CommitSettings />}
              {section === 'updates' && <UpdateSettings />}
              {section === 'discord' && <DiscordSettings />}
              {section === 'about' && <About />}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function Group({ title, detail, children }: { title: string; detail?: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h3 className="text-[15px] font-semibold">{title}</h3>
        {detail && <p className="max-w-[65ch] text-muted">{detail}</p>}
      </div>
      {children}
    </section>
  );
}

/** A setting's row: what it is on the left, its control on the right. */
function Row({ label, detail, children }: { label: string; detail?: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-6 border-b border-border py-3.5 last:border-b-0">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="font-medium">{label}</span>
        {detail && <span className="max-w-[60ch] text-[13px] leading-snug text-muted">{detail}</span>}
      </div>
      <div className="flex shrink-0 items-center gap-2">{children}</div>
    </div>
  );
}

/** Choices as radio cards, like Keep awake's. */
function Choices<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly { id: T; label: string; detail: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="grid gap-2 sm:grid-cols-2">
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          role="radio"
          aria-checked={value === option.id}
          onClick={() => onChange(option.id)}
          className="flex items-start gap-3 rounded-lg border border-border px-3.5 py-3 text-left transition-colors duration-100 hover:border-border-strong hover:bg-hover/40 aria-checked:border-accent aria-checked:bg-accent/8"
        >
          <span
            className={`mt-0.5 grid size-4 shrink-0 place-items-center rounded-full border ${value === option.id ? 'border-accent' : 'border-border-strong'}`}
          >
            {value === option.id && <span className="size-2 rounded-full bg-accent" />}
          </span>
          <span className="flex flex-1 flex-col gap-0.5">
            <span className="font-medium">{option.label}</span>
            <span className="text-[13px] leading-snug text-muted">{option.detail}</span>
          </span>
        </button>
      ))}
    </div>
  );
}

const SESSION_AGENTS = [
  { id: 'claude', label: 'Claude Code', detail: 'Starts in a terminal tab when you arrive on a session.' },
  { id: 'codex', label: 'Codex', detail: 'Starts in a terminal tab when you arrive on a session.' },
  { id: 'none', label: 'None', detail: 'Sessions open on their files; start an agent yourself.' },
] as const;

const INTERFACES = [
  { id: 'cli', label: 'Terminal', detail: 'Agents open as their command line, in a terminal tab.' },
  {
    id: 'chat',
    label: 'Chat',
    detail: 'Claude Code and Codex open as a conversation, with their tool calls and questions in the page.',
  },
] as const;

/** How agents open, for all of them and for each one: a chat or a terminal. */
function InterfaceSettings({ set }: { set: (key: string, value: unknown) => void }) {
  const global = agentInterface('claude', useSettingValue(INTERFACE_KEY), null);
  const own: Partial<Record<AgentKind, unknown>> = {
    claude: useSettingValue(interfaceKey('claude')),
    codex: useSettingValue(interfaceKey('codex')),
  };
  const name = (id: string) => INTERFACES.find((i) => i.id === id)?.label ?? id;
  return (
    <Group
      title="Interface"
      detail="How an agent opens when you start it. A tab can always be switched to the other from its menu."
    >
      <Choices
        label="Agent interface"
        value={global}
        options={INTERFACES}
        onChange={(v) => set(INTERFACE_KEY, v === 'cli' ? null : v)}
      />
      <div className="mt-3 rounded-lg border border-border px-4">
        {(Object.keys(AGENT_NAMES) as AgentKind[]).map((kind) => (
          <Row key={kind} label={AGENT_NAMES[kind]}>
            {CHAT_AGENTS.includes(kind) ? (
              <FieldSelect
                aria-label={`${AGENT_NAMES[kind]} interface`}
                value={own[kind] === 'chat' || own[kind] === 'cli' ? String(own[kind]) : ''}
                onChange={(e) => {
                  const v = e.target.value;
                  set(interfaceKey(kind), v === '' || v === global ? null : v);
                }}
              >
                <option value="">Default ({name(global)})</option>
                <option value="chat">Chat</option>
                <option value="cli">Terminal</option>
              </FieldSelect>
            ) : (
              <span className="text-[13px] text-muted">Terminal only</span>
            )}
          </Row>
        ))}
      </div>
    </Group>
  );
}

function SessionAgentSettings() {
  const agent = sessionAgent(useSettingValue(AGENT_KEY));
  const claude = useSettingValue(CLAUDE_PERMISSIONS_KEY);
  const codex = useSettingValue(CODEX_APPROVAL_KEY);
  const sound = useSettingValue(SOUND_KEY) !== false;
  const openOnStart = useSettingValue('sessions.openOnProjectOpen') !== false;
  const set = (key: string, value: unknown) => void api.setSetting(key, value).then(loadSettings);
  return (
    <>
      <InterfaceSettings set={set} />
      <Group
        title="Session agent"
        detail="The agent that opens when you arrive on a session, in its folder, with the account it launches with."
      >
        <Choices label="Session agent" value={agent} options={SESSION_AGENTS} onChange={(v) => set(AGENT_KEY, v)} />
        {agent !== 'none' && (
          <div className="mt-3 rounded-lg border border-border px-4">
            <Row
              label="Open it when a project opens"
              detail="The first time a project opens after AVA starts, its agent starts on main (or the session it was on)."
            >
              <Toggle
                label="Open the agent when a project opens"
                on={openOnStart}
                onChange={(on) => set('sessions.openOnProjectOpen', on ? null : false)}
              />
            </Row>
          </div>
        )}
      </Group>
      <Group title="Notifications">
        <div className="rounded-lg border border-border px-4">
          <Row
            label="Sound when a session has news"
            detail="A soft chime when an agent you are not looking at finishes its work; its session shows a dot either way."
          >
            <Toggle
              label="Sound when a session has news"
              on={sound}
              onChange={(on) => set(SOUND_KEY, on ? null : false)}
            />
          </Row>
        </div>
      </Group>
      {agent === 'claude' && (
        <Group title="Claude Code permissions" detail="What Claude Code may do in a session without asking.">
          <Choices
            label="Claude Code permissions"
            value={CLAUDE_MODES.find((m) => m.id === claude)?.id ?? 'default'}
            options={CLAUDE_MODES}
            onChange={(v) => set(CLAUDE_PERMISSIONS_KEY, v)}
          />
        </Group>
      )}
      {agent === 'codex' && (
        <Group title="Codex approvals" detail="What Codex may do in a session without asking.">
          <Choices
            label="Codex approvals"
            value={CODEX_MODES.find((m) => m.id === codex)?.id ?? 'on-request'}
            options={CODEX_MODES}
            onChange={(v) => set(CODEX_APPROVAL_KEY, v)}
          />
        </Group>
      )}
      <ResumeSettings set={set} />
    </>
  );
}

/** After a crash or a restart: whether the agents cut off resume, and the note they get. */
function ResumeSettings({ set }: { set: (key: string, value: unknown) => void }) {
  const mode = resumeMode(useSettingValue(RESUME_MODE_KEY));
  const saved = useSettingValue(RESUME_PROMPT_KEY);
  const prompt = typeof saved === 'string' && saved.trim() ? saved : DEFAULT_RESUME_PROMPT;
  return (
    <>
      <Group
        title="After a crash or a restart"
        detail="Agents working in AVA Code stop with it. They can pick their conversation up again in their session."
      >
        <Choices
          label="Resume the agents"
          value={mode}
          options={RESUME_MODES}
          onChange={(v) => set(RESUME_MODE_KEY, v)}
        />
      </Group>
      {mode !== 'never' && (
        <Group
          title="Resume note"
          detail="Sent to each agent as it resumes. {reason}, {project}, {session}, {branch} and {stopped} are filled in."
        >
          <MarkdownEditor
            label="Resume note"
            value={prompt}
            onSave={(text) => set(RESUME_PROMPT_KEY, text.trim() === DEFAULT_RESUME_PROMPT.trim() ? null : text)}
          />
          {prompt !== DEFAULT_RESUME_PROMPT && (
            <Button className="self-start" onClick={() => set(RESUME_PROMPT_KEY, null)}>
              Back to the default note
            </Button>
          )}
        </Group>
      )}
    </>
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
    detail: 'Agents and automation that drive other apps.',
  },
  {
    id: 'screenRecording',
    label: 'Screen Recording',
    detail: 'Screenshots the agents take of the Mac.',
  },
  {
    id: 'microphone',
    label: 'Microphone',
    detail: 'Dictation with the local Whisper model.',
  },
  {
    id: 'fullDiskAccess',
    label: 'Full Disk Access',
    detail: "Reading agents' and other apps' data on this Mac.",
  },
  {
    id: 'automation',
    label: 'Automation',
    detail: 'Opening files and terminals in Terminal and Finder.',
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
    <Group
      title="macOS permissions"
      detail="Privacy access AVA's features need on this Mac. Checking never asks macOS; open System Settings to grant one, then check again."
    >
      <div className="flex justify-end">
        <Button onClick={refresh} disabled={loading}>
          <RefreshCw className={`size-3.5 ${loading ? 'animate-spin' : ''}`} />
          Check again
        </Button>
      </div>
      <div className="rounded-lg border border-border px-4">
        {MACOS_PERMISSIONS.map((permission) => {
          const status = byId.get(permission.id);
          return (
            <Row key={permission.id} label={permission.label} detail={permission.detail}>
              <span className={`text-[13px] ${permissionStatusClass(status)}`}>
                {list === null && loading ? '…' : permissionStatusLabel(status)}
              </span>
              <Button onClick={() => void api.openMacosPermission(permission.id).catch(() => {})}>
                Open System Settings
              </Button>
            </Row>
          );
        })}
      </div>
      {error && <p className="text-[13px] text-warning">{error}</p>}
    </Group>
  );
}

function KeepAwakeSettings() {
  const [status, setStatus] = useState<KeepAwakeStatus | null>(null);
  useEffect(() => {
    void api.keepAwakeStatus().then(setStatus, () => {});
  }, []);
  return (
    <Group
      title="Keep this Mac awake"
      detail="Long agent runs stop when the Mac sleeps. AVA Code can keep it awake, the screen still turning off as usual."
    >
      <div role="radiogroup" aria-label="Keep awake" className="flex flex-col gap-1.5">
        {MODES.map(({ mode, label, detail }) => (
          <button
            key={mode}
            type="button"
            role="radio"
            aria-checked={status?.mode === mode}
            onClick={() => void api.setKeepAwake(mode).then(setStatus, () => {})}
            className="flex items-center gap-3 rounded-lg border border-border px-3.5 py-3 text-left transition-colors duration-100 hover:border-border-strong aria-checked:border-accent aria-checked:bg-accent/6"
          >
            <span
              className={`grid size-4 shrink-0 place-items-center rounded-full border ${status?.mode === mode ? 'border-accent' : 'border-border-strong'}`}
            >
              {status?.mode === mode && <span className="size-2 rounded-full bg-accent" />}
            </span>
            <span className="flex flex-1 flex-col">
              <span>{label}</span>
              <span className="text-xs text-muted">{detail}</span>
            </span>
            {status?.mode === mode && mode !== 'off' && (
              <span className={`text-xs ${status.active ? 'text-success' : 'text-muted'}`}>
                {status.active ? 'Awake now' : 'Idle'}
              </span>
            )}
          </button>
        ))}
      </div>
    </Group>
  );
}

function EditorSettings() {
  const [editor, setEditor] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    void api.preferredEditor().then(setEditor, () => setEditor(null));
  }, []);
  return (
    <>
      <Group
        title="Opening files"
        detail="Files and folders open in the first of these found on this Mac: Cursor, VS Code, Zed, Sublime Text, IntelliJ IDEA. Without any, macOS picks the app."
      >
        <Row label="Editor">
          <span className="text-muted">{editor === undefined ? 'Looking…' : (editor ?? 'The default app')}</span>
        </Row>
      </Group>
    </>
  );
}

const LANGUAGES = [
  { id: 'auto', label: 'Detect' },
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
  const set = (key: string, value: unknown) => void api.setSetting(key, value).then(loadSettings);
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
        (e: unknown) => setError(errorMessage(e)),
      )
      .finally(() => setProgress(null));
  };
  return (
    <>
      <Group
        title="Dictation"
        detail="⌘⇧D starts listening, ⌘⇧D again types what you said where the cursor is: an agent's terminal, the editor, a field. Whisper runs on this Mac: nothing is sent anywhere."
      >
        <div className="rounded-lg border border-border px-4">
          <Row label="whisper.cpp" detail={status?.program ?? 'Installed with Homebrew: brew install whisper-cpp.'}>
            {status?.program ? (
              <span className="text-[13px] text-success">Installed</span>
            ) : (
              <Button onClick={() => void api.sttInstall().catch((e: unknown) => setError(errorMessage(e)))}>
                Install
              </Button>
            )}
          </Row>
          <Row label="Language" detail="Detect guesses each time; naming it is quicker and surer.">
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
        </div>
      </Group>
      <Group title="Model" detail="Downloaded once from Hugging Face into AVA's data folder.">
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
      </Group>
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
    <Group title="Patch notes" detail="What changed in each version of AVA Code, as published on GitHub.">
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
      {error && <p className="text-[13px] text-warning">Could not load the releases: {error}</p>}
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
        {shown?.map((release) => {
          const version = release.tag.replace(/^v/, '');
          const html = DOMPurify.sanitize(
            marked.parse(release.body || 'Bug fixes and improvements.', { async: false }),
          );
          return (
            <article key={release.tag} className="rounded-lg border border-border">
              <header className="flex items-center gap-2 border-b border-border px-4 py-2.5">
                <span className="font-medium">{version}</span>
                {release.tag === latest && (
                  <span className="rounded bg-success/15 px-1.5 text-[11px] font-medium text-success">Latest</span>
                )}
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
                  <ExternalLink className="size-3.5" />
                </IconButton>
              </header>
              <div className="readme px-4 py-3 text-[13px]" dangerouslySetInnerHTML={{ __html: html }} />
            </article>
          );
        })}
      </div>
    </Group>
  );
}

function About() {
  const [version, setVersion] = useState<string | null>(null);
  useEffect(() => {
    void getVersion().then(setVersion, () => setVersion(null));
  }, []);
  return (
    <>
      <Group title="AVA Code">
        <div className="flex items-center gap-4 rounded-lg border border-border px-4 py-4">
          <Logo className="size-10" />
          <div className="flex flex-col">
            <span className="font-medium">AVA Code</span>
            <span className="text-xs text-muted">{version ? `Version ${version}` : 'Development build'}</span>
          </div>
        </div>
        <p className="max-w-[65ch] text-muted">
          A hub for the projects you run with coding agents: their services, tasks, skills and files, and what Claude
          Code and Codex spend on them.
        </p>
      </Group>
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
          <span className="truncate text-muted">GitHub · @{account.login} · through the GitHub CLI</span>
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
      return <span className="text-muted">The GitHub CLI is signed in. Connect to use its account.</span>;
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
      <Group title="Task boards for agents">
        <BoardsMcpCard />
      </Group>
      <Group
        title="Who writes where"
        detail="An agent started in a project writes to its own board. Drag from one project to another to let its agents write there too; click an arrow to remove it."
      >
        <BoardAccessGraph projects={projects} />
      </Group>
      <Group title="Skills for agents">
        <AvaSkillsCard />
      </Group>
    </>
  );
}

/** Fetching, and the commit messages agents write. */
function GitSettings() {
  const autofetch = useSettingValue(AUTOFETCH_KEY) === true;
  return (
    <>
      <Group title="Fetching">
        <div className="rounded-lg border border-border px-4">
          <Row
            label="Fetch automatically"
            detail="Fetches the open project's remotes every three minutes, so behind counts stay true."
          >
            <Toggle
              label="Fetch automatically"
              on={autofetch}
              onChange={(on) => void api.setSetting(AUTOFETCH_KEY, on ? true : null).then(loadSettings)}
            />
          </Row>
        </div>
      </Group>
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
      <Group title="Updates">
        <div className="rounded-lg border border-border px-4">
          <Row
            label="Update when AVA Code opens"
            detail="Looks for a new version at launch and installs it before the window opens, as Discord does. Off, the status bar still offers each new version."
          >
            <Toggle
              label="Update when AVA Code opens"
              on={onLaunch}
              onChange={(on) => void api.setSetting(ON_LAUNCH_KEY, on ? null : false).then(loadSettings)}
            />
          </Row>
          <Row label="Channel" detail={CHANNEL_DETAILS[channel]}>
            <Select
              className="h-8 border-border! bg-window px-2.5"
              aria-label="Update channel"
              value={channel}
              onChange={(e) => {
                const next = updateChannel(e.target.value);
                void api.setSetting(CHANNEL_KEY, next === 'stable' ? null : next).then(loadSettings);
              }}
            >
              <option value="stable">Stable</option>
              <option value="rc">Release candidate</option>
              <option value="experimental">Experimental</option>
              <option value="develop">Develop (a branch)</option>
            </Select>
          </Row>
          {channel === 'develop' && <BranchPicker />}
          <Row label="Release notes" detail="What changed in each version.">
            <Button onClick={() => void openUrl('https://github.com/TheoBIET/AVA-Code/releases')}>Open</Button>
          </Row>
        </div>
      </Group>
    </>
  );
}

const CHANNEL_DETAILS: Record<ReturnType<typeof updateChannel>, string> = {
  stable: 'The tested versions. Coming from another channel waits for a stable version newer than the one installed.',
  rc: 'The candidates for the next stable version, a few days ahead of it, then the stable one.',
  experimental: 'The newest work, before it reaches stable, several times a week; it may break.',
  develop:
    'The build of one branch, to try a feature before it is merged. Each new build of it installs, even an older version; it may break.',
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
  const save = (next: string) => void api.setSetting(BRANCH_KEY, next.trim() || null).then(loadSettings);
  const current = builds?.find((b) => b.branch === branch);
  let detail = 'Built from the Actions tab of the repository (Branch build), by its maintainers.';
  if (error) detail = `Could not list the builds: ${error}`;
  else if (current)
    detail = `${current.version ?? 'A build'}${current.publishedAt ? `, ${new Date(current.publishedAt).toLocaleString()}` : ''}.`;
  else if (branch) detail = 'No build of this branch yet: it installs once there is one.';
  return (
    <Row label="Branch" detail={detail}>
      <Input
        key={branch}
        aria-label="Branch to follow"
        list="ava-branch-builds"
        defaultValue={branch}
        placeholder="feat/my-feature"
        spellCheck={false}
        onBlur={(e) => e.target.value.trim() !== branch && save(e.target.value)}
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

/** A select that reads as a field: bordered, on the window colour. */
function FieldSelect(props: ComponentProps<typeof Select>) {
  return <Select {...props} className="h-8 max-w-56 border-border! bg-window px-2.5" />;
}

/**
 * The open project's own settings, over the user's: an agent, its permissions, the accounts it launches with, the
 * agent that writes commit messages. "Default" follows the user's setting.
 */
function ProjectSettingsPage({
  project,
  agents,
  onLeft,
}: {
  project: Project;
  agents: Agents;
  /** The user left the shared project: it is gone from AVA, and its settings with it. */
  onLeft: () => void;
}) {
  const own = project.settings ?? {};
  const set = (key: string, value: string) =>
    void api.setProjectSetting(project.id, key, value === '' ? null : value).catch(() => {});
  const value = (key: string) => (typeof own[key] === 'string' ? own[key] : '');
  const user = {
    agent: sessionAgent(useUserSettingValue(AGENT_KEY)),
    claude: useUserSettingValue(CLAUDE_PERMISSIONS_KEY),
    codex: useUserSettingValue(CODEX_APPROVAL_KEY),
    commits: quickAgent(useUserSettingValue(COMMIT_AGENT_KEY)),
  };
  const accounts = (kind: 'claude' | 'codex') => agents.overview?.agents.find((a) => a.kind === kind)?.accounts ?? [];
  const activeLabel = (kind: 'claude' | 'codex') => {
    const active = accounts(kind).find((a) => a.active);
    return active?.email ?? active?.label ?? 'your login';
  };
  const agentLabel = (id: string) => SESSION_AGENTS.find((a) => a.id === id)?.label ?? id;
  const overridden = Object.keys(own).length;
  return (
    <>
      <Group
        title={`Settings of ${project.name}`}
        detail="They replace yours in this project only. Default follows your own setting, shown in brackets."
      >
        <div className="rounded-lg border border-border px-4">
          <Row label="Session agent" detail="The agent that opens on main and in each session.">
            <FieldSelect
              aria-label="Session agent"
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
          <Row label="Codex approvals" detail="What Codex may do here without asking.">
            <FieldSelect
              aria-label="Codex approvals"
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
          <Row label="Commit messages" detail="The agent that writes them, and Ctrl+K's.">
            <FieldSelect
              aria-label="Commit messages agent"
              value={value(COMMIT_AGENT_KEY)}
              onChange={(e) => set(COMMIT_AGENT_KEY, e.target.value)}
            >
              <option value="">Default ({AGENT_NAMES[user.commits]})</option>
              <option value="claude">Claude Code</option>
              <option value="codex">Codex</option>
            </FieldSelect>
          </Row>
        </div>
        {overridden > 0 && (
          <p className="text-[13px] text-muted">
            {overridden === 1 ? 'One setting differs' : `${overridden} settings differ`} from yours here.
          </p>
        )}
      </Group>
      <RailwaySettings project={project} />
      <SharingSettings project={project} onLeft={onLeft} />
    </>
  );
}

/** Links the project to one of the Railway projects of the CLI's account: it adds a Railway tab. */
function RailwaySettings({ project }: { project: Project }) {
  const [cli, setCli] = useState<RailwayCliStatus | null>(null);
  const [projects, setProjects] = useState<RailwayProject[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [checks, setChecks] = useState(0);
  useEffect(() => {
    void api.railwayStatus().then(
      (status) => {
        setCli(status);
        if (status !== 'ready') return;
        setError(null);
        void api.railwayProjects().then(setProjects, (e: unknown) => setError(errorMessage(e)));
      },
      () => setCli('signedOut'),
    );
  }, [checks]);
  const linked = project.railwayProjectId ?? '';
  const code = (text: string) => <code className="font-mono text-xs">{text}</code>;
  return (
    <Group
      title="Railway"
      detail="Adds a Railway tab: environments, services, usage and cost. AVA uses the Railway CLI's login."
    >
      <div className="rounded-lg border border-border px-4">
        <Row label="Railway project" detail="The project of your Railway account that this project deploys to.">
          {cli === 'ready' ? (
            <FieldSelect
              aria-label="Railway project"
              value={linked}
              onChange={(e) => void api.setRailwayProject(project.id, e.target.value || null).catch(() => {})}
            >
              <option value="">Not linked</option>
              {linked && !projects.some((p) => p.id === linked) && <option value={linked}>{linked}</option>}
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </FieldSelect>
          ) : (
            <Button disabled={cli === null} onClick={() => setChecks((n) => n + 1)}>
              Check again
            </Button>
          )}
        </Row>
      </div>
      {cli === 'notInstalled' && (
        <p className="text-[13px] text-muted">
          The Railway CLI is not installed. Run {code('brew install railway')}, then {code('railway login')} in a
          terminal.
        </p>
      )}
      {cli === 'signedOut' && (
        <p className="text-[13px] text-muted">
          The Railway CLI is signed out. Run {code('railway login')} in a terminal.
        </p>
      )}
      {error && <p className="text-[13px] text-danger">{error}</p>}
    </Group>
  );
}

/** Sharing the project's board with a team: the link, members and their roles, requests to join, leaving. */
function SharingSettings({ project, onLeft }: { project: Project; onLeft: () => void }) {
  const shared = useShared(project);
  const { confirm } = useOverlay();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  // The sync server to share on: the user's, unless changed here.
  const [server, setServer] = useState<string | null>(null);
  const [defaultServer, setDefaultServer] = useState('');
  // What each request is approved as.
  const [approveAs, setApproveAs] = useState<Record<string, SharedRole>>({});
  const local = !project.shared;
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
  const act = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      refreshShared(project.id);
      return true;
    } catch (e) {
      setError(errorMessage(e));
      return false;
    } finally {
      setBusy(false);
    }
  };

  async function leave() {
    const ok = await confirm({
      title: `Leave ${project.name}?`,
      body: 'It goes from AVA, with its shared board; its folder stays on this Mac.',
      confirmLabel: 'Leave',
      danger: true,
    });
    if (ok && (await act(() => api.leaveShared(project.id)))) onLeft();
  }

  if (local) {
    const url = (server ?? defaultServer).trim();
    return (
      <Group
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
        </div>
        <div className="flex items-center gap-3">
          <Button
            variant="secondary"
            disabled={busy || !url}
            onClick={() => void act(() => api.shareProject(project.id, url))}
          >
            <Users className="size-4" />
            {busy ? 'Sharing…' : 'Share this project'}
          </Button>
          {error && <p className="text-[13px] text-danger">{error}</p>}
        </div>
      </Group>
    );
  }
  const owner = shared?.role === 'owner';
  return (
    <Group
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
            {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
            {copied ? 'Copied' : 'Copy'}
          </Button>
        </Row>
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
                      <X className="size-4" />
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
          <LogOut className="size-4" />
          Leave the shared project…
        </Button>
        {error && <p className="text-[13px] text-danger">{error}</p>}
      </div>
    </Group>
  );
}

const ROLES: SharedRole[] = ['owner', 'member', 'viewer'];
const ROLE_LABELS: Record<SharedRole, string> = { owner: 'Owner', member: 'Member', viewer: 'Viewer' };
