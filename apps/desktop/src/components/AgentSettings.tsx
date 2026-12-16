import { FileTextIcon, ProhibitIcon } from '@getnothing/icons';

import { CHAT_AGENTS, INTERFACE_KEY, agentInterface, interfaceKey, useOwnInterfaces } from '@/lib/agentInterface';
import { AGENT_NAMES, type AgentKind, type Project } from '@/lib/api';
import { useSettingValue } from '@/lib/appearance';
import {
  BADGE_KEY,
  COUNT_FYI_KEY,
  type InboxLevel,
  KIND_LABELS,
  KINDS,
  LEVEL_LABELS,
  LEVELS_KEY,
  NOTIFY_KEY,
  useInboxLevels,
  withLevel,
} from '@/lib/inbox';
import { MACHINE } from '@/lib/platform';
import { DEFAULT_RESUME_PROMPT, RESUME_MODE_KEY, RESUME_MODES, RESUME_PROMPT_KEY, resumeMode } from '@/lib/resume';
import { SOUND_KEY } from '@/lib/sessionActivity';
import {
  AGENT_KEY,
  CLAUDE_MODES,
  CLAUDE_PERMISSIONS_KEY,
  CODEX_APPROVAL_KEY,
  CODEX_MODES,
  type SessionAgent,
  sessionAgent,
} from '@/lib/sessionAgent';
import type { Agents } from '@/lib/useAgents';
import { DEFAULT_RUNTIME_KEY, MEMBER_RUNTIMES, defaultRuntime, modelKey } from '@/lib/workforce';

import { AgentList } from './AgentsView';
import { AvaServersSettings } from './AvaServersSettings';
import { MarkdownEditor } from './MarkdownEditor';
import { ModelField } from './ModelField';
import { ProviderIcon } from './ProviderIcon';
import { Card, type Choice, Choices, Row, Section, Stepper, Toggle, save } from './SettingsParts';
import { Tabs } from './Tabs';
import { Button } from './ui';

/** The tint behind an agent's logo: its provider's colour, faint. */
const TINTS: Partial<Record<AgentKind, string>> = {
  claude: 'bg-series-claude/12',
  codex: 'bg-series-codex/12',
  opencode: 'bg-agent-opencode/12',
  kilo: 'bg-agent-kilo/12',
};

/** An agent's logo, Codex's in OpenAI's green. */
export function AgentMark({ kind, className = 'size-[18px]' }: { kind: AgentKind; className?: string }) {
  return <ProviderIcon kind={kind} className={`${className} ${kind === 'codex' ? 'text-series-codex' : ''}`} />;
}

/** The agent an agent session starts with, as cards. */
export const SESSION_AGENTS: Choice<SessionAgent>[] = [
  {
    id: 'claude',
    label: 'Claude Code',
    detail: "Anthropic's coding agent.",
    icon: <AgentMark kind="claude" />,
    tint: TINTS.claude,
  },
  {
    id: 'codex',
    label: 'Codex',
    detail: "OpenAI's coding agent.",
    icon: <AgentMark kind="codex" />,
    tint: TINTS.codex,
  },
  {
    id: 'opencode',
    label: 'OpenCode',
    detail: 'Any model its config declares, your own servers’ included.',
    icon: <AgentMark kind="opencode" />,
    tint: TINTS.opencode,
  },
  {
    id: 'kilo',
    label: 'Kilo',
    detail: 'Kilo Code’s CLI, on its gateway or your keys.',
    icon: <AgentMark kind="kilo" />,
    tint: TINTS.kilo,
  },
  {
    id: 'none',
    label: 'None',
    detail: 'Sessions open on their files. You start an agent yourself.',
    icon: <ProhibitIcon className="size-4 text-muted" />,
  },
];

/** A miniature of an agent in a terminal: its prompt, its tool calls, a cursor. */
function TerminalPreview() {
  return (
    <span className="flex h-28 flex-col gap-0.5 overflow-hidden rounded-md border border-border bg-panel px-2.5 py-2 font-mono text-[10px] leading-[1.5] text-muted">
      <span>
        <span className="text-success">~/halden-store</span> <span className="text-foreground">claude</span>
      </span>
      <span className="text-series-claude">✻ Welcome to Claude Code</span>
      <span>
        <span className="text-foreground">&gt;</span> fix the cart total rounding
      </span>
      <span>
        <span className="text-series-claude">⏺</span> Read(src/cart/total.ts)
      </span>
      <span>
        <span className="text-series-claude">⏺</span> Update(src/cart/total.ts) <span className="text-success">+4</span>{' '}
        <span className="text-danger">−2</span>
      </span>
      <span className="flex items-center gap-1">
        <span className="text-foreground">&gt;</span>
        <span className="h-2.5 w-1.5 bg-foreground/70" />
      </span>
    </span>
  );
}

