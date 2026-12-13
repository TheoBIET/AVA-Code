import { getChunks, getOriginalDoc } from '@codemirror/merge';
import type { EditorView } from '@codemirror/view';
import { CheckIcon, GitDiffIcon, GitMergeIcon, MinusIcon, PlusIcon } from '@getnothing/icons';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { type LineChange, type MergeSides, api } from '@/lib/api';
import { useCommand } from '@/lib/commands';
import { parseConflicts, resolveAll } from '@/lib/conflicts';
import { conflictsOf, inMergeEditor, resolveAt } from '@/lib/conflictView';
import { useEditorOptions } from '@/lib/editorOptions';
import { watchFolder } from '@/lib/folderWatch';
import { baseName } from '@/lib/format';
import { chunkLines, selectedChanges } from '@/lib/hunks';
import { locateBlocks, mergeSide, showSideBlocks } from '@/lib/mergeEditor';
import { notify } from '@/lib/notify';
import { focusedEditor } from '@/lib/symbols';
import type { EditorTab } from '@/lib/useEditor';

import { CodeEditor } from './CodeEditor';
import { useOverlay } from './Overlay';
import { SkeletonCode } from './Skeleton';
import { Button } from './ui';

/** Reads again when git's state moves (staging, a commit elsewhere) or the window comes back. */
function useGitVersion(projectId: string): [number, () => void] {
  const [version, setVersion] = useState(0);
  const bump = useCallback(() => setVersion((v) => v + 1), []);
  useEffect(() => watchFolder(projectId, (change) => change.git && bump()), [projectId, bump]);
  useEffect(() => {
    window.addEventListener('focus', bump);
    return () => window.removeEventListener('focus', bump);
  }, [bump]);
  return [version, bump];
}

/** The selected lines of a diff's view, as changes from its original text: what "Stage selected lines" sends. */
export function selectionChanges(view: EditorView): LineChange[] {
  const chunks = getChunks(view.state)?.chunks ?? [];
  const original = getOriginalDoc(view.state);
  const doc = view.state.doc;
  const changes = chunks.map((chunk) => chunkLines(chunk, original, doc));
  const ranges = view.state.selection.ranges.map((range) => {
    const first = doc.lineAt(range.from).number - 1;
    // A selection ending at a line's start leaves that line out.
    const end = doc.lineAt(range.to);
    const last = range.to > range.from && end.from === range.to ? end.number - 1 : end.number;
    return { from: first, to: Math.max(first + 1, last) };
  });
  return selectedChanges(changes, ranges);
}

/**
 * A file's git changes, as VS Code's diff: the staged text against HEAD (read only), the working tree against the
 * index (edited in place: the file's own buffer, ⌘S saves it), or one commit's change to the file. Each change has
 * its buttons (Stage and Revert, or Unstage), and the selected lines stage or unstage on their own.
 */
