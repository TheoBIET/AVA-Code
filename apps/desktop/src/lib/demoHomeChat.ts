/*
 * What Home's chat shows in `pnpm dev:web`, where there is no agent: the lead's past conversations and its answers,
 * played back, so the chat looks as it does in the app (screenshots, the website's clips). Never used in the app itself.
 */

import type { ChatEvent, HomeChat } from './api';
import { type DemoChat, demoModels } from './demoChat';

const HOUR = 3_600_000;

/** The demo's conversations with the lead, the most recent first. */
export function sampleHomeChats(now = Date.now()): HomeChat[] {
  return [
    {
      id: 'home-weekly',
      agent: 'claude',
      account: null,
      folder: null,
      conversation: 'demo-weekly',
      title: 'Weekly status of every project',
      createdAt: now - 2 * HOUR,
      updatedAt: now - HOUR,
    },
    {
      id: 'home-release',
      agent: 'opencode',
      account: null,
      folder: null,
      conversation: 'ses_demo_release',
      title: 'Draft the release notes of Halden Store 2.4',
      createdAt: now - 6 * HOUR,
      updatedAt: now - 5 * HOUR,
    },
    {
      id: 'home-issues',
      agent: 'codex',
      account: null,
      folder: null,
      conversation: 'demo-issues',
      title: 'Anything new on GitHub for Halden Store?',
      createdAt: now - 26 * HOUR,
      updatedAt: now - 24 * HOUR,
    },
  ];
}

/** A past conversation of the demo, as chat events. */
export function sampleHomeHistory(chatId: string, now = Date.now()): ChatEvent[] {
  const at = now - HOUR;
  if (chatId === 'home-issues') {
    return [
      { type: 'user', text: 'Anything new on GitHub for Halden Store?', at },
      {
        type: 'tool',
        id: 'h1',
        name: 'Bash',
        summary: 'gh issue list --repo halden/store --state open --limit 20',
        status: 'running',
        at: at + 2000,
      },
      { type: 'tool', id: 'h1', name: '', summary: '', status: 'done', output: '7 open issues', at: at + 3500 },
      {
        type: 'tool',
        id: 'h2',
        name: 'mcp__ava-board__create_task',
        summary: 'Halden Store · Checkout fails with an expired coupon',
        status: 'running',
        at: at + 4000,
      },
      { type: 'tool', id: 'h2', name: '', summary: '', status: 'done', output: 'Created STO-31', at: at + 4600 },
      {
        type: 'message',
        text: 'Seven issues are open. Two are new since Monday: **#212** (checkout fails with an expired coupon) and **#214** (a typo on the returns page). I put #212 on the board as **STO-31**, a bug.',
        at: at + 9000,
      },
      { type: 'turnEnd', at: at + 9100 },
    ];
  }
  if (chatId === 'home-release') {
    return [
      { type: 'user', text: 'Draft the release notes of Halden Store 2.4 from the merged pull requests.', at },
      {
        type: 'tool',
        id: 'r1',
        name: 'bash',
        summary: 'git log v2.3.0..main --merges --oneline',
        status: 'running',
        at: at + 1800,
      },
      { type: 'tool', id: 'r1', name: '', summary: '', status: 'done', output: '14 merges', at: at + 2600 },
      {
        type: 'message',
        text: '**Halden Store 2.4**\n\n- Checkout: address autocomplete and saved cards\n- Returns: a label in one click\n- Fixed: an expired coupon no longer blocks the payment (#212)\n\nWritten on Halden’s own Qwen3 Coder, through OpenCode: nothing left the company’s network.',
        at: at + 7000,
      },
      { type: 'turnEnd', cost: 0, at: at + 7100 },
    ];
  }
  if (chatId !== 'home-weekly') return [];
  return [
    {
      type: 'user',
      text: 'Give me the weekly status of every project: what moved, what is blocked, what needs me.',
      at,
    },
    {
      type: 'tool',
      id: 'w1',
      name: 'mcp__ava-board__list_tasks',
      summary: 'Halden Store',
      status: 'running',
      input: '{\n  "project": "Halden Store"\n}',
      at: at + 1500,
    },
    { type: 'tool', id: 'w1', name: '', summary: '', status: 'done', output: '24 tasks, 6 in progress', at: at + 2600 },
    {
      type: 'tool',
      id: 'w2',
      name: 'mcp__ava-board__list_tasks',
      summary: 'Halden Website',
      status: 'running',
      at: at + 2700,
    },
    { type: 'tool', id: 'w2', name: '', summary: '', status: 'done', output: '11 tasks, 2 in progress', at: at + 3400 },
    {
      type: 'tool',
      id: 'w3',
      name: 'Read',
      summary: '~/Documents/Halden memory/projects/halden-store/MEMORY.md',
      status: 'running',
      at: at + 3500,
    },
    { type: 'tool', id: 'w3', name: '', summary: '', status: 'done', output: 'Read 48 lines', at: at + 3900 },
    {
      type: 'message',
      text: `## This week

**Halden Store** moved the most: the coupon rounding fix is merged and the PDF invoice shows the coupon line. Checkout's address autocomplete is in review.

| Project | Done | In progress | Blocked |
| --- | ---: | ---: | ---: |
| Halden Store | 9 | 6 | 1 |
| Halden Website | 4 | 2 | 0 |

### Needs you

- [ ] Approve the Stripe tax settings for the EU launch (blocks *Checkout: VAT by country*)
- [ ] Pick a date for the spring catalogue shoot`,
      at: at + 12_000,
    },
    { type: 'turnEnd', cost: 0.42, at: at + 12_100 },
  ];
}

