import { ArrowSquareOutIcon, RocketIcon } from '@getnothing/icons';
import { openUrl } from '@tauri-apps/plugin-opener';
import DOMPurify from 'dompurify';
import { marked } from 'marked';
import { useEffect, useMemo, useState } from 'react';

import { type Project, type Service, type ServiceRelease, type Task, api, errorMessage } from '@/lib/api';
import { keep, peek } from '@/lib/cache';
import { focusedAmong, hostedRepos, isMultiRepo } from '@/lib/repos';
import { isDone } from '@/lib/tasks';
import type { ProjectActions } from '@/lib/useProjects';

import { AssigneesProvider } from './Assignees';
import { providerName } from './GitLabMark';
import { PriorityIcon } from './PriorityIcon';
import { RepoSwitcher, useAllRepos } from './RepoTools';
import { ServiceIconView } from './ServiceIcon';
import { Skeleton } from './Skeleton';
import { ColumnIcon } from './StatusIcon';
import { TaskModal } from './TaskModal';

/** `v1.4.0` and `1.4.0` are one version. */
const bare = (version: string) => version.trim().replace(/^v(?=\d)/i, '');

type Version = {
  /** The version, and in "All repositories" its repository: one row each. */
  key: string;
  version: string;
  /** The repository it was released from, in "All repositories". */
  serviceId: string | null;
  /** Published on GitHub: one per service repository that has it. */
  releases: ServiceRelease[];
  tasks: Task[];
  publishedAt: string | null;
};

/** Every version the project names, from its services' GitHub releases and its tasks, newest first. */
function versionsOf(tasks: Task[], releases: ServiceRelease[]): Version[] {
  const byName = new Map<string, Version>();
  const entry = (name: string) => {
    const key = bare(name);
    let v = byName.get(key);
    if (!v) {
      v = { key, version: key, serviceId: null, releases: [], tasks: [], publishedAt: null };
      byName.set(key, v);
    }
    return v;
  };
  for (const r of releases) {
    const v = entry(r.tag);
    v.releases.push(r);
    if (r.publishedAt && (!v.publishedAt || r.publishedAt > v.publishedAt)) v.publishedAt = r.publishedAt;
  }
  for (const t of tasks) if (t.version) entry(t.version).tasks.push(t);
  return newestFirst([...byName.values()]);
}

/**
 * "All repositories": each repository's releases, one row each even when two share a version, and the versions the
 * tasks name that no repository released yet. A task goes with the release of its version in its services' repository,
 * or in every repository when it names no service.
 */
function versionsByRepo(tasks: Task[], releases: ServiceRelease[]): Version[] {
  const rows: Version[] = releases.map((r) => ({
    key: `${r.serviceId}:${bare(r.tag)}`,
    version: bare(r.tag),
    serviceId: r.serviceId,
    releases: [r],
    tasks: [],
    publishedAt: r.publishedAt,
  }));
  const unreleased = new Map<string, Version>();
  for (const t of tasks) {
    if (!t.version) continue;
    const version = bare(t.version);
    const shipped = rows.filter((v) => v.version === version);
    for (const v of shipped) if (t.serviceIds.length === 0 || t.serviceIds.includes(v.serviceId ?? '')) v.tasks.push(t);
    if (shipped.length > 0) continue;
    let v = unreleased.get(version);
    if (!v) {
      v = { key: version, version, serviceId: null, releases: [], tasks: [], publishedAt: null };
      unreleased.set(version, v);
    }
    v.tasks.push(t);
  }
  return newestFirst([...rows, ...unreleased.values()]);
}

/** Not released yet first, by number; then the releases, newest first. */
function newestFirst(versions: Version[]): Version[] {
  return versions.sort((a, b) => {
    if (!a.publishedAt || !b.publishedAt) {
      if (a.publishedAt) return 1;
      if (b.publishedAt) return -1;
      return b.version.localeCompare(a.version, undefined, { numeric: true });
    }
    return b.publishedAt.localeCompare(a.publishedAt);
  });
}

const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' }) : null);

