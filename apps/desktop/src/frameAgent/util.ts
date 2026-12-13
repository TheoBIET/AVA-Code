// Small timing and text helpers of the frame agent, free of the DOM so they can be tested in Node.

/** `text` cut at `max` characters, an ellipsis marking the cut. */
export function clip(text: string, max: number): string {
  return text.length > max ? text.slice(0, max - 1) + '…' : text;
}

/** What went wrong, as a sentence: an error's message, a string as is, `fallback` for anything else. */
export function errorText(value: unknown, fallback: string): string {
  try {
    if (value instanceof Error) return value.message || fallback;
    if (typeof value === 'string') return value || fallback;
  } catch {
    // A hostile getter: fall through.
  }
  return fallback;
}

/**
 * `fn` at most once per `ms`: a first call runs at once, calls within the window are folded into one at its end.
 */
export function throttle(fn: () => void, ms: number): () => void {
  let last = -Infinity;
  let timer: ReturnType<typeof setTimeout> | null = null;
  return () => {
    if (timer !== null) return;
    const wait = last + ms - Date.now();
    if (wait <= 0) {
      last = Date.now();
      fn();
      return;
    }
    timer = setTimeout(() => {
      timer = null;
      last = Date.now();
      fn();
    }, wait);
  };
}

/** `promise` as it settles, or a rejection with `message` once `ms` have passed. */
export function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
