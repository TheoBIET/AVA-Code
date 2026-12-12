import { describe, expect, it, vi } from 'vitest';

import { ErrorBoundary, renderErrorReport } from './ErrorBoundary';

const logUiError = vi.hoisted(() => vi.fn());
vi.mock('@/lib/api', () => ({ logUiError }));

describe('ErrorBoundary', () => {
  it('keeps the error, so the part shows its fallback', () => {
    const error = new Error('boom');
    expect(ErrorBoundary.getDerivedStateFromError(error)).toEqual({ error });
  });

  it('writes what broke, the stack and the component stack to the log', () => {
    const error = new Error('boom');
    error.stack = 'Error: boom\n    at TaskBoard';
    const boundary = new ErrorBoundary({ label: 'The tasks', children: null });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    boundary.componentDidCatch(error, { componentStack: '\n    in TaskBoard\n    in ProjectView' });
    expect(logUiError).toHaveBeenCalledWith(
      'The tasks failed to render: Error: boom\n    at TaskBoard\nComponent stack:\nin TaskBoard\n    in ProjectView',
    );
  });

  it('reports what was thrown even when it is not an Error', () => {
    expect(renderErrorReport('Home', 'a string', null)).toBe('Home failed to render: a string');
  });
});
