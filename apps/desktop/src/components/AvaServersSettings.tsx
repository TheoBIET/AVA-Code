import { CheckIcon } from '@getnothing/icons';
import { useEffect, useState } from 'react';

import { type AvaMcpServer, type Project, api } from '@/lib/api';

import { Card, FieldSelect, Section } from './SettingsParts';

/** The lead's choice in the picker: Home's chat, across every project. */
const LEAD = '';

/**
 * Settings › Agents: AVA's own MCP servers, one per concern, and which ones the agents AVA starts in a project get on
 * their command line. A project's add-ons decide (Memory, Design); nothing is written to its repository.
 */
export function AvaServersSettings({ projects, project }: { projects: Project[]; project: Project | null }) {
  const [chosen, setChosen] = useState(project?.id ?? projects[0]?.id ?? LEAD);
  const [servers, setServers] = useState<AvaMcpServer[] | null>(null);

  useEffect(() => {
    let live = true;
    void api.avaMcpServers(chosen || null).then(
      (list) => live && setServers(list),
      () => live && setServers([]),
    );
    return () => {
      live = false;
    };
  }, [chosen]);

  const given = servers?.filter((s) => s.given).length ?? 0;
  return (
    <Section
      title="AVA's servers for agents"
      wide
      detail="What an agent AVA starts in a project gets: its board, its team and asks to you, plus the servers of the add-ons it has. They come on the agent's command line; nothing is written to the repository."
      action={
        <FieldSelect aria-label="Project" value={chosen} onChange={(e) => setChosen(e.target.value)}>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
          <option value={LEAD}>Home's chat (the lead)</option>
        </FieldSelect>
      }
    >
      <Card>
        {servers === null && <div className="min-h-row-setting py-3 text-[13px] text-muted">Checking…</div>}
        {servers?.map((server) => (
          <div
            key={server.id}
            data-setting={server.name}
            className="flex min-h-row-setting items-center gap-4 border-b border-border py-2.5 last:border-b-0"
          >
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="flex items-center gap-2">
                <code className={`font-mono text-[13px] ${server.given ? 'text-foreground' : 'text-muted'}`}>
                  {server.name}
                </code>
                {server.addon && (
                  <span className="rounded-full bg-hover px-1.5 py-px text-[11px] text-muted">Add-on</span>
                )}
              </span>
              <span className="text-xs leading-[17px] text-muted">
                {server.about}
                {server.tools.length > 0 && (
                  <span title={server.tools.join(', ')} className="tabular-nums">
                    {' '}
                    · {server.tools.length} tools
                  </span>
                )}
              </span>
            </div>
            <span
              className={`flex shrink-0 items-center gap-1.5 text-xs ${server.given ? 'text-success' : 'text-muted'}`}
            >
              {server.given ? (
                <>
                  <CheckIcon className="size-3.5" aria-hidden />
                  Given
                </>
              ) : (
                server.reason
              )}
            </span>
          </div>
        ))}
      </Card>
      {servers && (
        <p className="text-[13px] text-muted">
          {given} of {servers.length} servers. Agents set up before keep <code className="font-mono">ava-boards</code>,
          which still answers with every tool; the ones AVA starts see its tools here instead.
        </p>
      )}
    </Section>
  );
}
