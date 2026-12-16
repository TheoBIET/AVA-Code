import type { DebugAdapterId, DebugAdapterStatus, ExceptionFilter } from './api';

/** What the exceptions' part of the debugger reads and says, apart from its state (`lib/debug.ts`). */
export type ExceptionGroup = {
  adapter: DebugAdapterId;
  name: string;
  filters: (ExceptionFilter & { enabled: boolean })[];
};

/** What an adapter said it can stop on, in its capabilities. */
export function announcedFilters(capabilities: Record<string, unknown>): ExceptionFilter[] {
  const list = capabilities.exceptionBreakpointFilters;
  if (!Array.isArray(list)) return [];
  return list.flatMap((f: unknown) => {
    if (!f || typeof f !== 'object' || !('filter' in f) || typeof f.filter !== 'string') return [];
    return [
      {
        filter: f.filter,
        label: 'label' in f && typeof f.label === 'string' ? f.label : f.filter,
        ...('description' in f && typeof f.description === 'string' ? { description: f.description } : {}),
        default: 'default' in f && f.default === true,
      },
    ];
  });
}

/**
 * The checkboxes of these adapters: the filters a session announced, else those AVA knows the adapter has; on when
 * chosen in the project, else by the adapter's own default.
 */
export function exceptionGroups(
  wanted: DebugAdapterId[],
  adapters: DebugAdapterStatus[],
  sessions: { adapter: DebugAdapterId; capabilities: Record<string, unknown> }[],
  saved: Record<string, string[]>,
): ExceptionGroup[] {
  return [...new Set(wanted)].flatMap((id) => {
    const adapter = adapters.find((a) => a.id === id);
    const live = sessions.filter((s) => s.adapter === id).map((s) => announcedFilters(s.capabilities));
    const filters = live.find((f) => f.length > 0) ?? adapter?.exceptionFilters ?? [];
    if (filters.length === 0) return [];
    const chosen = saved[id];
    return [
      {
        adapter: id,
        name: adapter?.name ?? id,
        filters: filters.map((f) => ({ ...f, enabled: chosen ? chosen.includes(f.filter) : f.default === true })),
      },
    ];
  });
}

export type ExceptionText = { type: string; message: string };

const textOf = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

/**
 * An exception's type and message, from `exceptionInfo` when the adapter answers it, else from the `stopped` event.
 * Adapters put them in different places: debugpy in `details`, js-debug as `Type: message` in the description.
 */
export function describeException(
  info: Record<string, unknown> | null,
  stopped: Record<string, unknown>,
): ExceptionText {
  const details = info?.details && typeof info.details === 'object' ? { ...info.details } : {};
  const detail: Record<string, unknown> = details;
  let type = textOf(detail.typeName) || textOf(info?.exceptionId);
  let message =
    textOf(detail.message) || textOf(info?.description) || textOf(stopped.text) || textOf(stopped.description);
  const typed = /^(?:Uncaught\s+)?([A-Za-z_$][\w$.]*(?:Error|Exception|Interrupt|Exit)?):\s+([\s\S]+)$/.exec(message);
  if (typed && (!type || typed[1] === type || !/(Error|Exception)$/.test(type))) {
    type = typed[1] ?? type;
    message = typed[2] ?? message;
  }
  // The message only: the stack is the call stack's.
  message = message.split(/\n\s+at /)[0]?.trim() ?? message;
  if (message === type) message = '';
  return { type: type || 'Exception', message };
}
