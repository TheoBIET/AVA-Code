import type { Project } from './api';
import { baseName } from './format';

const key = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * The project a folder on disk belongs to: the project whose folder holds it, else the one one of its path segments
 * is named like, or like one of its services' repositories. `~/work/matepedia/release-v1` belongs to "Matepedia".
 */
export function projectForFolder(folder: string, projects: Project[]): Project | null {
  const inside = projects.find((p) => p.path !== null && (folder === p.path || folder.startsWith(`${p.path}/`)));
  if (inside) return inside;
  const segments = new Set(folder.split('/').map(key).filter(Boolean));
  return (
    projects.find(
      (p) =>
        segments.has(key(p.name)) ||
        p.services.some((s) => s.repo !== null && segments.has(key(baseName(s.repo.path)))),
    ) ?? null
  );
}

/** Items grouped under their project's name, else their folder's name; groups keep the items' order. */
export function groupByProject<T>(
  items: T[],
  folderOf: (item: T) => string | null,
  projects: Project[],
): { label: string; items: T[] }[] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const folder = folderOf(item);
    const label = folder ? (projectForFolder(folder, projects)?.name ?? baseName(folder)) : 'Unknown folder';
    groups.set(label, [...(groups.get(label) ?? []), item]);
  }
  return [...groups].map(([label, grouped]) => ({ label, items: grouped }));
}
