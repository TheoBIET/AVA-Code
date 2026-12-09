import { openUrl } from '@tauri-apps/plugin-opener';
import DOMPurify from 'dompurify';
import { Bot, ExternalLink } from 'lucide-react';
import { marked } from 'marked';
import { type ReactNode, useEffect, useMemo, useState } from 'react';

import { type HermesInstall, type HermesOverview, api, errorMessage } from '@/lib/api';

const INSTALL_KEY = 'ava.hermes.install';

/**
 * The Home's Hermes tab: the Hermes Agent that orchestrates the projects. Its persona, what it remembers, the skills it
 * wrote and waits to have approved, and its configuration, read from its install (a container or ~/.hermes).
 */
export function HermesView() {
  const [installs, setInstalls] = useState<HermesInstall[] | null>(null);
  const [chosen, setChosen] = useState(() => localStorage.getItem(INSTALL_KEY));
  const [overview, setOverview] = useState<HermesOverview | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void api.hermesInstalls().then(setInstalls, (e) => setError(errorMessage(e)));
  }, []);
  const install = installs?.find((i) => i.id === chosen) ?? installs?.find((i) => i.running) ?? installs?.[0];

  const installId = install?.id;
  useEffect(() => {
    if (!installId) return;
    setOverview(null);
    void api.hermesOverview(installId).then(setOverview, (e) => setError(errorMessage(e)));
  }, [installId]);

  const soul = useMemo(
    () => (overview?.soul ? DOMPurify.sanitize(marked.parse(overview.soul, { async: false })) : null),
    [overview?.soul],
  );

  return (
    <div className="@container min-h-0 flex-1 animate-enter overflow-y-auto">
      <div className="mx-auto flex max-w-5xl flex-col gap-8 px-10 py-10">
        <header className="flex items-center gap-3">
          <div className="grid size-10 place-items-center rounded-xl bg-accent/12 text-accent">
            <Bot className="size-5" />
          </div>
          <div className="flex min-w-0 flex-1 flex-col">
            <h1 className="text-xl font-semibold tracking-[-0.015em]">Hermes</h1>
            <p className="text-muted">
              {install
                ? `${install.name} · ${install.running ? 'running' : 'stopped'}${overview?.model ? ` · ${overview.model}` : ''}`
                : 'The agent that orchestrates every project.'}
            </p>
          </div>
          {installs && installs.length > 1 && (
            <select
              aria-label="Hermes install"
              value={install?.id}
              onChange={(e) => {
                localStorage.setItem(INSTALL_KEY, e.target.value);
                setChosen(e.target.value);
              }}
              className="h-8 rounded-md border border-border bg-panel px-2 text-[13px]"
            >
              {installs.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name}
                </option>
              ))}
            </select>
          )}
          {install?.dashboard && (
            <button
              type="button"
              onClick={() => void openUrl(install.dashboard ?? '')}
              className="flex h-8 items-center gap-1.5 rounded-md border border-border px-3 text-[13px] hover:border-border-strong"
            >
              Dashboard <ExternalLink className="size-3.5" />
            </button>
          )}
        </header>

        {error && <p className="text-danger">{error}</p>}
        {installs?.length === 0 && (
          <p className="text-muted">No Hermes Agent on this Mac. Install one to let it orchestrate the projects.</p>
        )}
        {install && !overview && !error && <Skeleton />}

        {overview && (
          <div className="grid items-start gap-6 @3xl:grid-cols-[minmax(0,1fr)_300px]">
            <div className="flex min-w-0 flex-col gap-6">
              <Card title="Persona" detail="SOUL.md">
                {soul ? (
                  <div className="readme" dangerouslySetInnerHTML={{ __html: soul }} />
                ) : (
                  <p className="text-muted">No SOUL.md yet.</p>
                )}
              </Card>
              {overview.config && (
                <Card title="Configuration" detail="config.yaml">
                  <pre className="max-h-96 overflow-auto font-mono text-xs leading-relaxed text-muted">
                    {overview.config}
                  </pre>
                </Card>
              )}
            </div>
            <aside className="flex flex-col gap-6">
              <Card title="Skills to approve" detail={String(overview.pendingSkills.length)}>
                {overview.pendingSkills.length === 0 && <p className="text-muted">Nothing waits.</p>}
                <ul className="flex flex-col gap-2">
                  {dedupe(overview.pendingSkills).map(({ skill, count }) => (
                    <li key={skill.id} className="flex items-start gap-2 text-[13px]">
                      <span className="mt-0.5 rounded bg-hover px-1 font-mono text-[10px] text-muted">
                        {skill.action === 'create' ? 'new' : 'edit'}
                      </span>
                      <span className="min-w-0 flex-1">{skill.summary || skill.id}</span>
                      {count > 1 && <span className="text-xs text-faint">×{count}</span>}
                    </li>
                  ))}
                </ul>
              </Card>
              <Memory title="Remembers" detail="MEMORY.md" entries={overview.memory} />
              <Memory title="About you" detail="USER.md" entries={overview.user} />
            </aside>
          </div>
        )}
      </div>
    </div>
  );
}

/** Hermes often proposes the same skill several times: one row each, with how many times. */
function dedupe(skills: HermesOverview['pendingSkills']) {
  const rows = new Map<string, { skill: HermesOverview['pendingSkills'][number]; count: number }>();
  for (const skill of skills) {
    const key = skill.summary.trim().toLowerCase() || skill.id;
    const row = rows.get(key);
    if (row) row.count += 1;
    else rows.set(key, { skill, count: 1 });
  }
  return [...rows.values()];
}

function Memory({ title, detail, entries }: { title: string; detail: string; entries: string[] }) {
  return (
    <Card title={title} detail={detail}>
      {entries.length === 0 && <p className="text-muted">Nothing yet.</p>}
      <ul className="flex flex-col gap-2">
        {entries.map((entry) => (
          <li key={entry} className="border-l-2 border-border pl-2.5 text-[13px] text-muted">
            {entry}
          </li>
        ))}
      </ul>
    </Card>
  );
}

function Card({ title, detail, children }: { title: string; detail?: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3 rounded-xl border border-border bg-panel/60 p-4">
      <h2 className="flex items-baseline gap-2 font-medium">
        {title}
        {detail && <span className="font-mono text-xs font-normal text-faint">{detail}</span>}
      </h2>
      {children}
    </section>
  );
}

function Skeleton() {
  return (
    <div className="grid gap-6 @3xl:grid-cols-[minmax(0,1fr)_300px]" aria-busy="true" aria-label="Reading Hermes">
      <div className="h-64 animate-pulse rounded-xl bg-hover/60" />
      <div className="flex flex-col gap-6">
        <div className="h-32 animate-pulse rounded-xl bg-hover/60" />
        <div className="h-32 animate-pulse rounded-xl bg-hover/60" />
      </div>
    </div>
  );
}
