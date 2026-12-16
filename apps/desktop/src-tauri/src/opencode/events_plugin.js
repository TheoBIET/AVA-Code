// AVA's events plugin for OpenCode and Kilo, written by AVA into its app data folder and given to the agents it
// launches through their config (never the user's). It posts what the agent does to AVA (events.rs), as Claude Code's
// hooks do: quietly, never holding the agent up, and nothing at all outside AVA (no token in the environment).
import { spawnSync } from 'node:child_process';

const ENDPOINT = '__AVA_EVENTS_URL__';
const env = (name) => process.env[name] || '';

function headers() {
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${env('AVA_PROJECT_ID')}`,
    'X-AVA-Member': env('AVA_MEMBER_ID'),
    'X-Ava-Token': env('AVA_LOCAL_TOKEN'),
    'X-Ava-Terminal': env('AVA_TERMINAL_ID'),
  };
}

function payload(directory, event) {
  return JSON.stringify({ ava_runtime: env('AVA_AGENT') || 'opencode', cwd: directory, ...event });
}

function post(directory, event) {
  if (!env('AVA_LOCAL_TOKEN')) return;
  try {
    fetch(ENDPOINT, {
      method: 'POST',
      headers: headers(),
      body: payload(directory, event),
      signal: AbortSignal.timeout(2000),
    }).catch(() => {});
  } catch {
    // AVA is not there: nothing to tell.
  }
}

/** At exit nothing asynchronous runs anymore: curl, waited for a second at most. */
function postNow(directory, event) {
  if (!env('AVA_LOCAL_TOKEN')) return;
  try {
    const args = ['-s', '-m', '1', '-o', '/dev/null', '-X', 'POST'];
    for (const [name, value] of Object.entries(headers())) args.push('-H', `${name}: ${value}`);
    args.push('--data-binary', payload(directory, event), ENDPOINT);
    spawnSync('curl', args, { stdio: 'ignore', timeout: 1500 });
  } catch {
    // No curl, or AVA is gone: the agent ends all the same.
  }
}

function firstText(parts) {
  for (const part of parts || []) if (part && part.type === 'text' && part.text) return part.text;
  return '';
}

export const AvaEvents = async ({ directory }) => {
  // In AVA's terminals the agent's life is told here; a headless run's is told by AVA itself.
  const inTerminal = env('AVA_TERMINAL_ID') !== '';
  if (inTerminal) {
    post(directory, { event: 'started' });
    process.once('exit', () => postNow(directory, { event: 'ended' }));
  }
  return {
    event: async ({ event }) => {
      const type = event && event.type;
      if (type === 'session.idle') post(directory, { event: 'idle' });
      else if (type === 'permission.asked' || type === 'permission.updated' || type === 'question.asked')
        post(directory, { event: 'waiting', message: event.properties?.title || event.properties?.message || '' });
    },
    'chat.message': async (_input, output) => {
      post(directory, { event: 'prompt', prompt: firstText(output && output.parts) });
    },
    'tool.execute.before': async (input, output) => {
      post(directory, { event: 'tool', tool: input && input.tool, args: (output && output.args) || {} });
    },
  };
};
