import {
  DotsThreeIcon,
  FlowArrowIcon,
  GitMergeIcon,
  PencilSimpleIcon,
  PlayIcon,
  PlusIcon,
  ScrollIcon,
  StopCircleIcon,
  TrashIcon,
} from '@getnothing/icons';
import { type ReactNode, useState } from 'react';

import { AGENT_NAMES, type Automation, api, type Bot, type Project, type Run } from '@/lib/api';
import {
  agentLabel,
  describeActions,
  describePrecheck,
  describeTrigger,
  finished,
  RUN_STATUS_LABELS,
  RUN_STATUS_TONES,
  runDuration,
  skipReason,
  whenLabel,
} from '@/lib/automations';
import { formatAgo, formatCost, formatCount } from '@/lib/format';
import { optimistic } from '@/lib/optimistic';
import { useAutomations } from '@/lib/useAutomations';
import { useBots } from '@/lib/workforce';

import { AgentMark } from './AgentMark';
import { AutomationDialog } from './AutomationDialog';
import { assigneeName } from './BoardActionsField';
import { useOverlay } from './Overlay';
import { RunDialog } from './RunDialog';
import { Toggle } from './SettingsParts';
import { SkeletonList } from './Skeleton';
import { Button, IconButton } from './ui';

const PLATE =
  'overflow-hidden rounded-plate bg-panel shadow-[inset_0_0_0_1px_var(--color-border)] [&>*+*]:shadow-[0_-1px_0_var(--color-border)]';

/**
 * What runs on its own: a project's automations (a schedule, or its board moving) and their runs, or on Home (`project`
 * null) Home's own (the memory's consolidation) and every project's, with every run. Runs are headless calls of the
 * user's own Claude Code, Codex, OpenCode or Kilo.
 */