/** A miniature of an agent as a chat: your message, a tool call, its answer, the reply box. */
function ChatPreview() {
  return (
    <span className="flex h-28 flex-col gap-1 overflow-hidden rounded-md border border-border bg-panel px-2.5 py-2 text-[10px] leading-snug">
      <span className="self-end rounded-lg rounded-br-sm bg-accent/15 px-2 py-1 text-foreground">
        Fix the cart total rounding
      </span>
      <span className="flex items-center gap-1 self-start rounded border border-border px-1.5 py-0.5 text-muted">
        <FileTextIcon className="size-2.5" /> Read src/cart/total.ts
      </span>
      <span className="self-start text-foreground">Fixed: the total now rounds once, at the end.</span>
      <span className="mt-auto flex items-center rounded-md border border-border px-2 py-1 text-faint">
        Reply…
        <span className="ml-auto grid size-3.5 place-items-center rounded bg-accent text-[8px] text-on-accent">↑</span>
      </span>
    </span>
  );
}

const INTERFACES: Choice<'cli' | 'chat'>[] = [
  {
    id: 'cli',
    label: 'Terminal',
    detail: 'The agent runs as its own command line, in a terminal tab. Every feature of the CLI works.',
    preview: <TerminalPreview />,
  },
  {
    id: 'chat',
    label: 'Chat',
    detail:
      'A conversation, with tool calls, diffs and questions shown in the page. Only Claude Code and Codex move between the two.',
    preview: <ChatPreview />,
  },
];

/** Settings › Agents: the agent sessions start with, how agents open, and the agents installed on this Mac. */
export function AgentSettings({
  agents,
  projects = [],
  project = null,
}: {
  agents: Agents;
  projects?: Project[];
  /** The open project: AVA's servers show for it first. */
  project?: Project | null;
}) {
  const agent = sessionAgent(useSettingValue(AGENT_KEY));
  return (
    <>
      <Section
        title="Default agent"
        detail="The agent that starts when you open a session, in the session's folder. A project can pick another in its own settings."
      >
        <Choices
          label="Default agent"
          value={agent}
          options={SESSION_AGENTS}
          onChange={(v) => save(AGENT_KEY, v)}
          columns={3}
        />
      </Section>
      <InterfaceSettings />
      <TeamRuntimeSettings />
      <Section
        title="Installed agents"
        detail={`The coding agents found on this ${MACHINE}. Add accounts to switch between logins: each signs in through its own CLI, in Terminal. AVA reads usage and limits for Claude Code and Codex.`}
      >
        <AgentList agents={agents} />
      </Section>
      <AvaServersSettings projects={projects} project={project} />
    </>
  );
}

/** The runtime members run on when they have none of their own, and the model each runtime is given. */
function TeamRuntimeSettings() {
  const runtime = defaultRuntime(null, useSettingValue(DEFAULT_RUNTIME_KEY));
  const models: Record<string, unknown> = {
    claude: useSettingValue(modelKey('claude')),
    codex: useSettingValue(modelKey('codex')),
    opencode: useSettingValue(modelKey('opencode')),
    kilo: useSettingValue(modelKey('kilo')),
  };
  const options: Choice<string>[] = [
    {
      id: 'bot',
      label: 'Each bot’s own',
      detail: 'A member runs on the first runtime its bot lists.',
      icon: <ProhibitIcon className="size-4 text-muted" />,
    },
    ...MEMBER_RUNTIMES.map((kind) => ({
      id: kind,
      label: AGENT_NAMES[kind],
      detail:
        kind === 'opencode'
          ? 'Every member on OpenCode: internal models work as declared in opencode.json.'
          : `Every member on ${AGENT_NAMES[kind]}, unless it has a runtime of its own.`,
      icon: <AgentMark kind={kind} />,
      tint: TINTS[kind],
    })),
  ];
  return (
    <Section
      title="Team runtime"
      detail="What your team’s members run on when they have no runtime of their own in a project: headless runs, delegations and their terminals. A project can pick another in its own settings."
    >
      <Choices
        label="Team runtime"
        value={runtime ?? 'bot'}
        options={options}
        onChange={(v) => save(DEFAULT_RUNTIME_KEY, v === 'bot' ? null : v)}
        columns={3}
      />
      <Card>
        {MEMBER_RUNTIMES.map((kind) => (
          <Row
            key={kind}
            label={`${AGENT_NAMES[kind]} model`}
            detail={MODEL_DETAILS[kind] ?? 'For members on it without a model of their own. Empty: the agent’s own.'}
          >
            <ModelField
              kind={kind}
              label={`${AGENT_NAMES[kind]} model`}
              value={typeof models[kind] === 'string' ? models[kind] : null}
              onSave={(model) => save(modelKey(kind), model)}
            />
          </Row>
        ))}
      </Card>
    </Section>
  );
}