export function ChangesBody({
  projectId,
  tab,
  text,
  onEdit,
  onOpenFile,
}: {
  projectId: string;
  tab: EditorTab;
  /** The working tree's text (the file's buffer); null for staged changes, a commit, or while it loads. */
  text: string | null;
  onEdit: (text: string) => void;
  onOpenFile: () => void;
}) {
  const file = tab.file ?? '';
  const commit = tab.commit ?? null;
  const staged = Boolean(tab.staged);
  const [sides, setSides] = useState<{ original: string; staged: string | null; read: number } | null>(null);
  const [version, reread] = useGitVersion(projectId);
  useEffect(() => {
    let live = true;
    // A commit: its parent's text against its own. Else HEAD against the index for staged changes, the index against
    // the working tree otherwise.
    const read = commit
      ? Promise.all([api.scmShowAt(projectId, tab.from ?? file, `${commit}^`), api.scmShowAt(projectId, file, commit)])
      : Promise.all([api.scmShow(projectId, file, !staged), staged ? api.scmShow(projectId, file, true) : null]);
    void read.then(
      ([original, other]) => {
        if (!live) return;
        setSides((s) =>
          s?.original === original && s.staged === other ? s : { original, staged: other, read: Date.now() },
        );
      },
      () => live && setSides({ original: '', staged: staged || commit ? '' : null, read: Date.now() }),
    );
    return () => {
      live = false;
    };
  }, [projectId, file, staged, commit, tab.from, version]);
  const view = useRef<EditorView | null>(null);
  const [hasSelection, setHasSelection] = useState(false);

  /** Stages (or unstages) changes of this diff; the sides are read again after. */
  const apply = useCallback(
    async (changes: LineChange[], target: EditorView) => {
      if (changes.length === 0) {
        notify.info('Nothing to stage here', 'Select lines that changed, or use the buttons on a change.');
        return;
      }
      try {
        await api.scmStageChanges(projectId, file, changes, staged ? null : target.state.doc.toString(), staged);
      } catch (error) {
        notify.error(staged ? 'Couldn’t unstage the lines' : 'Couldn’t stage the lines', error);
      }
      reread();
    },
    [projectId, file, staged, reread],
  );
  const applySelection = useCallback(() => {
    const target = view.current;
    if (target) void apply(selectionChanges(target), target);
  }, [apply]);
  useCommand('stageSelectedRanges', () => {
    if (!commit && view.current && focusedEditor() === view.current) applySelection();
  });

  const modified = commit || staged ? (sides?.staged ?? null) : text;
  let controls: 'none' | 'unstage' | 'stage' = staged ? 'unstage' : 'stage';
  if (commit) controls = 'none';
  let note = ' · changes, against what is staged';
  if (staged) note = ' · staged changes, against HEAD';
  if (commit) note = ` · ${commit.slice(0, 7)}${tab.subject ? ` ${tab.subject}` : ''}`;
  return (
    <>
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border px-3 text-[13px]">
        <GitDiffIcon className="size-4 shrink-0 text-muted" />
        <span className="min-w-0 truncate" title={`${file}${note}`}>
          <span className="font-medium">{file}</span>
          <span className="text-muted">{note}</span>
        </span>
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          {!commit && (
            <Button
              variant="ghost"
              disabled={!hasSelection}
              title={staged ? 'Take the selected lines out of the index' : 'Stage only the selected lines'}
              onClick={applySelection}
            >
              {staged ? <MinusIcon /> : <PlusIcon />}
              {staged ? 'Unstage selected lines' : 'Stage selected lines'}
            </Button>
          )}
          <Button variant="ghost" onClick={onOpenFile}>
            Open the file
          </Button>
        </div>
      </div>
      {sides === null || modified === null ? (
        <SkeletonCode label={`Opening the changes to ${baseName(file)}`} />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          <CodeEditor
            key={sides.read}
            path={file}
            text={modified}
            original={sides.original}
            readOnly={staged || commit !== null}
            controls={controls}
            onChunk={(target, change) => void apply([change], target)}
            reveal={null}
            onChange={staged || commit ? () => {} : onEdit}
            onCursor={() => {}}
            onReady={(v) => {
              view.current = v;
            }}
            onSelect={(v) => setHasSelection(v.state.selection.ranges.some((r) => !r.empty))}
          />
        </div>
      )}
    </>
  );
}

