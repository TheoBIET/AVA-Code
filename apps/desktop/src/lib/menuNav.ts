// Moving through a menu's rows with the keyboard, as the app's menus do: arrows wrap, Home and End jump to the ends.

/** The row a key moves to from row `at` (-1: none focused) among `count`; null when the key does not move. */
export function menuStep(at: number, count: number, key: string): number | null {
  if (count <= 0) return null;
  switch (key) {
    case 'ArrowDown':
      return at < 0 ? 0 : (at + 1) % count;
    case 'ArrowUp':
      return at < 0 ? count - 1 : (at - 1 + count) % count;
    case 'Home':
      return 0;
    case 'End':
      return count - 1;
    default:
      return null;
  }
}