/** How agents open, for all of them and for each one: a chat or a terminal. */
function InterfaceSettings() {
  const global = agentInterface('claude', useSettingValue(INTERFACE_KEY), null);
  const own = useOwnInterfaces();
  const name = (id: string) => INTERFACES.find((i) => i.id === id)?.label ?? id;
  const terminalOnly = Object.keys(AGENT_NAMES).filter(
    (k): k is AgentKind => k in AGENT_NAMES && !CHAT_AGENTS.some((c) => c === k),
  );
  return (
    <Section
      title="Terminal or chat"
      detail="How an agent opens when you start it. You can switch an open agent from its tab menu."
    >
      <Choices
        label="Terminal or chat"
        value={global}
        options={INTERFACES}
        onChange={(v) => save(INTERFACE_KEY, v === 'cli' ? null : v)}
      />
      <Card>
        {CHAT_AGENTS.map((kind) => {
          const value = own[kind] === 'chat' || own[kind] === 'cli' ? String(own[kind]) : 'default';
          return (
            <div
              key={kind}
              data-setting={kind === 'claude' ? 'Per agent' : undefined}
              className="flex items-center gap-3 border-b border-border py-3 last:border-b-0"
            >
              <span className={`grid size-8 shrink-0 place-items-center squircle ${TINTS[kind] ?? 'bg-hover'}`}>
                <AgentMark kind={kind} className="size-4" />
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="font-medium">{AGENT_NAMES[kind]}</span>
                <span className="text-[13px] text-muted">
                  {value === 'default'
                    ? `Opens like the others, as a ${name(global).toLowerCase()}.`
                    : 'Its own choice.'}
                </span>
              </span>
              <Tabs
                label={`${AGENT_NAMES[kind]} opens as`}
                value={value}
                onChange={(v) => save(interfaceKey(kind), v === 'default' || v === global ? null : v)}
                options={[
                  { id: 'default', label: 'Default' },
                  { id: 'cli', label: 'Terminal' },
                  { id: 'chat', label: 'Chat' },
                ]}
              />
            </div>
          );
        })}
      </Card>
      {terminalOnly.length > 0 && (
        <p className="flex flex-wrap items-center gap-x-1.5 text-[13px] text-muted">
          {terminalOnly.map((kind) => (
            <AgentMark key={kind} kind={kind} className="size-3.5" />
          ))}
          {new Intl.ListFormat('en').format(terminalOnly.map((k) => AGENT_NAMES[k]))} always open in a terminal.
        </p>
      )}
    </Section>
  );
}

/** Settings › Sessions: what agents may do without asking, the chime, and what happens after a crash. */
export function SessionSettings() {
  const claude = useSettingValue(CLAUDE_PERMISSIONS_KEY);
  const codex = useSettingValue(CODEX_APPROVAL_KEY);
  const sound = useSettingValue(SOUND_KEY) !== false;
  return (
    <>
      <Section
        title="Permissions"
        wide
        detail="What an agent may do in a session without asking you first. A project can override these in its own settings."
      >
        <PermissionHeading kind="claude" />
        <Choices
          label="Claude Code permissions"
          value={CLAUDE_MODES.find((m) => m.id === claude)?.id ?? 'default'}
          options={CLAUDE_MODES}
          onChange={(v) => save(CLAUDE_PERMISSIONS_KEY, v)}
        />
        <PermissionHeading kind="codex" />
        <Choices
          label="Codex approvals"
          value={CODEX_MODES.find((m) => m.id === codex)?.id ?? 'on-request'}
          options={CODEX_MODES}
          onChange={(v) => save(CODEX_APPROVAL_KEY, v)}
        />
      </Section>
      <Section title="Notifications">
        <Card>
          <Row
            label="Play a sound when an agent finishes"
            detail="A soft chime when an agent in another session is done. The session shows a dot either way."
          >
            <Toggle
              label="Play a sound when an agent finishes"
              on={sound}
              onChange={(on) => save(SOUND_KEY, on ? null : false)}
            />
          </Row>
          <InboxNotifications />
        </Card>
      </Section>
      <InboxLevels />
      <RunSettings />
      <DelegationSettings />
      <WatchdogSettings />
      <LimitSettings />
      <ResumeSettings />
    </>
  );
}

