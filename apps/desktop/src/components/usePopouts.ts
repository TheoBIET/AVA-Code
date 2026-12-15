import { useEffect, useRef } from 'react';

import { type Project, type ProjectSessions, api } from '@/lib/api';
import { keep, peek } from '@/lib/cache';
import { native } from '@/lib/native';
import {
  isPopoutRequest,
  onPopoutTitle,
  openPopout,
  openPopouts,
  POPOUT_REQUEST,
  poppedLabel,
  popoutLabel,
  type PopoutRequest,
  type PopoutSpec,
  type PopoutTab,
  type ShownTab,
  syncPopout,
  tabsToShow,
  usePopoutChanges,
} from '@/lib/popout';
import type { EditorTab } from '@/lib/useEditor';

import { chatProcess } from './ChatPane';
import { SESSIONS_CHANGED } from './SessionsView';
import { terminalProcess } from './TerminalPane';

const baseName = (path: string) => path.split('/').filter(Boolean).pop() ?? '';

/**
 * A project's pop-out windows (`lib/popout.ts`): opens a session's terminals and chats, or one of them, in a window of
 * their own, attached to the same processes; their tabs here show where they went. The windows then follow the tabs:
 * one added to the session joins its window once its process runs, one closed leaves it, titles change in both.
 * `root` is the folder on screen. The answer pops out what is asked, false when there is nothing to show there.
 */
export function usePopouts(
  project: Project,
  root: string | null,
  tabs: EditorTab[],
  describe: (path: string, info: { title: string }) => void,
): (request: PopoutRequest) => boolean {
  const changes = usePopoutChanges();

  const shownTab = (tab: EditorTab): ShownTab | null => {
    // The dev server's log stays with the Design view, which opens it here.
    if ((tab.kind !== 'terminal' && tab.kind !== 'chat') || tab.designServer) return null;
    return {
      path: tab.path,
      kind: tab.kind,
      title: tab.title ?? (tab.kind === 'chat' ? 'Chat' : 'Terminal'),
      agent: tab.agent ?? null,
      workspace: tab.workspace ?? project.path ?? null,
      process: tab.kind === 'chat' ? chatProcess(tab.path.slice('chat:'.length)) : terminalProcess(tab.path),
      conversation: tab.conversation ?? null,
      member: tab.member ?? null,
    };
  };
  const all = () => tabs.map(shownTab).filter((t): t is ShownTab => t !== null);
  const sessionAt = (folder: string | null) =>
    (peek<ProjectSessions>(`sessions:${project.id}`)?.sessions ?? []).find((s) => s.path === folder) ?? null;

  /** What the window of one tab shows. */
  const ofTab = (label: string, tab: PopoutTab | undefined): PopoutSpec | null => {
    if (!tab) return null;
    const session = sessionAt(tab.workspace);
    return {
      label,
      title: tab.title,
      projectId: project.id,
      folder: null,
      session: session?.path ?? null,
      branch: session?.branch ?? null,
      agent: tab.agent,
      tabs: [tab],
    };
  };
  /** What a session's window shows: the terminals and chats of its folder. */
  const ofSession = (label: string, folder: string, shown: PopoutTab[]): PopoutSpec => {
    const session = sessionAt(folder);
    return {
      label,
      title: session?.name ?? (folder === project.path ? project.name : baseName(folder)),
      projectId: project.id,
      folder,
      session: session?.path ?? null,
      branch: session?.branch ?? null,
      agent: session?.agent ?? shown.find((t) => t.agent)?.agent ?? null,
      tabs: shown,
    };
  };

  function popOut(request: PopoutRequest): boolean {
    if (request.tab) {
      const [tab] = tabsToShow(
        all().filter((t) => t.path === request.tab),
        [],
        native,
      );
      const spec = ofTab(popoutLabel('tab', request.tab), tab);
      if (!spec) return false;
      void openPopout(spec);
      return true;
    }
    const folder = request.session ?? root;
    if (!folder) return false;
    const label = popoutLabel('session', folder);
    const before = openPopouts(project.id).find((p) => p.label === label)?.tabs ?? [];
    const shown = tabsToShow(
      all().filter((t) => t.workspace === folder),
      before,
      native,
    );
    if (!shown.length) return false;
    void openPopout(ofSession(label, folder, shown));
    return true;
  }

  /** Brings the open windows up to date with the tabs. */
  function follow() {
    for (const spec of openPopouts(project.id)) {
      // A tab moved to another window is that window's.
      const mine = all().filter((t) => (poppedLabel(t.path) ?? spec.label) === spec.label);
      if (spec.folder === null) {
        const path = spec.tabs[0]?.path;
        const [tab] = tabsToShow(
          mine.filter((t) => t.path === path),
          spec.tabs,
          native,
        );
        syncPopout(spec.label, ofTab(spec.label, tab));
      } else {
        const folder = spec.folder;
        const shown = tabsToShow(
          mine.filter((t) => t.workspace === folder),
          spec.tabs,
          native,
        );
        syncPopout(spec.label, ofSession(spec.label, folder, shown));
      }
    }
  }

  const latest = useRef({ popOut, follow, describe });
  latest.current = { popOut, follow, describe };

  useEffect(() => latest.current.follow(), [tabs, changes]);

  useEffect(() => {
    const onRequest = (e: Event) => {
      if (!(e instanceof CustomEvent) || !isPopoutRequest(e.detail) || e.detail.projectId !== project.id) return;
      if (latest.current.popOut(e.detail)) e.preventDefault();
    };
    // A session renamed: its window's title follows.
    const onSessions = (e: Event) => {
      if (!(e instanceof CustomEvent) || e.detail !== project.id || !openPopouts(project.id).length) return;
      api.projectSessions(project.id).then(
        (data) => {
          keep(`sessions:${project.id}`, data);
          latest.current.follow();
        },
        () => {},
      );
    };
    window.addEventListener(POPOUT_REQUEST, onRequest);
    window.addEventListener(SESSIONS_CHANGED, onSessions);
    // What a program in a pop-out window calls its terminal: the tab here is the one that keeps it.
    const offTitles = onPopoutTitle((path, title) => latest.current.describe(path, { title }));
    return () => {
      window.removeEventListener(POPOUT_REQUEST, onRequest);
      window.removeEventListener(SESSIONS_CHANGED, onSessions);
      offTitles();
    };
  }, [project.id]);

  return popOut;
}
