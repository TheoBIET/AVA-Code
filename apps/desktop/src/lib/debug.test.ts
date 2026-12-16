import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { DapMessage, DebugConfig } from './api';

/** The adapters, played: each start keeps its listener, each request is answered from the session's frames. */
const { starts, stopped, api } = vi.hoisted(() => {
  const starts: { name: string; emit: (m: DapMessage) => void; fail: (e: Error) => void }[] = [];
  const stopped: string[] = [];
  const configs = ['Web', 'Api'].map((name) => ({ name, request: 'launch', adapter: 'node', config: { name } }));
  const api = {
    dapConfigurations: async () => ({ configs, notes: [], launchJson: true }),
    dapStart: (_project: string, config: { name: string }, _file: null, emit: (m: DapMessage) => void) =>
      new Promise<string>((resolve, reject) => {
        const begin = (m: DapMessage) => {
          emit(m);
          if (m.kind === 'session') resolve(m.session);
        };
        starts.push({ name: config.name, emit: begin, fail: reject });
      }),
    dapStop: async (session: string) => {
      stopped.push(session);
      for (const start of starts) if (start.name === session) start.emit({ kind: 'ended', session });
    },
    dapRequest: async (session: string, command: string) => {
      if (command === 'threads') return { threads: [{ id: 1, name: 'main' }] };
      if (command === 'stackTrace')
        return { stackFrames: [{ id: 7, name: 'run', line: 3, column: 1, source: { path: `/w/${session}.ts` } }] };
      if (command === 'scopes') return { scopes: [] };
      if (command === 'exceptionInfo') return { exceptionId: 'TypeError', description: 'TypeError: no total' };
      return {};
    },
  };
  return { starts, stopped, api };
});
vi.mock('./api', () => ({ api, errorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)) }));
vi.mock('./commands', () => ({ setGlobalContext: () => {} }));
vi.mock('./notify', () => ({ notify: { info: () => {}, error: () => {} } }));
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });

const { debugState, startDebugging, step, stopDebugging } = await import('./debug');

const config = (name: string, extra: Partial<DebugConfig> = {}): DebugConfig => ({
  name,
  type: 'node',
  request: 'launch',
  adapter: 'node',
  source: 'launch.json',
  config: { name },
  ...extra,
});
const both = (stopAll: boolean) =>
  config('Both', { request: 'compound', config: { configurations: ['Web', 'Api'], stopAll } });

const settle = () => new Promise((r) => setTimeout(r, 5));
const begin = (name: string, attached = false) =>
  starts
    .find((s) => s.name === name)
    ?.emit({ kind: 'session', session: name, parent: null, name, root: '/w', adapter: 'node', attached });
const say = (name: string, event: string, body: Record<string, unknown>) =>
  starts.find((s) => s.name === name)?.emit({ kind: 'event', session: name, event, body });

beforeEach(async () => {
  await stopDebugging();
  starts.length = 0;
  stopped.length = 0;
});

describe('a compound configuration', () => {
  it('starts its members, and looks at the one still paused', async () => {
    void startDebugging('p', both(false), null);
    await settle();
    expect(starts.map((s) => s.name)).toEqual(['Web', 'Api']);
    begin('Web');
    say('Web', 'capabilities', {});
    begin('Api');
    await settle();
    expect(debugState().status).toBe('running');
    say('Web', 'stopped', { reason: 'breakpoint', threadId: 1 });
    await settle();
    say('Api', 'stopped', { reason: 'breakpoint', threadId: 1 });
    await settle();
    expect(debugState().location?.path).toBe('Api.ts');
    await step('continue');
    await settle();
    expect(debugState().status).toBe('stopped');
    expect(debugState().location?.path).toBe('Web.ts');
    // One ending leaves the other.
    starts[0]?.emit({ kind: 'ended', session: 'Web' });
    await settle();
    expect(debugState().status).toBe('running');
    expect(stopped).toEqual([]);
  });

  it('stops them all with one when it says so', async () => {
    void startDebugging('p', both(true), null);
    await settle();
    begin('Web');
    begin('Api');
    await settle();
    starts[0]?.emit({ kind: 'ended', session: 'Web' });
    await settle();
    expect(stopped).toEqual(['Api']);
    expect(debugState().status).toBe('idle');
  });

  it('goes on without the one that did not start', async () => {
    void startDebugging('p', both(false), null);
    await settle();
    starts[1]?.fail(new Error('debugpy is not installed'));
    begin('Web');
    await settle();
    expect(debugState().status).toBe('running');
    expect(debugState().error).toBe('Api: debugpy is not installed');
  });
});

it('stops a program that comes up after Stop', async () => {
  void startDebugging('p', config('Web'), null);
  await settle();
  expect(debugState().status).toBe('starting');
  await stopDebugging();
  expect(debugState().status).toBe('idle');
  begin('Web');
  await settle();
  expect(stopped).toEqual(['Web']);
  expect(debugState().sessions).toEqual({});
});

it('shows the exception it stopped on until it goes on', async () => {
  void startDebugging('p', config('Web'), null);
  await settle();
  begin('Web');
  starts[0]?.emit({ kind: 'capabilities', session: 'Web', capabilities: { supportsExceptionInfoRequest: true } });
  say('Web', 'stopped', { reason: 'exception', threadId: 1 });
  await settle();
  expect(debugState().exception).toEqual({
    type: 'TypeError',
    message: 'no total',
    session: 'Web',
    path: 'Web.ts',
    line: 3,
  });
  await step('continue');
  expect(debugState().exception).toBeNull();
});
