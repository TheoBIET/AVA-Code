import { describe, expect, it } from 'vitest';

import { describe as describeBreakpoint, expressionAt } from './debugText';

describe('expressionAt', () => {
  it('takes the name under the pointer and what it is reached through', () => {
    const line = '  headers: { key: paymentIntent.id },';
    expect(expressionAt(line, line.indexOf('id }'))?.expression).toBe('paymentIntent.id');
    expect(expressionAt(line, line.indexOf('payment') + 2)?.expression).toBe('paymentIntent');
    expect(expressionAt(line, line.indexOf('{'))).toBeNull();
    expect(expressionAt('x = 42', 4)).toBeNull();
  });
});

describe('describe', () => {
  it('says what a breakpoint does', () => {
    expect(describeBreakpoint({ path: 'a.ts', line: 1, enabled: true })).toBe('Breakpoint');
    expect(describeBreakpoint({ path: 'a.ts', line: 1, condition: 'x > 1', enabled: true })).toBe(
      'Breakpoint if x > 1',
    );
    expect(describeBreakpoint({ path: 'a.ts', line: 1, logMessage: 'x={x}', enabled: true })).toBe('Logpoint: x={x}');
  });
});
