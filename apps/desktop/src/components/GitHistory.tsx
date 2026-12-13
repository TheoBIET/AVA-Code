import { CaretRightIcon, CloudIcon, GitBranchIcon, TagIcon } from '@getnothing/icons';
import { type ReactNode, useEffect, useMemo, useState } from 'react';

import { type ScmChange, type ScmCommit, type ScmRef, api, errorMessage } from '@/lib/api';
import { baseName } from '@/lib/format';
import { type GraphRow, LANE_COLORS, graphRows } from '@/lib/graph';
import { timeAgo } from '@/lib/time';

import { FileIcon } from './FileExplorer';
import { Skeleton } from './Skeleton';

/** What opening a commit's change to a file needs. */
export type CommitTarget = { hash: string; subject?: string; from?: string | null };

const when = (seconds: number) => timeAgo(new Date(seconds * 1000).toISOString());

/** A folding section at the bottom of a side view, as VS Code's Timeline or Outline: its title, then its body. */
export function SideSection({
  title,
  detail,
  open,
  onToggle,
  children,
  grow = false,
}: {
  title: string;
  detail?: string | null;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
  /** Takes the room it is given (a list that scrolls) rather than a share of it. */
  grow?: boolean;
}) {
  let size = 'shrink-0';
  if (open) size = grow ? 'flex-1' : 'max-h-[36%] shrink-0 basis-[36%]';
  return (
    <section aria-label={title} className={`flex min-h-0 flex-col border-t border-border ${size}`}>
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="flex h-7 shrink-0 items-center gap-1 pr-2 pl-1.5 text-left text-xs font-medium text-muted hover:text-foreground"
      >
        <CaretRightIcon className={`size-3.5 shrink-0 transition-transform duration-100 ${open ? 'rotate-90' : ''}`} />
        <span className="shrink-0">{title}</span>
        {detail && <span className="min-w-0 truncate font-normal text-faint">{detail}</span>}
      </button>
      {open && <div className="min-h-0 flex-1 overflow-y-auto pb-2">{children}</div>}
    </section>
  );
}

/** A section's open state, kept between launches. */
export function useSectionOpen(key: string, initial = false): [boolean, () => void, (open: boolean) => void] {
  const [open, setOpen] = useState(() => {
    const saved = localStorage.getItem(key);
    return saved === null ? initial : saved === '1';
  });
  const set = (next: boolean) => {
    setOpen(next);
    localStorage.setItem(key, next ? '1' : '0');
  };
  return [open, () => set(!open), set];
}

/**
 * The open file's Timeline: the commits that touched it, newest first (renames followed). A click shows what that
 * commit changed in the file.
 */
