import { PlusIcon, WarningIcon } from '@getnothing/icons';
import { useEffect, useMemo, useState } from 'react';

import {
  AGENT_NAMES,
  api,
  type Bot,
  type BotInput,
  type Member,
  type Project,
  type TeamMessage,
  logFailure,
} from '@/lib/api';
import { useUserSettingValue } from '@/lib/appearance';
import { formatAgo } from '@/lib/format';
import { optimistic } from '@/lib/optimistic';
import { startColumn } from '@/lib/tasks';
import {
  BOTS_ARE,
  botOf,
  DEFAULT_RUNTIME_KEY,
  defaultRuntime,
  describeEvent,
  PRESENCE_LABEL,
  runtimeOf,
  useAgentEvents,
  useBots,
  useMemberStates,
} from '@/lib/workforce';

import { AgentMark, presenceState } from '../AgentMark';
import { type MenuItem, useOverlay } from '../Overlay';
import { ProjectLogo } from '../ProjectLogo';
import type { ProjectTab } from '../ProjectView';
import { ProviderIcon } from '../ProviderIcon';
import { SkeletonList } from '../Skeleton';
import { Button } from '../ui';
import { BotAvatar } from './BotAvatar';
import { BotEditor, blankBot } from './BotEditor';

/**
 * Home › Team: the global bots (made once, on in every project unless a project turns one off) and the orchestration
 * at a glance — every member at work across the projects, who is blocked or waiting, and what the agents just did.
 */
