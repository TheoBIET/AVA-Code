import type { EditorView } from '@codemirror/view';
import { ArrowSquareOutIcon } from '@getnothing/icons';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import {
  api,
  errorMessage,
  type FileTexts,
  type PullDiscussion,
  type PullFile,
  type PullFiles,
  type PullView,
  type ReviewThread,
} from '@/lib/api';
import { openExternal } from '@/lib/externalLinks';
import { inHunks, mayComment, openThreads, splitPath, threadsOf } from '@/lib/pullReview';
import { newPlaceOf, oldLineOf, reviewThreads, setThreadSlots, type ThreadSlot } from '@/lib/reviewThreads';

import { CodeEditor } from '../CodeEditor';
import { SkeletonList } from '../Skeleton';
import { IconButton } from '../ui';
import { Composer, ThreadCard } from './PullThread';

const STATUS: Record<PullFile['status'], { letter: string; tone: string; word: string }> = {
  added: { letter: 'A', tone: 'text-success', word: 'Added' },
  modified: { letter: 'M', tone: 'text-warning', word: 'Modified' },
  removed: { letter: 'D', tone: 'text-danger', word: 'Deleted' },
  renamed: { letter: 'R', tone: 'text-accent-text', word: 'Renamed' },
};

/** The page of a file at the head commit, on GitHub or GitLab. */
function fileUrl(pull: PullView, files: PullFiles, file: PullFile): string {
  return pull.provider === 'gitlab'
    ? `${pull.url.replace(/\/-\/merge_requests\/.*/, '')}/-/blob/${files.headSha}/${file.path}`
    : `https://github.com/${pull.owner}/${pull.repo}/blob/${files.headSha}/${file.path}`;
}

/**
 * The Files tab: the changed files on the left (their status, size and open threads), the chosen one's diff on the
 * right in the Code tab's diff view, its threads under their lines; a click in the gutter starts one.
 */