/** The project's releases: each version with its notes, as published on GitHub, and the tasks that ship in it. */
export function ReleasesView({ project, actions }: { project: Project; actions: ProjectActions }) {
  const key = `releases:${project.id}`;
  const [releases, setReleases] = useState<ServiceRelease[] | null>(() => peek<ServiceRelease[]>(key));
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void api.projectReleases(project.id).then(
      (list) => setReleases(keep(key, list)),
      (e: unknown) => {
        setError(errorMessage(e));
        setReleases((r) => r ?? []);
      },
    );
  }, [project.id, key]);

  // A project of several repositories shows all of them, each release with its repository, or one at a time: its
  // releases, and the tasks of its service or of none.
  const github = hostedRepos(project);
  const several = isMultiRepo(project);
  const [allOn, setAll] = useAllRepos(project.id, 'releases', true);
  const all = several && allOn;
  const repo = several && !all ? focusedAmong(project, github) : null;
  const versions = useMemo(() => {
    if (all) return versionsByRepo(project.tasks, releases ?? []);
    if (repo) {
      return versionsOf(
        project.tasks.filter((t) => t.serviceIds.length === 0 || t.serviceIds.includes(repo.id)),
        (releases ?? []).filter((r) => r.serviceId === repo.id),
      );
    }
    return versionsOf(project.tasks, releases ?? []);
  }, [project.tasks, releases, repo, all]);
  const switcher = several && (
    <div className="flex shrink-0 items-center gap-3 border-b border-border px-3 py-2">
      <RepoSwitcher project={project} actions={actions} services={github} all={{ on: all, onChange: setAll }} />
    </div>
  );
  const serviceOf = (id: string | null) => (all ? project.services.find((s) => s.id === id) : undefined);
  const [picked, setPicked] = useState<string | null>(null);
  const shown = versions.find((v) => v.key === picked) ?? versions[0];
  const [openId, setOpenId] = useState<string | null>(null);
  const open = project.tasks.find((t) => t.id === openId);

  if (releases === null) {
    return (
      <div className="flex flex-col gap-3 p-8">
        <Skeleton className="h-10 w-72" />
        <Skeleton className="h-40" />
      </div>
    );
  }
  if (versions.length === 0) {
    return (
      <div className="flex h-full flex-col">
        {switcher}
        <div className="grid flex-1 place-items-center p-8">
          <div className="flex max-w-sm flex-col items-center gap-2 text-center">
            <RocketIcon className="size-6 text-faint" />
            <p className="font-medium">No release yet</p>
            <p className="text-[13px] text-muted">
              Releases published on GitHub or GitLab by the project's services show here, with the tasks that set their
              version.
              {error ? ` Could not read them: ${error}` : ''}
            </p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <AssigneesProvider project={project}>
      {switcher}
      <div className="flex min-h-0 flex-1">
        <nav
          aria-label="Versions"
          className="flex w-64 shrink-0 flex-col gap-0.5 overflow-y-auto border-r border-border p-2"
        >
          {error && <p className="px-2 py-1.5 text-xs text-warning">Could not read the releases: {error}</p>}
          {versions.map((v) => {
            const done = v.tasks.filter((t) => isDone(project, t.status)).length;
            const current = v.key === shown?.key;
            const service = serviceOf(v.serviceId);
            return (
              <button
                key={v.key}
                type="button"
                aria-current={current ? 'page' : undefined}
                onClick={() => setPicked(v.key)}
                className={`flex flex-col gap-0.5 rounded-md px-2.5 py-1.5 text-left transition-colors duration-100 ${current ? 'bg-active' : 'hover:bg-hover'}`}
              >
                <span className="flex items-center gap-2">
                  <span className="font-medium tabular-nums">{v.version}</span>
                  {v.releases.some((r) => r.prerelease) && (
                    <span className="rounded bg-accent/15 px-1.5 text-[11px] font-medium text-accent">Pre-release</span>
                  )}
                  {service && <RepoChip service={service} />}
                </span>
                <span className="text-xs text-muted tabular-nums">
                  {day(v.publishedAt) ?? 'Not released yet'}
                  {v.tasks.length > 0 && ` · ${done}/${v.tasks.length} tasks`}
                </span>
              </button>
            );
          })}
        </nav>
        {shown && (
          <ReleaseDetail
            key={shown.key}
            project={project}
            version={shown}
            service={serviceOf(shown.serviceId)}
            onOpenTask={setOpenId}
          />
        )}
      </div>
      {open && (
        <TaskModal
          key={open.id}
          project={project}
          task={open}
          actions={actions}
          onOpen={setOpenId}
          onClose={() => setOpenId(null)}
        />
      )}
    </AssigneesProvider>
  );
}

