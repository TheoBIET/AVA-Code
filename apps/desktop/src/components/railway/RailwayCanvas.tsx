import { CornersOutIcon, CubeIcon, HardDriveIcon, MinusIcon, PlusIcon, SquaresFourIcon } from '@getnothing/icons';
import {
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import {
  type SimpleIcon,
  siClickhouse,
  siMariadb,
  siMinio,
  siMongodb,
  siMysql,
  siPostgresql,
  siRedis,
} from 'simple-icons';

import type { RailwayCanvas as Canvas, RailwayNode } from '@/lib/api';
import { DockerIcon } from '@/lib/brandIcons';
import { statusOf } from '@/lib/railway';
import { logoColor } from '@/lib/techIcons';
import { timeAgo } from '@/lib/time';

import { GitHubMark } from '../GitHubMark';
import { PLATE } from '../Plates';
import { IconButton } from '../ui';

/** Where a node was dragged to, by node id: kept per environment in the project's settings. */
export type Positions = Record<string, [number, number]>;
type Point = { x: number; y: number };
type View = { x: number; y: number; z: number };

const WIDTH = 236;
const SERVICE_HEIGHT = 88;
const VOLUME_HEIGHT = 52;
/** One row of the automatic layout, and one column. */
const PITCH_Y = 120;
const PITCH_X = WIDTH + 112;
const ZOOM = { min: 0.4, max: 1.6 };

const ENGINES: Record<string, SimpleIcon> = {
  postgres: siPostgresql,
  mysql: siMysql,
  mariadb: siMariadb,
  redis: siRedis,
  mongodb: siMongodb,
  clickhouse: siClickhouse,
  minio: siMinio,
};

const heightOf = (node: RailwayNode) => (node.kind === 'volume' ? VOLUME_HEIGHT : SERVICE_HEIGHT);

/** The automatic layout's points: columns side by side, each centred on the tallest. */
function autoPoints(nodes: RailwayNode[]): Map<string, Point> {
  const rows = new Map<number, number>();
  for (const n of nodes) rows.set(n.layer, Math.max(rows.get(n.layer) ?? 0, n.row + 1));
  const tallest = Math.max(1, ...rows.values());
  return new Map(
    nodes.map((n) => [n.id, { x: n.layer * PITCH_X, y: (n.row + (tallest - (rows.get(n.layer) ?? 1)) / 2) * PITCH_Y }]),
  );
}

/** Where each node is drawn: dragged, else laid out; a volume follows its service when only the service moved. */
export function pointsOf(nodes: RailwayNode[], positions: Positions): Map<string, Point> {
  const auto = autoPoints(nodes);
  const placed = (id: string): Point | undefined => {
    const own = positions[id];
    return own ? { x: own[0], y: own[1] } : undefined;
  };
  const points = new Map<string, Point>();
  for (const n of nodes) {
    const base = auto.get(n.id) ?? { x: 0, y: 0 };
    const own = placed(n.id);
    if (own) points.set(n.id, own);
    else if (n.serviceId && placed(n.serviceId)) {
      const service = placed(n.serviceId) ?? base;
      const from = auto.get(n.serviceId) ?? base;
      points.set(n.id, { x: service.x + base.x - from.x, y: service.y + base.y - from.y });
    } else points.set(n.id, base);
  }
  return points;
}

/**
 * An environment drawn like Railway's canvas: a plate per service, database and volume, curves from a service to what
 * it reads. Drag the ground (or scroll) to pan, pinch or ⌘-scroll to zoom, drag a node to move it, click to open it.
 */
export function RailwayCanvas({
  canvas,
  positions,
  selected,
  onSelect,
  onMove,
  onTidy,
  fitKey,
}: {
  canvas: Canvas;
  positions: Positions;
  selected: string | null;
  onSelect: (id: string | null) => void;
  onMove: (id: string, point: [number, number]) => void;
  onTidy: () => void;
  /** Fits the view again when it changes: the environment shown. */
  fitKey: string;
}) {
  const ground = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View>({ x: 40, y: 40, z: 1 });
  const [drag, setDrag] = useState<{ id: string; point: Point } | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const gesture = useRef<
    | { kind: 'pan'; start: Point; from: View }
    | { kind: 'node'; id: string; start: Point; from: Point; moved: boolean }
    | null
  >(null);

  const points = pointsOf(canvas.nodes, positions);
  if (drag) {
    const before = points.get(drag.id);
    points.set(drag.id, drag.point);
    // A volume under the dragged service comes along, unless it was placed on its own.
    for (const n of canvas.nodes) {
      const at = points.get(n.id);
      if (n.serviceId === drag.id && before && at && !positions[n.id]) {
        points.set(n.id, { x: at.x + drag.point.x - before.x, y: at.y + drag.point.y - before.y });
      }
    }
  }
  const pointsRef = useRef(points);
  pointsRef.current = points;

  const fit = useCallback(() => {
    const element = ground.current;
    const nodes = canvas.nodes;
    if (!element || nodes.length === 0) return;
    const at = pointsRef.current;
    const xs = nodes.map((n) => at.get(n.id)?.x ?? 0);
    const ys = nodes.map((n) => at.get(n.id)?.y ?? 0);
    const left = Math.min(...xs);
    const top = Math.min(...ys);
    const right = Math.max(...nodes.map((n, i) => (xs[i] ?? 0) + WIDTH));
    const bottom = Math.max(...nodes.map((n, i) => (ys[i] ?? 0) + heightOf(n)));
    const pad = 56;
    const { width, height } = element.getBoundingClientRect();
    const z = Math.min(
      1.1,
      Math.max(ZOOM.min, Math.min((width - pad * 2) / (right - left), (height - pad * 2) / (bottom - top))),
    );
    setView({ x: (width - (right - left) * z) / 2 - left * z, y: (height - (bottom - top) * z) / 2 - top * z, z });
  }, [canvas.nodes]);

  // Fits once the nodes of a new environment are there; later refreshes keep the view.
  const fitted = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (fitted.current === fitKey || canvas.nodes.length === 0) return;
    fitted.current = fitKey;
    fit();
  }, [fitKey, fit, canvas.nodes.length]);

  // The opened node stays in sight when the panel takes its room beside the canvas.
  useLayoutEffect(() => {
    const element = ground.current;
    const at = selected ? pointsRef.current.get(selected) : undefined;
    if (!element || !at) return;
    const { width, height } = element.getBoundingClientRect();
    setView((v) => {
      const margin = 24;
      const left = v.x + at.x * v.z;
      const right = left + WIDTH * v.z;
      const top = v.y + at.y * v.z;
      let dx = 0;
      if (right > width - margin) dx = width - margin - right;
      if (left + dx < margin) dx = margin - left;
      const dy =
        top < margin || top + SERVICE_HEIGHT * v.z > height - margin
          ? height / 2 - top - (SERVICE_HEIGHT * v.z) / 2
          : 0;
      return dx || dy ? { ...v, x: v.x + dx, y: v.y + dy } : v;
    });
  }, [selected]);

  // Wheel: pinch (ctrl) or ⌘ zooms around the pointer, a plain scroll pans. Not passive, so the page does not scroll.
  useEffect(() => {
    const element = ground.current;
    if (!element) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        const box = element.getBoundingClientRect();
        const px = e.clientX - box.left;
        const py = e.clientY - box.top;
        setView((v) => {
          const z = Math.min(ZOOM.max, Math.max(ZOOM.min, v.z * Math.exp(-e.deltaY * 0.01)));
          return { z, x: px - ((px - v.x) / v.z) * z, y: py - ((py - v.y) / v.z) * z };
        });
      } else setView((v) => ({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY }));
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => element.removeEventListener('wheel', onWheel);
  }, []);

  const zoomBy = (factor: number) => {
    const box = ground.current?.getBoundingClientRect();
    const px = (box?.width ?? 0) / 2;
    const py = (box?.height ?? 0) / 2;
    setView((v) => {
      const z = Math.min(ZOOM.max, Math.max(ZOOM.min, v.z * factor));
      return { z, x: px - ((px - v.x) / v.z) * z, y: py - ((py - v.y) / v.z) * z };
    });
  };

  const onGroundDown = (e: ReactPointerEvent) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    gesture.current = { kind: 'pan', start: { x: e.clientX, y: e.clientY }, from: view };
  };
  const onNodeDown = (e: ReactPointerEvent, id: string) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    ground.current?.setPointerCapture(e.pointerId);
    const from = points.get(id) ?? { x: 0, y: 0 };
    gesture.current = { kind: 'node', id, start: { x: e.clientX, y: e.clientY }, from, moved: false };
  };
  const onMoveEvent = (e: ReactPointerEvent) => {
    const g = gesture.current;
    if (!g) return;
    const dx = e.clientX - g.start.x;
    const dy = e.clientY - g.start.y;
    if (g.kind === 'pan') {
      setView({ ...g.from, x: g.from.x + dx, y: g.from.y + dy });
      return;
    }
    if (!g.moved && Math.hypot(dx, dy) < 4) return;
    g.moved = true;
    setDrag({ id: g.id, point: { x: Math.round(g.from.x + dx / view.z), y: Math.round(g.from.y + dy / view.z) } });
  };
  const onUp = (e: ReactPointerEvent) => {
    const g = gesture.current;
    gesture.current = null;
    if (!g) return;
    if (g.kind === 'pan') {
      // A click on the ground, not a pan, closes the panel.
      if (Math.hypot(e.clientX - g.start.x, e.clientY - g.start.y) < 4) onSelect(null);
      return;
    }
    if (g.moved && drag) {
      onMove(g.id, [drag.point.x, drag.point.y]);
      // The volume that came along keeps its place beside the service.
      setDrag(null);
    } else {
      setDrag(null);
      const node = canvas.nodes.find((n) => n.id === g.id);
      onSelect(node?.kind === 'volume' ? (node.serviceId ?? node.id) : g.id);
    }
  };

  const byId = new Map(canvas.nodes.map((n) => [n.id, n]));
  const lit = selected ?? hovered;
  const manual = Object.keys(positions).length > 0;

  return (
    <div
      ref={ground}
      role="application"
      aria-label="Environment canvas"
      className="relative h-full w-full cursor-grab touch-none overflow-hidden select-none active:cursor-grabbing"
      style={{
        backgroundImage: 'radial-gradient(var(--color-border-strong) 1px, transparent 1.2px)',
        backgroundSize: `${22 * view.z}px ${22 * view.z}px`,
        backgroundPosition: `${view.x}px ${view.y}px`,
      }}
      onPointerDown={onGroundDown}
      onPointerMove={onMoveEvent}
      onPointerUp={onUp}
      onPointerCancel={() => {
        gesture.current = null;
        setDrag(null);
      }}
    >
      <div
        className="absolute top-0 left-0 origin-top-left"
        style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.z})` }}
      >
        <svg className="pointer-events-none absolute top-0 left-0 overflow-visible" width={1} height={1} aria-hidden>
          {canvas.edges.map((edge) => {
            const from = byId.get(edge.from);
            const to = byId.get(edge.to);
            const a = points.get(edge.from);
            const b = points.get(edge.to);
            if (!from || !to || !a || !b) return null;
            const on = lit !== null && (lit === edge.from || lit === edge.to);
            if (to.kind === 'volume') {
              const x1 = a.x + WIDTH / 2;
              const y1 = a.y + SERVICE_HEIGHT;
              const x2 = b.x + WIDTH / 2;
              return (
                <path
                  key={`${edge.from}-${edge.to}`}
                  d={`M${x1},${y1} C${x1},${y1 + 20} ${x2},${b.y - 20} ${x2},${b.y}`}
                  fill="none"
                  strokeWidth={1.25}
                  strokeDasharray="3 3"
                  className={on ? 'stroke-accent' : 'stroke-border-strong'}
                />
              );
            }
            const forward = b.x >= a.x + WIDTH / 2;
            const x1 = forward ? a.x + WIDTH : a.x;
            const x2 = forward ? b.x : b.x + WIDTH;
            const y1 = a.y + SERVICE_HEIGHT / 2;
            const y2 = b.y + heightOf(to) / 2;
            const bend = Math.max(48, Math.abs(x2 - x1) / 2) * (forward ? 1 : -1);
            const d = `M${x1},${y1} C${x1 + bend},${y1} ${x2 - bend},${y2} ${x2},${y2}`;
            return (
              <g key={`${edge.from}-${edge.to}`}>
                <path
                  d={d}
                  fill="none"
                  strokeWidth={on ? 1.75 : 1.25}
                  className={on ? 'stroke-accent' : 'stroke-border-strong'}
                />
                <circle cx={x2} cy={y2} r={3} className={on ? 'fill-accent' : 'fill-border-strong'} />
                {on && (
                  <foreignObject x={(x1 + x2) / 2 - 90} y={(y1 + y2) / 2 - 11} width={180} height={22}>
                    <div className="flex h-full items-center justify-center">
                      <span className="max-w-full truncate rounded-chip bg-panel px-1.5 py-px font-mono text-[10px] text-muted shadow-[inset_0_0_0_1px_var(--color-border)]">
                        {edge.variables.join(', ')}
                      </span>
                    </div>
                  </foreignObject>
                )}
              </g>
            );
          })}
        </svg>
        {canvas.nodes.map((node) => {
          const at = points.get(node.id) ?? { x: 0, y: 0 };
          return (
            <NodeCard
              key={node.id}
              node={node}
              at={at}
              selected={selected === node.id || (node.kind === 'volume' && selected === node.serviceId)}
              dragging={drag?.id === node.id}
              onPointerDown={(e) => onNodeDown(e, node.id)}
              onHover={(on) => setHovered(on ? node.id : null)}
              onOpen={() => onSelect(node.kind === 'volume' ? (node.serviceId ?? node.id) : node.id)}
            />
          );
        })}
      </div>

      <div
        className="glass absolute bottom-3 left-3 flex items-center gap-0.5 rounded-control p-0.5 glass-strong"
        onPointerDown={(e) => e.stopPropagation()}
      >
        <IconButton label="Zoom out" size="sm" onClick={() => zoomBy(1 / 1.2)}>
          <MinusIcon />
        </IconButton>
        <span className="num w-10 text-center text-xs text-muted">{Math.round(view.z * 100)}%</span>
        <IconButton label="Zoom in" size="sm" onClick={() => zoomBy(1.2)}>
          <PlusIcon />
        </IconButton>
        <IconButton label="Fit the environment" size="sm" onClick={fit}>
          <CornersOutIcon />
        </IconButton>
        {manual && (
          <IconButton label="Tidy: lay the nodes out again" size="sm" onClick={onTidy}>
            <SquaresFourIcon />
          </IconButton>
        )}
      </div>
    </div>
  );
}

function NodeCard({
  node,
  at,
  selected,
  dragging,
  onPointerDown,
  onHover,
  onOpen,
}: {
  node: RailwayNode;
  at: Point;
  selected: boolean;
  dragging: boolean;
  onPointerDown: (e: ReactPointerEvent) => void;
  onHover: (on: boolean) => void;
  onOpen: () => void;
}) {
  const ring = selected
    ? 'shadow-[inset_0_0_0_1.5px_var(--color-accent),0_0_0_4px_color-mix(in_oklab,var(--color-accent)_18%,transparent)]'
    : '';
  const lift = dragging ? 'shadow-[0_12px_32px_-12px_rgb(0_0_0/0.35)] z-10' : '';
  const style = { left: at.x, top: at.y, width: WIDTH, height: heightOf(node) };
  const common = {
    type: 'button' as const,
    style,
    onPointerDown,
    onPointerEnter: () => onHover(true),
    onPointerLeave: () => onHover(false),
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        onOpen();
      }
    },
  };

  if (node.kind === 'volume') {
    const v = node.volume;
    const share = v?.sizeMb && v.usedMb !== null ? v.usedMb / v.sizeMb : null;
    return (
      <button
        {...common}
        aria-label={`Volume ${node.name}`}
        className={`absolute flex cursor-default flex-col justify-center gap-1.5 rounded-plate bg-plate-2 px-3 text-left shadow-[inset_0_0_0_1px_var(--color-border)] transition-shadow duration-150 focus-visible:outline-2 focus-visible:outline-accent ${ring} ${lift}`}
      >
        <span className="flex w-full items-center gap-2 text-xs">
          <HardDriveIcon className="size-3.5 shrink-0 text-faint" />
          <span className="min-w-0 truncate font-mono text-muted">{v?.mountPath ?? node.name}</span>
          {v?.usedMb !== null && v?.usedMb !== undefined && (
            <span className="num ml-auto shrink-0 text-faint">
              {size(v.usedMb)}
              {v.sizeMb ? ` / ${size(v.sizeMb)}` : ''}
            </span>
          )}
        </span>
        {share !== null && (
          <span className="block h-1 w-full overflow-hidden rounded-full bg-hover">
            <span
              className={`block h-full rounded-full ${fillOf(share)}`}
              style={{ width: `${Math.max(2, Math.min(100, share * 100))}%` }}
            />
          </span>
        )}
      </button>
    );
  }

  const status = statusOf(node.status);
  const failed = status.tone === 'danger';
  const edge =
    failed && !selected ? 'shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--color-danger)_55%,transparent)]' : '';
  return (
    <button
      {...common}
      aria-label={`${node.name}: ${status.label}`}
      className={`${PLATE} absolute flex cursor-default flex-col gap-1 px-3 py-2.5 text-left transition-shadow duration-150 hover:shadow-[inset_0_0_0_1px_var(--color-border-strong)] focus-visible:outline-2 focus-visible:outline-accent ${edge} ${ring} ${lift}`}
    >
      <span className="flex w-full items-center gap-2">
        <NodeIcon node={node} />
        <span className="min-w-0 truncate font-medium">{node.name}</span>
        <span className={`ml-auto size-2 shrink-0 rounded-full ${status.dot}`} />
      </span>
      <span className="flex w-full items-center gap-1.5 text-xs">
        <span className={status.tone === 'success' ? 'text-muted' : status.text}>
          {failed && node.status === 'FAILED' ? 'Build failed' : status.label}
        </span>
        {node.deployedAt && <span className="truncate text-faint">· {timeAgo(node.deployedAt)}</span>}
      </span>
      <span className="w-full truncate font-mono text-[11px] text-faint">
        {node.domains[0] ?? node.repo ?? node.image ?? `${node.variables.length} variables`}
      </span>
    </button>
  );
}

/** A database's brand mark, else GitHub's for a repository, Docker's for an image. */
export function NodeIcon({ node, className = 'size-5' }: { node: RailwayNode; className?: string }) {
  const brand = node.engine ? ENGINES[node.engine] : undefined;
  return (
    <span className={`grid shrink-0 place-items-center bg-hover squircle ${className}`}>
      {brand && (
        <svg viewBox="0 0 24 24" className="size-[62%]" aria-hidden>
          <path d={brand.path} fill={logoColor(brand.hex)} />
        </svg>
      )}
      {!brand && node.repo && <GitHubMark className="size-[58%] text-muted" />}
      {!brand && !node.repo && node.image && <DockerIcon className="size-[62%] text-muted" />}
      {!brand && !node.repo && !node.image && <CubeIcon className="size-[58%] text-muted" />}
    </span>
  );
}

/** A volume's fill: amber from 80 %, coral from 90 %, as the agents' limits. */
function fillOf(share: number): string {
  if (share > 0.9) return 'bg-danger';
  return share > 0.8 ? 'bg-warning' : 'bg-foreground/35';
}

export function size(mb: number): string {
  if (mb >= 1000) return `${(mb / 1000).toFixed(mb >= 10_000 ? 0 : 1)} GB`;
  return `${Math.round(mb)} MB`;
}
