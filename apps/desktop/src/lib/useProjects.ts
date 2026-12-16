import { useEffect, useMemo, useRef, useState } from 'react';

import {
  api,
  type Banner,
  type NewService,
  type NewTask,
  type Project,
  type PropertyValues,
  type Service,
  type ServiceIcon,
  type ViewLayout,
  type Task,
  type TaskFields,
  type TaskView,
  type TaskStatus,
  type RailEntry,
  errorMessage,
} from './api';
import { onProjectChanged, onSharedEvent } from './native';
import { notify } from './notify';
import { optimistic } from './optimistic';
import { firstOf, staffed } from './tasks';

/** A change shown before the backend has it: laid over the projects until it is saved or refused. */
type Pending = { seq: number; change: (list: Project[]) => Project[] };

/** Changes one project of the list. */
const onProject = (id: string, change: (project: Project) => Project) => (list: Project[]) =>
  list.map((p) => (p.id === id ? change(p) : p));

const onTask = (id: string, change: (task: Task) => Task) => (project: Project) => ({
  ...project,
  tasks: project.tasks.map((t) => (t.id === id ? change(t) : t)),
});

/**
 * A task going in progress with no one on it is the user's (`staffed`): a toast says so, once for a bulk edit.
 */
function saysWhoTookIt(project: Project | undefined, task: Pick<Task, 'status' | 'assignees'>) {
  if (staffed(project, task) !== task)
    notify.info('Assigned to you', 'A task in progress always has someone on it.', { id: 'staffed' });
}

/** The task and its sub-tasks, at any depth. */
function family(tasks: Task[], id: string): Set<string> {
  const ids = new Set([id]);
  for (let grew = true; grew;) {
    grew = false;
    for (const t of tasks) {
      if (t.parentId && ids.has(t.parentId) && !ids.has(t.id)) {
        ids.add(t.id);
        grew = true;
      }
    }
  }
  return ids;
}

/** A placeholder for what the backend is creating; its answer brings the real one. */
const temporaryId = () => `pending-${crypto.randomUUID()}`;

function newService(name: string): Service {
  return {
    id: temporaryId(),
    name: name.trim(),
    repo: null,
    createdAt: Date.now(),
    parentId: null,
    path: null,
    manifest: null,
    workspace: null,
    inspectedAt: null,
    icon: null,
  };
}

/**
 * The project list, loaded once, and every change to it. Changes are optimistic: shown at once, saved, then replaced
 * by the backend's answer; a refused one goes away and a toast says why, with Retry. Each action resolves to whether
 * it was saved.
 */
