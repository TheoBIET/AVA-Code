import { ArrowRight, X } from 'lucide-react';
import { type PointerEvent, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { type BoardAccess, type Project, api, errorMessage } from '@/lib/api';
import { optimistic } from '@/lib/optimistic';

import { Toggle } from './AppearanceSettings';
import { ProjectLogo } from './ProjectLogo';

const RADIUS = 26;
const HEIGHT = 340;

type Point = { x: number; y: number };

/** The projects on an ellipse, the first at the top, in the rail's order. */
function layout(count: number, width: number): Point[] {
  if (count === 1) return [{ x: width / 2, y: HEIGHT / 2 }];
  const rx = Math.max(80, width / 2 - 90);
  const ry = HEIGHT / 2 - 60;
  return Array.from({ length: count }, (_, i) => {
    // Two side by side; more around, the first at the top.
    const angle = (count === 2 ? Math.PI : -Math.PI / 2) + (i / count) * Math.PI * 2;
    return { x: width / 2 + rx * Math.cos(angle), y: HEIGHT / 2 + ry * Math.sin(angle) };
  });
}

/** A link from one bubble to another: bent a little, so A → B and B → A stay apart, and stopped at the edges. */
function path(a: Point, b: Point): { d: string; mid: Point } {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = Math.hypot(dx, dy) || 1;
  const [ux, uy] = [dx / length, dy / length];
  const bend = Math.min(36, length * 0.18);
  const control = { x: (a.x + b.x) / 2 - uy * bend, y: (a.y + b.y) / 2 + ux * bend };
  const start = { x: a.x + ux * (RADIUS + 4), y: a.y + uy * (RADIUS + 4) };
  const end = { x: b.x - ux * (RADIUS + 9), y: b.y - uy * (RADIUS + 9) };
  const mid = { x: (start.x + 2 * control.x + end.x) / 4, y: (start.y + 2 * control.y + end.y) / 4 };
  return { d: `M ${start.x} ${start.y} Q ${control.x} ${control.y} ${end.x} ${end.y}`, mid };
}

/**
 * Which project's agents may write to which board, drawn as Obsidian's graph: a bubble per project, an arrow per
 * permission. Drag from one bubble to another to link them; click an arrow to remove it. Every project writes to its
 * own board without an arrow.
 */
export function BoardAccessGraph({ projects }: { projects: Project[] }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  const [access, setAccess] = useState<BoardAccess | null>(null);
  const [drag, setDrag] = useState<{ from: string; to: Point } | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void api.boardAccess().then(setAccess, (e: unknown) => setError(errorMessage(e)));
  }, []);

  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return undefined;
    const observer = new ResizeObserver(([entry]) => entry && setWidth(entry.contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const points = layout(projects.length, width);
  const at = new Map(projects.map((p, i) => [p.id, points[i] ?? { x: 0, y: 0 }]));
  const name = (id: string) => projects.find((p) => p.id === id)?.name ?? 'A project';
  const links = (access?.links ?? []).filter((l) => at.has(l.from) && at.has(l.to));

  async function save(next: BoardAccess) {
    const before = access;
    await optimistic({
      apply: () => setAccess(next),
      call: () => api.setBoardAccess(next),
      commit: setAccess,
      rollback: () => setAccess(before),
      error: 'Couldn’t change the boards’ access',
      id: 'board-access',
    });
  }

  function toggleLink(from: string, to: string) {
    if (!access || from === to) return;
    const has = access.links.some((l) => l.from === from && l.to === to);
    void save({
      ...access,
      links: has ? access.links.filter((l) => !(l.from === from && l.to === to)) : [...access.links, { from, to }],
    });
  }

  const local = (event: PointerEvent): Point => {
    const rect = box.current?.getBoundingClientRect();
    return { x: event.clientX - (rect?.left ?? 0), y: event.clientY - (rect?.top ?? 0) };
  };

  function release(event: PointerEvent) {
    if (!drag) return;
    const target = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-project]');
    const to = target?.dataset.project;
    if (to) toggleLink(drag.from, to);
    setDrag(null);
  }

  return (
    <section className="flex flex-col gap-4 rounded-xl border border-border bg-panel p-5">
      <div
        ref={box}
        className="relative touch-none overflow-hidden rounded-lg border border-border bg-window/50 select-none"
        style={{ height: HEIGHT }}
        onPointerMove={(e) => drag && setDrag({ ...drag, to: local(e) })}
        onPointerUp={release}
        onPointerLeave={() => setDrag(null)}
      >
        {/* The dotted ground of a canvas. */}
        <div
          aria-hidden
          className="absolute inset-0 [background-image:radial-gradient(var(--color-border-strong)_1px,transparent_1px)] [background-size:16px_16px] opacity-50"
        />
        <svg className="absolute inset-0 size-full" aria-hidden={links.length === 0}>
          <defs>
            <marker
              id="board-arrow"
              viewBox="0 0 10 10"
              refX="5"
              refY="5"
              markerWidth="7"
              markerHeight="7"
              orient="auto"
            >
              <path d="M 0 0 L 10 5 L 0 10 z" className="fill-accent" />
            </marker>
            <marker
              id="board-arrow-danger"
              viewBox="0 0 10 10"
              refX="5"
              refY="5"
              markerWidth="7"
              markerHeight="7"
              orient="auto"
            >
              <path d="M 0 0 L 10 5 L 0 10 z" className="fill-danger" />
            </marker>
          </defs>
          {links.map((link) => {
            const key = `${link.from}>${link.to}`;
            const a = at.get(link.from);
            const b = at.get(link.to);
            if (!a || !b) return null;
            const { d } = path(a, b);
            const hot = hover === key;
            return (
              <g key={key}>
                <path
                  d={d}
                  fill="none"
                  strokeWidth={2}
                  markerEnd={`url(#${hot ? 'board-arrow-danger' : 'board-arrow'})`}
                  className={`transition-colors duration-100 ${hot ? 'stroke-danger' : 'stroke-accent'}`}
                />
                {/* A wide, invisible line to point at. */}
                <path
                  d={d}
                  fill="none"
                  stroke="transparent"
                  strokeWidth={16}
                  className="cursor-pointer"
                  onPointerEnter={() => setHover(key)}
                  onPointerLeave={() => setHover(null)}
                  onClick={() => toggleLink(link.from, link.to)}
                >
                  <title>{`Remove: ${name(link.from)} writes to ${name(link.to)}`}</title>
                </path>
              </g>
            );
          })}
          {drag && at.get(drag.from) && (
            <line
              x1={at.get(drag.from)?.x}
              y1={at.get(drag.from)?.y}
              x2={drag.to.x}
              y2={drag.to.y}
              strokeWidth={2}
              strokeDasharray="5 5"
              className="stroke-accent"
            />
          )}
        </svg>
        {projects.map((project) => {
          const point = at.get(project.id);
          if (!point) return null;
          const source = drag?.from === project.id;
          return (
            <div
              key={project.id}
              data-project={project.id}
              className="absolute flex w-28 -translate-x-1/2 flex-col items-center gap-1.5"
              style={{ left: point.x, top: point.y - RADIUS }}
            >
              <button
                type="button"
                aria-label={`Link ${project.name} to another board`}
                title="Drag to another project"
                onPointerDown={(e) => {
                  e.preventDefault();
                  setDrag({ from: project.id, to: local(e) });
                }}
                className={`grid size-[52px] cursor-grab place-items-center rounded-full border-2 bg-panel transition-colors duration-100 active:cursor-grabbing ${
                  source ? 'border-accent' : 'border-border-strong hover:border-accent/70'
                }`}
              >
                <ProjectLogo project={project} className="size-8 rounded-full text-[13px]" />
              </button>
              <span className="max-w-full truncate rounded bg-window/90 px-1.5 text-xs font-medium">
                {project.name}
              </span>
            </div>
          );
        })}
        {projects.length === 0 && (
          <p className="absolute inset-0 grid place-items-center text-muted">No project yet.</p>
        )}
      </div>

      {links.length > 0 && (
        <ul aria-label="Boards linked" className="flex flex-wrap gap-1.5">
          {links.map((link) => (
            <li
              key={`${link.from}>${link.to}`}
              className="flex h-7 items-center gap-1.5 rounded-md border border-border pr-1 pl-2.5 text-[13px]"
            >
              {name(link.from)}
              <ArrowRight className="size-3.5 text-faint" aria-label="writes to" />
              {name(link.to)}
              <button
                type="button"
                aria-label={`Remove: ${name(link.from)} writes to ${name(link.to)}`}
                onClick={() => toggleLink(link.from, link.to)}
                className="grid size-5 place-items-center rounded text-muted hover:bg-hover hover:text-foreground"
              >
                <X className="size-3" />
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="flex items-center gap-4">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="font-medium">Agents started outside AVA, and Hermes, write to every board</span>
          <span className="text-xs text-muted">
            A terminal of your own, another app. Off: they read the boards but cannot change them.
          </span>
        </div>
        <Toggle
          label="Agents started outside AVA, and Hermes, write to every board"
          on={access?.outside ?? true}
          onChange={(outside) => access && void save({ ...access, outside })}
        />
      </div>
      {error && <p className="text-xs text-danger">{error}</p>}
    </section>
  );
}
