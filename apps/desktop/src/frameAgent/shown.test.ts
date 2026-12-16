import { describe, expect, it } from 'vitest';

import { type ShownDeps, showsSomething } from './shown';

type Node = { tag: string; text?: string; hidden?: boolean; kids?: Node[] };
const deps: ShownDeps<Node> = {
  tag: (n) => n.tag,
  childrenOf: (n) => n.kids ?? [],
  ownText: (n) => !!n.text?.trim(),
  visible: (n) => !n.hidden,
};
const page = (...kids: Node[]) => showsSomething({ tag: 'BODY', kids }, deps);

describe('showsSomething', () => {
  it('is false for an app not mounted yet', () => {
    expect(
      page({ tag: 'DIV' }, { tag: 'SCRIPT', text: 'boot()' }, { tag: 'NOSCRIPT', text: 'Enable JavaScript' }),
    ).toBe(false);
  });

  it('is true once a text or an image shows, however deep', () => {
    expect(page({ tag: 'DIV', kids: [{ tag: 'MAIN', kids: [{ tag: 'H1', text: 'Hello' }] }] })).toBe(true);
    expect(page({ tag: 'DIV', kids: [{ tag: 'svg' }] })).toBe(true);
  });

  it('ignores what is hidden', () => {
    expect(page({ tag: 'P', text: 'Hello', hidden: true }, { tag: 'IMG', hidden: true })).toBe(false);
  });
});