/** The repository a release comes from, in "All repositories": its service's icon and name. */
function RepoChip({ service }: { service: Service }) {
  return (
    <span
      title={service.repo?.path ?? service.name}
      className="ml-auto flex h-5 min-w-0 items-center gap-1 rounded-chip bg-hover px-1.5 text-[11px] text-muted"
    >
      <ServiceIconView service={service} className="size-3 shrink-0" />
      <span className="truncate">{service.name}</span>
    </span>
  );
}

function ReleaseDetail({
  project,
  version,
  service,
  onOpenTask,
}: {
  project: Project;
  version: Version;
  /** Its repository, in "All repositories". */
  service?: Service;
  onOpenTask: (id: string) => void;
}) {
  const serviceName = (id: string) => project.services.find((s) => s.id === id)?.name ?? 'Service';
  const providerOf = (id: string) => project.services.find((s) => s.id === id)?.repo?.provider ?? 'github';
  const several = version.releases.length > 1;
  const done = version.tasks.filter((t) => isDone(project, t.status)).length;
  return (
    <article className="flex min-w-0 flex-1 flex-col gap-8 overflow-y-auto px-12 py-9">
      <header className="flex flex-col gap-1">
        <h2 className="flex items-center gap-2.5 text-xl font-semibold tabular-nums">
          {version.version}
          {service && (
            <span className="flex items-center gap-1.5 text-[13px] font-normal text-muted">
              <ServiceIconView service={service} className="size-3.5" />
              {service.name}
            </span>
          )}
        </h2>
        <p className="text-[13px] text-muted">
          {version.publishedAt ? `Released ${day(version.publishedAt)}` : 'Not released yet'}
          {version.tasks.length > 0 && ` · ${done} of ${version.tasks.length} tasks done`}
        </p>
      </header>

      <section className="flex flex-col gap-3">
        <h3 className="text-[13px] font-medium">Release notes</h3>
        {version.releases.length === 0 ? (
          <p className="text-[13px] text-muted">No published release for this version yet.</p>
        ) : (
          version.releases.map((r) => (
            <div key={`${r.serviceId}:${r.tag}`} className="rounded-lg border border-border">
              <header className="flex items-center gap-2 border-b border-border px-4 py-2.5 text-[13px]">
                <span className="font-medium">{several ? serviceName(r.serviceId) : r.name}</span>
                {several && <span className="text-muted">{r.name}</span>}
                <button
                  type="button"
                  onClick={() => void openUrl(r.url)}
                  className="ml-auto flex items-center gap-1 text-xs text-muted hover:text-foreground"
                >
                  On {providerName(providerOf(r.serviceId))} <ArrowSquareOutIcon className="size-3" />
                </button>
              </header>
              <div
                className="readme px-4 py-3 text-[13px]"
                // GitHub's or GitLab's Markdown, sanitized.
                dangerouslySetInnerHTML={{
                  __html: DOMPurify.sanitize(marked.parse(r.body || 'No notes.', { async: false })),
                }}
              />
            </div>
          ))
        )}
      </section>

      <section className="flex flex-col gap-3">
        <h3 className="text-[13px] font-medium">Tasks in this version</h3>
        {version.tasks.length === 0 ? (
          <p className="text-[13px] text-muted">No task sets this version. Set it in a task's Version field.</p>
        ) : (
          <ul className="divide-y divide-border rounded-lg border border-border">
            {version.tasks.map((t) => (
              <li key={t.id}>
                <button
                  type="button"
                  onClick={() => onOpenTask(t.id)}
                  className="flex h-10 w-full items-center gap-2.5 px-3 text-left hover:bg-hover"
                >
                  <ColumnIcon project={project} status={t.status} className="size-3.5" />
                  <span className={`min-w-0 flex-1 truncate ${isDone(project, t.status) ? 'text-muted' : ''}`}>
                    {t.title}
                  </span>
                  {t.priority && <PriorityIcon priority={t.priority} className="text-muted" />}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </article>
  );
}
