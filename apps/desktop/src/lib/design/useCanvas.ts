import { useCallback, useEffect, useRef, useState } from 'react';

import { api, errorMessage } from '../api';
import { watchFolder } from '../folderWatch';
import { notify } from '../notify';
import { onCanvasState, onServerStatus } from './events';
import type { CanvasState, Change, DesignServerConfig, NewFrame, ServerStatus } from './types';

/** Rust's answer when the copy the view shows is no longer the one the project's design lives in. */
const MOVED = 'The design changed under you — reopen it.';

/** Whether `next` is older than what is shown: the same root's canvas at a lower revision. */
function isStale(shown: CanvasState | null, next: CanvasState): boolean {
  return shown !== null && shown.root === next.root && next.revision < shown.revision;
}

/**
 * The canvas of the copy the Design view shows (the open session's worktree, else the focused repository). Its state
 * comes from the backend: the answers to the edits, every `ava://design-canvas` event (an agent's batch) and a fresh
 * read when the file changes on disk; a state older than the one shown is dropped. The UI never edits the canvas
 * itself: `apply` asks the backend. A new `copy` (the project after a switch of session or repository) checks where
 * the design is and opens it there when it moved.
 */
export function useCanvas(projectId: string, copy?: unknown) {
  const [state, setState] = useState<CanvasState | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Bumped to open the design again: the copy shown moved.
  const [reload, setReload] = useState(0);
  // The root and file shown, for the events and the edits (which must name it).
  const shown = useRef<{ root: string; file: string } | null>(null);

  useEffect(() => {
    let live = true;
    shown.current = null;
    setState(null);
    setError(null);
    const show = (next: CanvasState) => {
      if (!live || (shown.current !== null && shown.current.root !== next.root)) return;
      shown.current = { root: next.root, file: next.file };
      setError(null);
      setState((prev) => (isStale(prev, next) ? prev : next));
    };
    const failed = (e: unknown) => {
      if (live) setError(errorMessage(e));
    };
    void api.designCanvasOpen(projectId).then(show, failed);
    // Another copy's canvas, or one before the first answer said which copy is shown, is not this view's.
    const off = onCanvasState((next) => {
      if (shown.current?.root === next.root) show(next);
    });
    const unwatch = watchFolder(projectId, (change) => {
      const file = shown.current?.file;
      if (file && change.paths.some((p) => `${change.root}/${p}` === file)) {
        void api.designCanvasRefresh(projectId).then((next) => {
          if (live && shown.current && next.root !== shown.current.root) setReload((n) => n + 1);
          else show(next);
        }, failed);
      }
    });
    return () => {
      live = false;
      off();
      unwatch();
    };
  }, [projectId, reload]);

  // The project changed (a session or a repository was picked): when the design is now elsewhere, it opens there.
  useEffect(() => {
    if (copy === undefined) return;
    let live = true;
    api.designCanvasOpen(projectId).then(
      (next) => {
        if (live && shown.current !== null && shown.current.root !== next.root) setReload((n) => n + 1);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [copy, projectId]);

  /** Runs an edit on the root shown; a refusal is told, a moved design just opens again where it is now. */
  const edit = useCallback(
    async (title: string, run: (root: string) => Promise<CanvasState>): Promise<CanvasState | null> => {
      const root = shown.current?.root;
      if (!root) return null;
      try {
        const next = await run(root);
        if (shown.current?.root === next.root) setState((prev) => (isStale(prev, next) ? prev : next));
        return next;
      } catch (e) {
        if (errorMessage(e) === MOVED) setReload((n) => n + 1);
        else notify.error(title, e);
        return null;
      }
    },
    [],
  );

  /** Applies a batch; the canvas the backend answered with, or null when it was refused. */
  const apply = useCallback(
    (label: string, changes: Change[]) =>
      edit('The change was refused', (root) => api.designCanvasApply(projectId, root, label, changes)),
    [edit, projectId],
  );
  const undo = useCallback(
    () => void edit('Couldn’t undo', (root) => api.designCanvasUndo(projectId, root)),
    [edit, projectId],
  );
  const redo = useCallback(
    () => void edit('Couldn’t redo', (root) => api.designCanvasRedo(projectId, root)),
    [edit, projectId],
  );
  /** Adds a frame (and its twin); the new frames' ids, main first, or none when it was refused. */
  const addFrame = useCallback(
    async (spec: NewFrame): Promise<string[]> => {
      const before = new Set(state?.canvas.pages.flatMap((p) => p.frames.map((f) => f.id)) ?? []);
      const next = await edit('Couldn’t add the frame', (root) => api.designFrameAdd(projectId, root, spec));
      if (!next) return [];
      const frames = new Set(next.canvas.pages.flatMap((p) => p.frames.map((f) => f.id)));
      return next.touched.filter((id) => frames.has(id) && !before.has(id));
    },
    [edit, projectId, state],
  );

  return { state, error, apply, undo, redo, addFrame };
}

/**
 * The design server of the copy the Design view shows: its status (kept current by `ava://design-server`; a restart
 * gives it a new `proxy`, which frames load from), the project's setting, and starting and stopping it. A new `copy`
 * reads the status again, for the folder now shown.
 */
export function useServer(projectId: string, copy?: unknown) {
  const [status, setStatus] = useState<ServerStatus | null>(null);
  const [config, setConfigState] = useState<DesignServerConfig | null>(null);
  // The folder whose server is shown: events of other folders' servers are not this view's.
  const folder = useRef<string | null>(null);
  // Bumped when the project or the copy changes: a reply to a request made before is another view's.
  const epoch = useRef(0);

  useEffect(() => {
    epoch.current += 1;
    const mine = epoch.current;
    const live = () => epoch.current === mine;
    folder.current = null;
    setStatus(null);
    setConfigState(null);
    void api.designServerStatus(projectId).then(
      (next) => {
        if (!live()) return;
        folder.current = next.folder;
        setStatus(next);
      },
      () => {},
    );
    void api.designServerConfig(projectId).then(
      (next) => live() && setConfigState(next),
      () => {},
    );
    const off = onServerStatus((next) => {
      if (live() && next.folder === folder.current) setStatus(next);
    });
    return () => {
      // Late replies of this project are dropped from here on.
      epoch.current += 1;
      off();
    };
  }, [projectId, copy]);

  /** Runs `request` and takes its status unless the view moved on in between. */
  const ask = useCallback((request: Promise<ServerStatus>, failure: string) => {
    const mine = epoch.current;
    request.then(
      (next) => {
        if (epoch.current !== mine) return;
        folder.current = next.folder;
        setStatus(next);
      },
      (e: unknown) => epoch.current === mine && notify.error(failure, e),
    );
  }, []);

  const start = useCallback(() => ask(api.designServerStart(projectId), 'Couldn’t start the server'), [ask, projectId]);
  const stop = useCallback(() => ask(api.designServerStop(projectId), 'Couldn’t stop the server'), [ask, projectId]);
  const setConfig = useCallback(
    (next: DesignServerConfig) => {
      const mine = epoch.current;
      void api.designServerSetConfig(projectId, next).then(
        () => epoch.current === mine && setConfigState(next),
        (e: unknown) => epoch.current === mine && notify.error('Couldn’t save the command', e),
      );
    },
    [projectId],
  );

  return { status, config, start, stop, setConfig };
}
