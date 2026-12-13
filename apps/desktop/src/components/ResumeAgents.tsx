import { ArrowCounterClockwiseIcon } from '@getnothing/icons';
import { useEffect, useState } from 'react';

import { AGENT_NAMES, type Project } from '@/lib/api';
import { useSettingValue } from '@/lib/appearance';
import {
  type CutOff,
  cutOff,
  dismissCutOff,
  knowsConversation,
  queueResume,
  RESUME_MODE_KEY,
  resumeMode,
} from '@/lib/resume';

import { ProviderIcon } from './ProviderIcon';
import { Button } from './ui';

/**
 * At launch: the agents AVA's last stop cut off. As settings.json says, they resume on their own, wait for a word, or
 * stay as they are. Resuming opens their project, where each starts again in its session.
 */
export function ResumeAgents({
  projects,
  onOpen,
}: {
  projects: Project[] | null;
  onOpen: (projectId: string) => void;
}) {
  const mode = resumeMode(useSettingValue(RESUME_MODE_KEY));
  const [shown, setShown] = useState<CutOff[] | null>(null);
  const [chosen, setChosen] = useState<Set<CutOff>>(new Set());
  const { crashed, updated } = cutOff();

  useEffect(() => {
    if (!projects) return;
    // Agents of projects since deleted are forgotten.
    const agents = cutOff().agents.filter((a) => projects.some((p) => p.id === a.projectId));
    if (agents.length === 0) return;
    if (mode === 'never') {
      dismissCutOff();
      return;
    }
    if (mode === 'always') {
      queueResume(agents);
      const first = agents[0];
      if (first) onOpen(first.projectId);
      return;
    }
    setShown(agents);
    setChosen(new Set(agents));
    // Once, when the projects are known.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [projects === null]);

  // Esc is "Not now", whatever the list's length.
  useEffect(() => {
    if (!shown) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      dismissCutOff();
      setShown(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [shown]);

  if (!shown) return null;
  const name = (id: string) => projects?.find((p) => p.id === id)?.name ?? 'A project';

  function resume() {
    const list = shown?.filter((a) => chosen.has(a)) ?? [];
    queueResume(list);
    dismissCutOff();
    setShown(null);
    if (list[0]) onOpen(list[0].projectId);
  }

  return (
    <div className="fixed inset-0 z-50 grid animate-enter place-items-center bg-black/40 p-8">
      <div
        role="dialog"
        aria-label="Resume the agents"
        className="flex max-h-[calc(100vh-4rem)] w-full max-w-md animate-pop flex-col overflow-hidden rounded-xl border border-border-strong bg-panel shadow-[0_16px_48px_rgb(0_0_0/0.3)]"
      >
        <header className="flex shrink-0 items-start gap-3 px-5 pt-5 pb-3">
          <div className="grid size-9 shrink-0 place-items-center rounded-lg bg-accent/12 text-accent">
            <ArrowCounterClockwiseIcon className="size-4" />
          </div>
          <div className="flex flex-col gap-1">
            <h2 className="font-medium">
              {restartTitle(crashed, updated)} with {shown.length === 1 ? 'an agent' : `${shown.length} agents`} at work
            </h2>
            <p className="text-[13px] text-muted">
              Each one picks up its conversation in its session, with a message about what happened. You can change the
              message, or resume automatically, in Settings › Sessions.
            </p>
          </div>
        </header>
        {shown.length > 1 && (
          <div className="flex shrink-0 items-center justify-between px-5 pb-1 text-xs text-muted">
            <span>
              {chosen.size} of {shown.length} chosen
            </span>
            <button
              type="button"
              className="text-accent hover:underline"
              onClick={() => setChosen(chosen.size === shown.length ? new Set() : new Set(shown))}
            >
              {chosen.size === shown.length ? 'Choose none' : 'Choose all'}
            </button>
          </div>
        )}
        <ul className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-3 pb-3">
          {shown.map((a) => (
            <li key={`${a.projectId}:${a.cwd}:${a.agent}`}>
              <label className="flex cursor-pointer items-center gap-3 rounded-lg px-2 py-2 hover:bg-hover">
                <input
                  type="checkbox"
                  checked={chosen.has(a)}
                  onChange={(e) =>
                    setChosen((set) => {
                      const next = new Set(set);
                      if (e.target.checked) next.add(a);
                      else next.delete(a);
                      return next;
                    })
                  }
                  className="size-4 accent-accent"
                />
                <ProviderIcon kind={a.agent} className="size-4" />
                <span className="flex min-w-0 flex-col">
                  <span className="truncate">{a.workspace ? a.workspace.split('/').pop() : 'Project folder'}</span>
                  <span className="truncate text-xs text-muted">
                    {AGENT_NAMES[a.agent]} · {name(a.projectId)}
                    {!knowsConversation(a) && ' · starts a new conversation'}
                  </span>
                </span>
              </label>
            </li>
          ))}
        </ul>
        <footer className="flex shrink-0 justify-end gap-2 border-t border-border px-5 py-3">
          <Button
            onClick={() => {
              dismissCutOff();
              setShown(null);
            }}
          >
            Not now
          </Button>
          <Button variant="primary" disabled={chosen.size === 0} onClick={resume}>
            Resume {chosen.size === shown.length ? 'all' : chosen.size}
          </Button>
        </footer>
      </div>
    </div>
  );
}

function restartTitle(crashed: boolean, updated: string | null): string {
  if (updated) return `AVA Code updated to ${updated}`;
  return crashed ? 'AVA Code stopped unexpectedly' : 'AVA Code restarted';
}