export function PullFilesTab({
  pull,
  projectId,
  files,
  discussion,
  onDiscussion,
}: {
  pull: PullView;
  projectId: string | null;
  files: PullFiles | null;
  discussion: PullDiscussion | null;
  onDiscussion: (next: PullDiscussion) => void;
}) {
  const [chosen, setChosen] = useState<string | null>(null);
  if (!files) return <SkeletonList rows={6} label="Reading the changed files" />;
  if (files.files.length === 0) return <p className="text-muted">No file changed.</p>;
  const file = files.files.find((f) => f.path === chosen) ?? files.files[0];
  const threads = discussion?.threads ?? [];
  return (
    <div className="flex min-h-0 flex-1 gap-3">
      <ul aria-label="Changed files" className="flex w-60 shrink-0 flex-col gap-px overflow-y-auto pr-1">
        {files.files.map((f) => {
          const { folder, name } = splitPath(f.path);
          const status = STATUS[f.status];
          const open = openThreads(threadsOf(threads, f.path, f.previousPath));
          return (
            <li key={f.path}>
              <button
                type="button"
                aria-current={f.path === file?.path}
                title={`${status.word}: ${f.previousPath ? `${f.previousPath} → ` : ''}${f.path}`}
                onClick={() => setChosen(f.path)}
                className="flex w-full min-w-0 items-center gap-1.5 rounded px-1.5 py-1 text-left text-xs hover:bg-hover aria-[current=true]:bg-selected"
              >
                <span className={`w-3 shrink-0 font-mono text-[11px] font-semibold ${status.tone}`}>
                  {status.letter}
                </span>
                <span className="min-w-0 flex-1 truncate">
                  <span className="text-foreground">{name}</span>
                  {folder && <span className="ml-1 text-faint">{folder}</span>}
                </span>
                {open > 0 && (
                  <span className="shrink-0 rounded-chip bg-accent/14 px-1 text-[10.5px] text-accent-text">{open}</span>
                )}
                <span className="num shrink-0 text-[10.5px]">
                  <span className="text-success">+{f.additions}</span>{' '}
                  <span className="text-danger">−{f.deletions}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {file && (
        <section aria-label={file.path} className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
          <header className="flex min-w-0 items-center gap-2 text-xs">
            <span className={`font-mono font-semibold ${STATUS[file.status].tone}`}>{STATUS[file.status].letter}</span>
            <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-foreground">
              {file.previousPath ? `${file.previousPath} → ` : ''}
              {file.path}
            </span>
            <IconButton
              label={`Open on ${pull.provider === 'gitlab' ? 'GitLab' : 'GitHub'}`}
              size="sm"
              onClick={() => void openExternal(fileUrl(pull, files, file))}
            >
              <ArrowSquareOutIcon />
            </IconButton>
          </header>
          <FileDiff
            key={`${file.path}@${files.headSha}`}
            pull={pull}
            projectId={projectId}
            files={files}
            file={file}
            threads={threadsOf(threads, file.path, file.previousPath)}
            onDiscussion={onDiscussion}
          />
        </section>
      )}
    </div>
  );
}

function FileDiff({
  pull,
  projectId,
  files,
  file,
  threads,
  onDiscussion,
}: {
  pull: PullView;
  projectId: string | null;
  files: PullFiles;
  file: PullFile;
  threads: ReviewThread[];
  onDiscussion: (next: PullDiscussion) => void;
}) {
  const [texts, setTexts] = useState<FileTexts | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<EditorView | null>(null);
  const [draft, setDraft] = useState<number | null>(null);
  const [hosts, setHosts] = useState<Record<string, HTMLElement>>({});
  // The gutter reads the latest of these.
  const latest = useRef<{ file: PullFile; provider: PullView['provider']; marked: ReadonlySet<number> }>({
    file,
    provider: pull.provider,
    marked: new Set(),
  });

  useEffect(() => {
    let live = true;
    api.pullFileTexts(pull.url, file, files.baseSha, files.headSha).then(
      (t) => live && setTexts(t),
      (e: unknown) => live && setError(errorMessage(e)),
    );
    return () => {
      live = false;
    };
  }, [pull.url, file, files.baseSha, files.headSha]);

  const extension = useMemo(
    () =>
      reviewThreads(
        {
          mount: (key, element) => setHosts((h) => (h[key] === element ? h : { ...h, [key]: element })),
          unmount: (key, element) =>
            setHosts((h) => {
              if (h[key] !== element) return h;
              const next = { ...h };
              delete next[key];
              return next;
            }),
        },
        {
          canComment: (line) => {
            const { provider, file } = latest.current;
            // A deleted file shows its old text: GitHub takes comments on the removed lines of its hunks.
            if (file.status === 'removed') return provider === 'gitlab' || inHunks(file.hunks, line, 'old');
            return mayComment(provider, file.hunks, line);
          },
          marked: () => latest.current.marked,
          onAdd: (line) => setDraft(line),
        },
      ),
    [],
  );

  // Each thread's place in the new text; those without one (outdated, or out of the text) are listed above.
  const placed = useMemo(() => {
    const slots: (ThreadSlot & { thread: ReviewThread | null })[] = [];
    const loose: ReviewThread[] = [];
    if (!view) return { slots, loose };
    const lines = view.state.doc.lines;
    const removed = file.status === 'removed';
    for (const thread of threads) {
      if (thread.outdated) {
        loose.push(thread);
        continue;
      }
      if (removed) {
        // The old text is the one shown.
        const line = thread.oldLine ?? thread.line;
        if (line !== null && line <= lines) slots.push({ key: thread.id, line, before: false, thread });
        else loose.push(thread);
        continue;
      }
      if (thread.line !== null && thread.line <= lines) {
        slots.push({ key: thread.id, line: thread.line, before: false, thread });
        continue;
      }
      const place = thread.oldLine !== null ? newPlaceOf(view.state, thread.oldLine) : null;
      if (place) slots.push({ key: thread.id, ...place, thread });
      else loose.push(thread);
    }
    if (draft !== null) slots.push({ key: `new:${draft}`, line: draft, before: false, thread: null });
    return { slots, loose };
  }, [view, threads, draft, file.status]);

  latest.current = {
    file,
    provider: pull.provider,
    marked: new Set(placed.slots.filter((s) => s.thread && !s.before).map((s) => s.line)),
  };

  useEffect(() => {
    view?.dispatch({
      effects: setThreadSlots.of(placed.slots.map(({ key, line, before }) => ({ key, line, before }))),
    });
  }, [view, placed]);

  // A thread grows (a reply typed, one opened): the editor measures its lines again.
  useEffect(() => {
    if (!view) return;
    const observer = new ResizeObserver(() => view.requestMeasure());
    for (const element of Object.values(hosts)) observer.observe(element);
    return () => observer.disconnect();
  }, [view, hosts]);

  if (error) return <p className="text-danger">{error}</p>;
  if (!texts) return <SkeletonList rows={8} label={`Reading ${file.path}`} />;
  if (texts.binary) return <p className="text-muted">A binary file: nothing to show here.</p>;
  if (texts.tooLarge) return <p className="text-muted">Too large to show here: open it on the site.</p>;

  async function start(line: number, body: string) {
    if (!view) return;
    const removed = file.status === 'removed';
    const next = await api.pullThreadStart(
      pull.url,
      {
        path: file.path,
        oldPath: file.previousPath,
        line: removed ? null : line,
        // GitLab anchors an unchanged line by both its lines; a removed file's lines are the old text's.
        oldLine: removed ? line : oldLineOf(view.state, line),
        baseSha: files.baseSha,
        headSha: files.headSha,
        startSha: files.startSha,
      },
      body,
    );
    onDiscussion(next);
    setDraft(null);
  }

  const removed = file.status === 'removed';
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      {placed.loose.length > 0 && (
        <div className="flex max-h-48 flex-col gap-2 overflow-y-auto">
          {placed.loose.map((t) => (
            <ThreadCard key={t.id} pull={pull} projectId={projectId} thread={t} onDiscussion={onDiscussion} />
          ))}
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-hidden rounded-plate shadow-[inset_0_0_0_1px_var(--color-border)]">
        <CodeEditor
          path={file.path}
          text={removed ? (texts.before ?? '') : (texts.after ?? '')}
          original={removed ? undefined : (texts.before ?? '')}
          controls="none"
          readOnly
          reveal={null}
          onChange={() => {}}
          onCursor={() => {}}
          onReady={setView}
          extensions={[extension]}
        />
      </div>
      {placed.slots.map(({ key, line, thread }) => {
        const host = hosts[key];
        if (!host) return null;
        return createPortal(
          thread ? (
            <ThreadCard pull={pull} projectId={projectId} thread={thread} onDiscussion={onDiscussion} />
          ) : (
            <Composer
              label={`Comment on line ${line}`}
              placeholder={`Comment on line ${line}…`}
              onCancel={() => setDraft(null)}
              send={(body) => start(line, body)}
            />
          ),
          host,
          key,
        );
      })}
    </div>
  );
}