/** Settings › Sessions › Background runs: what headless runs (automations, the memory's consolidation) are billed to. */
function RunSettings() {
  const useKey = useSettingValue('runs.useApiKey') === true;
  return (
    <Section
      title="Background runs"
      detail="Automations and the memory’s consolidation run your own agent headless, on this Mac: Claude Code, Codex, OpenCode or Kilo, as the automation or the team runtime says."
    >
      <Card>
        <Row
          label="Use an API key when one is set"
          detail="Off: Claude Code’s and Codex’s runs drop ANTHROPIC_API_KEY and OPENAI_API_KEY from their environment, so they count against your subscription rather than API credits. OpenCode and Kilo use the providers of their own config."
        >
          <Toggle
            label="Use an API key when one is set"
            on={useKey}
            onChange={(on) => save('runs.useApiKey', on ? true : null)}
          />
        </Row>
      </Card>
    </Section>
  );
}

/**
 * Settings › Sessions › Delegations (delegations.rs): the review by the other model family, and the caps that stop
 * agents handing work to each other without you.
 */
function DelegationSettings() {
  const review = useSettingValue('team.crossReview') !== false;
  const roundsSet = useSettingValue('team.maxReviewRounds');
  const handoffsSet = useSettingValue('team.maxHandoffs');
  const rounds = typeof roundsSet === 'number' ? roundsSet : 2;
  const handoffs = typeof handoffsSet === 'number' ? handoffsSet : 3;
  return (
    <Section
      title="Delegations"
      detail="When an agent hands work to a child agent (delegate_task), AVA checks its brief when it stops: the files it changed, then the command that says it is done."
    >
      <Card>
        <Row
          label="Review by the other family"
          detail="When the checks pass, Codex reviews Claude Code's work and Claude Code reviews Codex's, read-only; its verdict joins the result. OpenCode's and Kilo's work is reviewed by the same CLI and model, so it stays on your provider."
        >
          <Toggle
            label="Review by the other family"
            on={review}
            onChange={(on) => save('team.crossReview', on ? null : false)}
          />
        </Row>
        <Row
          label="Review rounds"
          detail="How many times a reviewer may send the work back to the child before you decide, in the inbox."
        >
          <Stepper
            label="review rounds"
            value={rounds}
            min={0}
            max={5}
            step={1}
            unit=""
            onChange={(next) => save('team.maxReviewRounds', next === 2 ? null : next)}
          />
        </Row>
        <Row
          label="Handoffs without you"
          detail="Agent-to-agent handoffs in a row (a delegation, a child delegating, a round of fixes) before the work waits for you in the inbox."
        >
          <Stepper
            label="handoffs"
            value={handoffs}
            min={1}
            max={10}
            step={1}
            unit=""
            onChange={(next) => save('team.maxHandoffs', next === 3 ? null : next)}
          />
        </Row>
      </Card>
    </Section>
  );
}

/** The inbox: a macOS notification when something new needs you while AVA is behind, and the Dock icon's count. */
function InboxNotifications() {
  const notifications = useSettingValue(NOTIFY_KEY) !== false;
  const badge = useSettingValue(BADGE_KEY) !== false;
  return (
    <>
      <Row
        label="Notify me when something needs me"
        detail="A macOS notification when something that needs you arrives (not FYI) while AVA is not in front."
      >
        <Toggle
          label="Notify me when something needs me"
          on={notifications}
          onChange={(on) => save(NOTIFY_KEY, on ? null : false)}
        />
      </Row>
      <Row label="Count on the Dock icon" detail="How many things wait in the inbox, on AVA's icon in the Dock.">
        <Toggle label="Count on the Dock icon" on={badge} onChange={(on) => save(BADGE_KEY, on ? null : false)} />
      </Row>
    </>
  );
}

