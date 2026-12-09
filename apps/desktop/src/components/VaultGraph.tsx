import { useEffect, useMemo, useRef, useState } from 'react';

import type { VaultGraph as Graph } from '@/lib/api';

type Sim = {
  path: string;
  title: string;
  project: string | null;
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
};
type View = { x: number; y: number; k: number };

/** A small force simulation: every pair repels, links pull their ends together, gravity keeps the whole near the middle. */
function settle(nodes: Sim[], edges: [number, number][], ticks: number) {
  for (let t = 0; t < ticks; t++) {
    const alpha = 1 - t / ticks;
    for (let i = 0; i < nodes.length; i++) {
      const a = nodes[i];
      if (!a) continue;
      for (let j = i + 1; j < nodes.length; j++) {
        const b = nodes[j];
        if (!b) continue;
        let dx = a.x - b.x;
        let dy = a.y - b.y;
        let d2 = dx * dx + dy * dy;
        if (d2 < 0.01) {
          dx = Math.random() - 0.5;
          dy = Math.random() - 0.5;
          d2 = 0.25;
        }
        if (d2 > 90000) continue;
        const f = (900 * alpha) / d2;
        a.vx += dx * f;
        a.vy += dy * f;
        b.vx -= dx * f;
        b.vy -= dy * f;
      }
    }
    for (const [i, j] of edges) {
      const a = nodes[i];
      const b = nodes[j];
      if (!a || !b) continue;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const d = Math.hypot(dx, dy) || 1;
      const f = ((d - 60) / d) * 0.06 * alpha;
      a.vx += dx * f;
      a.vy += dy * f;
      b.vx -= dx * f;
      b.vy -= dy * f;
    }
    for (const n of nodes) {
      n.vx -= n.x * 0.01 * alpha;
      n.vy -= n.y * 0.01 * alpha;
      n.vx *= 0.82;
      n.vy *= 0.82;
      n.x += n.vx;
      n.y += n.vy;
    }
  }
}

const token = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/**
 * The vault's notes as a graph on a canvas: links as lines, the current project's notes in the accent colour, the
 * others muted. Drag to pan, scroll to zoom, hover a note to light up its neighbours, click to open it.
 */
