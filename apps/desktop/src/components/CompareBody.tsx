import { ArrowsLeftRightIcon } from '@getnothing/icons';
import { useCallback, useEffect, useState } from 'react';

import { api, errorMessage } from '@/lib/api';
import { watchFolder } from '@/lib/folderWatch';
import { baseName } from '@/lib/format';
import type { Buffer, EditorTab } from '@/lib/useEditor';

import { DiffLayoutButtons, DiffPane, useDiffLayout } from './DiffPane';
import { SkeletonCode } from './Skeleton';
import { Button } from './ui';

/** Why a file has no text to compare. */
function blocked(path: string, file: { binary: boolean; tooLarge: boolean } | undefined): string | null {
  if (file?.binary) return `${baseName(path)} is a binary file.`;
  if (file?.tooLarge) return `${baseName(path)} is too large to compare here.`;
  return null;
}

/**
 * Two files of the project against each other. The right one is the file's own buffer: edited in place, ⌘S saves it,
 * Revert takes a change from the left one. The left one is read only: its open tab's text, else the disk's.
 */
export function CompareBody({
  projectId,
  tab,
  left,
  right,
  onEdit,
  onOpenFile,
}: {
  projectId: string;
  tab: EditorTab;
  /** The left file's buffer, when it is open too. */
  left: Buffer | undefined;
  right: Buffer | undefined;
  onEdit: (text: string) => void;
  onOpenFile: (path: string) => void;
}) {
  const from = tab.against ?? '';
  const to = tab.file ?? '';
  const layout = useDiffLayout();
  const [disk, setDisk] = useState<{ text: string | null; problem: string | null } | null>(null);
  const read = useCallback(() => {
    api.readFile(projectId, from).then(
      (file) => setDisk({ text: file.text, problem: blocked(from, file) }),
      (e: unknown) => setDisk({ text: null, problem: errorMessage(e) }),
    );
  }, [projectId, from]);
  useEffect(() => {
    read();
    window.addEventListener('focus', read);
    const unwatch = watchFolder(projectId, (change) => change.paths.includes(from) && read());
    return () => {
      window.removeEventListener('focus', read);
      unwatch();
    };
  }, [projectId, from, read]);
  const before = left?.text ?? disk?.text ?? null;
  const after = right?.text ?? null;
  const problem = (left?.text == null ? disk?.problem : null) ?? blocked(to, right) ?? right?.error ?? null;
  return (
    <>
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border px-3 text-[13px]">
        <ArrowsLeftRightIcon className="size-4 shrink-0 text-muted" />
        <span className="flex min-w-0 items-center gap-1.5" title={`${from} ↔ ${to}`}>
          <span className="truncate text-muted">{from}</span>
          <span aria-hidden className="text-faint">
            ↔
          </span>
          <span className="truncate font-medium">{to}</span>
        </span>
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <Button variant="ghost" onClick={() => onOpenFile(to)}>
            Open the file
          </Button>
          <DiffLayoutButtons layout={layout} />
        </div>
      </div>
      {problem && <p className="px-4 py-3 text-[13px] text-muted">{problem}</p>}
      {!problem && (before === null || after === null) && (
        <SkeletonCode label={`Comparing ${baseName(from)} with ${baseName(to)}`} />
      )}
      {!problem && before !== null && after !== null && (
        <>
          {before === after && <p className="px-4 py-1.5 text-xs text-muted">The two files are identical.</p>}
          <DiffPane
            layout={layout}
            path={to}
            originalPath={from}
            original={before}
            text={after}
            readOnly={false}
            controls="revert"
            onChange={onEdit}
          />
        </>
      )}
    </>
  );
}
