import { describe, expect, test } from 'vitest';

import { INTERACT_OFF, type InteractEvent, interacting, interactNext, type InteractState } from './interact';

const z = (over: Partial<Extract<InteractEvent, { type: 'keydown' }>> = {}): InteractEvent => ({
  type: 'keydown',
  key: 'z',
  modifier: false,
  field: false,
  repeat: false,
  ...over,
});

const run = (events: InteractEvent[], from: InteractState = INTERACT_OFF) => events.reduce(interactNext, from);

describe('interact mode', () => {
  test('the toggle is sticky', () => {
    const on = run([{ type: 'toggle' }]);
    expect(interacting(on)).toBe(true);
    expect(interacting(run([{ type: 'keyup', key: 'z' }, { type: 'blur' }], on))).toBe(true);
    expect(interacting(run([{ type: 'toggle' }], on))).toBe(false);
  });

  test('holding Z is momentary', () => {
    const held = run([z()]);
    expect(interacting(held)).toBe(true);
    expect(held.held).toBe(true);
    expect(interacting(run([z({ repeat: true })], held))).toBe(true);
    expect(interacting(run([{ type: 'keyup', key: 'Z' }], held))).toBe(false);
  });

  test('Z is ignored with a modifier, in a field, or as a repeat that did not start it', () => {
    expect(interacting(run([z({ modifier: true })]))).toBe(false);
    expect(interacting(run([z({ field: true })]))).toBe(false);
    expect(interacting(run([z({ repeat: true })]))).toBe(false);
    expect(interacting(run([z({ key: 'x' })]))).toBe(false);
  });

  test('Z is the physical key: KeyZ codes count whatever the layout', () => {
    expect(interacting(run([z({ key: 'KeyZ' })]))).toBe(true);
    expect(interacting(run([z({ key: 'KeyZ' }), { type: 'keyup', key: 'KeyZ' }]))).toBe(false);
    expect(interacting(run([z({ key: 'KeyW' })]))).toBe(false);
    expect(interacting(run([z({ key: 'KeyZ' }), { type: 'keyup', key: 'MetaLeft' }]))).toBe(false);
  });

  test('letting go of ⌘ ends a hold (the Mac sends no keyup for Z while ⌘ is down)', () => {
    expect(interacting(run([z(), { type: 'keyup', key: 'Meta' }]))).toBe(false);
    expect(interacting(run([{ type: 'toggle' }, { type: 'keyup', key: 'Meta' }]))).toBe(true);
  });

  test('Escape leaves it, held or sticky', () => {
    expect(run([{ type: 'toggle' }, { type: 'escape' }])).toEqual(INTERACT_OFF);
    expect(run([z(), { type: 'escape' }])).toEqual(INTERACT_OFF);
  });

  test('losing the keys ends a hold, not the toggle', () => {
    expect(interacting(run([z(), { type: 'blur' }]))).toBe(false);
    expect(interacting(run([{ type: 'toggle' }, z(), { type: 'blur' }]))).toBe(true);
  });

  test('the toggle during a hold keeps it on once Z is let go', () => {
    const state = run([z(), { type: 'toggle' }]);
    expect(interacting(state)).toBe(false);
    expect(interacting(run([{ type: 'toggle' }, { type: 'keyup', key: 'z' }], state))).toBe(true);
  });

  test('a state that does not change is the same object', () => {
    expect(interactNext(INTERACT_OFF, { type: 'keyup', key: 'z' })).toBe(INTERACT_OFF);
  });
});
