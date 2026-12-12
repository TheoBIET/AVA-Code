import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { api } from '../api';
import { watchFolder } from '../folderWatch';
import { notify } from '../notify';
import { rootOfFile } from './activity';
import { onDesignState } from './events';
import { isStale, ownMaps, shareNodes } from './share';
import { DESIGN_MOVED, NO_DESIGN_YET, type Change, type DesignFile, type DesignState } from './types';

const DEFAULT_FILE = 'design/app.design.json';

function message(e: unknown): string {
  if (typeof e === 'string') return e;
  return e instanceof Error ? e.message : String(e);
}

/**
 * A project's design file: its state (the whole document, kept current by the backend's `ava://design` events),
 * whether the file does not exist yet, and the edits. The UI never applies a change itself: `apply` asks the backend
 * and the new state comes back as an event. `requested` is a project-relative file; none opens `design/app.design.json`,
 * or the first design file when that one does not exist. `files` and `setFile` serve the file picker.
 */
export function useDesign(projectId: string, requested: string | null = null, copy?: unknown) {
  // Both are stored with the project they belong to and ignored once `projectId` moves on, so a late list or a choice
  // from the previous project never leaks into this one.
  const [listed, setListed] = useState<{ projectId: string; files: DesignFile[] } | null>(null);
  const [choice, setChoice] = useState<{ projectId: string; file: string | null } | null>(null);
  const files = useMemo(() => (listed?.projectId === projectId ? listed.files : []), [listed, projectId]);
  const picked = choice?.projectId === projectId ? choice.file : null;
  const setFile = useCallback((next: string | null) => setChoice({ projectId, file: next }), [projectId]);
  const file = picked ?? requested;
  const [state, setState] = useState<DesignState | null>(null);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Bumped to open the file again: a hand edit found the view's copy of the project had moved.
  const [reload, setReload] = useState(0);
  // The absolute path of the file the view means, from the backend even before the file exists: events and the folder
  // watcher's changes are matched against it, so an agent's first drawing shows as it lands.
  const path = useRef<string | null>(null);
  const known = useRef<DesignFile[]>([]);
  useEffect(() => {
    known.current = files;
  }, [files]);

  const refreshFiles = useCallback(() => {
    api.designFiles(projectId).then(
      (found) => setListed({ projectId, files: found }),
      () => setListed({ projectId, files: [] }),
    );
  }, [projectId]);
  useEffect(() => {
    refreshFiles();
  }, [refreshFiles]);
  // Without a choice, the default file; when it does not exist but others do, the first of them.
  useEffect(() => {
    if (file === null && files.length > 0 && !files.some((f) => f.relative === DEFAULT_FILE))
      setFile(files[0]?.relative ?? null);
  }, [file, files, setFile]);

  useEffect(() => {
    let live = true;
    setState(null);
    setMissing(false);
    setError(null);
    path.current = null;
    const show = (next: DesignState) => {
      if (!live || (path.current !== null && path.current !== next.file)) return;
      path.current = next.file;
      setMissing(false);
      setError(null);
      // A late answer older than what is shown is dropped. Nodes a batch left alone keep their objects, so the canvas
      // redraws only what changed.
      setState((prev) =>
        isStale(prev, next) ? prev : { ...next, doc: shareNodes(prev?.doc ?? null, ownMaps(next.doc)) },
      );
    };
    const failed = (e: unknown) => {
      if (!live) return;
      if (message(e) === NO_DESIGN_YET) {
        setState(null);
        setMissing(true);
      } else setError(message(e));
    };
    // The view's copy moved while asking (a session or a repository was picked and the backend stored it in between):
    // the design opens again there, instead of showing the old copy or nothing.
    const reopen = () => live && setReload((n) => n + 1);
    const answered = (next: DesignState) => {
      if (live && path.current !== null && path.current !== next.file) reopen();
      else show(next);
    };
    // A design file of this copy the picker does not list yet (an agent made it) has the list read again.
    const unlisted = (absolute: string) => {
      const root = path.current ? rootOfFile(path.current) : null;
      if (root === null || rootOfFile(absolute) !== root) return false;
      return !known.current.some((f) => `${root}/${f.relative}` === absolute);
    };
    api.designPath(projectId, file).then(
      (absolute) => {
        if (!live) return;
        if (path.current === null) path.current = absolute;
        else if (path.current !== absolute) reopen();
      },
      () => {},
    );
    api.designOpen(projectId, file).then(answered, failed);
    const off = onDesignState((next) => {
      if (next.file === path.current) show(next);
      if (unlisted(next.file)) refreshFiles();
    });
    const unwatch = watchFolder(projectId, (change) => {
      const hits = change.paths.map((p) => `${change.root}/${p}`);
      if (path.current !== null && hits.includes(path.current))
        api.designRefresh(projectId, file).then(answered, failed);
      if (hits.some(unlisted)) refreshFiles();
    });
    return () => {
      live = false;
      off();
      unwatch();
    };
  }, [projectId, file, reload, refreshFiles]);

  // A new `copy` (the project as the app stores it: a switch of session or repository the backend has now stored)
  // checks where the design is; when that is another copy than the one shown, the design opens again there.
  useEffect(() => {
    if (copy === undefined) return;
    let live = true;
    api.designPath(projectId, file).then(
      (absolute) => {
        if (live && path.current !== null && path.current !== absolute) setReload((n) => n + 1);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [copy, projectId, file]);

  /**
   * Runs a hand edit with the file the view shows; a refusal is told. When the view's copy moved, the design just
   * opens again there, without a word: the edit was meant for a copy no longer shown.
   */
  const edit = useCallback(async (title: string, run: (expected: string) => Promise<DesignState>) => {
    try {
      await run(path.current ?? '');
      return true;
    } catch (e) {
      if (message(e) === DESIGN_MOVED) setReload((n) => n + 1);
      else notify.error(title, message(e));
      return false;
    }
  }, []);
  const apply = useCallback(
    (label: string, changes: Change[]) =>
      edit('The change was refused', (expected) => api.designApply(projectId, file, expected, label, changes)),
    [edit, projectId, file],
  );
  const undo = useCallback(
    () => void edit('Couldn’t undo', (expected) => api.designUndo(projectId, file, expected)),
    [edit, projectId, file],
  );
  const redo = useCallback(
    () => void edit('Couldn’t redo', (expected) => api.designRedo(projectId, file, expected)),
    [edit, projectId, file],
  );
  const create = useCallback(
    async (name: string) => {
      try {
        const created = await api.designCreate(projectId, name);
        refreshFiles();
        setFile(created.relative);
      } catch (e) {
        notify.error('Could not create the design', message(e));
      }
    },
    [projectId, refreshFiles, setFile],
  );

  return { state, missing, error, apply, undo, redo, create, files, setFile };
}