/** One side pane of the merge editor: a version of the file, read only, its conflict blocks with Accept arrows. */
function SidePane({
  side,
  label,
  path,
  text,
  blocks,
  onAccept,
  onReady,
}: {
  side: 'current' | 'incoming';
  label: string;
  path: string;
  text: string | null;
  blocks: { index: number; from: number; to: number }[];
  onAccept: (index: number) => void;
  onReady: (view: EditorView | null) => void;
}) {
  const options = useEditorOptions();
  const accept = useRef(onAccept);
  accept.current = onAccept;
  const [extensions] = useState(() => [mergeSide(side, (index) => accept.current(index))]);
  const view = useRef<EditorView | null>(null);
  const key = JSON.stringify(blocks);
  useEffect(() => {
    if (view.current) showSideBlocks(view.current, blocks);
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- the key stands for the blocks
  }, [key]);
  return (
    <section aria-label={side === 'current' ? 'Current' : 'Incoming'} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="flex h-7 shrink-0 items-center gap-1.5 border-b border-border px-3 text-xs">
        <span className={`size-2 shrink-0 rounded-full ${side === 'current' ? 'bg-success' : 'bg-accent'}`} />
        <span className="font-medium">{side === 'current' ? 'Current' : 'Incoming'}</span>
        <span className="truncate font-mono text-[11px] text-faint">{label}</span>
      </header>
      {text === null ? (
        <p className="px-3 py-2 text-xs text-muted">
          {side === 'current'
            ? 'The file is not on this side (deleted or never added).'
            : 'The file is not on this side.'}
        </p>
      ) : (
        <CodeEditor
          path={path}
          text={text}
          readOnly
          reveal={null}
          onChange={() => {}}
          onCursor={() => {}}
          options={options}
          extensions={extensions}
          onReady={(v) => {
            view.current = v;
            if (v) showSideBlocks(v, blocks);
            onReady(v);
          }}
        />
      )}
    </section>
  );
}

/**
 * The 3-way merge editor for a conflicted file: the current side, the result (the file itself, editable, with each
 * conflict's actions) and the incoming side. An arrow on each side's block puts it in the result; Mark resolved saves
 * and stages the file.
 */