/** What each kind of inbox item does, the detail its row says. */
const KIND_DETAILS: Record<(typeof KINDS)[number], string> = {
  ask: 'An agent’s questionnaire or design review, answered from the inbox.',
  question: 'An agent asks a permission or a question in its session.',
  blocker: 'A bot reports it is stuck.',
  delegation: 'Agents handed the work around as often as allowed: you decide.',
  review: 'A task in review, or a pull or merge request an agent opened.',
  mention: 'A comment or a message that names you.',
  limitHit: 'An agent stopped at its usage limit.',
  ciFailed: 'An agent’s pull or merge request has failing checks.',
  ciInfra:
    'CI could not run at all (billing, spending limit, no runner, cancelled): one item per project, never sent to an agent.',
  stopped: 'An agent ended before its task was done.',
};

const LEVEL_OPTIONS: { id: InboxLevel; label: string }[] = (['shown', 'quiet', 'hidden'] as const).map((id) => ({
  id,
  label: LEVEL_LABELS[id],
}));

/**
 * Settings › Sessions › Inbox: per kind, whether it needs you (on top, counted), is FYI (below, folded, counted only if
 * chosen) or never shows (settings.json `inbox.levels`, `inbox.countFyi`).
 */
function InboxLevels() {
  const stored = useSettingValue(LEVELS_KEY);
  const { levels, countFyi } = useInboxLevels();
  return (
    <Section
      title="Inbox"
      detail="What needs you sits on top and in the counts; FYI waits below, folded; hidden never shows."
    >
      <Card>
        {KINDS.map((kind) => (
          <Row key={kind} label={KIND_LABELS[kind]} detail={KIND_DETAILS[kind]}>
            <Tabs
              compact
              label={`${KIND_LABELS[kind]} in the inbox`}
              value={levels[kind]}
              options={LEVEL_OPTIONS}
              onChange={(level) => save(LEVELS_KEY, withLevel(stored, kind, level))}
            />
          </Row>
        ))}
        <Row label="Count FYI too" detail="The FYI items in the counts on Home, a project's Inbox and the Dock icon.">
          <Toggle label="Count FYI too" on={countFyi} onChange={(on) => save(COUNT_FYI_KEY, on ? true : null)} />
        </Row>
      </Card>
    </Section>
  );
}

/** The resource watchdog (watchdog.rs): when agent starts wait in line. */
function WatchdogSettings() {
  const enabled = useSettingValue('watchdog.enabled') !== false;
  const max = useSettingValue('watchdog.maxAgents');
  const memory = useSettingValue('watchdog.memoryPercent');
  const cpu = useSettingValue('watchdog.cpuPercent');
  const most = typeof max === 'number' && max > 0 ? max : 0;
  return (
    <Section
      title="Resource watchdog"
      detail={`When your ${MACHINE} runs short of memory or CPU, new agents wait in line and start one by one once it has room. You can always start one anyway.`}
    >
      <Card>
        <Row
          label="Hold agent starts when resources run short"
          detail="Memory pressure, memory used with swap growing, or CPU pinned for 30 seconds."
        >
          <Toggle
            label="Hold agent starts when resources run short"
            on={enabled}
            onChange={(on) => save('watchdog.enabled', on ? null : false)}
          />
        </Row>
        {enabled && (
          <>
            <Row
              label="Most agents at once"
              detail={most ? 'Starts past this wait for one to end.' : 'No limit: only the machine decides.'}
            >
              <Stepper
                label="most agents at once"
                value={most}
                min={0}
                max={32}
                step={1}
                unit={most ? '' : '(none)'}
                onChange={(next) => save('watchdog.maxAgents', next || null)}
              />
            </Row>
            <Row label="Memory threshold" detail="Critical past this much memory used, while swap keeps growing.">
              <Stepper
                label="memory threshold"
                value={typeof memory === 'number' ? memory : 92}
                min={70}
                max={99}
                step={1}
                unit="%"
                onChange={(next) => save('watchdog.memoryPercent', next === 92 ? null : next)}
              />
            </Row>
            <Row label="CPU threshold" detail="Critical when every core is this busy for 30 seconds.">
              <Stepper
                label="CPU threshold"
                value={typeof cpu === 'number' ? cpu : 95}
                min={60}
                max={100}
                step={1}
                unit="%"
                onChange={(next) => save('watchdog.cpuPercent', next === 95 ? null : next)}
              />
            </Row>
          </>
        )}
      </Card>
    </Section>
  );
}