export function AutomationsView({ project, projects: all }: { project: Project | null; projects?: Project[] }) {
  const projects = all ?? (project ? [project] : []);
  const { automations, runs, reload } = useAutomations(project?.id ?? null);
  const { openMenu, confirm } = useOverlay();
  const { bots } = useBots();
  const [editing, setEditing] = useState<Automation | 'new' | null>(null);
  const [shown, setShown] = useState<string | null>(null);
  const projectName = (id: string | null) => (id ? (projects.find((p) => p.id === id)?.name ?? null) : null);
  const home = project === null;

  async function runNow(automation: Automation) {
    await optimistic({
      call: () => api.runAutomationNow(automation.id, null),
      commit: (run) => {
        reload();
        setShown(run.id);
      },
      error: `Couldn’t start ${automation.name}`,
    });
  }

  async function remove(automation: Automation) {
    const ok = await confirm({
      title: `Delete ${automation.name}?`,
      body:
        automation.builtin === 'consolidation'
          ? 'The memory is no longer consolidated each night, and AVA does not make this automation again. Its past runs stay.'
          : 'It stops running. Its past runs stay in the list.',
      confirmLabel: 'Delete automation',
      danger: true,
    });
    if (ok)
      await optimistic({
        call: () => api.deleteAutomation(automation.id),
        commit: reload,
        error: 'Couldn’t delete the automation',
      });
  }

  const menu = (automation: Automation) => [
    // A workflow rule has no run: it answers its task's events.
    ...(automation.runAgent === false
      ? []
      : [{ label: 'Run now', icon: PlayIcon, onSelect: () => void runNow(automation) }]),
    { label: 'Edit…', icon: PencilSimpleIcon, onSelect: () => setEditing(automation) },
    'separator' as const,
    { label: 'Delete…', icon: TrashIcon, danger: true, onSelect: () => void remove(automation) },
  ];

  const toggle = (automation: Automation, enabled: boolean) =>
    void optimistic({
      call: () => api.setAutomationEnabled(automation.id, enabled),
      commit: reload,
      error: enabled ? 'Couldn’t turn the automation on' : 'Couldn’t turn the automation off',
    });

  const open = shown ? (runs?.find((r) => r.id === shown) ?? null) : null;

  return (
    <div className="flex min-h-0 flex-1 animate-enter">
      <div className="min-w-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-3xl flex-col gap-6 px-10 py-8">
          <header className="flex items-start gap-3">
            <div className="flex min-w-0 flex-col gap-1">
              <h2 className="flex items-center gap-2 text-[15px] font-semibold tracking-[-0.01em]">
                Automations
                {automations && <span className="font-normal text-muted tabular-nums">{automations.length}</span>}
              </h2>
              <p className="max-w-[62ch] text-muted">
                {home
                  ? 'Home’s own, like the memory’s consolidation, and every project’s. They run on this Mac, headless, on your own agent: Claude Code, Codex, OpenCode or Kilo.'
                  : `What runs on its own in ${project.name}: on a schedule, when its board moves or when its code ships. Workflow rules move its tasks without an agent; runs are headless, on your own Claude Code, Codex, OpenCode or Kilo.`}
              </p>
            </div>
            <Button variant="primary" className="ml-auto" onClick={() => setEditing('new')}>
              <PlusIcon /> New automation
            </Button>
          </header>

          {automations === null && <SkeletonList framed rows={3} label="Reading the automations" />}
          {automations?.length === 0 && (
            <div className="flex flex-col items-start gap-3 rounded-plate bg-plate-2 px-5 py-5">
              <p className="max-w-[60ch] text-muted">
                {home
                  ? 'No automation yet. Set the memory’s vault in Settings and AVA consolidates it every night; or add one of your own.'
                  : 'No automation yet. A nightly dependency check, a reviewer when a task enters In review, a weekly changelog: an agent does it, and the result waits here.'}
              </p>
              <Button onClick={() => setEditing('new')}>
                <PlusIcon /> New automation
              </Button>
            </div>
          )}
          {automations && automations.length > 0 && (
            <ul className={PLATE}>
              {automations.map((automation) => (
                <AutomationRow
                  key={automation.id}
                  automation={automation}
                  where={home ? (projectName(automation.projectId) ?? 'Home') : null}
                  project={projects.find((p) => p.id === automation.projectId) ?? null}
                  bots={bots ?? []}
                  onEdit={() => setEditing(automation)}
                  onToggle={(on) => toggle(automation, on)}
                  onMenu={(e) => openMenu(e, menu(automation))}
                  onOpenRun={setShown}
                />
              ))}
            </ul>
          )}

          <section className="flex flex-col gap-3">
            <h3 className="text-[13px] font-semibold">Recent runs</h3>
            {runs === null && <SkeletonList framed rows={4} label="Reading the runs" />}
            {runs?.length === 0 && <p className="text-muted">Nothing has run yet.</p>}
            {runs && runs.length > 0 && (
              <ul className={PLATE}>
                {runs.slice(0, 30).map((run) => (
                  <RunRow
                    key={run.id}
                    run={run}
                    where={home ? (projectName(run.projectId) ?? 'Home') : null}
                    onOpen={() => setShown(run.id)}
                  />
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
      {editing && (
        <AutomationDialog
          automation={editing === 'new' ? null : editing}
          // On Home, a project's automation is edited with its project's columns and people.
          project={project ?? (editing === 'new' ? null : (projects.find((p) => p.id === editing.projectId) ?? null))}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            reload();
          }}
        />
      )}
      {open && (
        <RunDialog
          run={open}
          project={projects.find((p) => p.id === open.projectId) ?? null}
          onClose={() => setShown(null)}
        />
      )}
    </div>
  );
}

function AutomationRow({
  automation,
  where,
  project,
  bots,
  onEdit,
  onToggle,
  onMenu,
  onOpenRun,
}: {
  automation: Automation;
  /** The project's name (or Home) on Home's list. */
  where: string | null;
  /** Its project, whose columns its trigger names. */
  project: Project | null;
  /** The bots, to name its assignees. */
  bots: Bot[];
  onEdit: () => void;
  onToggle: (on: boolean) => void;
  onMenu: (event: React.MouseEvent) => void;
  onOpenRun: (id: string) => void;
}) {
  const last = automation.lastRun;
  const rule = automation.runAgent === false;
  return (
    <li className="flex min-h-row items-center gap-3 px-4 py-2.5" onContextMenu={onMenu}>
      {rule ? (
        <span
          className="grid size-7 shrink-0 place-items-center rounded-control bg-plate-2 text-muted"
          title="A workflow rule: no agent"
        >
          <GitMergeIcon className="size-4" />
        </span>
      ) : (
        <AgentMark kind={automation.action.agent} size={28} state={last?.status === 'running' ? 'working' : 'idle'} />
      )}
      <button type="button" onClick={onEdit} className="flex min-w-0 flex-1 flex-col gap-0.5 text-left">
        <span className="flex min-w-0 items-center gap-2">
          <span className={`truncate font-medium ${automation.enabled ? '' : 'text-muted'}`}>{automation.name}</span>
          {automation.builtin && (
            <span className="shrink-0 rounded-chip bg-hover px-1.5 py-px text-[11px] text-muted">Built in</span>
          )}
        </span>
        <span className="truncate text-xs text-muted">
          {[
            where,
            describeTrigger(automation.trigger, project),
            describeActions(automation.boardActions, project, assigneeName(project, bots)),
            rule ? null : describePrecheck(automation.precheck),
            rule ? null : agentLabel(automation.action),
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
      </button>
      <span className="flex shrink-0 flex-col items-end gap-0.5 text-xs">
        {automation.enabled && automation.nextRun !== null ? (
          <span className="num text-muted">Next {whenLabel(automation.nextRun)}</span>
        ) : (
          <span className="text-faint">{automation.enabled ? 'On' : 'Off'}</span>
        )}
        {last && (
          <button type="button" onClick={() => onOpenRun(last.id)} className="hover:underline">
            <StatusWord run={last} /> <span className="text-faint">{formatAgo(last.createdAt / 1000)}</span>
          </button>
        )}
      </span>
      <Toggle
        label={automation.enabled ? `Turn ${automation.name} off` : `Turn ${automation.name} on`}
        on={automation.enabled}
        onChange={onToggle}
      />
      <IconButton label={`${automation.name}’s actions`} onClick={onMenu}>
        <DotsThreeIcon />
      </IconButton>
    </li>
  );
}

export function StatusWord({ run }: { run: Run }) {
  return <span className={RUN_STATUS_TONES[run.status]}>{RUN_STATUS_LABELS[run.status]}</span>;
}

function RunRow({ run, where, onOpen }: { run: Run; where: string | null; onOpen: () => void }) {
  if (run.status === 'skipped') return <SkippedRow run={run} where={where} />;
  const duration = runDuration(run);
  const meta: ReactNode[] = [
    where,
    AGENT_NAMES[run.agent],
    formatAgo(run.createdAt / 1000),
    duration,
    run.costUsd !== null ? formatCost(run.costUsd) : null,
    run.costUsd === null && run.inputTokens !== null
      ? `${formatCount(run.inputTokens + (run.outputTokens ?? 0))} tokens`
      : null,
    run.attempt > 1 ? `try ${run.attempt}` : null,
  ].filter(Boolean);
  return (
    <li className="flex min-h-row items-center gap-3 px-4 py-2">
      <span className="w-[74px] shrink-0 text-xs font-medium">
        <StatusWord run={run} />
      </span>
      <button type="button" onClick={onOpen} className="flex min-w-0 flex-1 flex-col gap-0.5 text-left">
        <span className="truncate font-medium">{run.title}</span>
        <span className="num truncate text-xs text-muted">{meta.join(' · ')}</span>
      </button>
      {!finished(run.status) && (
        <IconButton
          label="Cancel the run"
          onClick={() => void optimistic({ call: () => api.cancelRun(run.id), error: 'Couldn’t cancel the run' })}
        >
          <StopCircleIcon />
        </IconButton>
      )}
      <IconButton label="Open the transcript" onClick={onOpen}>
        <ScrollIcon />
      </IconButton>
    </li>
  );
}

/** A start its precheck skipped: why, and how many times in a row. No agent ran, so no transcript to open. */
function SkippedRow({ run, where }: { run: Run; where: string | null }) {
  const times = run.skips ?? 1;
  const meta = [where, formatAgo(run.createdAt / 1000), times > 1 ? `${times} times in a row` : null, 'no agent ran'];
  return (
    <li className="flex min-h-row items-center gap-3 px-4 py-2">
      <span className="w-[74px] shrink-0 text-xs font-medium">
        <StatusWord run={run} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate">
          <span className="font-medium">{run.title}</span>
          <span className="text-muted">: {skipReason(run)}</span>
        </span>
        <span className="num truncate text-xs text-muted">{meta.filter(Boolean).join(' · ')}</span>
      </span>
    </li>
  );
}

/** The icon of the Automations view. */
export const AutomationsIcon = FlowArrowIcon;
