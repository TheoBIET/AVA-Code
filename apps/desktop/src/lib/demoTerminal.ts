/*
 * What a terminal shows in `pnpm dev:web`, where there is no shell: a recorded agent session played back, so the
 * Code tab looks as it does in the app (screenshots, the website's GIFs). Never used in the app itself.
 */

type Step = { text: string; wait: number; typed?: boolean };

const ESC = '\x1b[';
const reset = `${ESC}0m`;
const dim = (s: string) => `${ESC}2m${s}${reset}`;
const bold = (s: string) => `${ESC}1m${s}${reset}`;
const orange = (s: string) => `${ESC}38;5;173m${s}${reset}`;
const green = (s: string) => `${ESC}32m${s}${reset}`;
const red = (s: string) => `${ESC}31m${s}${reset}`;
const added = (s: string) => `${ESC}48;2;24;58;38m${ESC}38;2;190;235;200m${s}${reset}`;
const removed = (s: string) => `${ESC}48;2;70;28;32m${ESC}38;2;245;190;190m${s}${reset}`;
const nl = '\r\n';

/** Claude Code's welcome box, its right edge lined up whatever the lines hold. */
function welcome(cwd: string): string {
  const width = 58;
  const lines = [
    `${orange('✻')} ${bold('Welcome to Claude Code!')}`,
    '',
    `  ${dim('/help for help, /status for your current setup')}`,
    '',
    `  ${dim(`cwd: ${cwd}`)}`,
  ];
  // oxlint-disable-next-line no-control-regex
  const visible = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '').length;
  const row = (s: string) =>
    `${orange('│')} ${s}${' '.repeat(Math.max(0, width - 2 - visible(s)))} ${orange('│')}${nl}`;
  return `${orange(`╭${'─'.repeat(width)}╮`)}${nl}${lines.map(row).join('')}${orange(`╰${'─'.repeat(width)}╯`)}${nl}${nl}`;
}

const tool = (name: string, args: string) => `${green('⏺')} ${bold(name)}(${args})${nl}`;
const result = (text: string) => `  ${dim('⎿')}  ${text}${nl}`;
const say = (text: string) => `${nl}⏺ ${text}${nl}${nl}`;

const claude: Step[] = [
  { text: welcome('~/ava/sessions/halden-store/stripe-elements'), wait: 400 },
  { text: `${bold('>')} `, wait: 300 },
  {
    text: 'Wire Stripe Elements into the checkout form, as the task on the board says. Keep the coupon field.',
    wait: 900,
    typed: true,
  },
  { text: nl, wait: 500 },
  { text: say("I'll read the checkout form and the payment helper first."), wait: 700 },
  { text: tool('Read', 'apps/web/src/checkout/CheckoutForm.tsx') + result('Read 142 lines'), wait: 500 },
  { text: tool('Read', 'apps/web/src/checkout/pay.ts') + result('Read 38 lines'), wait: 500 },
  {
    text: `${tool('ava-boards - update_task', 'status: "inProgress"')}${result('Moved "Wire Stripe Elements into the checkout form" to In progress')}`,
    wait: 900,
  },
  {
    text:
      say('The card field is a plain input today. Replacing it with the Payment Element:') +
      tool('Update', 'apps/web/src/checkout/CheckoutForm.tsx') +
      result(`Updated with ${green('24 additions')} and ${red('9 removals')}`) +
      `      ${dim('31')}   <form onSubmit={submit} className="checkout">${nl}` +
      `      ${dim('32')} ${removed('-   <CardInput value={card} onChange={setCard} />            ')}${nl}` +
      `      ${dim('32')} ${added('+   <Elements stripe={stripe} options={{ clientSecret }}>  ')}${nl}` +
      `      ${dim('33')} ${added('+     <PaymentElement options={{ layout: "tabs" }} />       ')}${nl}` +
      `      ${dim('34')} ${added('+   </Elements>                                           ')}${nl}` +
      `      ${dim('35')}     <CouponField value={coupon} onChange={setCoupon} />${nl}`,
    wait: 1400,
  },
  {
    text: `${nl}${tool('Bash', 'pnpm --filter @halden/web test checkout')}${result(`${green('✓')} 14 tests passed ${dim('(2.1s)')}`)}`,
    wait: 1200,
  },
  {
    text: `${say('The form now confirms the payment with 3-D Secure when the bank asks for it. Next: the Apple Pay button.')}`,
    wait: 800,
  },
];

/** Claude Code's spinner, still turning once the recording is played: the agent is at work, not done. */
const SPINNER = ['·', '✢', '✳', '✶', '✻', '✽', '✻', '✶', '✳', '✢'];
const spinning = (frame: number) =>
  `\r${orange(SPINNER[frame % SPINNER.length] ?? '✻')} Wiring the Apple Pay button… ${dim(`(${Math.floor(frame / 8)}s · esc to interrupt)`)}`;

const codex: Step[] = [
  { text: `${bold('>_ OpenAI Codex')} ${dim('(research preview)')}${nl}${nl}`, wait: 300 },
  {
    text: `${dim('model:')} gpt-6-astra   ${dim('directory:')} ~/ava/sessions/halden-store/refund-endpoint${nl}${nl}`,
    wait: 400,
  },
  { text: `${bold('user')}${nl}`, wait: 200 },
  { text: 'Add partial refunds to the refund endpoint, with the webhook.', wait: 600, typed: true },
  { text: `${nl}${nl}${bold('codex')}${nl}Reading src/refunds.rs and the webhook handler.${nl}${nl}`, wait: 900 },
  { text: `${dim('$')} cargo test refunds${nl}${green('test result: ok.')} 22 passed; 0 failed${nl}`, wait: 0 },
];

/** Plays the session for this agent (or a shell prompt) into the terminal; returns a stop function. */
export function playDemoTerminal(write: (text: string) => void, agent: string | null): () => void {
  const shell: Step[] = [{ text: `${green('jules@halden')} ${dim('~/dev/halden-store')} ${bold('%')} `, wait: 0 }];
  const steps = { claude, codex }[agent ?? ''] ?? shell;
  const timers: number[] = [];
  let at = 300;
  for (const step of steps) {
    if (step.typed) {
      for (const char of step.text) {
        timers.push(window.setTimeout(() => write(char), at));
        at += 28;
      }
    } else {
      const text = step.text;
      timers.push(window.setTimeout(() => write(text), at));
    }
    at += step.wait;
  }
  let spinner = 0;
  if (steps === claude) {
    timers.push(
      window.setTimeout(() => {
        let frame = 0;
        write(spinning(frame));
        spinner = window.setInterval(() => write(spinning(++frame)), 125);
      }, at),
    );
  }
  return () => {
    for (const timer of timers) window.clearTimeout(timer);
    window.clearInterval(spinner);
  };
}