export function Timeline({
  projectId,
  file,
  refreshKey,
  onOpenCommit,
}: {
  projectId: string;
  file: string | null;
  refreshKey: unknown;
  onOpenCommit: (path: string, commit: CommitTarget) => void;
}) {
  const [log, setLog] = useState<{ file: string; commits: ScmCommit[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!file) return undefined;
    let live = true;
    setError(null);
    api.scmFileLog(projectId, file).then(
      (commits) => live && setLog({ file, commits }),
      (e: unknown) => live && setError(errorMessage(e)),
    );
    return () => {
      live = false;
    };
  }, [projectId, file, refreshKey]);

  if (!file) return <p className="px-3 py-1.5 text-xs text-muted">Open a file to see its history.</p>;
  if (error) return <p className="px-3 py-1.5 text-xs text-danger">{error}</p>;
  if (!log || log.file !== file) {
    return (
      <div aria-busy="true" aria-label="Reading the file's history" className="flex flex-col gap-2 px-3 py-1.5">
        <Skeleton className="h-3 w-3/5" />
        <Skeleton className="h-3 w-2/5" />
      </div>
    );
  }
  if (log.commits.length === 0) {
    return <p className="px-3 py-1.5 text-xs text-muted">No commits touch this file yet.</p>;
  }
  return (
    <ol aria-label={`History of ${baseName(file)}`}>
      {log.commits.map((commit, i) => {
        const path = commit.path ?? file;
        const before = log.commits[i + 1]?.path ?? null;
        return (
          <li key={commit.hash}>
            <button
              type="button"
              title={`${commit.short} · ${commit.author} <${commit.email}>\n${new Date(commit.time * 1000).toLocaleString()}\n${commit.subject}`}
              onClick={() =>
                onOpenCommit(path, {
                  hash: commit.hash,
                  subject: commit.subject,
                  from: before && before !== path ? before : null,
                })
              }
              className="group relative flex h-row-tree w-full items-center gap-2 pr-2 pl-3 text-left text-[13px] hover:bg-hover/70"
            >
              {/* The line of history, a dot on each commit. */}
              <span aria-hidden className="relative flex h-full w-2.5 shrink-0 items-center justify-center">
                <span
                  className={`absolute inset-x-0 mx-auto w-px bg-border-strong ${i === 0 ? 'top-1/2' : 'top-0'} ${i === log.commits.length - 1 ? 'bottom-1/2' : 'bottom-0'}`}
                />
                <span className="relative size-1.5 rounded-full bg-faint group-hover:bg-accent" />
              </span>
              <span className="min-w-0 flex-1 truncate">{commit.subject}</span>
              <span className="shrink-0 text-xs text-faint">{when(commit.time)}</span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

const ROW = 26;
const LANE = 12;
const laneX = (lane: number) => LANE / 2 + lane * LANE;

/** The curve from a lane at `y1` to another at `y2`; straight when it stays in its lane. */
function curve(from: number, to: number, y1: number, y2: number): string {
  const [x1, x2] = [laneX(from), laneX(to)];
  if (x1 === x2) return `M${x1} ${y1}V${y2}`;
  const mid = (y1 + y2) / 2;
  return `M${x1} ${y1}C${x1} ${mid} ${x2} ${mid} ${x2} ${y2}`;
}

function Lanes({ row, width, merge, head }: { row: GraphRow; width: number; merge: boolean; head: boolean }) {
  const half = ROW / 2;
  const color = LANE_COLORS[row.lane % LANE_COLORS.length];
  return (
    <svg aria-hidden width={width * LANE} height={ROW} className="shrink-0">
      {row.top.map((s) => (
        <path
          key={`t${s.from}-${s.to}`}
          d={curve(s.from, s.to, 0, half)}
          stroke={LANE_COLORS[s.color]}
          strokeWidth={1.5}
          fill="none"
        />
      ))}
      {row.bottom.map((s) => (
        <path
          key={`b${s.from}-${s.to}`}
          d={curve(s.from, s.to, half, ROW)}
          stroke={LANE_COLORS[s.color]}
          strokeWidth={1.5}
          fill="none"
        />
      ))}
      <circle
        cx={laneX(row.lane)}
        cy={half}
        r={head ? 4.5 : 3.5}
        fill={merge ? 'var(--color-panel)' : color}
        stroke={color}
        strokeWidth={merge || head ? 1.75 : 0}
      />
      {head && <circle cx={laneX(row.lane)} cy={half} r={1.75} fill="var(--color-panel)" />}
    </svg>
  );
}

/** The lanes a commit's expanded files sit across: its lines carry on straight down. */
function Through({ lanes, width }: { lanes: { lane: number; color: number }[]; width: number }) {
  return (
    <svg aria-hidden width={width * LANE} height={ROW} className="shrink-0">
      {lanes.map((l) => (
        <path key={l.lane} d={curve(l.lane, l.lane, 0, ROW)} stroke={LANE_COLORS[l.color]} strokeWidth={1.5} />
      ))}
    </svg>
  );
}

function RefChip({ item, current }: { item: ScmRef; current: boolean }) {
  const Icon = { tag: TagIcon, remote: CloudIcon, local: GitBranchIcon }[item.kind];
  return (
    <span
      title={`${{ local: 'Branch', remote: 'Remote branch', tag: 'Tag' }[item.kind]} ${item.name}`}
      className={`inline-flex h-4 max-w-28 min-w-0 shrink items-center gap-0.5 rounded px-1 text-[10.5px] font-medium ${
        current ? 'bg-accent/15 text-accent-text' : 'bg-hover text-muted'
      }`}
    >
      <Icon aria-hidden className="size-3 shrink-0" />
      <span className="truncate">{item.name}</span>
    </span>
  );
}

const LETTER_TONES: Record<string, string> = {
  M: 'text-warning',
  A: 'text-success',
  R: 'text-success',
  D: 'text-danger',
};

/**
 * Source control's commit graph: the recent commits of every branch, lanes drawn on the left, branches and tags on
 * the commits they point to. A click lists the commit's files; a file opens what the commit changed in it.
 */
export function CommitGraph({
  projectId,
  refreshKey,
  onOpenCommit,
}: {
  projectId: string;
  refreshKey: unknown;
  onOpenCommit: (path: string, commit: CommitTarget) => void;
}) {
  const [commits, setCommits] = useState<ScmCommit[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [files, setFiles] = useState<Map<string, ScmChange[] | 'loading' | { error: string }>>(new Map());
  useEffect(() => {
    let live = true;
    api.scmGraph(projectId).then(
      (read) => live && setCommits(read),
      (e: unknown) => live && setError(errorMessage(e)),
    );
    return () => {
      live = false;
    };
  }, [projectId, refreshKey]);
  const rows = useMemo(() => (commits ? graphRows(commits) : []), [commits]);
  const width = Math.min(
    8,
    rows.reduce((max, r) => Math.max(max, r.width), 1),
  );

  function toggle(commit: ScmCommit) {
    const next = open === commit.hash ? null : commit.hash;
    setOpen(next);
    if (!next || files.has(next)) return;
    setFiles((m) => new Map(m).set(next, 'loading'));
    api.scmCommitFiles(projectId, next).then(
      (list) => setFiles((m) => new Map(m).set(next, list)),
      (e: unknown) => setFiles((m) => new Map(m).set(next, { error: errorMessage(e) })),
    );
  }

  if (error) return <p className="px-3 py-1.5 text-xs text-danger">{error}</p>;
  if (commits === null) {
    return (
      <div aria-busy="true" aria-label="Reading the commits" className="flex flex-col gap-2 px-3 py-1.5">
        <Skeleton className="h-3 w-3/5" />
        <Skeleton className="h-3 w-1/2" />
        <Skeleton className="h-3 w-2/5" />
      </div>
    );
  }
  if (commits.length === 0) return <p className="px-3 py-1.5 text-xs text-muted">No commits yet.</p>;
  return (
    <ol aria-label="Commits" className="overflow-x-hidden">
      {commits.map((commit, i) => {
        const row = rows[i];
        if (!row) return null;
        const expanded = open === commit.hash;
        const list = files.get(commit.hash);
        const through = [...new Map(row.bottom.map((s) => [s.to, { lane: s.to, color: s.color }])).values()];
        const headBranch = commit.head ? commit.refs.find((r) => r.kind === 'local')?.name : undefined;
        return (
          <li key={commit.hash}>
            <button
              type="button"
              aria-expanded={expanded}
              title={`${commit.short} · ${commit.author} <${commit.email}>\n${new Date(commit.time * 1000).toLocaleString()}\n${commit.subject}`}
              onClick={() => toggle(commit)}
              className={`flex h-[26px] w-full items-center gap-1.5 pr-2 pl-2 text-left text-[13px] hover:bg-hover/70 ${expanded ? 'bg-hover/60' : ''}`}
            >
              <Lanes row={row} width={width} merge={commit.parents.length > 1} head={commit.head} />
              <span className={`min-w-16 flex-1 truncate ${commit.parents.length > 1 ? 'text-muted' : ''}`}>
                {commit.subject}
              </span>
              {commit.refs[0] && <RefChip item={commit.refs[0]} current={commit.refs[0].name === headBranch} />}
              {commit.refs.length > 1 && (
                <span
                  title={commit.refs
                    .slice(1)
                    .map((r) => r.name)
                    .join(', ')}
                  className="shrink-0 text-[10.5px] text-faint"
                >
                  +{commit.refs.length - 1}
                </span>
              )}
              <span className="shrink-0 text-right text-xs whitespace-nowrap text-faint">{when(commit.time)}</span>
            </button>
            {expanded && (
              <ul aria-label={`Files changed in ${commit.short}`}>
                <li className="flex h-[26px] items-center gap-1.5 pr-2 pl-2 text-xs text-faint">
                  <Through lanes={through} width={width} />
                  <span className="truncate">
                    {commit.author} · {commit.short}
                  </span>
                </li>
                {list === 'loading' && (
                  <li className="flex h-[26px] items-center gap-1.5 pl-2">
                    <Through lanes={through} width={width} />
                    <Skeleton className="h-3 w-2/5" />
                  </li>
                )}
                {list && typeof list === 'object' && 'error' in list && (
                  <li className="px-3 py-1 text-xs text-danger">{list.error}</li>
                )}
                {Array.isArray(list) &&
                  list.map((change) => {
                    const name = baseName(change.path);
                    const dir = change.path.slice(0, change.path.length - name.length).replace(/\/$/, '');
                    return (
                      <li key={change.path}>
                        <button
                          type="button"
                          title={`${change.from ? `${change.from} → ` : ''}${change.path}`}
                          onClick={() =>
                            onOpenCommit(change.path, { hash: commit.hash, subject: commit.subject, from: change.from })
                          }
                          className="flex h-[26px] w-full items-center gap-1.5 pr-2 pl-2 text-left text-[13px] hover:bg-hover/70"
                        >
                          <Through lanes={through} width={width} />
                          <FileIcon name={name} className="size-4" />
                          <span
                            className={`shrink-0 truncate ${LETTER_TONES[change.letter] ?? ''} ${change.letter === 'D' ? 'line-through' : ''}`}
                          >
                            {name}
                          </span>
                          <span className="min-w-0 flex-1 truncate text-xs text-faint">{dir}</span>
                          <span
                            className={`w-3 shrink-0 text-right text-[10px] font-semibold ${LETTER_TONES[change.letter] ?? ''}`}
                          >
                            {change.letter}
                          </span>
                        </button>
                      </li>
                    );
                  })}
              </ul>
            )}
          </li>
        );
      })}
    </ol>
  );
}
