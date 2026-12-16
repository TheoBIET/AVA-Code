import { type AgentKind, AGENT_NAMES, ProviderIcon, StatusIcon, statusColor } from '@ava/ui';
import type { ReactNode } from 'react';

import type { ActivityItem } from '../api';
import { dayHeading, isStatus, statusLabel } from '../format';
import { Link, paths } from '../router';
import { Ago, Avatar } from './kit';

const KNOWN: AgentKind[] = ['claude', 'codex', 'cursor', 'antigravity', 'kilo', 'opencode'];
export const agentKind = (agent: string | null | undefined): AgentKind | null => KNOWN.find((k) => k === agent) ?? null;

/** "Claude", "Codex": an agent's short name in a sentence. */
function agentName(agent: string): string {
  const kind = agentKind(agent);
  if (!kind) return agent;
  return AGENT_NAMES[kind].replace(/ Code$/, '');
}

const Name = ({ children }: { children: ReactNode }) => <span className="font-medium text-foreground">{children}</span>;
const Quote = ({ children }: { children: ReactNode }) => (
  <span className="font-medium text-foreground">“{children}”</span>
);

function ProjectLink({ item }: { item: ActivityItem }) {
  if (!item.project) return null;
  const name = item.projectName ?? 'a deleted project';
  return (
    <Link
      to={paths.project(item.project)}
      className="font-medium text-foreground underline-offset-2 hover:text-accent-text hover:underline"
    >
      {name}
    </Link>
  );
}

/** Who acted: "alice", or "alice's Claude". */
function Who({ item }: { item: ActivityItem }) {
  if (item.actor === '-' || item.actor === '') return <Name>Someone</Name>;
  if (!item.agent) return <Name>{item.actor}</Name>;
  return (
    <>
      <Name>{item.actor}</Name>’s <Name>{agentName(item.agent)}</Name>
    </>
  );
}

function priorityWord(value: string | null): string {
  return value ? `${value} priority` : 'no priority';
}

/** The pull request's number, from its URL. */
function pullNumber(url: string | null): string | null {
  const match = url ? /\/(?:pull|merge_requests|issues)\/(\d+)/.exec(url) : null;
  return match?.[1] ? `#${match[1]}` : null;
}

/** What a task's activity entry says, after who did it. */
function taskSentence(item: ActivityItem, inProject: ReactNode): ReactNode {
  const title = <Quote>{item.taskTitle ?? 'a task'}</Quote>;
  switch (item.action) {
    case 'created':
      return (
        <>
          created {title}
          {inProject}
        </>
      );
    case 'status': {
      const to = item.to;
      return (
        <>
          moved {title} to{' '}
          <span className="inline-flex items-baseline gap-1 font-medium whitespace-nowrap text-foreground">
            {isStatus(to) && <StatusIcon status={to} className={`relative top-[2px] ${statusColor(to)}`} />}
            {statusLabel(to)}
          </span>
          {inProject}
        </>
      );
    }
    case 'type':
      return (
        <>
          made {title} {item.to === 'epic' || item.to === 'improvement' ? 'an' : 'a'} {item.to ?? 'feature'}
          {inProject}
        </>
      );
    case 'priority':
      return (
        <>
          gave {title} {priorityWord(item.to)}
          {inProject}
        </>
      );
    case 'title':
      return (
        <>
          renamed <Quote>{item.from ?? 'a task'}</Quote> to <Quote>{item.to ?? ''}</Quote>
          {inProject}
        </>
      );
    case 'pullRequest': {
      const number = pullNumber(item.to);
      if (!item.to)
        return (
          <>
            unlinked the pull request of {title}
            {inProject}
          </>
        );
      return (
        <>
          linked{' '}
          {/^https:\/\//.test(item.to) ? (
            <a href={item.to} target="_blank" rel="noreferrer" className="font-medium text-accent-text hover:underline">
              {number ? `pull request ${number}` : 'a pull request'}
            </a>
          ) : (
            'a pull request'
          )}{' '}
          to {title}
          {inProject}
        </>
      );
    }
    case 'issue':
      return (
        <>
          linked an issue to {title}
          {inProject}
        </>
      );
    case 'due':
      return item.to ? (
        <>
          set {title} due on <Name>{item.to}</Name>
          {inProject}
        </>
      ) : (
        <>
          cleared the due date of {title}
          {inProject}
        </>
      );
    case 'version':
      return (
        <>
          set the version of {title}
          {item.to ? (
            <>
              {' '}
              to <Name>{item.to}</Name>
            </>
          ) : null}
          {inProject}
        </>
      );
    case 'tags':
      return (
        <>
          changed the tags of {title}
          {inProject}
        </>
      );
    case 'blockedBy':
      return (
        <>
          changed what blocks {title}
          {inProject}
        </>
      );
    case 'assignees':
      return (
        <>
          changed who is on {title}
          {inProject}
        </>
      );
    case 'timeEstimate':
      return (
        <>
          estimated {title}
          {inProject}
        </>
      );
    case 'archived':
      return (
        <>
          archived {title}
          {inProject}
        </>
      );
    case 'restored':
      return (
        <>
          restored {title}
          {inProject}
        </>
      );
    case 'commented':
      return (
        <>
          commented on {title}
          {inProject}
        </>
      );
    default:
      return (
        <>
          changed {item.action} on {title}
          {inProject}
        </>
      );
  }
}

