import { ArrowsClockwiseIcon, CheckIcon, PlusIcon, SparkleIcon } from '@getnothing/icons';
import { useCallback, useEffect, useState } from 'react';

import { AGENT_NAMES, type AvaSkill, type AvaSkillState, api, errorMessage } from '@/lib/api';
import { keep, peek } from '@/lib/cache';
import { optimistic } from '@/lib/optimistic';

type Agent = 'claude' | 'codex';
const AGENTS: Agent[] = ['claude', 'codex'];

/** An agent's skills, all together: installed when every one is there (or linked), outdated when one is behind. */
function summary(skills: AvaSkill[], agent: Agent): AvaSkillState {
  const states = skills.map((s) => s[agent]);
  if (states.some((s) => s === 'missing')) return 'missing';
  if (states.some((s) => s === 'outdated')) return 'outdated';
  return 'current';
}

/**
 * The skills AVA gives its agents (`/draft`, the board, the memory), installed for Claude Code and Codex in their
 * skills folders. AVA rewrites them when it updates, so one click is enough.
 */
export function AvaSkillsCard() {
  const [skills, setSkills] = useState<AvaSkill[] | null>(() => peek('ava-skills'));
  const [busy, setBusy] = useState<Agent | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setSkills(keep('ava-skills', await api.avaSkills()));
    } catch (e) {
      setError(errorMessage(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /** Installs or updates; a failure says why in a toast, with Retry. */
  async function run(agent: Agent, task: () => Promise<void>) {
    setBusy(agent);
    await optimistic({
      call: task,
      commit: () => void load(),
      error: `Couldn’t install the skills for ${AGENT_NAMES[agent]}`,
    });
    setBusy(null);
  }

  return (
    <section className="@container rounded-xl border border-border bg-panel">
      <div className="flex flex-col gap-5 p-4 @md:p-6">
        <div className="flex items-start gap-4">
          <span className="grid size-12 shrink-0 place-items-center rounded-[14px] bg-accent text-white">
            <SparkleIcon className="size-6" variant="regular" />
          </span>
          <div className="flex min-w-0 flex-col gap-1">
            <p className="text-xs font-medium text-accent-text">Built into AVA</p>
            <h3 className="text-[17px] font-semibold tracking-[-0.015em]">AVA skills</h3>
            <p className="max-w-[62ch] text-muted">
              What AVA teaches its agents: draft an idea onto the board, keep the board in step with the work, keep the
              project's memory. They follow AVA's updates.
            </p>
          </div>
        </div>

        <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
          {(skills ?? []).map((skill) => (
            <li
              key={skill.name}
              className="flex flex-col gap-0.5 px-3.5 py-2.5 @sm:flex-row @sm:items-baseline @sm:gap-3"
            >
              <code className="shrink-0 font-mono text-[12.5px] text-foreground @sm:w-28">/{skill.name}</code>
              <span className="line-clamp-2 min-w-0 text-[13px] text-muted">{skill.description}</span>
            </li>
          ))}
          {!skills &&
            [0, 1, 2].map((i) => (
              <li key={i} className="flex items-center gap-3 px-3.5 py-3" aria-hidden>
                <div className="skeleton h-3 w-20 rounded" />
                <div className="skeleton h-3 flex-1 rounded" />
              </li>
            ))}
        </ul>

        <div className="grid gap-2 @lg:grid-cols-2">
          {AGENTS.map((agent) => {
            const state = skills ? summary(skills, agent) : null;
            return (
              <div
                key={agent}
                className="flex min-h-14 flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-border bg-window/40 px-3.5 py-2.5"
              >
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="font-medium">{AGENT_NAMES[agent]}</span>
                  <span
                    className={`flex items-center gap-1.5 text-xs ${state === 'current' ? 'text-success' : 'text-muted'}`}
                  >
                    {state === 'current' && <span className="size-1.5 rounded-full bg-success" />}
                    {busy === agent && 'Installing…'}
                    {busy !== agent && state === 'current' && 'Installed'}
                    {busy !== agent && state === 'outdated' && 'An update is ready'}
                    {busy !== agent && state === 'missing' && 'Not installed'}
                    {state === null && 'Checking…'}
                  </span>
                </span>
                {state === 'current' ? (
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void run(agent, () => api.removeAvaSkills(agent))}
                    className="h-7 shrink-0 rounded-md px-2 text-[13px] text-muted transition-colors duration-100 hover:bg-hover hover:text-foreground disabled:opacity-50"
                  >
                    Remove
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={busy !== null || state === null}
                    onClick={() => void run(agent, () => api.installAvaSkills(agent))}
                    className="flex h-7 shrink-0 items-center gap-1.5 rounded-md bg-accent px-2.5 text-[13px] font-medium text-white transition-opacity duration-100 hover:opacity-90 disabled:opacity-50"
                  >
                    {state === 'outdated' ? (
                      <ArrowsClockwiseIcon className="size-3.5" />
                    ) : (
                      <PlusIcon className="size-3.5" />
                    )}
                    {state === 'outdated' ? 'Update' : 'Install'}
                  </button>
                )}
                {state === 'current' && <CheckIcon className="size-4 shrink-0 text-success" aria-hidden />}
              </div>
            );
          })}
        </div>
        {error && <p className="text-xs text-danger">{error}</p>}
      </div>
    </section>
  );
}
