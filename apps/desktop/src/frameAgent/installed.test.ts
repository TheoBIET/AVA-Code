import { describe, expect, it } from 'vitest';

import { fitOf, installedQuery, installRules, withInsets } from './installed';

describe('an installed app', () => {
  it('its display mode is standalone, and no other', () => {
    expect(installedQuery('(display-mode: standalone) and (width < 48rem)')).toBe(
      '(min-width: 0px) and (width < 48rem)',
    );
    expect(installedQuery('(display-mode:browser)')).toBe('(max-width: 0px)');
    expect(installedQuery('(min-width: 600px)')).toBe('(min-width: 600px)');
  });

  it('its safe areas are the agent’s, fallbacks aside', () => {
    expect(withInsets('padding-top: calc(1rem + env(safe-area-inset-top))')).toBe(
      'padding-top: calc(1rem + var(--ava-safe-top, 0px))',
    );
    expect(withInsets('bottom: max(env( safe-area-inset-bottom , calc(1px + 2px)), 8px)')).toBe(
      'bottom: max(var(--ava-safe-bottom, 0px), 8px)',
    );
    expect(withInsets('width: env(titlebar-area-width)')).toBe('width: env(titlebar-area-width)');
  });

  it('rules are rewritten at any depth', () => {
    const inner = { style: { cssText: 'top: env(safe-area-inset-top)' } };
    const media = { media: { mediaText: '(display-mode: standalone)' }, cssRules: [inner] };
    const plain = { style: { cssText: 'color: red' } };
    installRules([{ style: { cssText: 'color: red' }, cssRules: [media] }, plain]);
    expect(media.media.mediaText).toBe('(min-width: 0px)');
    expect(inner.style.cssText).toBe('top: var(--ava-safe-top, 0px)');
    expect(plain.style.cssText).toBe('color: red');
  });

  it('reads how the page fills the screen', () => {
    expect(fitOf('width=device-width, viewport-fit=cover', 'black-translucent')).toEqual({
      cover: true,
      translucent: true,
    });
    expect(fitOf('width=device-width', null)).toEqual({ cover: false, translucent: false });
  });
});