export function useProjects() {
  // The projects as the backend last gave them, and the changes not saved yet, shown over them.
  const [confirmed, setConfirmed] = useState<Project[] | null>(null);
  const [pending, setPending] = useState<Pending[]>([]);
  const [rail, setRailState] = useState<RailEntry[]>([]);
  // Projects whose logo is being fetched from their website.
  const [loadingIcons, setLoadingIcons] = useState<ReadonlySet<string>>(new Set());
  // Services whose repository is being read.
  const [inspecting, setInspecting] = useState<ReadonlySet<string>>(new Set());
  const seq = useRef(0);
  // The latest change whose answer was taken, by project: an older answer arriving late is left out.
  const answered = useRef(new Map<string, number>());

  const projects = useMemo(
    () => (confirmed && pending.length ? pending.reduce((list, p) => p.change(list), confirmed) : confirmed),
    [confirmed, pending],
  );

  useEffect(() => {
    let current = true;
    api.listProjects().then(
      (list) => current && setConfirmed(list),
      (e: unknown) => {
        if (!current) return;
        setConfirmed([]);
        notify.error('Couldn’t load the projects', e, { id: 'projects' });
      },
    );
    api.projectRail().then(
      (list) => current && setRailState(list),
      () => {},
    );
    return () => {
      current = false;
    };
  }, []);

  /** A project as the backend now has it; a new one (a shared project just joined) is added. */
  function replace(project: Project) {
    upsert(project);
  }

  /** A project created or opened: added to the list unless it was already there. */
  function upsert(project: Project) {
    setConfirmed((list) =>
      list?.some((p) => p.id === project.id)
        ? list.map((p) => (p.id === project.id ? project : p))
        : [...(list ?? []), project],
    );
  }

  /**
   * Shows `change` at once and saves it with `call`, which answers with the project as saved. A refusal takes the
   * change away and says why in a toast, with Retry.
   */
  function mutate(
    projectId: string,
    error: string,
    change: (project: Project) => Project,
    call: () => Promise<Project>,
  ) {
    return mutateList(projectId, error, onProject(projectId, change), call);
  }

  function mutateList(
    projectId: string,
    error: string,
    change: (list: Project[]) => Project[],
    call: () => Promise<Project | null>,
  ) {
    const id = ++seq.current;
    const drop = () => setPending((list) => list.filter((p) => p.seq !== id));
    return optimistic({
      apply: () => setPending((list) => [...list, { seq: id, change }]),
      call,
      commit: (answer) => {
        if (answer && id > (answered.current.get(projectId) ?? 0)) {
          answered.current.set(projectId, id);
          replace(answer);
        }
        drop();
      },
      rollback: drop,
      error,
    });
  }

  /** An action with nothing to show before the answer (a folder to pick, a repository to read). */
  function run(error: string, call: () => Promise<Project | null>) {
    return optimistic({ call, commit: (answer) => answer && upsert(answer), error });
  }

  function stopLoading(projectId: string) {
    setLoadingIcons((ids) => {
      const next = new Set(ids);
      next.delete(projectId);
      return next;
    });
  }

  /** The website's favicon as the project's logo, the logo spinning meanwhile; a failure keeps the current one. */
  async function fetchIcon(projectId: string) {
    setLoadingIcons((ids) => new Set(ids).add(projectId));
    try {
      replace(await api.fetchProjectIcon(projectId));
    } catch {
      // No logo: the current one, or the first letter, stays.
    } finally {
      stopLoading(projectId);
    }
  }

  // An agent changed a board through the boards' MCP server, or a shared board changed on its server.
  useEffect(() => onProjectChanged(replace), []);
  // Removed from a shared project: it goes from the list (its folder stays on disk).
  useEffect(
    () =>
      onSharedEvent((event) => {
        if (event.kind === 'removed') setConfirmed((list) => list?.filter((p) => p.id !== event.projectId) ?? list);
      }),
    [],
  );

  return {
    projects,
    rail,
    /** Arranges the rail (drag and drop, folders): shown at once, then saved; the projects take its order. */
    async setRail(next: RailEntry[]) {
      const before = rail;
      const order = (entries: RailEntry[]) => entries.flatMap((e) => (e.kind === 'project' ? [e.id] : e.projects));
      const sortBy = (entries: RailEntry[]) => {
        const ids = order(entries);
        setConfirmed((list) => (list ? [...list].sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id)) : list));
      };
      await optimistic({
        apply: () => {
          setRailState(next);
          sortBy(next);
        },
        call: () => api.setProjectRail(next),
        commit: setRailState,
        rollback: () => {
          setRailState(before);
          sortBy(before);
        },
        error: 'Couldn’t arrange the projects',
      });
    },
    /** `several`: a plain folder for the clones of several repositories, rather than a new git repository. */
    async createProject(name: string, description: string, several = false): Promise<Project | null> {
      let created: Project | null = null;
      await run(
        'Couldn’t create the project',
        async () => (created = await api.createProject(name, description, several)),
      );
      return created;
    },
    /** A project of a folder picked on this Mac, added to the list unless it was already there. */
    async openProjectFolder(): Promise<Project | null> {
      let opened: Project | null = null;
      await run('Couldn’t open the folder', async () => (opened = await api.openProjectFolder()));
      return opened;
    },
    /** Links the project to its folder's repository; quiet, since it runs on its own. */
    syncProjectRepo: async (projectId: string) => {
      try {
        replace(await api.syncProjectRepo(projectId));
      } catch {
        // Offline or no GitHub account: the project stays as it is.
      }
    },
    updateProject: (id: string, name: string, description: string) =>
      mutate(
        id,
        'Couldn’t rename the project',
        (p) => ({ ...p, name: name.trim() || p.name, description: description.trim() }),
        () => api.updateProject(id, name, description),
      ),
    /** A project as the backend now has it (a shared project just joined is added). */
    replaceProject: replace,
    /** Leaves a shared project: it goes from AVA, its folder stays on disk. */
    leaveShared: (id: string) =>
      mutateList(
        id,
        'Couldn’t leave the shared project',
        (list) => list.filter((p) => p.id !== id),
        async () => {
          await api.leaveShared(id);
          setConfirmed((list) => list?.filter((p) => p.id !== id) ?? null);
          return null;
        },
      ),
    /** Shares a local project: its board moves to the sync server. */
    shareProject: (id: string) => run('Couldn’t share the project', () => api.shareProject(id)),
    deleteProject: (id: string) =>
      mutateList(
        id,
        'Couldn’t delete the project',
        (list) => list.filter((p) => p.id !== id),
        async () => {
          await api.deleteProject(id);
          setConfirmed((list) => list?.filter((p) => p.id !== id) ?? null);
          return null;
        },
      ),
    loadingIcons,
    /**
     * Shows the website at once, saves it, then fetches its logo while the project's logo spins. A rejected address
     * puts the previous website back.
     */
    async setProjectWebsite(projectId: string, url: string | null): Promise<boolean> {
      const website = url?.trim() ? url.trim() : null;
      const shown = website && !website.includes('://') ? `https://${website}/` : website;
      if (website !== null) setLoadingIcons((ids) => new Set(ids).add(projectId));
      const saved = await mutate(
        projectId,
        'Couldn’t save the website',
        (p) => ({ ...p, website: shown, icon: shown === p.website ? p.icon : null }),
        () => api.setProjectWebsite(projectId, website),
      );
      if (!saved || website === null) {
        stopLoading(projectId);
        return saved;
      }
      await fetchIcon(projectId);
      return true;
    },
    setProjectBanner: (projectId: string, banner: Banner | null) =>
      mutate(
        projectId,
        'Couldn’t change the cover',
        (p) => ({ ...p, banner }),
        () => api.setProjectBanner(projectId, banner),
      ),
    setProjectTabs: (projectId: string, layout: ViewLayout | null) =>
      mutate(
        projectId,
        'Couldn’t save the views',
        (p) => ({ ...p, tabLayout: layout }),
        () => api.setProjectTabs(projectId, layout),
      ),
    setProjectAddons: (projectId: string, addons: string[]) =>
      mutate(
        projectId,
        'Couldn’t save the add-ons',
        (p) => ({ ...p, addons }),
        () => api.setProjectAddons(projectId, addons),
      ),
    setProjectLogo: (projectId: string, logo: ServiceIcon | null) =>
      mutate(
        projectId,
        'Couldn’t change the logo',
        (p) => ({ ...p, logo }),
        () => api.setProjectLogo(projectId, logo),
      ),
    /** The worktree the explorer, the Code tab and the terminals work in; null is the project's folder. */
    setWorkspace: (projectId: string, path: string | null) =>
      mutate(
        projectId,
        'Couldn’t switch the session',
        (p) => ({ ...p, workspace: path }),
        () => api.setWorkspace(projectId, path),
      ),
    pickProjectPath: (projectId: string) => run('Couldn’t choose the folder', () => api.pickProjectPath(projectId)),
    /** Follows a GitHub organization, or a GitLab group (`provider` `gitlab` on `host`); null stops. */
    linkOrg: (
      projectId: string,
      login: string | null,
      provider: 'github' | 'gitlab' = 'github',
      host?: string | null,
    ) =>
      mutate(
        projectId,
        login ? 'Couldn’t follow the organization' : 'Couldn’t stop following the organization',
        (p) => ({
          ...p,
          org: login
            ? {
                provider,
                host: provider === 'gitlab' ? (host ?? 'gitlab.com') : null,
                login,
                linkedAt: Date.now(),
                dismissed: [],
              }
            : null,
        }),
        () => api.linkProjectOrg(projectId, login, provider, host),
      ),
    dismissOrgRepos: (projectId: string, names: string[]) =>
      mutate(
        projectId,
        'Couldn’t hide the suggestion',
        (p) => (p.org ? { ...p, org: { ...p.org, dismissed: [...p.org.dismissed, ...names] } } : p),
        () => api.dismissOrgRepos(projectId, names),
      ),
    /** The repository Source control, the branch and Releases follow. */
    setRepoFocus: (projectId: string, serviceId: string | null) =>
      mutate(
        projectId,
        'Couldn’t switch the repository',
        // In a multi-repo session, the member the views follow.
        (p) =>
          p.sessionGroups?.some((g) => g.path === p.workspace)
            ? {
                ...p,
                sessionGroups: p.sessionGroups.map((g) => (g.path === p.workspace ? { ...g, focus: serviceId } : g)),
              }
            : { ...p, repoFocus: serviceId },
        () => api.setRepoFocus(projectId, serviceId),
      ),
    /** Clones a service's repository: the backend's whole error when it fails (shown by `CloneFailures`), else null. */
    cloneService: async (projectId: string, serviceId: string): Promise<string | null> => {
      try {
        replace(await api.cloneService(projectId, serviceId));
        return null;
      } catch (e) {
        return errorMessage(e);
      }
    },
    setProjectFolder: (projectId: string, path: string) =>
      run('Couldn’t change the project’s folder', () => api.setProjectFolder(projectId, path)),
    clearProjectPath: (projectId: string) =>
      mutate(
        projectId,
        'Couldn’t forget the folder',
        (p) => ({ ...p, path: null, workspace: null }),
        () => api.clearProjectPath(projectId),
      ),
    /** Fetches the website's logo again. */
    refreshProjectIcon: (projectId: string) => fetchIcon(projectId),
    addService: (projectId: string, name: string, repoUrl: string) =>
      mutate(
        projectId,
        'Couldn’t add the service',
        (p) => ({ ...p, services: [...p.services, newService(name)] }),
        () => api.addService(projectId, name, repoUrl),
      ),
    inspecting,
    /** Reads the service's repository. `quiet` keeps a failure off the toasts: for automatic reads. */
    async inspectService(projectId: string, serviceId: string, quiet = false): Promise<boolean> {
      setInspecting((ids) => new Set(ids).add(serviceId));
      try {
        replace(await api.inspectService(projectId, serviceId));
        return true;
      } catch (e) {
        if (!quiet) {
          notify.error('Couldn’t read the repository', e, {
            retry: () => api.inspectService(projectId, serviceId).then(replace),
          });
        }
        return false;
      } finally {
        setInspecting((ids) => {
          const next = new Set(ids);
          next.delete(serviceId);
          return next;
        });
      }
    },
    splitService: (projectId: string, serviceId: string, paths: string[]) =>
      run('Couldn’t split the service', () => api.splitService(projectId, serviceId, paths)),
    addServices: (projectId: string, services: NewService[]) =>
      mutate(
        projectId,
        services.length === 1 ? 'Couldn’t add the service' : 'Couldn’t add the services',
        (p) => ({ ...p, services: [...p.services, ...services.map((s) => newService(s.name))] }),
        () => api.addServices(projectId, services),
      ),
    updateService: (projectId: string, serviceId: string, name: string, repoUrl: string) =>
      mutate(
        projectId,
        'Couldn’t save the service',
        (p) => ({ ...p, services: p.services.map((s) => (s.id === serviceId ? { ...s, name: name.trim() } : s)) }),
        () => api.updateService(projectId, serviceId, name, repoUrl),
      ),
    setServiceIcon: (projectId: string, serviceId: string, icon: ServiceIcon | null) =>
      mutate(
        projectId,
        'Couldn’t change the icon',
        (p) => ({ ...p, services: p.services.map((s) => (s.id === serviceId ? { ...s, icon } : s)) }),
        () => api.setServiceIcon(projectId, serviceId, icon),
      ),
    setServiceProperties: (projectId: string, serviceId: string, values: PropertyValues) =>
      mutate(
        projectId,
        'Couldn’t change the service’s properties',
        (p) => ({
          ...p,
          services: p.services.map((s) => (s.id === serviceId ? { ...s, properties: values } : s)),
        }),
        () => api.setServiceProperties(projectId, serviceId, values),
      ),
    removeService: (projectId: string, serviceId: string) =>
      mutate(
        projectId,
        'Couldn’t remove the service',
        (p) => {
          const gone = new Set(
            p.services.filter((s) => s.id === serviceId || s.parentId === serviceId).map((s) => s.id),
          );
          const tasks = p.tasks.map((t) => {
            const serviceIds = t.serviceIds.filter((id) => !gone.has(id));
            return serviceIds.length === t.serviceIds.length
              ? t
              : { ...t, serviceIds, serviceId: serviceIds[0] ?? null };
          });
          return { ...p, services: p.services.filter((s) => !gone.has(s.id)), tasks };
        },
        () => api.removeService(projectId, serviceId),
      ),
    createTask: (projectId: string, task: NewTask) => {
      const project = projects?.find((p) => p.id === projectId);
      saysWhoTookIt(project, { status: task.status ?? firstOf(project, 'todo'), assignees: task.assignees ?? [] });
      return mutate(
        projectId,
        'Couldn’t create the task',
        (p) => {
          const parent = p.tasks.find((t) => t.id === task.parentId);
          const serviceIds = task.serviceId ? [task.serviceId] : (parent?.serviceIds ?? []);
          const created: Task = {
            id: temporaryId(),
            title: task.title.trim(),
            description: task.description ?? '',
            status: task.status ?? firstOf(p, 'todo'),
            type: task.type ?? 'feature',
            tags: task.tags ?? [],
            assignees: task.assignees ?? [],
            size: task.size ?? null,
            number: Math.max(0, ...p.tasks.map((t) => t.number ?? 0)) + 1,
            serviceId: serviceIds[0] ?? null,
            serviceIds,
            parentId: parent?.id ?? null,
            createdAt: Date.now(),
            priority: task.priority ?? null,
            pullRequest: null,
            issue: null,
            version: task.version ?? null,
            due: null,
            properties: task.properties ?? parent?.properties ?? {},
            sprintId: task.sprintId ?? parent?.sprintId ?? null,
          };
          return { ...p, tasks: [...p.tasks, staffed(p, created)] };
        },
        () => api.createTask(projectId, task),
      );
    },
    updateTask: (projectId: string, taskId: string, fields: TaskFields) => {
      const project = projects?.find((p) => p.id === projectId);
      const task = project?.tasks.find((t) => t.id === taskId);
      if (task) saysWhoTookIt(project, { ...task, ...fields });
      return mutate(
        projectId,
        'Couldn’t save the task',
        (p) => onTask(taskId, (t) => staffed(p, { ...t, ...fields, serviceId: fields.serviceIds[0] ?? null }))(p),
        () => api.updateTask(projectId, taskId, fields),
      );
    },
    moveTask: (projectId: string, taskId: string, status: TaskStatus, beforeId: string | null) => {
      const project = projects?.find((p) => p.id === projectId);
      const task = project?.tasks.find((t) => t.id === taskId);
      if (task) saysWhoTookIt(project, { ...task, status });
      return mutate(
        projectId,
        'Couldn’t move the task',
        (p) => {
          const moved = p.tasks.find((t) => t.id === taskId);
          if (!moved) return p;
          const tasks = p.tasks.filter((t) => t.id !== taskId);
          const at = beforeId === null ? -1 : tasks.findIndex((t) => t.id === beforeId);
          tasks.splice(at === -1 ? tasks.length : at, 0, staffed(p, { ...moved, status }));
          return { ...p, tasks };
        },
        () => api.moveTask(projectId, taskId, status, beforeId),
      );
    },
    deleteTask: (projectId: string, taskId: string) =>
      mutate(
        projectId,
        'Couldn’t delete the task',
        (p) => {
          const gone = family(p.tasks, taskId);
          const tasks = p.tasks
            .filter((t) => !gone.has(t.id))
            .map((t) =>
              t.blockedBy?.some((b) => gone.has(b)) ? { ...t, blockedBy: t.blockedBy.filter((b) => !gone.has(b)) } : t,
            );
          return { ...p, tasks };
        },
        () => api.deleteTask(projectId, taskId),
      ),
    addTaskComment: (projectId: string, taskId: string, body: string) =>
      mutate(
        projectId,
        'Couldn’t post the comment',
        onTask(taskId, (t) => ({
          ...t,
          comments: [
            ...(t.comments ?? []),
            { id: temporaryId(), author: 'you', body: body.trim(), createdAt: Date.now() },
          ],
        })),
        () => api.addTaskComment(projectId, taskId, body),
      ),
    deleteTaskComment: (projectId: string, taskId: string, commentId: string) =>
      mutate(
        projectId,
        'Couldn’t delete the comment',
        onTask(taskId, (t) => ({ ...t, comments: (t.comments ?? []).filter((c) => c.id !== commentId) })),
        () => api.deleteTaskComment(projectId, taskId, commentId),
      ),
    saveTaskView: (projectId: string, view: TaskView) =>
      mutate(
        projectId,
        'Couldn’t save the view',
        (p) => {
          const views = p.views ?? [];
          return {
            ...p,
            views: views.some((v) => v.id === view.id)
              ? views.map((v) => (v.id === view.id ? view : v))
              : [...views, view],
          };
        },
        () => api.saveTaskView(projectId, view),
      ),
    deleteTaskView: (projectId: string, viewId: string) =>
      mutate(
        projectId,
        'Couldn’t delete the view',
        (p) => ({ ...p, views: (p.views ?? []).filter((v) => v.id !== viewId) }),
        () => api.deleteTaskView(projectId, viewId),
      ),
    /** Takes a project as the backend now has it (after a change made elsewhere: the team, a bot). */
    replace,
  };
}

export type ProjectActions = ReturnType<typeof useProjects>;
