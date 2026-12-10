import { Plus, TriangleAlert } from 'lucide-react';
import { type MouseEvent, useEffect, useMemo, useState } from 'react';

import { AGENT_NAMES, api, type Bot, type BotInput, errorMessage, type Project, type TeamMessage } from '@/lib/api';
import { formatAgo } from '@/lib/format';
import {
  botOf,
  describeEvent,
  PRESENCE_LABEL,
  runtimeOf,
  useAgentEvents,
  useBots,
  useMemberStates,
} from '@/lib/workforce';

import { useOverlay } from '../Overlay';
import { ProjectLogo } from '../ProjectLogo';
import type { ProjectTab } from '../ProjectView';
import { ProviderIcon } from '../ProviderIcon';
import { SkeletonList } from '../Skeleton';
import { Button } from '../ui';
import { BotAvatar } from './BotAvatar';
import { BotEditor } from './BotEditor';

/**
 * Home › Team: the global bots (made once, used in any number of projects) and the orchestration at a glance — every
 * member at work across the projects, who is blocked or waiting, and what the agents just did.
 */
export function WorkforceView({
  projects,
  onOpen,
}: {
  projects: Project[];
  onOpen: (projectId: string, tab: ProjectTab) => void;
}) {
  const { bots, setBots } = useBots();
  const states = useMemberStates();
  const events = useAgentEvents(null, null, 40);
  const overlay = useOverlay();
  const [editing, setEditing] = useState<BotInput | Bot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [blockers, setBlockers] = useState<TeamMessage[]>([]);

  // Blockers are messages: the unanswered ones of every project.
  useEffect(() => {
    let live = true;
    Promise.all(projects.map((p) => api.projectMessages(p.id).catch(() => [] as TeamMessage[]))).then((lists) => {
      if (!live) return;
      setBlockers(
        lists
          .flat()
          .filter((m) => m.kind === 'blocker' && !m.readBy.includes('you'))
          .sort((a, b) => b.at - a.at),
      );
    });
    return () => {
      live = false;
    };
  }, [projects, events.length]);

  const members = useMemo(
    () =>
      projects.flatMap((project) =>
        (project.team?.members ?? []).map((member) => ({
          project,
          member,
          bot: botOf(project, bots ?? [], member),
          state: states[member.id],
        })),
      ),
    [projects, bots, states],
  );
  const active = members.filter((m) => m.member.enabled && m.state && m.state.state !== 'offline');

  async function newFromTemplate(event: MouseEvent) {
    const templates = await api.botTemplates().catch(() => [] as BotInput[]);
    overlay.openMenu(event, [
      { label: 'Blank bot', onSelect: () => setEditing(blank()) },
      'separator',
      ...templates.map((t) => ({ label: `${t.emoji} ${t.name}`, hint: t.role, onSelect: () => setEditing(t) })),
    ]);
  }

  const projectName = (id: string) => projects.find((p) => p.id === id)?.name ?? 'A project';

  return (
    <div className="min-h-0 flex-1 animate-enter overflow-y-auto">
      <div className="mx-auto flex max-w-6xl flex-col gap-10 px-10 py-10">
        <header className="flex flex-col gap-1">
          <h1 className="text-xl font-semibold tracking-[-0.015em]">Team</h1>
          <p className="text-muted">
            Bots made once, at work in every project whose team they join. Hermes can lead them through AVA’s boards.
          </p>
        </header>
        {error && <p className="text-danger">{error}</p>}

        {blockers.length > 0 && (
          <section className="flex flex-col gap-2">
            <h2 className="flex items-center gap-2 font-medium">
              <TriangleAlert className="size-4 text-danger" /> Blocked
            </h2>
            <ul className="divide-y divide-border rounded-lg border border-border">
              {blockers.map((m) => {
                const project = projects.find((p) => p.id === m.projectId);
                const member = project?.team?.members.find((x) => x.id === m.from);
                const bot = project && member ? botOf(project, bots ?? [], member) : null;
                return (
                  <li key={m.id}>
                    <button
                      type="button"
                      onClick={() => onOpen(m.projectId, 'team')}
                      className="flex w-full items-start gap-3 px-4 py-3 text-left hover:bg-hover"
                    >
                      <BotAvatar bot={bot} presence="blocked" />
                      <span className="min-w-0 flex-1">
                        <span className="block text-xs text-muted">
                          {bot?.name ?? 'An agent'} in {projectName(m.projectId)} · {formatAgo(m.at / 1000)}
                        </span>
                        <span className="line-clamp-2">{m.body.replace(/[`*_#>]/g, '')}</span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        <section className="flex flex-col gap-2">
          <h2 className="font-medium">
            At work <span className="text-muted tabular-nums">{active.length}</span>
          </h2>
          {active.length === 0 ? (
            <p className="rounded-lg border border-border px-4 py-3 text-muted">
              No member is at work. Start one from a project’s Team tab, or let Hermes hand out the tasks.
            </p>
          ) : (
            <ul className="grid grid-cols-[repeat(auto-fill,minmax(18rem,1fr))] gap-3">
              {active.map(({ project, member, bot, state }) => {
                const task = project.tasks.find(
                  (t) => t.assignees?.includes(member.id) && t.status === 'inProgress' && !t.archived,
                );
                return (
                  <li key={member.id}>
                    <button
                      type="button"
                      onClick={() => onOpen(project.id, 'team')}
                      className="flex w-full flex-col gap-2 rounded-lg border border-border p-3 text-left transition-colors duration-100 hover:bg-hover"
                    >
                      <span className="flex items-center gap-2.5">
                        <BotAvatar bot={bot} presence={state?.state} />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium">{bot?.name}</span>
                          <span className="flex items-center gap-1 text-xs text-muted">
                            <ProjectLogo project={project} className="size-3" /> {project.name}
                          </span>
                        </span>
                        <span className="text-xs text-muted">{state ? PRESENCE_LABEL[state.state] : ''}</span>
                      </span>
                      {task && <span className="truncate text-[13px]">{task.title}</span>}
                      {state?.last && (
                        <span className="truncate text-xs text-muted">
                          {describeEvent(state.last)} · {formatAgo(state.last.at / 1000)}
                        </span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section className="flex flex-col gap-2">
          <div className="flex items-center gap-2">
            <h2 className="flex-1 font-medium">
              Bots <span className="text-muted tabular-nums">{bots?.length ?? ''}</span>
            </h2>
            <Button onClick={(e) => void newFromTemplate(e)}>
              <Plus /> New bot
            </Button>
          </div>
          {bots === null && <SkeletonList rows={3} label="Loading the bots" />}
          {bots !== null && bots.length === 0 && (
            <div className="flex flex-col items-start gap-3 rounded-lg border border-border px-4 py-4 text-muted">
              <p>
                A bot is an identity — a Developer, a Reviewer — independent of the agent that runs it. Make one here,
                then add it to the teams of your projects: each gets its own member, with its own memory there.
              </p>
              <Button onClick={(e) => void newFromTemplate(e)}>
                <Plus /> New bot
              </Button>
            </div>
          )}
          {bots !== null && bots.length > 0 && (
            <ul className="divide-y divide-border rounded-lg border border-border">
              {bots.map((bot) => {
                const using = members.filter((m) => m.member.botId === bot.id);
                return (
                  <li key={bot.id}>
                    <button
                      type="button"
                      onClick={() => setEditing(bot)}
                      className="flex w-full items-center gap-3 px-4 py-2.5 text-left transition-colors duration-100 hover:bg-hover"
                    >
                      <BotAvatar bot={bot} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">{bot.name}</span>
                        <span className="block truncate text-xs text-muted">{bot.role || 'No role'}</span>
                      </span>
                      <span
                        className="flex items-center gap-1"
                        title={bot.runtimes.map((r) => AGENT_NAMES[r]).join(', ')}
                      >
                        {bot.runtimes.map((r) => (
                          <ProviderIcon key={r} kind={r} className="size-3.5" />
                        ))}
                      </span>
                      <span className="flex w-48 shrink-0 items-center justify-end gap-1">
                        {using.length === 0 ? (
                          <span className="text-xs text-muted">In no team</span>
                        ) : (
                          using.slice(0, 6).map(({ project, member }) => (
                            <span key={project.id} title={`${project.name}, on ${AGENT_NAMES[runtimeOf(member, bot)]}`}>
                              <ProjectLogo project={project} className="size-[18px]" />
                            </span>
                          ))
                        )}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section className="flex flex-col gap-2">
          <h2 className="font-medium">Activity</h2>
          {events.length === 0 ? (
            <p className="text-muted">
              Nothing yet today. Agents started from AVA say what they do as they go: files read and edited, tests,
              messages.
            </p>
          ) : (
            <ul className="flex flex-col gap-1.5">
              {events.map((e) => {
                const project = projects.find((p) => p.id === e.projectId);
                const member = project?.team?.members.find((m) => m.id === e.memberId);
                const bot = project && member ? botOf(project, bots ?? [], member) : null;
                return (
                  <li key={e.id} className="flex items-center gap-3 text-[13px]">
                    <span className="w-20 shrink-0 text-xs text-muted tabular-nums">{formatAgo(e.at / 1000)}</span>
                    <span className="min-w-0 truncate">
                      <span className="font-medium">
                        {bot?.name ?? (e.runtime ? AGENT_NAMES[e.runtime] : 'An agent')}
                      </span>{' '}
                      {describeEvent(e)}
                      {project && <span className="text-muted"> · {project.name}</span>}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>

      {editing && (
        <BotEditor
          bot={editing}
          scope="Global: every project whose team it is in"
          onSave={async (input) => {
            setBots(await api.saveBot(input));
          }}
          onDelete={
            editing.id
              ? async () => {
                  const id = editing.id ?? '';
                  const ok = await overlay.confirm({
                    title: `Delete ${editing.name}?`,
                    body: 'Only a bot no team uses can go. Its memory stays in the vault.',
                    confirmLabel: 'Delete',
                    danger: true,
                  });
                  if (ok) {
                    try {
                      setBots(await api.deleteBot(id));
                    } catch (e) {
                      setError(errorMessage(e));
                      throw e;
                    }
                  }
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

function blank(): BotInput {
  return {
    id: null,
    name: '',
    role: '',
    emoji: '🤖',
    color: 'blue',
    description: '',
    instructions: '',
    skills: [],
    runtimes: ['claude', 'codex'],
    model: null,
  };
}