function PermissionHeading({ kind }: { kind: 'claude' | 'codex' }) {
  return (
    <span className="mt-1 flex items-center gap-2 font-medium" data-setting={`${AGENT_NAMES[kind]} permissions`}>
      <AgentMark kind={kind} className="size-4" />
      {AGENT_NAMES[kind]}
    </span>
  );
}

/** What each runtime's default model field says, when not the plain default. */
const MODEL_DETAILS: Partial<Record<AgentKind, string>> = {
  opencode:
    'provider/model, as its CLI lists them: pick one or type a provider of your own config. A project’s own opencode.json shows in its settings.',
  kilo: 'provider/model, as Kilo lists them: pick one or type a provider of your own config. A project’s own kilo.json shows in its settings; Kilo skips one that reads a key with {env:…}, so put such a provider in ~/.config/kilo/kilo.jsonc or use kilo auth.',
};

/** The runtimes without accounts of their own a usage limit may also go on with (limits.rs). */
const FALLBACK_RUNTIMES = [
  { kind: 'opencode', label: 'Go on with OpenCode' },
  { kind: 'kilo', label: 'Go on with Kilo' },
] as const;

/**
 * Agents stopped by a usage limit: whether each resumes by itself when it resets (limit_resume.rs), and whether
 * OpenCode or Kilo may take over.
 */
function LimitSettings() {
  const automatic = useSettingValue('limits.resumeAutomatically') === true;
  const saved = useSettingValue('limits.fallbackAgents');
  const runtimes = Array.isArray(saved) ? saved.filter((k): k is string => typeof k === 'string') : [];
  const setRuntime = (kind: string, on: boolean) => {
    const next = on ? [...new Set([...runtimes, kind])] : runtimes.filter((k) => k !== kind);
    save('limits.fallbackAgents', next.length ? next : null);
  };
  return (
    <Section
      title="Usage limits"
      detail="An agent that hits its limit can go on with another account, or resume when the limit resets: you choose on its session, its task or in the inbox."
    >
      <Card>
        <Row
          label="Resume automatically when a limit resets"
          detail="Every stopped agent and background run goes on by itself, in the same conversation, and spends the new window. Cancel one where it says when it resumes."
        >
          <Toggle
            label="Resume automatically when a limit resets"
            on={automatic}
            onChange={(on) => save('limits.resumeAutomatically', on ? true : null)}
          />
        </Row>
        {FALLBACK_RUNTIMES.map((r) => (
          <Row
            key={r.kind}
            label={r.label}
            detail="Offered after the other accounts when Claude Code or Codex stops at its limit, on the default model set under Team runtime (else its own config’s). It bills the provider its config names, an internal LLM included."
          >
            <Toggle label={r.label} on={runtimes.includes(r.kind)} onChange={(on) => setRuntime(r.kind, on)} />
          </Row>
        ))}
      </Card>
    </Section>
  );
}

/** After a crash or a restart: whether the agents cut off resume, and the note they get. */
function ResumeSettings() {
  const mode = resumeMode(useSettingValue(RESUME_MODE_KEY));
  const saved = useSettingValue(RESUME_PROMPT_KEY);
  const prompt = typeof saved === 'string' && saved.trim() ? saved : DEFAULT_RESUME_PROMPT;
  return (
    <>
      <Section
        title="After a crash or restart"
        detail="Agents working in AVA stop when it quits. They can pick up their conversation where they left it."
      >
        <Choices
          label="After a crash or restart"
          value={mode}
          options={RESUME_MODES}
          onChange={(v) => save(RESUME_MODE_KEY, v)}
          columns={3}
        />
      </Section>
      {mode !== 'never' && (
        <Section
          title="Resume message"
          detail="Sent to each agent when it resumes. {reason}, {project}, {session}, {branch} and {stopped} are filled in for you."
        >
          <div className="rounded-lg border border-border px-4 py-2">
            <MarkdownEditor
              label="Resume message"
              value={prompt}
              onSave={(text) => save(RESUME_PROMPT_KEY, text.trim() === DEFAULT_RESUME_PROMPT.trim() ? null : text)}
            />
          </div>
          {prompt !== DEFAULT_RESUME_PROMPT && (
            <Button className="self-start" onClick={() => save(RESUME_PROMPT_KEY, null)}>
              Restore the default message
            </Button>
          )}
        </Section>
      )}
    </>
  );
}
