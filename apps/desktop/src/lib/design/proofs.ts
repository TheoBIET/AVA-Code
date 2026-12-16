// Before/after proofs: a capture of an element (or a whole frame) before a change, then the same one after, shown side
// by side and attachable to a board task.
import type { Change, Comment, Frame, Proof } from './types';

/** The proof of `frameId` and `path` (null: the whole frame) still waiting for its after: the newest one. */
export function openProof(proofs: Proof[], frameId: string, path: string | null): Proof | null {
  let found: Proof | null = null;
  for (const p of proofs) {
    if (p.frame !== frameId || (p.path ?? null) !== path || p.after !== undefined) continue;
    if (!found || p.at >= found.at) found = p;
  }
  return found;
}

/** "Capture before": a new proof with its before capture. */
export function beforeChange(id: string, frame: string, path: string | null, before: string, at: number): Change {
  const proof: Proof = { id, frame, before, author: 'you', at };
  if (path !== null) proof.path = path;
  return { op: 'addProof', proof };
}

/** "Capture after": the open proof completed; its task (when attached) stays. */
export function afterChange(proof: Proof, after: string): Change {
  return { op: 'updateProof', id: proof.id, after, task: proof.task ?? null };
}

/** A comment's "Capture after": a proof whose before is the comment's own capture, or null when it has none. */
export function commentProof(id: string, comment: Comment, after: string, at: number): Change | null {
  if (!comment.capture) return null;
  return {
    op: 'addProof',
    proof: {
      id,
      frame: comment.frame,
      ...(comment.anchor ? { path: comment.anchor.path } : {}),
      before: comment.capture,
      after,
      comment: comment.id,
      author: 'you',
      at,
    },
  };
}

/** What a proof shows: its frame's name and the element's component, else its path. */
export function proofLabel(proof: Proof, frame: Frame | undefined, component: string | null): string {
  const name = frame?.name ?? 'A removed frame';
  const what = component ?? proof.path;
  return what ? `${name} › ${what}` : name;
}

/**
 * The comment a completed proof leaves on its task: what changed and in which frame, and where both captures are (the
 * board's comments show no images); null while it has no after.
 */
export function proofTaskComment(proof: Proof, frame: Frame | undefined, component: string | null): string | null {
  if (!proof.after) return null;
  const where = `the frame **${frame?.name ?? 'that was removed'}**`;
  const what = component ?? proof.path;
  return [
    `Before/after proof of ${what ? `**${what}** in ${where}` : where}, from the Design view.`,
    '',
    `- Before: \`${proof.before}\``,
    `- After: \`${proof.after}\``,
  ].join('\n');
}

/**
 * Attaching a proof to a task: the task is remembered on the proof, and the task gets its comment now if the proof has
 * its after, else when the after is captured (`afterChange` keeps the task).
 */
export function attachProof(
  proof: Proof,
  taskId: string,
  frame: Frame | undefined,
  component: string | null,
): { change: Change; comment: string | null } {
  return {
    change: { op: 'updateProof', id: proof.id, after: null, task: taskId },
    comment: proofTaskComment(proof, frame, component),
  };
}
