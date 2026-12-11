import { GitBranch, GitMerge, type LucideIcon } from 'lucide-react';

import type { Session } from './api';

/** How a session's branch shows: its icon, the colour of the icon and the tooltip, from what git says of the branch. */
export function sessionState(
  session: Session,
  defaultBranch: string | null,
): {
  Icon: LucideIcon;
  tone: string;
  /** The branch name's colour, when it is not the usual faint one. */
  branchTone: string;
  title: string | null;
  merged: boolean;
} {
  const target = defaultBranch ?? session.base ?? 'the default branch';
  if (session.state === 'merged')
    return { Icon: GitMerge, tone: 'text-success', branchTone: '', title: `Merged into ${target}`, merged: true };
  if (session.state === 'stale') {
    const days = session.lastCommit ? Math.floor((Date.now() - session.lastCommit.time) / 86_400_000) : 14;
    return {
      Icon: GitBranch,
      tone: 'text-faint',
      branchTone: 'opacity-60',
      title: `No commit for ${days} days`,
      merged: false,
    };
  }
  return { Icon: GitBranch, tone: 'text-muted', branchTone: '', title: null, merged: false };
}
