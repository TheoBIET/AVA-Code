import { ArrowDownIcon, ArrowUpIcon, CloudArrowUpIcon, GitBranchIcon } from '@getnothing/icons';

import { useBranchStatus } from '@/lib/branchStatus';
import { runCommand } from '@/lib/commands';

/** The shown project's branch: a click switches it; the arrows pull and push, as VS Code's status bar does. */
export function BranchSegment() {
  const status = useBranchStatus();
  if (!status) return null;
  const { branch, upstream, ahead, behind, repo } = status;
  return (
    <div className="flex h-6 items-center">
      <button
        type="button"
        title={repo ? `${repo}: switch or create a branch` : 'Switch or create a branch'}
        onClick={() => runCommand('gitSwitchBranch')}
        className={`flex h-6 items-center gap-1.5 rounded-md px-2 text-muted hover:bg-hover hover:text-foreground ${repo ? 'max-w-72' : 'max-w-48'}`}
      >
        <GitBranchIcon className="size-3.5 shrink-0" />
        {repo && <span className="shrink-0 truncate text-faint">{repo} ·</span>}
        <span className="truncate">{branch ?? 'Detached HEAD'}</span>
      </button>
      {branch && (
        <button
          type="button"
          title={upstream ? `Sync with ${upstream}: pull ${behind}, push ${ahead}` : 'Publish the branch'}
          onClick={() => runCommand(upstream ? 'gitSync' : 'gitPush')}
          className="flex h-6 items-center gap-1 rounded-md px-1.5 text-muted tabular-nums hover:bg-hover hover:text-foreground"
        >
          {upstream ? (
            <>
              <ArrowDownIcon className="size-3.5" />
              {behind}
              <ArrowUpIcon className="size-3.5" />
              {ahead}
            </>
          ) : (
            <CloudArrowUpIcon className="size-3.5" />
          )}
        </button>
      )}
    </div>
  );
}