export function VaultGraph({
  graph,
  project,
  selected,
  onOpen,
}: {
  graph: Graph;
  /** The slug of the current project: its notes are coloured. */
  project: string | null;
  selected: string | null;
  onOpen: (path: string) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const view = useRef<View>({ x: 0, y: 0, k: 1 });
  const hover = useRef<number | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [label, setLabel] = useState<{ x: number; y: number; text: string } | null>(null);

  const sim = useMemo(() => {
    const index = new Map<string, number>();
    const degree = new Array<number>(graph.nodes.length).fill(0);
    graph.nodes.forEach((n, i) => index.set(n.path, i));
    const edges: [number, number][] = [];
    for (const e of graph.edges) {
      const [a, b] = [index.get(e.from), index.get(e.to)];
      if (a === undefined || b === undefined) continue;
      edges.push([a, b]);
      degree[a] = (degree[a] ?? 0) + 1;
      degree[b] = (degree[b] ?? 0) + 1;
    }
    const nodes: Sim[] = graph.nodes.map((n, i) => {
      const angle = (i / Math.max(1, graph.nodes.length)) * Math.PI * 2;
      const ring = 40 + (i % 5) * 30;
      return {
        path: n.path,
        title: n.title,
        project: n.project,
        x: Math.cos(angle) * ring,
        y: Math.sin(angle) * ring,
        vx: 0,
        vy: 0,
        r: 3 + Math.sqrt(degree[i] ?? 0) * 1.6,
      };
    });
    settle(nodes, edges, 320);
    const near = nodes.map(() => new Set<number>());
    for (const [a, b] of edges) {
      near[a]?.add(b);
      near[b]?.add(a);
    }
    return { nodes, edges, near };
  }, [graph]);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const read = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    read();
    const observer = new ResizeObserver(read);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const draw = () => {
    const c = canvas.current;
    const ctx = c?.getContext('2d');
    if (!c || !ctx || size.w === 0) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = size.w * dpr;
    c.height = size.h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size.w, size.h);
    const { x, y, k } = view.current;
    const colors = {
      accent: token('--color-accent'),
      muted: token('--color-faint'),
      line: token('--color-border'),
      text: token('--color-foreground'),
      soft: token('--color-muted'),
    };
    const at = (n: Sim) => [size.w / 2 + x + n.x * k, size.h / 2 + y + n.y * k] as const;
    const lit = hover.current;
    const around = lit === null ? null : sim.near[lit];
    ctx.lineWidth = 1;
    for (const [a, b] of sim.edges) {
      const [na, nb] = [sim.nodes[a], sim.nodes[b]];
      if (!na || !nb) continue;
      const on = lit !== null && (a === lit || b === lit);
      ctx.strokeStyle = on ? colors.accent : colors.line;
      ctx.globalAlpha = lit === null || on ? 1 : 0.15;
      ctx.beginPath();
      ctx.moveTo(...at(na));
      ctx.lineTo(...at(nb));
      ctx.stroke();
    }
    ctx.font = '11px system-ui, sans-serif';
    ctx.textAlign = 'center';
    sim.nodes.forEach((n, i) => {
      const [px, py] = at(n);
      const mine = project !== null && n.project === project;
      const faded = lit !== null && i !== lit && !around?.has(i);
      ctx.globalAlpha = faded ? 0.2 : 1;
      ctx.fillStyle = mine || n.path === selected || i === lit ? colors.accent : colors.muted;
      ctx.beginPath();
      ctx.arc(px, py, n.r * Math.max(0.7, Math.min(k, 1.6)), 0, Math.PI * 2);
      ctx.fill();
      if (n.path === selected) {
        ctx.strokeStyle = colors.text;
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.lineWidth = 1;
      }
      // Titles: of the lit neighbourhood, the selected note, the project's notes once zoomed a little.
      if (!faded && (i === lit || around?.has(i) || n.path === selected || (k > 0.9 && (mine || k > 1.5)))) {
        ctx.fillStyle = i === lit ? colors.text : colors.soft;
        ctx.fillText(n.title, px, py - n.r * Math.max(0.7, Math.min(k, 1.6)) - 4);
      }
    });
    ctx.globalAlpha = 1;
  };
  // Redrawn when the data, the size, the selection or the theme change.
  useEffect(() => {
    draw();
    const observer = new MutationObserver(draw);
    observer.observe(document.documentElement, { attributes: true });
    return () => observer.disconnect();
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [sim, size, project, selected]);

  const pick = (clientX: number, clientY: number): number | null => {
    const rect = canvas.current?.getBoundingClientRect();
    if (!rect) return null;
    const { x, y, k } = view.current;
    const [mx, my] = [clientX - rect.left, clientY - rect.top];
    let best: number | null = null;
    let bestD = Infinity;
    sim.nodes.forEach((n, i) => {
      const d = Math.hypot(size.w / 2 + x + n.x * k - mx, size.h / 2 + y + n.y * k - my);
      if (d < Math.max(8, n.r * k + 3) && d < bestD) {
        best = i;
        bestD = d;
      }
    });
    return best;
  };

  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  return (
    <div ref={box} className="relative min-h-0 flex-1 overflow-hidden">
      <canvas
        ref={canvas}
        aria-label="Graph of the notes"
        role="img"
        style={{ width: size.w, height: size.h }}
        className="block cursor-grab active:cursor-grabbing"
        onWheel={(e) => {
          const v = view.current;
          const k = Math.max(0.25, Math.min(4, v.k * Math.exp(-e.deltaY * 0.0015)));
          // Zoom around the pointer.
          const rect = e.currentTarget.getBoundingClientRect();
          const px = e.clientX - rect.left - size.w / 2;
          const py = e.clientY - rect.top - size.h / 2;
          view.current = { k, x: px - ((px - v.x) * k) / v.k, y: py - ((py - v.y) * k) / v.k };
          draw();
        }}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { x: e.clientX, y: e.clientY, moved: false };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (d) {
            const [dx, dy] = [e.clientX - d.x, e.clientY - d.y];
            if (Math.abs(dx) + Math.abs(dy) > 3) d.moved = true;
            view.current = { ...view.current, x: view.current.x + dx, y: view.current.y + dy };
            d.x = e.clientX;
            d.y = e.clientY;
            draw();
            return;
          }
          const hit = pick(e.clientX, e.clientY);
          if (hit !== hover.current) {
            hover.current = hit;
            const n = hit === null ? null : sim.nodes[hit];
            const rect = e.currentTarget.getBoundingClientRect();
            setLabel(n ? { x: e.clientX - rect.left, y: e.clientY - rect.top, text: n.path } : null);
            draw();
          }
        }}
        onPointerUp={(e) => {
          const d = drag.current;
          drag.current = null;
          if (d && !d.moved) {
            const hit = pick(e.clientX, e.clientY);
            const n = hit === null ? null : sim.nodes[hit];
            if (n) onOpen(n.path);
          }
        }}
        onPointerLeave={() => {
          hover.current = null;
          setLabel(null);
          draw();
        }}
      />
      {label && (
        <span
          className="pointer-events-none absolute z-10 rounded border border-border bg-panel px-1.5 py-0.5 font-mono text-[11px] text-muted"
          style={{ left: label.x + 12, top: label.y + 12 }}
        >
          {label.text}
        </span>
      )}
      <div className="absolute bottom-3 left-3 flex items-center gap-3 text-xs text-faint">
        {project && (
          <span className="flex items-center gap-1.5">
            <span className="size-2 rounded-full bg-accent" /> {project}
          </span>
        )}
        <span>
          {graph.nodes.length} notes · {graph.edges.length} links
        </span>
      </div>
    </div>
  );
}
