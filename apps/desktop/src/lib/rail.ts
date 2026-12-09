import type { Project, RailEntry } from './api';

/** Where a dragged project or folder lands: before or after an item, or onto it (a project makes a folder). */
export type RailDrop = { where: 'before' | 'after' | 'onto'; id: string };

type Folder = Extract<RailEntry, { kind: 'folder' }>;

/** The rail with every project once: new ones last, gone ones out, a folder of one turned back into its project. */
export function normalizeRail(rail: RailEntry[], projects: Project[]): RailEntry[] {
  const known = new Set(projects.map((p) => p.id));
  const seen = new Set<string>();
  const keep = (id: string) => known.has(id) && !seen.has(id) && Boolean(seen.add(id));
  const out: RailEntry[] = [];
  for (const entry of rail) {
    if (entry.kind === 'project') {
      if (keep(entry.id)) out.push(entry);
      continue;
    }
    const inside = entry.projects.filter(keep);
    if (inside.length === 1 && inside[0]) out.push({ kind: 'project', id: inside[0] });
    else if (inside.length > 1) out.push({ ...entry, projects: inside });
  }
  for (const p of projects) if (!seen.has(p.id)) out.push({ kind: 'project', id: p.id });
  return out;
}

/** The rail without a project or a folder, wherever it is. */
function without(rail: RailEntry[], id: string): RailEntry[] {
  return rail
    .filter((e) => e.id !== id)
    .map((e) => (e.kind === 'folder' ? { ...e, projects: e.projects.filter((p) => p !== id) } : e));
}

/** The rail once `dragged` (a project or a folder) is dropped. */
export function dropOnRail(rail: RailEntry[], dragged: string, drop: RailDrop, projects: Project[]): RailEntry[] {
  if (drop.id === dragged) return rail;
  const moving = rail.find((e) => e.id === dragged);
  const isFolder = moving?.kind === 'folder';
  const rest = without(rail, dragged);
  const top = rest.findIndex((e) => e.id === drop.id);
  const holder = rest.find((e): e is Folder => e.kind === 'folder' && e.projects.includes(drop.id));

  // A folder moves only between the rail's items, never into another folder.
  if (isFolder) {
    const at = top >= 0 ? top : rest.findIndex((e) => e.id === holder?.id);
    if (at < 0) return rail;
    const next = [...rest];
    next.splice(drop.where === 'before' ? at : at + 1, 0, moving);
    return normalizeRail(next, projects);
  }

  const next = [...rest];
  const target = next[top];
  if (drop.where === 'onto' && target?.kind === 'folder') {
    next[top] = { ...target, projects: [...target.projects, dragged] };
  } else if (drop.where === 'onto' && target?.kind === 'project') {
    next[top] = { kind: 'folder', id: crypto.randomUUID(), name: '', open: false, projects: [drop.id, dragged] };
  } else if (holder) {
    // Next to a project of a folder: into that folder, there.
    const at = holder.projects.indexOf(drop.id) + (drop.where === 'before' ? 0 : 1);
    const inside = [...holder.projects];
    inside.splice(at, 0, dragged);
    const h = next.findIndex((e) => e.id === holder.id);
    next[h] = { ...holder, projects: inside };
  } else if (top >= 0) {
    next.splice(drop.where === 'before' ? top : top + 1, 0, { kind: 'project', id: dragged });
  } else {
    return rail;
  }
  return normalizeRail(next, projects);
}
