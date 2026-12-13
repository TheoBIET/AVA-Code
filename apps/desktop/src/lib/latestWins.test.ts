import { describe, expect, it } from 'vitest';

import { latestWins } from './latestWins';

/** A view that is shown or hidden; hiding is slow (it asks who has the keyboard), showing is quick. */
function fakeView() {
  const applied: string[] = [];
  let state = 'shown';
  const apply = (wanted: 'shown' | 'hidden') =>
    new Promise<string>((resolve) =>
      setTimeout(
        () => {
          state = wanted;
          applied.push(wanted);
          resolve(wanted);
        },
        wanted === 'hidden' ? 30 : 1,
      ),
    );
  return { apply, applied, state: () => state };
}

const same = (a: string, b: string) => a === b;

describe('latestWins', () => {
  it('ends shown when a slow hide is followed at once by a show', async () => {
    const view = fakeView();
    const want = latestWins(view.apply, same);
    const hide = want('hidden');
    const show = want('shown');
    await Promise.all([hide, show]);
    expect(view.state()).toBe('shown');
    // The hide was superseded before its turn: never applied.
    expect(view.applied).toEqual(['shown']);
  });

  it('applies a show after a hide already under way, not before it', async () => {
    const view = fakeView();
    const want = latestWins(view.apply, same);
    const hide = want('hidden');
    await new Promise((r) => setTimeout(r, 5));
    const show = want('shown');
    expect(await hide).toBe('hidden');
    expect(await show).toBe('shown');
    expect(view.applied).toEqual(['hidden', 'shown']);
    expect(view.state()).toBe('shown');
  });

  it('skips a state the same as the last one wanted', async () => {
    const view = fakeView();
    const want = latestWins(view.apply, same);
    await want('hidden');
    expect(await want('hidden')).toBeNull();
    expect(view.applied).toEqual(['hidden']);
  });

  it('goes on after a failure', async () => {
    let calls = 0;
    const want = latestWins((s: string) => {
      calls += 1;
      return s === 'bad' ? Promise.reject(new Error('gone')) : Promise.resolve(s);
    }, same);
    expect(await want('bad')).toBeNull();
    expect(await want('good')).toBe('good');
    expect(calls).toBe(2);
  });
});
