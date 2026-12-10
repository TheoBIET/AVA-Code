import { useEffect, useState } from 'react';

import {
  api,
  type Banner,
  errorMessage,
  type NewService,
  type NewTask,
  type Project,
  type ServiceIcon,
  type TaskFields,
  type TaskView,
  type TaskStatus,
  type RailEntry,
} from './api';
import { onProjectChanged, onSharedEvent } from './native';

/** The project list, loaded once, and every change to it. Each action resolves to whether it succeeded. */
export function useProjects() {
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [rail, setRailState] = useState<RailEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  // Projects whose logo is being fetched from their website.
  const [loadingIcons, setLoadingIcons] = useState<ReadonlySet<string>>(new Set());
  // Services whose repository is being read.
  const [inspecting, setInspecting] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    let current = true;
    api.listProjects().then(
      (list) => current && setProjects(list),
      (e: unknown) => current && setError(errorMessage(e)),
    );
    api.projectRail().then(
      (list) => current && setRailState(list),
      () => {},
    );
    return () => {
      current = false;
    };
  }, []);

  async function run(action: () => Promise<void>): Promise<boolean> {
    try {
      setError(null);
      await action();
      return true;
    } catch (e) {
      setError(errorMessage(e));
      return false;
    }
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

  /** A project as the backend now has it; a new one (a shared project just joined) is added. */
  function replace(project: Project) {
    setProjects((list) => {
      if (!list) return [project];
      return list.some((p) => p.id === project.id)
        ? list.map((p) => (p.id === project.id ? project : p))
        : [...list, project];
    });
  }

  // An agent changed a board through the boards' MCP server, or a shared board changed on its server.
  useEffect(() => onProjectChanged(replace), []);
  // Removed from a shared project: it goes from the list (its folder stays on disk).
  useEffect(
    () =>
      onSharedEvent((event) => {
        if (event.kind === 'removed') setProjects((list) => list?.filter((p) => p.id !== event.projectId) ?? list);
      }),
    [],
  );

  return {
    projects,
    rail,
    /** Arranges the rail (drag and drop, folders): shown at once, then saved; the projects take its order. */
    async setRail(next: RailEntry[]) {
      setRailState(next);
      const order = next.flatMap((e) => (e.kind === 'project' ? [e.id] : e.projects));
      setProjects((list) => (list ? [...list].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id)) : list));
      await run(async () => setRailState(await api.setProjectRail(next)));
    },
    error,
    dismissError: () => setError(null),
    async createProject(name: string, description: string): Promise<Project | null> {
      let created: Project | null = null;
      await run(async () => {
        const project = await api.createProject(name, description);
        created = project;
        setProjects((list) => [...(list ?? []), project]);
      });
      return created;
    },
    /** A project of a folder picked on this Mac, added to the list unless it was already there. */
    async openProjectFolder(): Promise<Project | null> {
      let opened: Project | null = null;
      await run(async () => {
        const project = await api.openProjectFolder();
        if (!project) return;
        opened = project;
        setProjects((list) =>
          list?.some((p) => p.id === project.id)
            ? list.map((p) => (p.id === project.id ? project : p))
            : [...(list ?? []), project],
        );
      });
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
      run(async () => replace(await api.updateProject(id, name, description))),
    /** A project as the backend now has it (a shared project just joined is added). */
    replaceProject: replace,
    /** Leaves a shared project: it goes from AVA, its folder stays on disk. */
    leaveShared: (id: string) =>
      run(async () => {
        await api.leaveShared(id);
        setProjects((list) => list?.filter((p) => p.id !== id) ?? null);
      }),
    /** Shares a local project: its board moves to the sync server. */
    shareProject: (id: string) => run(async () => replace(await api.shareProject(id))),
    deleteProject: (id: string) =>
      run(async () => {
        await api.deleteProject(id);
        setProjects((list) => list?.filter((p) => p.id !== id) ?? null);
      }),
    loadingIcons,
    /**
     * Shows the website at once, saves it, then fetches its logo while the project's logo spins. A rejected address
     * puts the previous website back.
     */
    async setProjectWebsite(projectId: string, url: string | null): Promise<boolean> {
      const before = projects?.find((p) => p.id === projectId);
      if (!before) return false;
      const website = url?.trim() ? url.trim() : null;
      const shown = website && !website.includes('://') ? `https://${website}/` : website;
      replace({ ...before, website: shown, icon: shown === before.website ? before.icon : null });
      if (website !== null) setLoadingIcons((ids) => new Set(ids).add(projectId));
      const saved = await run(async () => replace(await api.setProjectWebsite(projectId, website)));
      if (!saved) {
        replace(before);
        stopLoading(projectId);
        return false;
      }
      if (website === null) return true;
      await fetchIcon(projectId);
      return true;
    },
    /** Optimistic: the cover changes at once and comes back if saving fails. */
    async setProjectBanner(projectId: string, banner: Banner | null) {
      const before = projects?.find((p) => p.id === projectId);
      if (!before) return;
      replace({ ...before, banner });
      const saved = await run(async () => replace(await api.setProjectBanner(projectId, banner)));
      if (!saved) replace(before);
    },
    /** The worktree the explorer, the Code tab and the terminals work in; null is the project's folder. */
    setWorkspace: (projectId: string, path: string | null) =>
      run(async () => replace(await api.setWorkspace(projectId, path))),
    pickProjectPath: (projectId: string) => run(async () => replace(await api.pickProjectPath(projectId))),
    clearProjectPath: (projectId: string) => run(async () => replace(await api.clearProjectPath(projectId))),
    /** Fetches the website's logo again. */
    refreshProjectIcon: (projectId: string) => fetchIcon(projectId),
    addService: (projectId: string, name: string, repoUrl: string) =>
      run(async () => replace(await api.addService(projectId, name, repoUrl))),
    inspecting,
    /** Reads the service's repository. `quiet` keeps a failure off the error toast: for automatic reads. */
    async inspectService(projectId: string, serviceId: string, quiet = false): Promise<boolean> {
      setInspecting((ids) => new Set(ids).add(serviceId));
      try {
        replace(await api.inspectService(projectId, serviceId));
        return true;
      } catch (e) {
        if (!quiet) setError(errorMessage(e));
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
      run(async () => replace(await api.splitService(projectId, serviceId, paths))),
    addServices: (projectId: string, services: NewService[]) =>
      run(async () => replace(await api.addServices(projectId, services))),
    updateService: (projectId: string, serviceId: string, name: string, repoUrl: string) =>
      run(async () => replace(await api.updateService(projectId, serviceId, name, repoUrl))),
    setServiceIcon: (projectId: string, serviceId: string, icon: ServiceIcon | null) =>
      run(async () => replace(await api.setServiceIcon(projectId, serviceId, icon))),
    removeService: (projectId: string, serviceId: string) =>
      run(async () => replace(await api.removeService(projectId, serviceId))),
    createTask: (projectId: string, task: NewTask) => run(async () => replace(await api.createTask(projectId, task))),
    updateTask: (projectId: string, taskId: string, fields: TaskFields) =>
      run(async () => replace(await api.updateTask(projectId, taskId, fields))),
    moveTask: (projectId: string, taskId: string, status: TaskStatus, beforeId: string | null) =>
      run(async () => replace(await api.moveTask(projectId, taskId, status, beforeId))),
    deleteTask: (projectId: string, taskId: string) =>
      run(async () => replace(await api.deleteTask(projectId, taskId))),
    addTaskComment: (projectId: string, taskId: string, body: string) =>
      run(async () => replace(await api.addTaskComment(projectId, taskId, body))),
    deleteTaskComment: (projectId: string, taskId: string, commentId: string) =>
      run(async () => replace(await api.deleteTaskComment(projectId, taskId, commentId))),
    saveTaskView: (projectId: string, view: TaskView) =>
      run(async () => replace(await api.saveTaskView(projectId, view))),
    deleteTaskView: (projectId: string, viewId: string) =>
      run(async () => replace(await api.deleteTaskView(projectId, viewId))),
    /** Takes a project as the backend now has it (after a change made elsewhere: the team, a bot). */
    replace,
  };
}

export type ProjectActions = ReturnType<typeof useProjects>;
