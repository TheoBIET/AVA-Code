/**
 * Applies states one after the other, the latest wanted one last: a call waits for the previous one to finish, and a
 * state superseded before its turn is skipped. For the browser's view: a hide that takes a while (it asks the window
 * who has the keyboard) must not land after the show that followed it.
 *
 * `want(state)` resolves to what applying it gave, or null when it was skipped (superseded, or the same as the
 * last state wanted) or failed.
 */
export function latestWins<S, R>(
  apply: (state: S) => Promise<R>,
  same: (a: S, b: S) => boolean,
): (state: S) => Promise<R | null> {
  let chain: Promise<unknown> = Promise.resolve();
  let wanted: { state: S } | null = null;
  return (state: S) => {
    if (wanted && same(wanted.state, state)) return Promise.resolve(null);
    const mine = { state };
    wanted = mine;
    const run = chain
      .then(() => (wanted === mine ? apply(state) : null))
      .catch(() => {
        // Failed: the same state may be asked again.
        if (wanted === mine) wanted = null;
        return null;
      });
    chain = run;
    return run;
  };
}