export function MergeBody({
  projectId,
  tab,
  text,
  onEdit,
  onSave,
  onOpenFile,
}: {
  projectId: string;
  tab: EditorTab;
  /** The file's buffer: the result. */
  text: string | null;
  onEdit: (text: string) => void;
  /** Saves the file; whether it saved. */
  onSave: () => Promise<boolean>;
  onOpenFile: () => void;
}) {
  const file = tab.file ?? '';
  const { choose } = useOverlay();
  const [sides, setSides] = useState<MergeSides | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [version] = useGitVersion(projectId);
  useEffect(() => {
    let live = true;
    api.scmMergeSides(projectId, file).then(
      (read) => live && setSides(read),
      (e: unknown) => live && setError(String(e)),
    );
    return () => {
      live = false;
    };
  }, [projectId, file, version]);
  const options = useEditorOptions();
  const result = useRef<EditorView | null>(null);
  const [resultExtensions] = useState(() => [inMergeEditor.of(true)]);
  const panes = useRef<{ current: EditorView | null; incoming: EditorView | null }>({ current: null, incoming: null });
  const conflicts = useMemo(() => (text === null ? [] : parseConflicts(text)), [text]);
  // Each conflict's two sides, found in the current and incoming versions of the file.
  const blocks = useMemo(() => {
    const of = (side: 'current' | 'incoming', whole: string | null) => {
      if (whole === null || text === null) return [];
      const found = locateBlocks(
        whole.replace(/\r\n/g, '\n'),
        conflicts.map((c) => text.slice(c[side].from, c[side].to)),
      );
      return found.flatMap((range, index) => (range ? [{ index, ...range }] : []));
    };
    return { current: of('current', sides?.current ?? null), incoming: of('incoming', sides?.incoming ?? null) };
  }, [conflicts, text, sides]);
  const accept = (side: 'current' | 'incoming') => (index: number) => {
    const view = result.current;
    const conflict = view ? conflictsOf(view.state)[index] : undefined;
    if (view && conflict) resolveAt(view, conflict.from, side);
  };
  // The side panes follow the result's scroll, in proportion.
  const loaded = text !== null && sides !== null;
  useEffect(() => {
    const view = result.current;
    if (!view || !loaded) return undefined;
    const scroller = view.scrollDOM;
    const follow = () => {
      const max = scroller.scrollHeight - scroller.clientHeight;
      const ratio = max > 0 ? scroller.scrollTop / max : 0;
      for (const pane of [panes.current.current, panes.current.incoming]) {
        if (!pane) continue;
        const s = pane.scrollDOM;
        s.scrollTop = ratio * (s.scrollHeight - s.clientHeight);
      }
    };
    scroller.addEventListener('scroll', follow, { passive: true });
    return () => scroller.removeEventListener('scroll', follow);
  }, [loaded]);

  async function markResolved() {
    if (conflicts.length > 0) {
      const choice = await choose({
        title: `${baseName(file)} still has ${conflicts.length === 1 ? 'a conflict' : `${conflicts.length} conflicts`}`,
        body: 'The conflict markers are still in the result: git would commit them as they are.',
        choices: [{ id: 'stage', label: 'Mark resolved anyway' }],
      });
      if (choice !== 'stage') return;
    }
    if (!(await onSave())) return;
    try {
      await api.scmStage(projectId, [file]);
      notify.success(`${baseName(file)} is resolved`, 'Staged: commit when the merge is done.');
    } catch (e) {
      notify.error('Couldn’t stage the file', e);
    }
  }

  const left = conflicts.length;
  return (
    <>
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border px-3 text-[13px]">
        <GitMergeIcon className="size-4 shrink-0 text-muted" />
        <span className="min-w-0 truncate">
          <span className="font-medium">{file}</span>
          <span className="text-muted">
            {' · '}
            {left === 0 ? 'no conflicts left' : `${left} conflict${left === 1 ? '' : 's'}`}
          </span>
        </span>
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <Button
            variant="ghost"
            disabled={left === 0 || text === null}
            onClick={() => text !== null && onEdit(resolveAll(text, 'current'))}
          >
            Accept all current
          </Button>
          <Button
            variant="ghost"
            disabled={left === 0 || text === null}
            onClick={() => text !== null && onEdit(resolveAll(text, 'incoming'))}
          >
            Accept all incoming
          </Button>
          <Button variant="ghost" onClick={onOpenFile}>
            Open the file
          </Button>
          <Button
            variant="primary"
            disabled={text === null}
            title={left > 0 ? 'Conflict markers are still in the file' : 'Save and stage the file'}
            onClick={() => void markResolved()}
          >
            <CheckIcon />
            Mark resolved
          </Button>
        </div>
      </div>
      {error && <p className="px-3 py-2 text-xs text-danger">{error}</p>}
      {text === null || sides === null ? (
        <SkeletonCode label={`Opening the merge of ${baseName(file)}`} />
      ) : (
        <div className="grid min-h-0 flex-1 grid-cols-3 divide-x divide-border">
          <SidePane
            side="current"
            label={sides.currentLabel}
            path={file}
            text={sides.current}
            blocks={blocks.current}
            onAccept={accept('current')}
            onReady={(v) => {
              panes.current.current = v;
            }}
          />
          <section aria-label="Result" className="flex min-h-0 min-w-0 flex-1 flex-col">
            <header className="flex h-7 shrink-0 items-center gap-1.5 border-b border-border px-3 text-xs">
              <span className="font-medium">Result</span>
              <span className="truncate text-faint">the file, as it will be committed</span>
            </header>
            <CodeEditor
              path={file}
              text={text}
              reveal={null}
              onChange={onEdit}
              onCursor={() => {}}
              options={options}
              extensions={resultExtensions}
              onReady={(v) => {
                result.current = v;
              }}
            />
          </section>
          <SidePane
            side="incoming"
            label={sides.incomingLabel}
            path={file}
            text={sides.incoming}
            blocks={blocks.incoming}
            onAccept={accept('incoming')}
            onReady={(v) => {
              panes.current.incoming = v;
            }}
          />
        </div>
      )}
    </>
  );
}
