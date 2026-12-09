/** The files a project opened last, newest first (⌘P lists them first). */
const MAX = 50;
const keyOf = (projectId: string) => `ava.recent.${projectId}`;

export function recentFiles(projectId: string): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(keyOf(projectId)) ?? '[]');
    return Array.isArray(value) ? value.filter((p): p is string => typeof p === 'string') : [];
  } catch {
    return [];
  }
}

export function noteOpened(projectId: string, path: string) {
  const list = [path, ...recentFiles(projectId).filter((p) => p !== path)].slice(0, MAX);
  localStorage.setItem(keyOf(projectId), JSON.stringify(list));
}
