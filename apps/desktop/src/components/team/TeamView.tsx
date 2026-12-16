import {
  ArrowsSplitIcon,
  ArrowUpRightIcon,
  ChatsCircleIcon,
  PaperPlaneTiltIcon,
  PlayIcon,
  PlusIcon,
  SelectionPlusIcon,
} from '@getnothing/icons';
import DOMPurify from 'dompurify';
import { marked } from 'marked';
import { type MouseEvent, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';

import {
  AGENT_NAMES,
  api,
  type Autonomy,
  type Bot,
  type BotInput,
  type Member,
  type MemberMemory,
  type OrgChart,
  type Project,
  type Session,
  type TeamMessage,
  logFailure,
} from '@/lib/api';
import { useSettingValue } from '@/lib/appearance';
import { useDelegations } from '@/lib/delegations';
import { formatAgo } from '@/lib/format';
import { optimistic } from '@/lib/optimistic';
import {
  type ChartNode,
  chartNodes,
  chartOf,
  departmentAt,
  layout,
  makesLoop,
  managerOf,
  managersOf,
  nodeName,
  reportsOf,
  withManager,
} from '@/lib/orgChart';
import { keyLabel } from '@/lib/platform';
import { categoryOf, isDone } from '@/lib/tasks';
import type { ProjectActions } from '@/lib/useProjects';
import {
  BOTS_ARE,
  botOf,
  DEFAULT_RUNTIME_KEY,
  defaultRuntime,
  describeEvent,
  memberName,
  PRESENCE_LABEL,
  recipientName,
  runtimeOf,
  useAgentEvents,
  useBots,
  useMemberStates,
  useMessages,
} from '@/lib/workforce';

import { AgentMark, presenceState } from '../AgentMark';
import { Toggle } from '../AppearanceSettings';
import { MarkdownEditor } from '../MarkdownEditor';
import { ModelField } from '../ModelField';
import { type MenuItem, useOverlay } from '../Overlay';
import { ColumnIcon } from '../StatusIcon';
import { Button, Input, Select } from '../ui';
import { BotEditor, blankBot } from './BotEditor';
import { DelegationsPanel, delegationLine } from './DelegationsPanel';
import { nodeLine, OrgChartCanvas } from './OrgChart';

/** The side panel's views besides a node's detail. */
const DELEGATIONS = 'delegations';
const MESSAGES = 'messages';

const AUTONOMY: { id: Autonomy; label: string; detail: string }[] = [
  { id: 'ask', label: 'Asks first', detail: 'Your session settings: it asks before acting as they say.' },
  { id: 'edits', label: 'Edits on its own', detail: 'Edits files in its session; asks before commands.' },
  { id: 'full', label: 'Works on its own', detail: 'Edits and runs commands in its session without asking.' },
];

/**
 * A project's team (WF-1) as an org chart: the bots working on it as members, each on its runtime, with its own
 * instructions and memory here, the people and the orchestrator; departments framing them and who reports to whom.
 * A node opens its detail beside the chart: who is doing what right now (WF-6), its settings; with nothing selected the
 * panel shows the team's messages (WF-5). Every global bot is in it, on unless turned off here; bots only this project
 * has join it when made. A member starts in a session from its detail, on a task or not (WF-3).
 */
export function TeamView({
  project,
  actions,
  onStart,
  focus = null,
}: {
  project: Project;
  actions: ProjectActions;
  /** Starts the member in an agent terminal: in a new session for the task, or where the project is. */
  onStart: (member: Member, taskId: string | null) => Promise<void>;
  /** The member to show first (the room's "Open in Team"). */
  focus?: string | null;
}) {
  const { bots, setBots } = useBots();
  const states = useMemberStates();
  const overlay = useOverlay();
  const members = project.team?.members ?? [];
  const on = members.filter((m) => m.enabled).length;
  const [selected, setSelected] = useState<string | null>(focus);
  const [editing, setEditing] = useState<{ bot: BotInput | Bot; private: boolean } | null>(null);
  const [newDepartment, setNewDepartment] = useState(0);
  const nodes = useMemo(() => chartNodes(project, bots ?? []), [project, bots]);
  const chart = useMemo(() => chartOf(project), [project]);
  const node = nodes.find((n) => n.id === selected) ?? null;
  const thread = useMessages(project.id);
  const messages = thread.messages;
  const unread = (messages ?? []).filter((m) => !m.readBy.includes('you')).length;
  const delegations = useDelegations(project.id);

  /** Saves, then says why in a toast whose Retry runs it again if it fails. */
  const run = (work: () => Promise<unknown>, error: string) => void optimistic({ call: work, error });

  function addMenu(event: MouseEvent) {
    // Global bots are always here; a bot of this project's own may have been taken out.
    const free = (project.team?.bots ?? []).filter((b) => !members.some((m) => m.botId === b.id));
    overlay.openMenu(event, [
      ...free.map((b) => ({
        label: b.name,
        hint: b.role || undefined,
        onSelect: () =>
          run(async () => {
            const next = await api.addMember(project.id, b.id, null);
            actions.replace(next);
            setSelected(next.team?.members.find((m) => m.botId === b.id)?.id ?? null);
          }, `Couldn’t add ${b.name}`),
      })),
      ...(free.length ? (['separator'] as const) : []),
      {
        label: 'New bot for this project…',
        hint: 'Only here',
        onSelect: () => setEditing({ bot: blankBot(['claude']), private: true }),
      },
      {
        label: 'New bot for every project…',
        onSelect: () => setEditing({ bot: blankBot(), private: false }),
      },
    ]);
  }

  function setOn(member: Member, enabled: boolean) {
    void saveMember(project, actions, { ...member, enabled });
  }

  async function takeOut(member: Member) {
    const bot = botOf(project, bots ?? [], member);
    const ok = await overlay.confirm({
      title: `Take ${bot?.name ?? 'this member'} out of the team?`,
      body: 'Its tasks go back to nobody. Its memory stays in the vault, and it can join again.',
      confirmLabel: 'Take out',
      danger: true,
    });
    if (ok) {
      run(async () => actions.replace(await api.deleteMember(project.id, member.id)), 'Couldn’t take the member out');
    }
  }

  const saveChart = (next: OrgChart) => void saveTeamChart(project, actions, next);

  /** Who a node may report to: nobody, or anyone that is not one of its own reports. */
  const reportsToMenu = (n: ChartNode): MenuItem => {
    const current = managerOf(chart, n.id);
    return {
      label: 'Reports to',
      hint: current ? nodeName(nodes, current) : 'Nobody',
      submenu: [
        { label: 'Nobody', checked: current === null, onSelect: () => saveChart(withManager(chart, n.id, null)) },
        'separator',
        ...nodes
          .filter((x) => !makesLoop(chart, n.id, x.id))
          .map((x) => ({
            label: x.name,
            checked: current === x.id,
            onSelect: () => saveChart(withManager(chart, n.id, x.id)),
          })),
      ],
    };
  };

  /** A node's menu: open it, its line on the chart, and for a member start it, edit its bot, switch it, take it out. */
  const nodeMenu = (n: ChartNode): MenuItem[] => {
    const head: MenuItem[] = [{ label: 'Open', onSelect: () => setSelected(n.id) }, reportsToMenu(n)];
    if (n.kind !== 'member') return head;
    const m = n.member;
    const bot = n.bot;
    return [
      ...head,
      {
        label: 'Start a session',
        disabled: !m.enabled,
        onSelect: () => run(() => onStart(m, null), 'Couldn’t start the member'),
      },
      'separator',
      ...(bot ? [{ label: 'Edit bot…', onSelect: () => setEditing({ bot, private: isPrivate(bot.id) }) }] : []),
      { label: m.enabled ? 'Switch off here' : 'Switch on here', onSelect: () => setOn(m, !m.enabled) },
      { label: 'Copy name', onSelect: () => void navigator.clipboard.writeText(n.name) },
      'separator',
      { label: 'Take out of the team…', danger: true, onSelect: () => void takeOut(m) },
    ];
  };

  async function saveBot(input: BotInput, isPrivate: boolean) {
    if (isPrivate) {
      const next = await api.saveProjectBot(project.id, input);
      actions.replace(next);
      // A new private bot joins the team at once.
      const added = next.team?.bots.find((b) => b.name === input.name.trim() && !input.id);
      if (added && !next.team?.members.some((m) => m.botId === added.id)) {
        const withMember = await api.addMember(project.id, added.id, null);
        actions.replace(withMember);
        setSelected(withMember.team?.members.find((m) => m.botId === added.id)?.id ?? null);
      }
    } else {
      setBots(await api.saveBot(input));
    }
  }

  const isPrivate = (botId: string) => project.team?.bots.some((b) => b.id === botId) ?? false;

  const chartSection = node && (
    <ChartSection node={node} nodes={nodes} chart={chart} onSelect={setSelected} onSave={saveChart} />
  );

  return (
    <div className="flex min-h-0 flex-1 animate-enter">
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-4">
          <h2 className="flex-1 font-medium" title={BOTS_ARE}>
            Team{' '}
            <span className="text-muted tabular-nums" title={`${on} on, ${members.length - on} off`}>
              {on}
            </span>
          </h2>
          <Button
            onClick={() => setSelected(selected === MESSAGES ? null : MESSAGES)}
            aria-pressed={selected === MESSAGES || selected === null}
          >
            <ChatsCircleIcon /> Messages
            {unread > 0 && <span className="num text-accent-text">{unread}</span>}
          </Button>
          <Button
            onClick={() => setSelected(DELEGATIONS)}
            aria-pressed={selected === DELEGATIONS}
            title={delegationLine(delegations?.stats)}
          >
            <ArrowsSplitIcon /> Delegations
            {(delegations?.stats.live ?? 0) > 0 && (
              <span className="num text-accent-text">{delegations?.stats.live}</span>
            )}
          </Button>
          <Button
            onClick={() => setNewDepartment((n) => n + 1)}
            title="A frame that groups nodes: drag it to move them"
          >
            <SelectionPlusIcon /> Department
          </Button>
          <Button onClick={addMenu}>
            <PlusIcon /> New bot
          </Button>
        </div>
        <div className="relative flex min-h-0 flex-1">
          <OrgChartCanvas
            nodes={nodes}
            chart={chart}
            states={states}
            selected={node?.id ?? null}
            onSelect={setSelected}
            onChange={saveChart}
            nodeMenu={nodeMenu}
            addDepartment={newDepartment}
          />
          {members.length === 0 && (
            <div className="glass absolute top-3 left-3 flex max-w-sm flex-col items-start gap-3 rounded-glass p-4 text-muted">
              <p>No bots yet. Make one for every project on Home › Team, or one only this project has.</p>
              <Button onClick={addMenu}>
                <PlusIcon /> New bot
              </Button>
            </div>
          )}
          <p className="pointer-events-none absolute right-52 bottom-4 left-3 truncate text-xs text-faint">
            Drag a node to place it · drag from the dot under a node to someone who reports to it
          </p>
        </div>
      </div>

      <aside className="flex w-[min(30rem,45%)] shrink-0 flex-col border-l border-border">
        {selected === DELEGATIONS && (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <DelegationsPanel project={project} />
          </div>
        )}
        {node?.kind === 'member' && (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <MemberDetail
              key={node.id}
              project={project}
              bots={bots ?? []}
              member={node.member}
              actions={actions}
              chart={chartSection}
              onStart={(taskId) => run(() => onStart(node.member, taskId), 'Couldn’t start the member')}
              onEditBot={(bot) => setEditing({ bot, private: isPrivate(bot.id) })}
              onRemove={() => void takeOut(node.member)}
            />
          </div>
        )}
        {node && node.kind !== 'member' && (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <NodeDetail key={node.id} project={project} node={node} chart={chartSection} />
          </div>
        )}
        {(selected === null || selected === MESSAGES || (selected !== DELEGATIONS && !node)) && (
          <Conversation project={project} bots={bots ?? []} thread={thread} />
        )}
      </aside>

      {editing && (
        <BotEditor
          bot={editing.bot}
          scope={editing.private ? `Only in ${project.name}` : 'In every project, unless a project turns it off'}
          onSave={(input) => saveBot(input, editing.private)}
          onDelete={
            editing.private && editing.bot.id
              ? async () => {
                  const id = editing.bot.id ?? '';
                  const ok = await overlay.confirm({
                    title: `Delete ${editing.bot.name}?`,
                    body: 'It leaves the team, and its tasks go back to nobody. Its memory stays in the vault.',
                    confirmLabel: 'Delete',
                    danger: true,
                  });
                  if (ok) actions.replace(await api.deleteProjectBot(project.id, id));
                  return ok;
                }
              : undefined
          }
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}

/** A node's place on the chart: who it reports to, its department, its reports. */
function ChartSection({
  node,
  nodes,
  chart,
  onSelect,
  onSave,
}: {
  node: ChartNode;
  nodes: ChartNode[];
  chart: OrgChart;
  onSelect: (id: string) => void;
  onSave: (chart: OrgChart) => void;
}) {
  const manager = managerOf(chart, node.id);
  const reports = reportsOf(chart, node.id);
  const places = layout(nodes, chart);
  const department = departmentAt(chart, places.get(node.id));
  const line = managersOf(chart, node.id).map((id) => nodeName(nodes, id));
  return (
    <section className="flex flex-col gap-3">
      <h3 className="font-medium">On the chart</h3>
      <div className="divide-y divide-border rounded-lg border border-border">
        <Row
          label="Reports to"
          detail={line.length > 1 ? `Then ${line.slice(1).join(', then ')}` : 'Its asks show this line in the inbox.'}
        >
          <Select
            value={manager ?? ''}
            aria-label="Reports to"
            onChange={(e) => onSave(withManager(chart, node.id, e.target.value || null))}
          >
            <option value="">Nobody</option>
            {nodes
              .filter((n) => !makesLoop(chart, node.id, n.id))
              .map((n) => (
                <option key={n.id} value={n.id}>
                  {n.name}
                </option>
              ))}
          </Select>
        </Row>
        <Row label="Department" detail="Drag the node into a frame on the chart to change it.">
          <span className="text-muted">{department?.name ?? 'None'}</span>
        </Row>
      </div>
      {reports.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted">
          Its reports, the first it delegates to:
          {reports.map((id) => (
            <button
              key={id}
              type="button"
              onClick={() => onSelect(id)}
              className="rounded-chip bg-hover px-1.5 py-0.5 text-foreground hover:bg-active"
            >
              {nodeName(nodes, id)}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

function MemberDetail({
  project,
  bots,
  member,
  actions,
  chart,
  onStart,
  onEditBot,
  onRemove,
}: {
  project: Project;
  bots: Bot[];
  member: Member;
  actions: ProjectActions;
  /** Its place on the team's org chart. */
  chart: ReactNode;
  onStart: (taskId: string | null) => void;
  onEditBot: (bot: Bot) => void;
  onRemove: () => void;
}) {
  const bot = botOf(project, bots, member);
  const isPrivate = project.team?.bots.some((b) => b.id === member.botId) ?? false;
  const states = useMemberStates();
  const state = states[member.id];
  const events = useAgentEvents(project.id, member.id, 30);
  const [memory, setMemory] = useState<MemberMemory | null>(null);
  const [taskId, setTaskId] = useState('');
  const fallback = defaultRuntime(project, useSettingValue(DEFAULT_RUNTIME_KEY));
  const runtime = runtimeOf(member, bot, fallback);
  const tasks = project.tasks.filter((t) => t.assignees?.includes(member.id) && !t.archived);
  const startable = project.tasks.filter((t) => !isDone(project, t.status) && !t.archived && !t.parentId);
  const current = tasks.find((t) => categoryOf(project, t.status) === 'started') ?? null;
  const sessions = useMemberSessions(project.id, member.id);

  useEffect(() => {
    let live = true;
    api.memberMemory(project.id, member.id).then(
      (m) => live && setMemory(m),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [project.id, member.id]);

  function save(fields: Partial<Member>) {
    void saveMember(project, actions, { ...member, ...fields });
  }

  const presence = member.enabled ? (state?.state ?? 'offline') : 'disabled';
  return (
    <div className="flex flex-col gap-8 px-6 py-6">
      <header className="flex items-start gap-4">
        <AgentMark
          kind={runtime}
          bot={bot}
          size={48}
          state={presenceState(presence)}
          title={`${bot?.name ?? 'Missing bot'}, on ${AGENT_NAMES[runtime]} · ${PRESENCE_LABEL[presence]}`}
        />
        <div className="min-w-0 flex-1">
          <h1 className="text-xl font-semibold tracking-[-0.015em]">{bot?.name ?? 'Missing bot'}</h1>
          <p className="text-muted">
            {bot?.role || 'No role'} · {isPrivate ? `only in ${project.name}` : 'in every project'} ·{' '}
            {PRESENCE_LABEL[presence]}
            {state?.running ? ` · ${state.running} running` : ''}
          </p>
          {bot && bot.skills.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1">
              {bot.skills.map((s) => (
                <span key={s} className="rounded bg-hover px-1.5 py-0.5 text-xs text-muted">
                  {s}
                </span>
              ))}
            </div>
          )}
        </div>
        {bot && (
          <Button onClick={() => onEditBot(bot)}>
            Edit bot <ArrowUpRightIcon />
          </Button>
        )}
      </header>

      <section className="flex flex-wrap items-end gap-3 rounded-lg border border-border p-4">
        <label className="flex min-w-56 flex-1 flex-col gap-1.5">
          <span className="text-xs text-muted">Start in a session of its own, on</span>
          <Select value={taskId} onChange={(e) => setTaskId(e.target.value)}>
            <option value="">No task: the project’s current folder</option>
            {startable.map((t) => (
              <option key={t.id} value={t.id}>
                {t.title}
              </option>
            ))}
          </Select>
        </label>
        <Button variant="primary" disabled={!member.enabled} onClick={() => onStart(taskId || null)}>
          <PlayIcon /> Start on {AGENT_NAMES[runtime]}
        </Button>
      </section>

      <section className="flex flex-col gap-3">
        <h3 className="font-medium">Now</h3>
        <div className="divide-y divide-border rounded-lg border border-border">
          <Row label="Model" detail={`On ${AGENT_NAMES[runtime]}; empty, the bot’s or the runtime’s own.`}>
            <Input
              key={member.model ?? ''}
              defaultValue={member.model ?? ''}
              placeholder={bot?.model ?? 'Default'}
              aria-label="Model"
              className="h-7 w-32 px-2"
              onBlur={(e) => {
                const model = e.currentTarget.value.trim() || null;
                if (model !== (member.model ?? null)) save({ model });
              }}
            />
          </Row>
          <Row label="Current task" detail={current ? 'In progress, given to it.' : 'Nothing in progress.'}>
            {current ? (
              <span className="flex max-w-56 min-w-0 items-center gap-1.5">
                <ColumnIcon project={project} status={current.status} />
                <span className="truncate">{current.title}</span>
              </span>
            ) : (
              <span className="text-muted">None</span>
            )}
          </Row>
          <Row
            label="Session"
            detail={sessions.length > 1 ? `${sessions.length} sessions are its.` : 'The worktree it works in.'}
          >
            {sessions[0] ? (
              <span className="max-w-56 truncate font-mono text-xs" title={sessions[0].path}>
                {sessions[0].branch ?? sessions[0].name}
              </span>
            ) : (
              <span className="text-muted">None</span>
            )}
          </Row>
        </div>
      </section>

      {chart}

      <section className="flex flex-col gap-3">
        <h3 className="font-medium">In {project.name}</h3>
        <div className="divide-y divide-border rounded-lg border border-border">
          <Row label="Runtime" detail="The agent that runs it here.">
            <Select
              value={member.runtime ?? ''}
              onChange={(e) => {
                const kind = (bot?.runtimes ?? []).find((k) => k === e.target.value);
                save({ runtime: kind ?? null });
              }}
              aria-label="Runtime"
            >
              <option value="">Default ({AGENT_NAMES[runtimeOf({ ...member, runtime: null }, bot, fallback)]})</option>
              {(bot?.runtimes ?? ['claude']).map((kind) => (
                <option key={kind} value={kind}>
                  {AGENT_NAMES[kind]}
                </option>
              ))}
            </Select>
          </Row>
          <Row label="Model" detail={`On ${AGENT_NAMES[runtime]}; empty, the bot’s or the runtime’s default.`}>
            <ModelField
              kind={runtime}
              projectId={project.id}
              label="Model"
              value={member.model}
              onSave={(model) => save({ model })}
            />
          </Row>
          <Row label="Autonomy" detail={AUTONOMY.find((a) => a.id === member.autonomy)?.detail ?? ''}>
            <Select
              value={member.autonomy}
              onChange={(e) => {
                const autonomy = AUTONOMY.find((a) => a.id === e.target.value)?.id;
                if (autonomy) save({ autonomy });
              }}
              aria-label="Autonomy"
            >
              {AUTONOMY.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.label}
                </option>
              ))}
            </Select>
          </Row>
          <Row
            label={`On in ${project.name}`}
            detail={
              member.enabled
                ? 'It may work here and write to the board.'
                : 'Off here: AVA refuses its writes, and its memory stays.'
            }
          >
            <Toggle
              label={`${bot?.name ?? 'This bot'} in ${project.name}`}
              on={member.enabled}
              onChange={(enabled) => save({ enabled })}
            />
          </Row>
        </div>
        <div className="flex flex-col gap-1.5">
          <span className="text-xs text-muted">What it must know here, on top of its bot’s instructions</span>
          <div className="rounded-md border border-border px-3 py-2">
            <MarkdownEditor
              value={member.instructions}
              onSave={(instructions) => save({ instructions })}
              label="Instructions for this project"
              placeholder="Conventions, deadlines, what to leave alone…"
            />
          </div>
        </div>
      </section>

      <section className="flex flex-col gap-3">
        <h3 className="font-medium">
          Tasks <span className="text-muted tabular-nums">{tasks.length}</span>
        </h3>
        {tasks.length === 0 ? (
          <p className="text-muted">None yet. Give it one from a task’s assignee, or let it claim one.</p>
        ) : (
          <ul className="divide-y divide-border rounded-lg border border-border">
            {tasks.map((t) => (
              <li key={t.id} className="flex items-center gap-2 px-3 py-2">
                <ColumnIcon project={project} status={t.status} />
                <span className="truncate">{t.title}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="flex flex-col gap-3">
        <h3 className="font-medium">Memory</h3>
        {memory ? (
          <ul className="divide-y divide-border rounded-lg border border-border font-mono text-xs">
            <MemoryRow label="Its own, here" path={memory.member} />
            <MemoryRow label="The project’s" path={memory.project} />
            {memory.bot ? (
              <MemoryRow label={`${bot?.name ?? 'The bot'}’s, every project`} path={memory.bot} />
            ) : (
              <li className="px-3 py-2 font-sans text-muted">A private bot has no memory outside this project.</li>
            )}
          </ul>
        ) : (
          <p className="text-muted">Choose a memory vault in the Memory tab: members get their folders in it.</p>
        )}
      </section>

      <section className="flex flex-col gap-3">
        <h3 className="font-medium">Activity</h3>
        {events.length === 0 ? (
          <p className="text-muted">Nothing yet today.</p>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {events.map((e) => (
              <li key={e.id} className="flex gap-3 text-[13px]">
                <span className="w-20 shrink-0 text-xs text-muted tabular-nums">{formatAgo(e.at / 1000)}</span>
                <span className="min-w-0 truncate">{describeEvent(e)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {isPrivate && (
        <div>
          <Button variant="danger" onClick={onRemove}>
            Take out of the team…
          </Button>
        </div>
      )}
    </div>
  );
}

/** The sessions a member works in, from the project's worktrees. */
function useMemberSessions(projectId: string, memberId: string): Session[] {
  const [sessions, setSessions] = useState<Session[]>([]);
  useEffect(() => {
    let live = true;
    api.projectSessions(projectId).then(
      (all) => live && setSessions(all.sessions.filter((s) => s.memberId === memberId && !s.missing)),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [projectId, memberId]);
  return sessions;
}

/** You, the orchestrator or a person: who they are, their place on the chart, their tasks. */
function NodeDetail({ project, node, chart }: { project: Project; node: ChartNode; chart: ReactNode }) {
  let assignee: string | null = null;
  let about = 'A teammate tasks are given to.';
  if (node.kind === 'person') {
    assignee = node.person.id;
    const owner = node.person.owner && project.team?.people?.find((p) => p.id === node.person.owner);
    if (owner) about = `A bot of ${owner.name}’s.`;
  } else if (node.kind === 'you') {
    assignee = 'you';
    about = 'You lead the team: asks from agents come up their lines to you, in the inbox.';
  } else if (node.kind === 'orchestrator') {
    about =
      'The project’s orchestrator: an agent on main that leads its board and team. It hands work to its reports first.';
  }
  const tasks = assignee
    ? project.tasks.filter(
        (t) => assignee && t.assignees?.includes(assignee) && !isDone(project, t.status) && !t.archived,
      )
    : [];
  return (
    <div className="flex flex-col gap-8 px-6 py-6">
      <header className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold tracking-[-0.015em]">{node.name}</h1>
        <p className="text-muted">{nodeLine(node, undefined)}</p>
        <p className="mt-1 text-muted">{about}</p>
      </header>
      {chart}
      {assignee && (
        <section className="flex flex-col gap-3">
          <h3 className="font-medium">
            Open tasks <span className="text-muted tabular-nums">{tasks.length}</span>
          </h3>
          {tasks.length === 0 ? (
            <p className="text-muted">None.</p>
          ) : (
            <ul className="divide-y divide-border rounded-lg border border-border">
              {tasks.map((t) => (
                <li key={t.id} className="flex items-center gap-2 px-3 py-2">
                  <ColumnIcon project={project} status={t.status} />
                  <span className="truncate">{t.title}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}

function Row({ label, detail, children }: { label: string; detail: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-4 px-4 py-3">
      <div className="min-w-0 flex-1">
        <div>{label}</div>
        <div className="text-xs text-muted">{detail}</div>
      </div>
      {children}
    </div>
  );
}

function MemoryRow({ label, path }: { label: string; path: string }) {
  return (
    <li className="flex items-center gap-3 px-3 py-2">
      <span className="w-40 shrink-0 font-sans text-muted">{label}</span>
      <span className="min-w-0 truncate select-text" title={path}>
        {path}
      </span>
    </li>
  );
}

const KIND_LABEL: Record<TeamMessage['kind'], string> = {
  message: '',
  review: 'Review',
  handoff: 'Handoff',
  blocker: 'Blocked',
  delegation: 'Task',
  result: 'Result',
};

/** The team's messages, and a line to write to a member, the team or the lead. */
function Conversation({
  project,
  bots,
  thread,
}: {
  project: Project;
  bots: Bot[];
  /** The team's messages, loaded once by the page so its Messages button counts the unread ones. */
  thread: ReturnType<typeof useMessages>;
}) {
  const { messages, setMessages } = thread;
  const [to, setTo] = useState('team');
  const [draft, setDraft] = useState('');
  const [key, setKey] = useState(0);
  const members = project.team?.members ?? [];
  const unread = useMemo(() => (messages ?? []).filter((m) => !m.readBy.includes('you')).length, [messages]);
  const list = useRef<HTMLOListElement>(null);
  const count = messages?.length ?? 0;

  // The newest message is the one to read: the list starts, and stays, at its end.
  useEffect(() => {
    if (count > 0) list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [count]);

  useEffect(() => {
    // Quiet: the next visit marks them read again.
    if (unread > 0 && messages) {
      void api
        .readMessages(project.id)
        .then(() =>
          setMessages(messages.map((m) => (m.readBy.includes('you') ? m : { ...m, readBy: [...m.readBy, 'you'] }))),
        )
        .catch(logFailure('Couldn’t mark the messages read'));
    }
  }, [project.id, unread, messages, setMessages]);

  async function send() {
    if (!draft.trim()) return;
    const body = draft;
    const before = messages;
    // Shown at once and the line cleared; a failure takes it back and puts the words back in the line.
    await optimistic({
      apply: () => {
        const mine: TeamMessage = {
          id: `sending-${Date.now()}`,
          projectId: project.id,
          at: Date.now(),
          from: 'you',
          to,
          kind: 'message',
          taskId: null,
          body,
          readBy: ['you'],
        };
        setMessages([...(before ?? []), mine]);
        setDraft('');
        setKey((k) => k + 1);
      },
      call: () => api.sendMessage(project.id, to, body, null),
      commit: setMessages,
      rollback: () => {
        setMessages(before ?? []);
        setDraft(body);
        setKey((k) => k + 1);
      },
      error: 'Couldn’t send the message',
    });
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-10 shrink-0 items-center px-4 text-xs font-medium text-muted">Messages</div>
      <ol ref={list} className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 pb-3">
        {(messages ?? []).length === 0 && <li className="text-muted">No messages yet.</li>}
        {(messages ?? []).map((m) => (
          <li key={m.id} className="flex flex-col gap-0.5">
            <span className="flex items-baseline gap-1.5 text-xs text-muted">
              <span className="font-medium text-foreground">{memberName(project, bots, m.from)}</span>
              <span>to {recipientName(project, bots, m.to)}</span>
              {KIND_LABEL[m.kind] && (
                <span className={m.kind === 'blocker' ? 'text-danger' : 'text-accent'}>{KIND_LABEL[m.kind]}</span>
              )}
              <span className="ml-auto shrink-0 tabular-nums">{formatAgo(m.at / 1000)}</span>
            </span>
            <div
              className="readme text-[13px]"
              dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(marked.parse(m.body, { async: false })) }}
            />
          </li>
        ))}
      </ol>
      <div className="flex shrink-0 flex-col gap-2 border-t border-border p-3">
        <div className="flex items-center gap-2">
          <Select value={to} onChange={(e) => setTo(e.target.value)} aria-label="To" className="min-w-0 flex-1">
            <option value="team">The team</option>
            <option value="lead">The lead (Home’s chat)</option>
            {members.map((m) => (
              <option key={m.id} value={`member:${m.id}`}>
                {memberName(project, bots, m.id)}
              </option>
            ))}
          </Select>
          <Button variant="primary" onClick={() => void send()} disabled={!draft.trim()} aria-label="Send">
            <PaperPlaneTiltIcon />
          </Button>
        </div>
        <div className="max-h-28 overflow-y-auto rounded-md border border-border-strong px-2 py-1">
          <MarkdownEditor
            key={key}
            value=""
            onChange={setDraft}
            onSubmit={() => void send()}
            label="Message"
            placeholder={keyLabel('Write to the team… ⌘↵ sends')}
          />
        </div>
      </div>
    </div>
  );
}

/** A member's settings, shown at once on the team; a failure puts them back and says why. */
function saveMember(project: Project, actions: ProjectActions, next: Member) {
  return optimistic({
    apply: () =>
      actions.replace({
        ...project,
        team: project.team && {
          ...project.team,
          members: project.team.members.map((m) => (m.id === next.id ? next : m)),
        },
      }),
    call: () =>
      api.saveMember(project.id, {
        id: next.id,
        runtime: next.runtime,
        model: next.model,
        instructions: next.instructions,
        autonomy: next.autonomy,
        enabled: next.enabled,
      }),
    commit: actions.replace,
    rollback: () => actions.replace(project),
    error: next.enabled ? 'Couldn’t save the member' : 'Couldn’t switch the member off',
  });
}

/** The team's org chart, shown at once; a failure puts it back and says why. */
function saveTeamChart(project: Project, actions: ProjectActions, chart: OrgChart) {
  const team = project.team ?? { bots: [], members: [] };
  return optimistic({
    apply: () => actions.replace({ ...project, team: { ...team, chart } }),
    call: () => api.saveTeamChart(project.id, chart),
    commit: actions.replace,
    rollback: () => actions.replace(project),
    error: 'Couldn’t save the chart',
  });
}
