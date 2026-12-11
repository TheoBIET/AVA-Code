import { AgentMark, AGENT_NAMES } from '@ava/ui';
import { GitBranch, Moon } from 'lucide-react';

import type { Claim } from '../api';
import { formatDateTime, formatSince } from '../format';
import { Link, paths } from '../router';
import { agentKind } from './Activity';
import { Avatar, Empty, useNow } from './kit';

/** Who works on what right now: each live claim, the agent's mark with its working dot, the task, how long. */
export function WorkingList({ claims, showProject = true }: { claims: Claim[]; showProject?: boolean }) {
  const now = useNow();
  if (claims.length === 0) {
    return (
      <Empty icon={Moon} title="No agent is working" compact>
        When someone’s agent takes a task in AVA, it shows here until it lets go.
      </Empty>
    );
  }
  const sorted = [...claims].sort((a, b) => a.at - b.at);
  return (
    <ul className="flex flex-col">
      {sorted.map((claim) => {
        const kind = agentKind(claim.agent);
        const who = kind ? `${claim.login}’s ${AGENT_NAMES[kind].replace(/ Code$/, '')}` : claim.login;
        return (
          <li
            key={`${claim.project}-${claim.task}`}
            className="flex min-h-11 items-center gap-3 px-4 py-2 transition-colors duration-[120ms] hover:bg-hover/60 [&+&]:shadow-[0_-1px_0_var(--color-border)]"
          >
            {kind ? (
              <AgentMark kind={kind} state="working" size={30} title={`${who}, working`} />
            ) : (
              <Avatar login={claim.login} size={30} />
            )}
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="truncate font-medium" title={claim.taskTitle ?? undefined}>
                {claim.taskTitle ?? 'A task'}
              </span>
              <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted">
                <span className="shrink-0">{who}</span>
                {showProject && claim.projectName && (
                  <>
                    <span className="text-faint">in</span>
                    <Link
                      to={paths.project(claim.project)}
                      className="min-w-0 truncate text-foreground/80 hover:text-foreground hover:underline"
                    >
                      {claim.projectName}
                    </Link>
                  </>
                )}
                {!showProject && claim.session && (
                  <span className="flex min-w-0 items-center gap-1 font-mono text-[11px] text-faint">
                    <GitBranch className="size-3 shrink-0" aria-hidden="true" />
                    <span className="truncate">{claim.session}</span>
                  </span>
                )}
              </span>
            </div>
            <span
              className="num shrink-0 text-xs text-faint"
              title={`Since ${formatDateTime(claim.at)}${claim.session ? ` · on ${claim.session}` : ''}`}
            >
              {formatSince(claim.at, now)}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