/** What an audit entry says, after who did it. */
function auditSentence(item: ActivityItem, project: ReactNode): ReactNode {
  const detail = item.detail;
  const [who, role] = detail.split(': ');
  switch (item.action) {
    case 'setup.refused':
      return <>entered a wrong setup code</>;
    case 'server.claimed':
      return <>claimed this server as its owner</>;
    case 'admin.refused':
      return <>tried to sign in to the console without being an admin</>;
    case 'admin.signed-in':
      return <>signed in to the console</>;
    case 'admin.signed-out':
      return <>signed out of the console</>;
    case 'allowlist.added':
      return (
        <>
          added <Name>{detail}</Name> to the allowlist
        </>
      );
    case 'allowlist.removed':
      return (
        <>
          removed <Name>{detail}</Name> from the allowlist
        </>
      );
    case 'admin.added':
      return (
        <>
          made <Name>{detail}</Name> an admin
        </>
      );
    case 'admin.removed':
      return (
        <>
          removed <Name>{detail}</Name> from the admins
        </>
      );
    case 'usage.collection':
      return (
        <>
          turned the collection of agents’ usage <Name>{detail}</Name>
        </>
      );
    case 'usage.deleted':
      return <>deleted the collected usage</>;
    case 'access.refused':
      return <>was refused access: not on the allowlist</>;
    case 'project.created':
      return <>shared {project}</>;
    case 'project.auto-accept':
      return (
        <>
          turned auto-accept <Name>{detail}</Name> for {project}
        </>
      );
    case 'member.auto-joined':
      return <>joined {project}</>;
    case 'request.made':
      return <>asked to join {project}</>;
    case 'request.declined':
      return (
        <>
          declined <Name>{detail}</Name>’s request to join {project}
        </>
      );
    case 'member.approved':
      return (
        <>
          let <Name>{who}</Name> into {project}
          {role ? ` as ${role === 'owner' ? 'an' : 'a'} ${role}` : ''}
        </>
      );
    case 'member.role':
      return (
        <>
          made <Name>{who}</Name> {role === 'owner' ? 'an' : 'a'} {role ?? 'member'} of {project}
        </>
      );
    case 'member.left':
      return <>left {project}</>;
    case 'member.removed':
      return (
        <>
          removed <Name>{detail}</Name> from {project}
        </>
      );
    case 'claim.forced':
      return <>took over a task from an agent in {project}</>;
    default:
      return (
        <>
          {item.action.replace(/[.-]/g, ' ')}
          {detail ? `: ${detail}` : ''}
          {item.project ? <> in {project}</> : null}
        </>
      );
  }
}

/** One thing that happened, as a sentence: "alice's Claude moved “Cart” to Done in Store". */
export function Sentence({ item, showProject = true }: { item: ActivityItem; showProject?: boolean }) {
  const project = <ProjectLink item={item} />;
  const inProject = showProject && item.project ? <> in {project}</> : null;
  return (
    <span className="text-muted">
      <Who item={item} />{' '}
      {item.kind === 'task'
        ? taskSentence(item, inProject)
        : auditSentence(item, item.project ? project : <Name>a project</Name>)}
    </span>
  );
}

/** A person's avatar, with their agent's logo in a small round badge when an agent acted for them. */
export function ActorMark({ login, agent, size = 26 }: { login: string; agent?: string | null; size?: number }) {
  const kind = agentKind(agent);
  return (
    <span className="relative inline-flex shrink-0" style={{ width: size, height: size }}>
      <Avatar login={login} size={size} />
      {kind && (
        <span
          title={AGENT_NAMES[kind]}
          className="absolute -right-1 -bottom-1 grid size-[15px] place-items-center rounded-full bg-panel shadow-[0_0_0_1.5px_var(--color-panel)]"
        >
          <ProviderIcon kind={kind} className="size-[11px]" />
        </span>
      )}
    </span>
  );
}

export function ActivityRow({ item, showProject = true }: { item: ActivityItem; showProject?: boolean }) {
  return (
    <li className="flex items-start gap-3 px-4 py-2.5 transition-colors duration-[120ms] hover:bg-hover/60">
      <ActorMark login={item.actor} agent={item.agent} />
      <p className="min-w-0 flex-1 pt-[3px] leading-[19px]">
        <Sentence item={item} showProject={showProject} />
      </p>
      <Ago ms={item.at} className="shrink-0 pt-[3px] text-xs text-faint" />
    </li>
  );
}

/** The feed, a heading per day. */
export function ActivityFeed({
  items,
  showProject = true,
  grouped = true,
}: {
  items: ActivityItem[];
  showProject?: boolean;
  grouped?: boolean;
}) {
  if (!grouped) {
    return (
      <ul className="flex flex-col py-1">
        {items.map((item, i) => (
          <ActivityRow key={`${item.at}-${i}`} item={item} showProject={showProject} />
        ))}
      </ul>
    );
  }
  const groups: { heading: string; items: ActivityItem[] }[] = [];
  for (const item of items) {
    const heading = dayHeading(item.at);
    const last = groups.at(-1);
    if (last && last.heading === heading) last.items.push(item);
    else groups.push({ heading, items: [item] });
  }
  return (
    <div className="flex flex-col">
      {groups.map((group) => (
        <section key={group.heading} className="flex flex-col">
          <h3 className="sticky top-0 z-10 bg-panel/95 px-4 pt-3 pb-1 text-[11px] font-medium text-faint backdrop-blur-sm">
            {group.heading}
          </h3>
          <ul className="flex flex-col pb-1">
            {group.items.map((item, i) => (
              <ActivityRow key={`${item.at}-${i}`} item={item} showProject={showProject} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
