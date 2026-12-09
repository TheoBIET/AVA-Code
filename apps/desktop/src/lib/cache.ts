/**
 * What a view showed last, kept so it paints at once the next time, while the fresh answer loads (stale while
 * revalidate). In memory, and in localStorage so a relaunch paints at once too. Small answers only.
 */
const memory = new Map<string, unknown>();
const PREFIX = 'ava.cache.';
const MAX = 200_000;

// A key is always read back by the view that wrote it, with the type it wrote.
/* oxlint-disable typescript/no-unsafe-type-assertion */
export function peek<T>(key: string): T | null {
  if (memory.has(key)) return memory.get(key) as T;
  try {
    const text = localStorage.getItem(PREFIX + key);
    if (text === null) return null;
    const value: unknown = JSON.parse(text);
    memory.set(key, value);
    return value as T;
  } catch {
    return null;
  }
}
/* oxlint-enable typescript/no-unsafe-type-assertion */

export function keep<T>(key: string, value: T): T {
  memory.set(key, value);
  try {
    const text = JSON.stringify(value);
    if (text.length <= MAX) localStorage.setItem(PREFIX + key, text);
  } catch {
    // A full storage only loses the next instant paint.
  }
  return value;
}
