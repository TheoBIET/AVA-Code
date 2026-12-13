// What an agent is told when the user asks it about the canvas: plain Markdown, the facts it needs to find the code.
import type { ElementFacts } from './protocol';
import type { Comment, Frame } from './types';

const px = (n: number) => Math.round(n);

/** A request about an element of a frame: the user's words first, then where the element is and what it is. */
export function elementPrompt(frame: Frame, facts: ElementFacts, ask: string, capture: string | null): string {
  const lines = [
    `- Frame: “${frame.name}”, \`${frame.url}\` at ${px(frame.width)} × ${px(frame.height)}`,
    facts.component
      ? `- Component: \`${facts.component}\`${facts.owners.length ? ` (inside ${facts.owners.map((o) => `\`${o}\``).join(' › ')})` : ''}`
      : '- Component: none named (the page does not say which component renders it)',
  ];
  if (facts.source) lines.push(`- Source: \`${facts.source}\``);
  lines.push(`- Element: \`<${facts.tag}>\`, selector \`${facts.path}\``);
  if (facts.text) lines.push(`- Text: “${facts.text}”`);
  const d = facts.docRect;
  lines.push(`- Box in the page: ${px(d.width)} × ${px(d.height)} at (${px(d.x)}, ${px(d.y)})`);
  if (capture) lines.push(`- Capture: \`${capture}\` (a PNG of the element, below the project's folder)`);
  const notes = [];
  if (frame.variant) {
    notes.push(
      `This frame shows variant ${frame.variant}: a page written to compare designs. Change the variant's page; a variant never reaches main.`,
    );
  }
  notes.push('The canvas reloads the frame as you save. Use the `ava-design` skill and its design tools to check.');
  return [ask.trim(), '', '---', '', 'About the element:', '', ...lines, '', ...notes].join('\n');
}

/** A request about a comment on a frame: the user's words, the comment and its replies quoted, then the element. */
export function commentPrompt(frame: Frame, comment: Comment, ask: string): string {
  const quote = (author: string, body: string) =>
    body
      .trim()
      .split('\n')
      .map((line, i) => (i === 0 ? `> ${author}: ${line}` : `> ${line}`));
  // The comments the user writes are signed `you`: the agent reads them as the user's.
  const who = (author: string) => (author === 'you' ? 'The user' : author);
  const thread = [comment, ...comment.replies].flatMap((c) => quote(who(c.author), c.body));
  const lines = [`- Frame: “${frame.name}”, \`${frame.url}\` at ${px(frame.width)} × ${px(frame.height)}`];
  const a = comment.anchor;
  if (a) {
    lines.push(
      a.component
        ? `- Component: \`${a.component}\`${a.owners.length ? ` (inside ${a.owners.map((o) => `\`${o}\``).join(' › ')})` : ''}`
        : '- Component: none named (the page does not say which component renders it)',
      `- Element: selector \`${a.path}\``,
    );
    if (a.text) lines.push(`- Text: “${a.text}”`);
    lines.push(`- Box in the page: ${px(a.rect.width)} × ${px(a.rect.height)} at (${px(a.rect.x)}, ${px(a.rect.y)})`);
  }
  if (comment.capture)
    lines.push(`- Capture: \`${comment.capture}\` (a PNG of the element, below the project's folder)`);
  const notes = [];
  if (frame.variant) {
    notes.push(
      `This frame shows variant ${frame.variant}: a page written to compare designs. Change the variant's page; a variant never reaches main.`,
    );
  }
  notes.push(
    'Answer on the canvas with `design_comment_reply`, and resolve it with `design_comment_resolve` once done. Prove the change with `design_proof`.',
  );
  return [
    ask.trim(),
    '',
    '---',
    '',
    'The comment:',
    '',
    ...thread,
    '',
    'About the element:',
    '',
    ...lines,
    '',
    ...notes,
  ].join('\n');
}

/** A request for variants of a surface: three real pages of the app, side by side on the canvas. */
export function variantsPrompt(subject: string): string {
  return [
    `Propose 3 variants of ${subject.trim()}.`,
    '',
    'Use the `ava-design` skill: write each variant as a real page of the app in this session (not a mockup), add',
    'the three to the design canvas in one section, each a Desktop frame with its Phone twin, labelled A, B and C.',
    'Variants are for comparing: they never reach main. Then tell me which one you would pick and why.',
  ].join('\n');
}
