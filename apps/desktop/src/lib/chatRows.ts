import type { ChatEvent } from './api';

/** What a chat shows, one row at a time, built from the agent's events. */
export type ChatRow =
  | { kind: 'user'; text: string }
  | { kind: 'assistant'; text: string; streaming: boolean }
  | {
      kind: 'tool';
      id: string;
      name: string;
      summary: string;
      status: 'running' | 'done' | 'failed';
      output: string | null;
    }
  | { kind: 'permission'; request: string; tool: string; summary: string; answer: boolean | null }
  | { kind: 'notice'; text: string }
  | { kind: 'error'; text: string }
  | { kind: 'exit'; error: string | null };

export type ChatState = {
  rows: ChatRow[];
  model: string | null;
  conversation: string | null;
  /** The cost of the last turn, when the agent says. */
  cost: number | null;
};

export const emptyChat: ChatState = { rows: [], model: null, conversation: null, cost: null };

/** Streamed text that never got its final message (a turn cut off) is just text. */
function settled(rows: ChatRow[]): ChatRow[] {
  return rows.map((r) => (r.kind === 'assistant' && r.streaming ? { ...r, streaming: false } : r));
}

/** The chat after one more event. */
export function foldChat(state: ChatState, event: ChatEvent): ChatState {
  const { rows } = state;
  const last = rows.at(-1);
  switch (event.type) {
    case 'ready':
      return { ...state, conversation: event.conversation || state.conversation, model: event.model ?? state.model };
    case 'user':
      return { ...state, rows: [...settled(rows), { kind: 'user', text: event.text }] };
    case 'delta':
      if (last?.kind === 'assistant' && last.streaming) {
        return { ...state, rows: [...rows.slice(0, -1), { ...last, text: last.text + event.text }] };
      }
      return { ...state, rows: [...rows, { kind: 'assistant', text: event.text, streaming: true }] };
    case 'message':
      if (last?.kind === 'assistant' && last.streaming) {
        return { ...state, rows: [...rows.slice(0, -1), { kind: 'assistant', text: event.text, streaming: false }] };
      }
      return { ...state, rows: [...rows, { kind: 'assistant', text: event.text, streaming: false }] };
    case 'tool': {
      const at = rows.findIndex((r) => r.kind === 'tool' && r.id === event.id);
      const before = at >= 0 ? rows[at] : undefined;
      const known = before?.kind === 'tool' ? before : undefined;
      const row: ChatRow = {
        kind: 'tool',
        id: event.id,
        name: event.name || known?.name || 'Tool',
        summary: event.summary || known?.summary || '',
        status: event.status,
        output: event.output ?? known?.output ?? null,
      };
      if (at >= 0) return { ...state, rows: rows.map((r, i) => (i === at ? row : r)) };
      return { ...state, rows: [...settled(rows), row] };
    }
    case 'permission':
      return {
        ...state,
        rows: [
          ...rows,
          { kind: 'permission', request: event.request, tool: event.tool, summary: event.summary, answer: null },
        ],
      };
    case 'answered':
      return {
        ...state,
        rows: rows.map((r) =>
          r.kind === 'permission' && r.request === event.request ? { ...r, answer: event.allowed } : r,
        ),
      };
    case 'turnEnd': {
      const next = settled(rows);
      return {
        ...state,
        cost: event.cost ?? state.cost,
        rows: event.error ? [...next, { kind: 'error', text: event.error }] : next,
      };
    }
    case 'notice':
      return { ...state, rows: [...rows, { kind: 'notice', text: event.text }] };
    case 'exit':
      return { ...state, rows: [...settled(rows), { kind: 'exit', error: event.error ?? null }] };
  }
}

/**
 * A transcript read back: what was in flight when AVA stopped is over (a tool still running, a question nobody can
 * answer now), and the old exits are not shown.
 */
export function replayChat(events: ChatEvent[]): ChatState {
  const state = events.filter((e) => e.type !== 'exit').reduce(foldChat, emptyChat);
  return {
    ...state,
    rows: state.rows.map((r) => {
      if (r.kind === 'tool' && r.status === 'running') return { ...r, status: 'failed' as const };
      if (r.kind === 'permission' && r.answer === null) return { ...r, answer: false };
      return r;
    }),
  };
}

/** Whether the transcript holds something the agent has said or been told: the conversation exists, so it resumes. */
export const hasConversation = (events: ChatEvent[]) => events.some((e) => e.type === 'user');
