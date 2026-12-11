import type { RailwayDeployment, RailwayLogKind, RailwayLogLine, RailwayOverview } from './api';

export type StatusTone = 'success' | 'warning' | 'danger' | 'faint';

/** The words and colour of a Railway deployment status. */
export function statusOf(status: string | null): { label: string; tone: StatusTone; dot: string; text: string } {
  const tone = toneOf(status);
  const dot = {
    success: 'bg-success shadow-[0_0_0_3px] shadow-success/20',
    warning: 'bg-warning animate-pulse motion-reduce:animate-none',
    danger: 'bg-danger',
    faint: 'bg-faint',
  }[tone];
  const text = { success: 'text-success', warning: 'text-warning', danger: 'text-danger', faint: 'text-muted' }[tone];
  return { label: labelOf(status), tone, dot, text };
}

function toneOf(status: string | null): StatusTone {
  if (status === 'SUCCESS') return 'success';
  if (status === 'FAILED' || status === 'CRASHED') return 'danger';
  if (isRunning(status) || status === 'NEEDS_APPROVAL') return 'warning';
  return 'faint';
}

function labelOf(status: string | null): string {
  switch (status) {
    case 'SUCCESS':
      return 'Deployed';
    case 'FAILED':
      return 'Failed';
    case 'CRASHED':
      return 'Crashed';
    case 'BUILDING':
      return 'Building';
    case 'DEPLOYING':
      return 'Deploying';
    case 'INITIALIZING':
    case 'QUEUED':
    case 'WAITING':
      return 'Queued';
    case 'NEEDS_APPROVAL':
      return 'Needs approval';
    case 'SLEEPING':
      return 'Sleeping';
    case 'REMOVED':
    case 'REMOVING':
      return 'Removed';
    case 'SKIPPED':
      return 'Skipped';
    case null:
      return 'Not deployed';
    default:
      return status.charAt(0) + status.slice(1).toLowerCase();
  }
}

/** A deployment on its way: building, deploying, or waiting its turn. */
export function isRunning(status: string | null): boolean {
  return (
    status === 'BUILDING' ||
    status === 'DEPLOYING' ||
    status === 'INITIALIZING' ||
    status === 'QUEUED' ||
    status === 'WAITING'
  );
}

export const isFailure = (status: string | null) => status === 'FAILED' || status === 'CRASHED';

/** What fails and what builds, across a project's environments, and the most recent failure. */
export type Glance = {
  failing: number;
  building: number;
  last: {
    environmentId: string;
    environment: string;
    serviceId: string;
    service: string;
    deploymentId: string | null;
    at: string | null;
  } | null;
};

export function glanceOf(overview: RailwayOverview, environmentId?: string): Glance {
  const glance: Glance = { failing: 0, building: 0, last: null };
  for (const environment of overview.environments) {
    if (environmentId && environment.id !== environmentId) continue;
    for (const s of environment.services) {
      if (isRunning(s.status)) glance.building += 1;
      if (!isFailure(s.status)) continue;
      glance.failing += 1;
      if (!glance.last || (s.deployedAt ?? '') > (glance.last.at ?? '')) {
        glance.last = {
          environmentId: environment.id,
          environment: environment.name,
          serviceId: s.id,
          service: s.name,
          deploymentId: s.deploymentId ?? null,
          at: s.deployedAt,
        };
      }
    }
  }
  return glance;
}

/** "1m 12s": how long a deployment took. */
export function duration(deployment: Pick<RailwayDeployment, 'createdAt' | 'finishedAt'>): string | null {
  if (!deployment.finishedAt) return null;
  const seconds = Math.max(
    0,
    Math.round((Date.parse(deployment.finishedAt) - Date.parse(deployment.createdAt)) / 1000),
  );
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes}m ${seconds % 60}s` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** What to paste to Claude Code or Codex: which service failed, on which commit, and the end of its logs. */
export function agentReport({
  project,
  environment,
  service,
  deployment,
  kind,
  lines,
}: {
  project: string;
  environment: string;
  service: string;
  deployment: RailwayDeployment;
  kind: RailwayLogKind;
  lines: RailwayLogLine[];
}): string {
  const status = statusOf(deployment.status).label.toLowerCase();
  const commit = [
    deployment.commitHash ? `commit ${deployment.commitHash.slice(0, 7)}` : null,
    deployment.commitMessage ? `“${deployment.commitMessage}”` : null,
    deployment.author ? `by ${deployment.author}` : null,
    deployment.branch ? `on ${deployment.branch}` : null,
  ].filter(Boolean);
  const tail = lines.slice(-80).map((l) => l.message);
  return [
    `The Railway deployment of \`${service}\` (${environment}, project ${project}) ${status === 'failed' || status === 'crashed' ? status : `is ${status}`}.`,
    commit.length ? `It built ${commit.join(' ')}.` : null,
    '',
    `The last ${tail.length} lines of its ${kind} logs:`,
    '',
    '```text',
    ...tail,
    '```',
    '',
    'Find the cause in this repository and fix it.',
  ]
    .filter((l) => l !== null)
    .join('\n');
}

/** A request to open a deployment's logs in the Railway tab, left by a view that switches to it (the Overview). */
export type LogsRequest = { environmentId: string; serviceId: string; deploymentId: string | null };
let request: LogsRequest | null = null;

export function requestRailwayLogs(next: LogsRequest) {
  request = next;
}

/** The pending request, once. */
export function takeRailwayRequest(): LogsRequest | null {
  const taken = request;
  request = null;
  return taken;
}
