import { describe, expect, it } from 'vitest';

import type { DebugConfig } from './api';
import { answerPick, asksForProcess, matchingProcesses, withProcess } from './debugAttach';

const config = (extra: Record<string, unknown>): DebugConfig => ({
  name: 'Attach',
  type: 'node',
  request: 'attach',
  adapter: 'node',
  source: 'launch.json',
  config: { name: 'Attach', ...extra },
});

describe('withProcess', () => {
  it('asks only when the configuration does', async () => {
    const port = config({ port: 9229 });
    expect(asksForProcess(port)).toBe(false);
    expect(await withProcess('p', port)).toBe(port);
    for (const command of ['pickProcess', 'PickProcess', 'extension.pickNodeProcess', 'lldb.pickMyProcess'])
      expect(asksForProcess(config({ processId: `\${command:${command}}` }))).toBe(true);
  });

  it('fills the process picked, wherever it is asked for', async () => {
    const picking = withProcess(
      'p',
      config({ processId: '${command:pickProcess}', args: ['--pid=${command:pickProcess}'] }),
    );
    answerPick(812);
    expect((await picking)?.config).toEqual({ name: 'Attach', processId: '812', args: ['--pid=812'] });
    const givenUp = withProcess('p', config({ processId: '${command:pickProcess}' }));
    answerPick(null);
    expect(await givenUp).toBeNull();
  });
});

it('filters processes by every word', () => {
  const p = (pid: number, name: string, command: string) => ({ pid, name, command, elapsed: 1, node: true });
  const list = [p(41, 'node', 'next-server (v15)'), p(412, 'node', 'node api/server.js'), p(7, 'postgres', 'postgres')];
  expect(matchingProcesses(list, 'Node server').map((x) => x.pid)).toEqual([41, 412]);
  expect(matchingProcesses(list, '412').map((x) => x.pid)).toEqual([412]);
  expect(matchingProcesses(list, '')).toHaveLength(3);
});
