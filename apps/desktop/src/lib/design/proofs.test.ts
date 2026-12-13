import { describe, expect, test } from 'vitest';

import {
  afterChange,
  attachProof,
  beforeChange,
  commentProof,
  openProof,
  proofLabel,
  proofTaskComment,
} from './proofs';
import type { Comment, Frame, Proof } from './types';

const proof = (id: string, over: Partial<Proof> = {}): Proof => ({
  id,
  frame: 'b',
  path: 'button.pay',
  before: `.ava/design/captures/${id}-before.png`,
  author: 'you',
  at: 1,
  ...over,
});

const frame: Frame = { id: 'b', name: 'B · Steps', url: '/b', x: 0, y: 0, width: 390, height: 844, z: 1 };

describe('proof pairing', () => {
  test('the open proof is the newest one of the same frame and path still waiting for its after', () => {
    const proofs = [
      proof('old', { at: 1 }),
      proof('done', { at: 5, after: '.ava/design/captures/done-after.png' }),
      proof('new', { at: 3 }),
      proof('other-path', { at: 9, path: 'h1' }),
      proof('other-frame', { at: 9, frame: 'c' }),
    ];
    expect(openProof(proofs, 'b', 'button.pay')?.id).toBe('new');
    expect(openProof(proofs, 'b', 'h1')?.id).toBe('other-path');
    expect(openProof(proofs, 'b', 'main')).toBeNull();
  });

  test('a frame capture pairs with a frame capture only', () => {
    const proofs = [proof('frame', { path: undefined }), proof('el')];
    expect(openProof(proofs, 'b', null)?.id).toBe('frame');
    expect(openProof([proof('el')], 'b', null)).toBeNull();
  });

  test('before adds a proof; after completes the open one and keeps its task', () => {
    expect(beforeChange('p1', 'b', 'button.pay', '.ava/design/captures/x.png', 7)).toEqual({
      op: 'addProof',
      proof: { id: 'p1', frame: 'b', path: 'button.pay', before: '.ava/design/captures/x.png', author: 'you', at: 7 },
    });
    expect(beforeChange('p2', 'b', null, '.ava/design/captures/y.png', 7)).toEqual({
      op: 'addProof',
      proof: { id: 'p2', frame: 'b', before: '.ava/design/captures/y.png', author: 'you', at: 7 },
    });
    const open = proof('p3', { task: 't9' });
    expect(afterChange(open, '.ava/design/captures/after.png')).toEqual({
      op: 'updateProof',
      id: 'p3',
      after: '.ava/design/captures/after.png',
      task: 't9',
    });
  });

  test('a comment’s capture is the before of its proof', () => {
    const comment: Comment = {
      id: 'c1',
      frame: 'b',
      anchor: { path: 'button.pay', owners: [], rect: { x: 0, y: 0, width: 1, height: 1 } },
      capture: '.ava/design/captures/c1.png',
      author: 'Inès',
      body: 'Bigger',
      at: 1,
      replies: [],
    };
    expect(commentProof('p4', comment, '.ava/design/captures/c1-after.png', 9)).toEqual({
      op: 'addProof',
      proof: {
        id: 'p4',
        frame: 'b',
        path: 'button.pay',
        before: '.ava/design/captures/c1.png',
        after: '.ava/design/captures/c1-after.png',
        comment: 'c1',
        author: 'you',
        at: 9,
      },
    });
    // Without a capture there is nothing to compare with.
    expect(commentProof('p5', { ...comment, capture: undefined }, 'a.png', 9)).toBeNull();
  });
});

describe('proof words', () => {
  test('a proof is named by its frame and its component, else its path', () => {
    expect(proofLabel(proof('p'), frame, 'PayButton')).toBe('B · Steps › PayButton');
    expect(proofLabel(proof('p'), frame, null)).toBe('B · Steps › button.pay');
    expect(proofLabel(proof('p', { path: undefined }), frame, null)).toBe('B · Steps');
    expect(proofLabel(proof('p'), undefined, null)).toBe('A removed frame › button.pay');
  });

  test('the task comment says what changed where, and where both captures are', () => {
    const done = proof('p', { after: '.ava/design/captures/p-after.png' });
    expect(proofTaskComment(done, frame, 'PayButton')).toBe(
      [
        'Before/after proof of **PayButton** in the frame **B · Steps**, from the Design view.',
        '',
        '- Before: `.ava/design/captures/p-before.png`',
        '- After: `.ava/design/captures/p-after.png`',
      ].join('\n'),
    );
    expect(proofTaskComment(proof('p', { path: undefined, after: 'a.png' }), frame, null)).toContain(
      'Before/after proof of the frame **B · Steps**',
    );
    expect(proofTaskComment(proof('p'), frame, 'PayButton')).toBeNull();
  });

  test('attaching a proof remembers the task; the comment waits for its after', () => {
    expect(attachProof(proof('p'), 't1', frame, 'PayButton')).toEqual({
      change: { op: 'updateProof', id: 'p', after: null, task: 't1' },
      comment: null,
    });
    const done = proof('p', { after: 'a.png' });
    expect(attachProof(done, 't1', frame, 'PayButton').comment).toContain('- After: `a.png`');
  });
});
