import { toast } from 'sonner';

import { errorMessage } from './api';

type Options = {
  /** A toast with the same id replaces the one on screen instead of stacking: for repeated failures. */
  id?: string | number;
  /** Adds a Retry button that runs it. */
  retry?: () => unknown;
};

/**
 * A backend error as one plain sentence: its first line, without the `Error:` or `fatal:` a tool puts in front,
 * capitalised and ending with a full stop.
 */
export function plainSentence(error: unknown): string {
  const line =
    errorMessage(error)
      .split('\n')
      .map((l) => l.trim())
      .find(Boolean) ?? '';
  const text = line.replace(/^(error|fatal|warning)(\[\w+\])?:\s*/i, '').trim();
  if (!text) return 'Something went wrong.';
  const sentence = text.charAt(0).toUpperCase() + text.slice(1);
  return /[.!?…)]$/.test(sentence) ? sentence : `${sentence}.`;
}

const action = (retry: Options['retry']) => (retry ? { label: 'Retry', onClick: () => void retry() } : undefined);

/** AVA's toasts (the `Toaster` in the app shell): a title, a one-line detail and an optional action. */
export const notify = {
  /** What failed as the title, the backend's reason as the detail. Errors stay until read: 8 seconds. */
  error(title: string, error?: unknown, { id, retry }: Options = {}) {
    return toast.error(title, {
      id,
      description: error === undefined ? undefined : plainSentence(error),
      action: action(retry),
      duration: 8000,
    });
  },
  /** `action` adds a button: "Show in Finder" for a file just saved. */
  success(
    title: string,
    detail?: string,
    { id, action }: Options & { action?: { label: string; onClick: () => void } } = {},
  ) {
    return toast.success(title, { id, description: detail, action });
  },
  info(title: string, detail?: string, { id }: Options = {}) {
    return toast.info(title, { id, description: detail });
  },
  /** Something worth a look, with what to do about it: the watchdog's critical state. */
  warning(
    title: string,
    detail: string | undefined,
    action: { label: string; onClick: () => void },
    { id }: Options = {},
  ) {
    return toast.warning(title, { id, description: detail, action, duration: 12_000 });
  },
  /** A spinner until a `success` or an `error` with the id it returns takes its place. */
  loading(title: string, detail?: string) {
    return toast.loading(title, { description: detail });
  },
  dismiss(id?: string | number) {
    toast.dismiss(id);
  },
};
