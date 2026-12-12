import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { api } from '../api';
import { watchFolder } from '../folderWatch';
import { notify } from '../notify';
import { onDesignState } from './events';
import { shareNodes } from './share';
import { NO_DESIGN_YET, type Change, type DesignFile, type DesignState } from './types';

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
export function useDesign(projectId: string, requested: string | null = null) {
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
  // The absolute path of the open file, to match events against; revisions restart when a file is recreated, so any
  // revision of another file or of a new life of this one is accepted.
  const path = useRef<string | null>(null);
  const relative = useRef<string | null>(null);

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
    relative.current = file;
    const show = (next: DesignState) => {
      if (!live) return;
      path.current = next.file;
      relative.current = next.relative;
      setMissing(false);
      setError(null);
      // Nodes a batch left alone keep their objects, so the canvas redraws only what changed.
      setState((prev) => ({ ...next, doc: shareNodes(prev?.doc ?? null, next.doc) }));
    };
    api.designOpen(projectId, file).then(show, (e) => {
      if (!live) return;
      if (message(e) === NO_DESIGN_YET) setMissing(true);
      else setError(message(e));
    });
    const off = onDesignState((next) => {
      if (path.current === next.file) show(next);
    });
    const unwatch = watchFolder(projectId, (change) => {
      const rel = relative.current ?? file ?? DEFAULT_FILE;
      if (change.paths.includes(rel)) {
        api.designRefresh(projectId, file).then(show, (e) => {
          if (!live) return;
          if (message(e) === NO_DESIGN_YET) {
            setState(null);
            setMissing(true);
          } else setError(message(e));
        });
      }
    });
    return () => {
      live = false;
      off();
      unwatch();
    };
  }, [projectId, file]);

  const apply = useCallback(
    async (label: string, changes: Change[]) => {
      try {
        await api.designApply(projectId, file, label, changes);
        return true;
      } catch (e) {
        notify.error('The change was refused', message(e));
        return false;
      }
    },
    [projectId, file],
  );
  const undo = useCallback(() => void api.designUndo(projectId, file).catch(() => {}), [projectId, file]);
  const redo = useCallback(() => void api.designRedo(projectId, file).catch(() => {}), [projectId, file]);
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
