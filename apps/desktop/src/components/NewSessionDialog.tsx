import { GitBranch } from 'lucide-react';
import { type FormEvent, useEffect, useState } from 'react';

import { AGENT_NAMES, type AgentKind, type NewSession, type Project, type ProjectSessions, api } from '@/lib/api';
import { shortPath } from '@/lib/format';

import { ProviderIcon } from './ProviderIcon';
import { Button, Input } from './ui';

const agentName = (kind: AgentKind) => AGENT_NAMES[kind];

/** A new session: a branch in a folder of its own, from a base branch, maybe for a task, with an agent started there. */
export function NewSessionDialog({
  project,
  data,
  agents,
  onCreate,
  onClose,
}: {
  project: Project;
  data: ProjectSessions;
  agents: AgentKind[];
  onCreate: (session: NewSession) => Promise<boolean>;
  onClose: () => void;
}) {
  const [name, setName] = useState('');
  const [base, setBase] = useState(data.branch ?? data.branches[0] ?? '');
  const [taskId, setTaskId] = useState('');
  const [agent, setAgent] = useState<AgentKind | null>(agents[0] ?? null);
  const [busy, setBusy] = useState(false);
  const tasks = project.tasks.filter((t) => t.status !== 'done' && !t.archived);
  const task = tasks.find((t) => t.id === taskId);

  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [onClose]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    const ok = await onCreate({ name: name.trim(), base: base || null, taskId: taskId || null, agent });
    setBusy(false);
    if (ok) onClose();
  }

  const branch = slug(name.trim() || task?.title || '') || 'session';
  const field =
    'h-8 rounded-md border border-border-strong bg-panel px-2 text-[13px] focus:border-accent focus:outline-none';

  return (
    <div
      className="fixed inset-0 z-50 grid animate-fade place-items-center bg-black/50 p-6"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-session-title"
        onSubmit={(e) => void submit(e)}
        className="flex w-full max-w-md animate-pop flex-col gap-4 rounded-xl border border-border-strong bg-panel p-5 shadow-[0_16px_48px_rgb(0_0_0/0.3)]"
      >
        <h2 id="new-session-title" className="text-[15px] font-semibold">
          New session
        </h2>
        {tasks.length > 0 && (
          <label className="flex flex-col gap-1.5">
            <span className="text-xs text-muted">Task</span>
            <select value={taskId} onChange={(e) => setTaskId(e.target.value)} className={field}>
              <option value="">None</option>
              {tasks.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="flex flex-col gap-1.5">
          <span className="text-xs text-muted">Name</span>
          <Input
            autoFocus
            placeholder={task?.title ?? 'Fix the login redirect'}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-xs text-muted">Start from</span>
          <select value={base} onChange={(e) => setBase(e.target.value)} className={`${field} font-mono`}>
            {data.branches.map((b) => (
              <option key={b} value={b}>
                {b}
              </option>
            ))}
          </select>
        </label>
        <fieldset className="flex flex-col gap-1.5">
          <legend className="mb-1.5 text-xs text-muted">Start an agent</legend>
          <div className="grid grid-cols-3 gap-1.5">
            {[null, ...agents].map((kind) => (
              <button
                key={kind ?? 'none'}
                type="button"
                aria-pressed={agent === kind}
                onClick={() => setAgent(kind)}
                className={`flex h-8 items-center justify-center gap-1.5 rounded-md border text-[13px] transition-colors duration-100 ${
                  agent === kind
                    ? 'border-accent bg-accent/10 text-foreground'
                    : 'border-border text-muted hover:bg-hover hover:text-foreground'
                }`}
              >
                {kind && <ProviderIcon kind={kind} className="size-4" />}
                {kind ? agentName(kind) : 'None'}
              </button>
            ))}
          </div>
        </fieldset>
        <p className="flex items-start gap-2 text-xs text-muted">
          <GitBranch className="mt-px size-3.5 shrink-0" />
          <span>
            Creates the branch <span className="font-mono text-foreground">{branch}</span> in{' '}
            <span className="font-mono text-foreground">
              {shortPath(data.root)}/{branch}
            </span>
            {agent && `, then opens ${agentName(agent)} there in Terminal${task ? ' with the task' : ''}`}.
          </span>
        </p>
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={busy || !base}>
            {busy ? 'Creating…' : 'Create session'}
          </Button>
        </div>
      </form>
    </div>
  );
}

/** The agents installed on this Mac, Claude Code first. */
export function useInstalledAgents(): AgentKind[] {
  const [kinds, setKinds] = useState<AgentKind[]>([]);
  useEffect(() => {
    api.agentsOverview().then(
      (o) => setKinds(o.agents.filter((a) => a.path !== null).map((a) => a.kind)),
      () => {},
    );
  }, []);
  return kinds;
}

/** Mirrors `projects::slug` in the backend. */
function slug(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}
