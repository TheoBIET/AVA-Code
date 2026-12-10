import { notify } from './notify';

export type Mutation<T> = {
  /** Shows the change at once. */
  apply?: () => void;
  /** Saves it. */
  call: () => Promise<T>;
  /** Takes the backend's answer, which wins over what `apply` guessed. */
  commit?: (answer: T) => void;
  /** Puts things back as they were. */
  rollback?: () => void;
  /** The toast's title when saving fails: "Couldn’t move the task". */
  error: string;
  /** The toast's id, so repeated failures of one action share a toast. */
  id?: string | number;
};

/**
 * An optimistic change: shown at once, saved, then reconciled with the backend's answer; a failure puts things back
 * and says why in a toast whose Retry runs the whole change again. Resolves to whether it was saved.
 */
export async function optimistic<T>(mutation: Mutation<T>): Promise<boolean> {
  const { apply, call, commit, rollback, error, id } = mutation;
  apply?.();
  try {
    const answer = await call();
    commit?.(answer);
    return true;
  } catch (e) {
    rollback?.();
    notify.error(error, e, { id, retry: () => optimistic(mutation) });
    return false;
  }
}
