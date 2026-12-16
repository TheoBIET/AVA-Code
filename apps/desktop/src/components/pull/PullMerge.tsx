import { GitMergeIcon } from '@getnothing/icons';
import { useState } from 'react';

import type { MergeOptions, PullView } from '@/lib/api';
import { defaultMergeMessage } from '@/lib/pullReview';

import { MarkdownEditor } from '../MarkdownEditor';
import { Button, Input } from '../ui';

export const METHOD_LABELS: Record<string, string> = {
  squash: 'Squash and merge',
  merge: 'Merge',
  rebase: 'Rebase and merge',
};

/**
 * The merge panel, under the dialog's header: the method, the commit's message (its first line and the rest, filled
 * as the provider would write it), delete the branch, and merge once the checks pass (GitHub's auto-merge; GitLab sets
 * it by itself while the pipeline runs). A merge queue or a merge train takes none of these: it merges its own way.
 */
export function MergePanel({
  pull,
  method,
  onMethod,
  checksPending,
  confirmLabel,
  explain,
  busy,
  onMerge,
  onCancel,
}: {
  pull: PullView;
  method: string;
  onMethod: (method: string) => void;
  /** Its checks still run, or fail: auto-merge starts ticked. */
  checksPending: boolean;
  /** The button's words when it is a queue (merge queue, merge train, GitLab's pipeline still running). */
  confirmLabel: string;
  explain: string;
  busy: boolean;
  onMerge: (options: MergeOptions) => void;
  onCancel: () => void;
}) {
  const queued = pull.mergeQueue && (pull.provider === 'github' || pull.mergeTrain);
  const canAuto = pull.provider === 'github' && pull.autoMergeAllowed && !pull.mergeQueue;
  const [auto, setAuto] = useState(canAuto && checksPending);
  const [deleteBranch, setDeleteBranch] = useState(pull.deleteBranchDefault);
  const first = defaultMergeMessage(pull, method);
  const [message, setMessage] = useState({ method, ...first });
  // Another method: its own default message, unless the user wrote one.
  const shown = message.method === method ? message : { method, ...defaultMergeMessage(pull, method) };
  const writes = !queued && method !== 'rebase';
  // GitHub's auto-merge deletes the branch as the repository says, not as asked here.
  const deletes = !queued && !(canAuto && auto);
  // The message as the provider would write it is left to the provider: its own has more (GitHub's squash lists the
  // commits and their co-authors), and a template of the repository's own.
  const fallback = defaultMergeMessage(pull, method);
  const edited = shown.subject.trim() !== fallback.subject.trim() || shown.body.trim() !== fallback.body.trim();
  let label = METHOD_LABELS[method] ?? 'Merge';
  if (queued || (pull.mergeQueue && !auto)) label = confirmLabel;
  else if (auto) label = 'Enable auto-merge';

  return (
    <form
      aria-label="Merge"
      className="flex flex-col gap-2.5 rounded-plate bg-panel px-4 py-3 shadow-[inset_0_0_0_1px_var(--color-border)]"
      onSubmit={(e) => {
        e.preventDefault();
        onMerge({
          subject: writes && edited ? shown.subject.trim() || null : null,
          body: writes && edited ? shown.body.trim() || null : null,
          deleteBranch: deletes && deleteBranch,
          auto: canAuto && auto,
        });
      }}
    >
      <p className="text-xs text-muted">{explain}</p>
      {!queued && pull.mergeMethods.length > 1 && (
        <div role="radiogroup" aria-label="How to merge" className="flex flex-wrap gap-1.5">
          {pull.mergeMethods.map((m) => (
            <Button
              key={m}
              type="button"
              role="radio"
              aria-checked={m === method}
              variant={m === method ? 'secondary' : 'ghost'}
              onClick={() => onMethod(m)}
            >
              {METHOD_LABELS[m] ?? m}
            </Button>
          ))}
        </div>
      )}
      {writes && (
        <>
          <label className="flex flex-col gap-1 text-xs text-muted">
            {method === 'squash' ? 'Squashed commit' : 'Merge commit'}
            <Input
              value={shown.subject}
              onChange={(e) => setMessage({ ...shown, subject: e.target.value })}
              placeholder={first.subject}
              className="font-mono text-[12.5px]"
            />
          </label>
          <div className="rounded-control px-2.5 py-1.5 shadow-[inset_0_0_0_1px_var(--color-border)]">
            <MarkdownEditor
              value={shown.body}
              onChange={(body) => setMessage({ ...shown, body })}
              label="The rest of the commit message"
              placeholder="The rest of the message (optional)"
            />
          </div>
        </>
      )}
      {deletes && (
        <label className="flex cursor-pointer items-center gap-2 text-[13px] text-muted">
          <input
            type="checkbox"
            checked={deleteBranch}
            onChange={(e) => setDeleteBranch(e.target.checked)}
            className="size-4 accent-accent"
          />
          Delete the <span className="font-mono text-[12px] text-foreground">{pull.head}</span> branch once merged
        </label>
      )}
      {canAuto && (
        <label className="flex cursor-pointer items-center gap-2 text-[13px] text-muted">
          <input
            type="checkbox"
            checked={auto}
            onChange={(e) => setAuto(e.target.checked)}
            className="size-4 accent-accent"
          />
          Merge by itself once its checks pass (auto-merge)
        </label>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={busy}>
          <GitMergeIcon /> {busy ? 'Merging…' : label}
        </Button>
      </div>
    </form>
  );
}
