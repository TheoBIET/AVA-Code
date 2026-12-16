/**
 * Reads a map by a name a design or an agent chose (a token, a node id, an icon): only the map's own keys count, so
 * `constructor` or `toString` never come back as `Object.prototype`'s functions. Pure.
 */
export function own<T>(map: Readonly<Record<string, T>> | null | undefined, key: string): T | undefined {
  return map && Object.hasOwn(map, key) ? map[key] : undefined;
}
