import { PenNibIcon } from '@getnothing/icons';
import { useMemo } from 'react';

import type { InboxItem, Project, Task } from '@/lib/api';
import { sameFolder } from '@/lib/design/reviewAsk';
import { useCanvas, useServer } from '@/lib/design/useCanvas';
import { useInbox, whoName } from '@/lib/inbox';
import { isDone } from '@/lib/tasks';
import type { ProjectActions } from '@/lib/useProjects';

import { Canvas } from './Canvas';
import type { ReviewAskView } from './ReviewBar';

/** The view's message when there is no canvas to show. */
function Notice({ title, detail }: { title: string; detail?: string }) {
  return (
    <div className="grid flex-1 place-items-center p-8">
      <div className="flex max-w-sm flex-col items-center gap-2 text-center">
        <PenNibIcon className="size-6 text-faint" variant="regular" />
        <p className="font-medium">{title}</p>
        {detail && <p className="text-muted">{detail}</p>}
      </div>
    </div>
  );
}

/**
 * A project's design canvas: live pages of the app in frames, for the copy shown (the open session's worktree, else
 * the project's folder). The canvas and the design server come from the backend (`useCanvas`, `useServer`).
 */
export function DesignView({
  project,
  actions,
  visible,
  onBrowse = null,
}: {
  project: Project;
  actions: ProjectActions;
  visible: boolean;
  /** Opens an address in the built-in browser (the Code tab). */
  onBrowse?: ((url: string, title: string) => void) | null;
}) {
  const { state, error, apply, undo, redo, addFrame } = useCanvas(project.id);
  const server = useServer(project.id);
  // The tasks a before/after proof can be attached to: the open ones, newest first.
  const tasks = useMemo(
    () =>
      project.tasks
        .filter((t) => !t.archived && !isDone(project, t.status))
        .sort((a, b) => (b.number ?? 0) - (a.number ?? 0) || b.createdAt - a.createdAt),
    [project],
  );
  // The agents' open review asks of the copy shown, newest first: the inbox's, deferred ones too (they show when
  // opened, the canvas offers only the others).
  const projects = useMemo(() => [project], [project]);
  const inbox = useInbox(projects);
  const root = state?.root ?? null;
  const reviewAsks = useMemo((): ReviewAskView[] => {
    if (root === null) return [];
    const bots = project.team?.bots ?? [];
    const view = (item: InboxItem, snoozed: boolean): ReviewAskView[] => {
      const ask = item.ask;
      if (item.kind !== 'ask' || !ask || ask.status !== 'open' || ask.body.kind !== 'review') return [];
      if (!sameFolder(ask.folder, root)) return [];
      const bot = bots.find((b) => b.id === item.who?.botId) ?? null;
      return [{ ask, who: whoName(item), agent: item.who?.runtime ?? ask.agent ?? null, bot, snoozed }];
    };
    return [...inbox.items.flatMap((i) => view(i, false)), ...inbox.snoozed.flatMap((i) => view(i, true))].sort(
      (a, b) => b.ask.at - a.ask.at,
    );
  }, [inbox, root, project.team]);
  const taskKey = (task: Task) => (project.key && task.number ? `${project.key}-${task.number}` : task.title);
  let body;
  if (error) body = <Notice title="The design couldn’t be opened." detail={error} />;
  else if (!state) body = <div className="flex-1" />;
  else
    body = (
      <>
        {state.broken && (
          <p role="alert" className="rounded-control bg-danger/10 px-3 py-2 text-[13px] text-danger">
            The canvas file couldn’t be read: {state.broken}
          </p>
        )}
        <Canvas
          key={state.root}
          projectId={project.id}
          state={state}
          server={server.status}
          config={server.config}
          visible={visible}
          apply={apply}
          undo={undo}
          redo={redo}
          addFrame={addFrame}
          onStart={server.start}
          onStop={server.stop}
          onSaveConfig={server.setConfig}
          tasks={tasks}
          allTasks={project.tasks}
          taskKey={taskKey}
          onTaskComment={(taskId, body) => void actions.addTaskComment(project.id, taskId, body)}
          onBrowse={onBrowse}
          reviewAsks={reviewAsks}
        />
      </>
    );
  return (
    <div
      data-command-scope="designView"
      className={`min-h-0 flex-1 flex-col gap-2 pr-2 pb-2 ${visible ? 'flex animate-enter' : 'hidden'}`}
    >
      {body}
    </div>
  );
}