/**
 * What the lead does for a message in the demo: the tools it calls (name, summary, output) and its answer. Asked what
 * blocks, it reads every board and the team's messages; asked to unblock, it hands the work out and starts the members;
 * else a look at the store's board.
 */
function answer(text: string): { tools: [string, string, string][]; reply: string } {
  if (/block/i.test(text) && !/unblock/i.test(text)) {
    return {
      tools: [
        ['mcp__ava-board__list_projects', 'Every project', '4 projects'],
        ['mcp__ava-board__list_tasks', 'Halden Store', '26 tasks, 2 blocked'],
        ['mcp__ava-board__list_tasks', 'Tidewater', '7 tasks, 1 waiting on you'],
        ['mcp__ava-board__list_tasks', 'Atlas · Relay', '7 tasks, none blocked'],
        ['mcp__ava-orchestrator__get_messages', 'Messages to the lead', '1 blocker reported'],
        ['Read', 'projects/halden-store/MEMORY.md', 'Read 48 lines'],
      ],
      reply: `Three things hold the week back, two of them on you.

| Project | Blocked | Waiting on |
| --- | --- | --- |
| Halden Store | **STO-7** Partial refunds | **You**: the \`refunds:write\` role in Stripe |
| Halden Store | **STO-12** Load test at 5× the peak | **STO-6** Idempotency keys, in review |
| Tidewater | **TID-4** App Store screenshots | **You**: the privacy labels, due in 9 days |

Atlas and Relay are clear: search v2 and the preview environments are moving.

### Needs you

- [ ] Grant the Payments Specialist \`refunds:write\` in Stripe (2 min)
- [ ] Answer the App Store’s privacy questions for Tidewater

Shall I get STO-6 reviewed so the load test can start?`,
    };
  }
  if (/unblock|yes|review|start/i.test(text)) {
    return {
      tools: [
        ['mcp__ava-board__update_task', 'STO-6 · assignee Code Reviewer', 'Assigned, the member is starting'],
        ['mcp__ava-orchestrator__send_message', 'Code Reviewer · review STO-6', 'Sent'],
        ['mcp__ava-orchestrator__start_member', 'Load Tester · STO-12', 'Starting in a session of its own'],
      ],
      reply:
        'Done. The **Code Reviewer** has STO-6 and is reviewing it in a session of its own; the **Load Tester** is set up on STO-12 and starts the run as soon as the review passes. Both report to me, and you get the result in your inbox.',
    };
  }
  return {
    tools: [['mcp__ava-board__list_tasks', 'Halden Store', '26 tasks, 6 in progress']],
    reply:
      'Six tasks are in progress on **Halden Store**. The one closest to done is *Checkout: address autocomplete*, in review since yesterday.',
  };
}

/** The lead in the demo: ready at once, then each message answered with a look at the boards, streamed. */
export function playHomeChat(agent: string, emit: (event: ChatEvent) => void): DemoChat {
  let stopped = false;
  let interrupted = false;
  let calls = 0;
  const pause = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));
  const alive = () => !stopped && !interrupted;
  let model = 'claude-opus-5-5';
  if (agent === 'codex') model = 'gpt-5.2-codex';
  if (agent === 'opencode' || agent === 'kilo') model = 'halden/qwen3-coder-32b';
  emit({ type: 'ready', conversation: 'demo-home', model });
  // OpenCode's and Kilo's pickers: the in-house models first, and their build and plan modes.
  if (agent === 'opencode' || agent === 'kilo') emit(demoModels(agent));

  async function turn(text: string, attachments?: string[]) {
    emit({ type: 'user', text, attachments });
    await pause(500);
    const { tools, reply } = answer(text);
    for (const [name, summary, output] of tools) {
      if (!alive()) return;
      const id = `l${++calls}`;
      emit({ type: 'tool', id, name, summary, status: 'running' });
      await pause(650);
      if (!alive()) return;
      emit({ type: 'tool', id, name: '', summary: '', status: 'done', output });
      await pause(150);
    }
    for (const word of reply.split(/(?<= )/)) {
      if (!alive()) return;
      emit({ type: 'delta', text: word });
      await pause(28);
    }
    if (!alive()) return;
    emit({ type: 'message', text: reply });
    emit({ type: 'turnEnd', cost: 0.05 });
  }

  return {
    stop: () => {
      stopped = true;
    },
    answer: () => {},
    send: (text, attachments) => {
      interrupted = false;
      void turn(text, attachments);
    },
    interrupt: () => {
      interrupted = true;
      emit({ type: 'turnEnd' });
    },
  };
}