export function WorkforceView({
  projects,
  onOpen,
}: {
  projects: Project[];
  onOpen: (projectId: string, tab: ProjectTab) => void;
}) {
  const { bots, setBots } = useBots();
  // What a member runs on in its project: its own runtime, else the project's or the user's default.
  const userRuntime = useUserSettingValue(DEFAULT_RUNTIME_KEY);
  const runtimeIn = (project: Project, member: Member, bot: Bot | null) =>
    runtimeOf(member, bot, defaultRuntime(project, userRuntime));
  const states = useMemberStates();
  const events = useAgentEvents(null, null, 40);
  const overlay = useOverlay();
  const [editing, setEditing] = useState<BotInput | Bot | null>(null);
  const [blockers, setBlockers] = useState<TeamMessage[]>([]);

  // Blockers are messages: the unanswered ones of every project.
  useEffect(() => {
    let live = true;
    Promise.all(
      projects.map((p) =>
        api.projectMessages(p.id).catch(logFailure('Couldn’t read the team’s messages', [] as TeamMessage[])),
      ),
    ).then((lists) => {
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

  const projectName = (id: string) => projects.find((p) => p.id === id)?.name ?? 'A project';

  /** Asks, then the bot goes at once; a failure brings it back and says why. Resolves to whether it was asked to. */
  async function deleteBot(id: string, name: string): Promise<boolean> {
    const ok = await overlay.confirm({
      title: `Delete ${name}?`,
      body: 'It leaves every project’s team, and its tasks go back to nobody. Its memory stays in the vault.',
      confirmLabel: 'Delete',
      danger: true,
    });
    if (ok) {
      const before = bots;
      void optimistic({
        apply: () => setBots((bots ?? []).filter((b) => b.id !== id)),
        call: () => api.deleteBot(id),
        commit: setBots,
        rollback: () => before && setBots(before),
        error: `Couldn’t delete ${name}`,
      });
    }
    return ok;
  }

  /** A bot's menu: edit it, make a copy, copy its name, then delete it. */
  const botMenu = (bot: Bot): MenuItem[] => [
    { label: 'Edit…', onSelect: () => setEditing(bot) },
    {
      label: 'Duplicate',
      onSelect: () =>
        void optimistic({
          call: () => api.saveBot({ ...bot, id: null, name: `${bot.name} copy` }),
          commit: setBots,
          error: `Couldn’t duplicate ${bot.name}`,
        }),
    },
    { label: 'Copy name', onSelect: () => void navigator.clipboard.writeText(bot.name) },
    'separator',
    { label: 'Delete…', danger: true, onSelect: () => void deleteBot(bot.id, bot.name) },
  ];

  return (
    <div className="min-h-0 flex-1 animate-enter overflow-y-auto">
      <div className="mx-auto flex max-w-6xl flex-col gap-10 px-10 py-10">
        <header className="flex flex-col gap-1">
          <h1 className="text-xl font-semibold tracking-[-0.015em]">Team</h1>
          <p className="text-muted">
            {BOTS_ARE} Each one is on in every project; a project can turn it off in its Team tab.
          </p>
        </header>

        {blockers.length > 0 && (
          <section className="flex flex-col gap-2">
            <h2 className="flex items-center gap-2 font-medium">
              <WarningIcon className="size-4 text-danger" /> Blocked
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
              No member is at work. Start one from a project’s Team tab, or ask your agent in Home’s chat to hand out
              the tasks.
            </p>
          ) : (
            <ul className="grid grid-cols-[repeat(auto-fill,minmax(18rem,1fr))] gap-3">
              {active.map(({ project, member, bot, state }) => {
                const task = project.tasks.find(
                  (t) => t.assignees?.includes(member.id) && t.status === startColumn(project) && !t.archived,
                );
                return (
                  <li key={member.id}>
                    <button
                      type="button"
                      onClick={() => onOpen(project.id, 'team')}
                      className="flex w-full flex-col gap-2 rounded-lg border border-border p-3 text-left transition-colors duration-100 hover:bg-hover"
                    >
                      <span className="flex items-center gap-2.5">
                        <AgentMark
                          kind={runtimeIn(project, member, bot)}
                          bot={bot}
                          state={presenceState(state?.state)}
                          title={`${bot?.name ?? 'A bot'}, on ${AGENT_NAMES[runtimeIn(project, member, bot)]}`}
                        />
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
            <Button onClick={() => setEditing(blankBot())}>
              <PlusIcon /> New bot
            </Button>
          </div>
          {bots === null && <SkeletonList rows={3} label="Loading the bots" />}
          {bots !== null && bots.length === 0 && (
            <div className="flex flex-col items-start gap-3 rounded-lg border border-border px-4 py-4 text-muted">
              <p>
                No bots yet. A bot is a name, a face and a role, such as a reviewer, that any agent can take on. Each is
                on in every project, with its own memory there.
              </p>
              <Button onClick={() => setEditing(blankBot())}>
                <PlusIcon /> New bot
              </Button>
            </div>
          )}
          {bots !== null && bots.length > 0 && (
            <ul className="divide-y divide-border rounded-lg border border-border">
              {bots.map((bot) => {
                const using = members.filter((m) => m.member.botId === bot.id && m.member.enabled);
                return (
                  <li key={bot.id}>
                    <button
                      type="button"
                      onClick={() => setEditing(bot)}
                      onContextMenu={(e) => overlay.openMenu(e, botMenu(bot))}
                      onKeyDown={(e) => overlay.menuKey(e, () => botMenu(bot))}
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
                      <span className="flex w-56 shrink-0 items-center justify-end gap-1">
                        {using.slice(0, 5).map(({ project, member }) => (
                          <span
                            key={project.id}
                            title={`${project.name}, on ${AGENT_NAMES[runtimeIn(project, member, bot)]}`}
                          >
                            <ProjectLogo project={project} className="size-[18px]" />
                          </span>
                        ))}
                        <span className="ml-1 text-xs text-muted tabular-nums">
                          {using.length === projects.length
                            ? 'On everywhere'
                            : `On in ${using.length} of ${projects.length}`}
                        </span>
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
          scope="In every project, unless a project turns it off"
          onSave={async (input) => {
            setBots(await api.saveBot(input));
          }}
          onDelete={editing.id ? () => deleteBot(editing.id ?? '', editing.name) : undefined}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}
