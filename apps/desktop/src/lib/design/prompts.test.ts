import { describe, expect, test } from 'vitest';

import { elementPrompt, variantsPrompt } from './prompts';
import type { ElementFacts } from './protocol';
import type { Frame } from './types';

const frame: Frame = {
  id: 'b-phone',
  name: 'B · Steps · Phone',
  url: '/variants/checkout-b',
  x: 0,
  y: 0,
  width: 390,
  height: 844,
  z: 0,
  variant: 'B',
  twinOf: 'b',
};

const facts: ElementFacts = {
  path: 'main > form > button.pay',
  tag: 'button',
  component: 'PayButton',
  owners: ['CheckoutForm', 'CheckoutPage'],
  source: 'apps/web/src/checkout/PayButton.tsx:12',
  text: 'Pay 214,00 €',
  rect: { x: 20, y: 600, width: 350, height: 48 },
  docRect: { x: 20, y: 1400, width: 350, height: 48 },
  classes: ['pay'],
  layout: {
    display: 'block',
    position: 'static',
    flexDirection: 'row',
    gap: 'normal',
    padding: '0px',
    margin: '0px',
    gridTemplateColumns: 'none',
    justifyContent: 'normal',
    alignItems: 'normal',
  },
  attributes: { type: 'submit' },
};

describe('prompts', () => {
  test('elementPrompt names the frame, the component, the path and the capture', () => {
    const text = elementPrompt(frame, facts, 'Put Apple Pay first.', '.ava/design/captures/pay-1.png');
    expect(text.startsWith('Put Apple Pay first.')).toBe(true);
    expect(text).toContain('B · Steps · Phone');
    expect(text).toContain('/variants/checkout-b');
    expect(text).toContain('390 × 844');
    expect(text).toContain('PayButton');
    expect(text).toContain('CheckoutForm');
    expect(text).toContain('apps/web/src/checkout/PayButton.tsx:12');
    expect(text).toContain('main > form > button.pay');
    expect(text).toContain('Pay 214,00 €');
    expect(text).toContain('.ava/design/captures/pay-1.png');
    expect(text).toMatch(/variant B/i);
  });

  test('a page without a component name and without a capture says so', () => {
    const text = elementPrompt(
      { ...frame, url: '/checkout', variant: undefined, twinOf: undefined },
      { ...facts, component: null, owners: [], source: null },
      'Tighten this.',
      null,
    );
    expect(text).not.toContain('PayButton');
    expect(text).not.toMatch(/variant/i);
    expect(text).not.toContain('.ava/design/captures');
    expect(text).toContain('button.pay');
  });

  test('variantsPrompt asks for three variants with the ava-design skill', () => {
    const text = variantsPrompt('the checkout’s payment step');
    expect(text).toContain('the checkout’s payment step');
    expect(text).toContain('ava-design');
    expect(text).toMatch(/3 variants/);
  });
});
