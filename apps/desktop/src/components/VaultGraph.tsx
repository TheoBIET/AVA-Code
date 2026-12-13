import { CaretDownIcon, CrosshairIcon, MagnifyingGlassIcon, XIcon } from '@getnothing/icons';
import { useEffect, useMemo, useRef, useState } from 'react';

import type { VaultGraph as Graph } from '@/lib/api';

import { useOverlay } from './Overlay';
import { Tabs } from './Tabs';

type Node = {
  path: string;
  title: string;
  project: string | null;
  /** Links in the whole vault: sizes the circle. */
  degree: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** Held where the pointer drags it. */
  fx: number | null;
  fy: number | null;
};
type Link = { a: Node; b: Node; strength: number; bias: number };
type View = { x: number; y: number; k: number };
type Scope = 'local' | 'global';
type Options = { scope: Scope; depth: number; orphans: boolean };

const OPTIONS_KEY = 'ava.vault.graph';
const LINK_DISTANCE = 64;
const CHARGE = 180;
/** Past this distance two notes no longer push each other: keeps big vaults fast and islands close. */
const CHARGE_RANGE2 = 360 * 360;
const ALPHA_MIN = 0.001;
const ALPHA_DECAY = 1 - Math.pow(ALPHA_MIN, 1 / 300);
const VELOCITY_KEEP = 0.6;
/** The controls' panel, top right, plus its margin. */
const CONTROLS_WIDTH = 264;

function savedOptions(): Options {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(OPTIONS_KEY) ?? '{}');
    const saved: Record<string, unknown> = value && typeof value === 'object' ? { ...value } : {};
    return {
      scope: saved.scope === 'global' ? 'global' : 'local',
      depth: typeof saved.depth === 'number' ? Math.max(1, Math.min(3, saved.depth)) : 2,
      orphans: saved.orphans !== false,
    };
  } catch {
    return { scope: 'local', depth: 2, orphans: true };
  }
}

const radius = (n: Node) => 3.5 + Math.min(9, Math.sqrt(n.degree) * 1.7);
/** Circles grow with the zoom, slower once past 1, so a close look stays light. */
const scaled = (n: Node, k: number) => Math.max(1.5, radius(n) * (k < 1 ? k : Math.min(2, Math.sqrt(k))));
const smooth = (from: number, to: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - from) / (to - from)));
  return t * t * (3 - 2 * t);
};

/**
 * One step of the layout, after d3-force: every pair of notes repels, each link pulls its ends to a set length (the
 * pull shared by how many links each end has, so hubs stay put), and a weak gravity keeps islands and orphans near the
 * middle, the centre note of a local graph more firmly.
 */
function tick(nodes: Node[], links: Link[], alpha: number, centre: Node | null) {
  for (const { a, b, strength, bias } of links) {
    let dx = b.x + b.vx - a.x - a.vx;
    let dy = b.y + b.vy - a.y - a.vy;
    const d = Math.hypot(dx, dy) || 0.01;
    const f = ((d - LINK_DISTANCE) / d) * alpha * strength;
    dx *= f;
    dy *= f;
    b.vx -= dx * bias;
    b.vy -= dy * bias;
    a.vx += dx * (1 - bias);
    a.vy += dy * (1 - bias);
  }
  for (let i = 0; i < nodes.length; i++) {
    const a = nodes[i];
    if (!a) continue;
    for (let j = i + 1; j < nodes.length; j++) {
      const b = nodes[j];
      if (!b) continue;
      let dx = a.x - b.x;
      let dy = a.y - b.y;
      let d2 = dx * dx + dy * dy;
      if (d2 > CHARGE_RANGE2) continue;
      if (d2 < 1) {
        dx = (Math.random() - 0.5) * 1e-3;
        dy = (Math.random() - 0.5) * 1e-3;
        d2 = 1;
      }
      const f = (CHARGE * alpha) / d2;
      a.vx += dx * f;
      a.vy += dy * f;
      b.vx -= dx * f;
      b.vy -= dy * f;
    }
  }
  for (const n of nodes) {
    const pull = n === centre ? 0.12 : 0.035;
    n.vx -= n.x * pull * alpha;
    n.vy -= n.y * pull * alpha;
    if (n.fx !== null && n.fy !== null) {
      n.x = n.fx;
      n.y = n.fy;
      n.vx = 0;
      n.vy = 0;
      continue;
    }
    n.vx *= VELOCITY_KEEP;
    n.vy *= VELOCITY_KEEP;
    n.x += n.vx;
    n.y += n.vy;
  }
}

const token = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const readColors = () => ({
  accent: token('--color-accent'),
  node: token('--color-muted'),
  line: token('--color-border-strong'),
  text: token('--color-foreground'),
  label: token('--color-muted'),
  ring: token('--color-foreground'),
  window: token('--color-window'),
});

/**
 * The vault's notes as an Obsidian-like graph on a canvas. By default the local graph of the open note (its links, one
 * to three steps away), or the whole vault; filtered by name, by tag, with or without orphans. A force layout that
 * settles, kept across changes so nothing jumps: notes that stay keep their place, new ones start beside a neighbour.
 * Scroll to zoom, drag the background to pan, drag a note to move it, hover one to light up its links, click to open.
 */
export function VaultGraph({
  graph,
  project,
  selected,
  onOpen,
  tag,
  onTag,
}: {
  graph: Graph;
  /** The slug of the current project: its notes are coloured. */
  project: string | null;
  /** The open note: the centre of the local graph. */
  selected: string | null;
  onOpen: (path: string) => void;
  /** Only the notes with this tag (shared with the notes panel's tags). */
  tag: string | null;
  onTag: (tag: string | null) => void;
}) {
  const { openMenu } = useOverlay();
  const [options, setOptions] = useState(savedOptions);
  const [query, setQuery] = useState('');
  const [hovered, setHovered] = useState<string | null>(null);
  const change = (patch: Partial<Options>) =>
    setOptions((now) => {
      const next = { ...now, ...patch };
      localStorage.setItem(OPTIONS_KEY, JSON.stringify(next));
      return next;
    });
  const local = options.scope === 'local' && selected !== null;

  const tags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const n of graph.nodes) for (const t of n.tags) counts.set(t, (counts.get(t) ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [graph]);

  // What is shown: the notes that pass the filters, around the open note in the local graph.
  const shown = useMemo(() => {
    const degree = new Map<string, number>();
    const near = new Map<string, Set<string>>();
    const known = new Set(graph.nodes.map((n) => n.path));
    const edges = graph.edges.filter((e) => known.has(e.from) && known.has(e.to));
    for (const { from, to } of edges) {
      degree.set(from, (degree.get(from) ?? 0) + 1);
      degree.set(to, (degree.get(to) ?? 0) + 1);
      if (!near.has(from)) near.set(from, new Set());
      if (!near.has(to)) near.set(to, new Set());
      near.get(from)?.add(to);
      near.get(to)?.add(from);
    }
    const q = query.trim().toLowerCase();
    const passes = (n: Graph['nodes'][number]) =>
      n.path === selected ||
      ((!q || n.path.toLowerCase().includes(q) || n.title.toLowerCase().includes(q)) && (!tag || n.tags.includes(tag)));
    let keep = new Set(graph.nodes.filter(passes).map((n) => n.path));
    if (local && selected) {
      // Steps out from the open note, through the notes the filters keep.
      const reached = new Set([selected]);
      let ring = [selected];
      for (let step = 0; step < options.depth; step++) {
        const next: string[] = [];
        for (const path of ring)
          for (const other of near.get(path) ?? [])
            if (!reached.has(other) && keep.has(other)) {
              reached.add(other);
              next.push(other);
            }
        ring = next;
      }
      keep = reached;
    }
    const links = edges.filter((e) => keep.has(e.from) && keep.has(e.to));
    if (!options.orphans && !local) {
      const linked = new Set(links.flatMap((e) => [e.from, e.to]));
      keep = new Set([...keep].filter((p) => linked.has(p) || p === selected));
    }
    return {
      nodes: graph.nodes.filter((n) => keep.has(n.path)).map((n) => ({ ...n, degree: degree.get(n.path) ?? 0 })),
      links,
      near,
    };
  }, [graph, query, tag, selected, local, options.depth, options.orphans]);

  const canvas = useRef<HTMLCanvasElement>(null);
  const box = useRef<HTMLDivElement>(null);
  // The simulation lives outside React: it runs at the display's pace and React only hears of the hovered note.
  const sim = useRef({
    byPath: new Map<string, Node>(),
    nodes: [] as Node[],
    links: [] as Link[],
    near: new Map<string, Set<string>>(),
    centre: null as Node | null,
    alpha: 1,
    alphaTarget: 0,
    view: { x: 0, y: 0, k: 1 },
    /** The view follows the graph until the user zooms or pans. */
    follow: true,
    hover: null as Node | null,
    /** The last hovered note, kept while its highlight fades out. */
    lit: null as Node | null,
    /** 0 to 1: how much the hovered note's neighbourhood stands out. */
    glow: 0,
    size: { w: 0, h: 0 },
    colors: null as ReturnType<typeof readColors> | null,
    frame: 0,
    selected: null as string | null,
    project: null as string | null,
  });

  function draw() {
    const s = sim.current;
    const c = canvas.current;
    const ctx = c?.getContext('2d');
    const { w, h } = s.size;
    if (!c || !ctx || w === 0) return;
    const colors = (s.colors ??= readColors());
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const { x, y, k } = s.view;
    const sx = (n: Node) => w / 2 + x + n.x * k;
    const sy = (n: Node) => h / 2 + y + n.y * k;
    const lit = s.lit;
    const around = lit ? s.near.get(lit.path) : undefined;
    const isNear = (n: Node) => n === lit || Boolean(around?.has(n.path));
    const glow = s.glow;

    // Links: thin, faded away from the hovered note, its own ones in the accent.
    ctx.lineWidth = Math.max(0.5, Math.min(1.2, 0.5 + k * 0.5));
    ctx.strokeStyle = colors.line;
    ctx.globalAlpha = 1 - glow * 0.8;
    ctx.beginPath();
    for (const { a, b } of s.links) {
      if (lit && (a === lit || b === lit)) continue;
      ctx.moveTo(sx(a), sy(a));
      ctx.lineTo(sx(b), sy(b));
    }
    ctx.stroke();
    if (lit) {
      ctx.beginPath();
      for (const { a, b } of s.links) {
        if (a !== lit && b !== lit) continue;
        ctx.moveTo(sx(a), sy(a));
        ctx.lineTo(sx(b), sy(b));
      }
      ctx.globalAlpha = 1 - glow;
      ctx.stroke();
      ctx.strokeStyle = colors.accent;
      ctx.globalAlpha = glow;
      ctx.stroke();
    }

    // Notes: small circles sized by their links; titles once zoomed in, or around the hovered note.
    const zoomed = smooth(1.2, 1.9, k);
    ctx.font = '11px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const n of s.nodes) {
      const px = sx(n);
      const py = sy(n);
      const r = scaled(n, k);
      if (px < -60 || py < -30 || px > w + 60 || py > h + 30) continue;
      const near = lit !== null && isNear(n);
      const open = n.path === s.selected;
      const mine = s.project !== null && n.project === s.project;
      ctx.globalAlpha = lit && !near ? 1 - glow * 0.8 : 1;
      ctx.fillStyle = open || mine || (n === lit && glow > 0.5) ? colors.accent : colors.node;
      ctx.beginPath();
      ctx.arc(px, py, r, 0, Math.PI * 2);
      ctx.fill();
      if (open) {
        ctx.strokeStyle = colors.ring;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(px, py, r + 2.5, 0, Math.PI * 2);
        ctx.stroke();
      }
      let label = open ? 1 : zoomed;
      if (lit) label = near ? Math.max(label, glow) : label * (1 - glow * 0.85);
      if (label < 0.03) continue;
      ctx.globalAlpha = label;
      ctx.fillStyle = n === lit || open ? colors.text : colors.label;
      ctx.fillText(n.title, px, py + r + (open ? 6 : 4));
    }
    ctx.globalAlpha = 1;
  }

  /** The view that shows every note, at most a little zoomed in. */
  function fitted(): View {
    const s = sim.current;
    const { w, h } = s.size;
    if (s.nodes.length === 0 || w === 0) return { x: 0, y: 0, k: 1 };
    let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const n of s.nodes) {
      x0 = Math.min(x0, n.x);
      y0 = Math.min(y0, n.y);
      x1 = Math.max(x1, n.x);
      y1 = Math.max(y1, n.y);
    }
    // Room kept on the right for the controls, when the graph is wide enough to spare it.
    const side = w > 760 ? CONTROLS_WIDTH : 0;
    const k = Math.max(0.15, Math.min(1.6, (w - 120 - side) / Math.max(1, x1 - x0), (h - 120) / Math.max(1, y1 - y0)));
    return { k, x: (-(x0 + x1) / 2) * k - side / 2, y: (-(y0 + y1) / 2) * k };
  }

  function frame() {
    const s = sim.current;
    s.frame = 0;
    let busy = false;
    if (s.alpha >= ALPHA_MIN || s.alphaTarget > 0) {
      s.alpha += (s.alphaTarget - s.alpha) * ALPHA_DECAY;
      tick(s.nodes, s.links, s.alpha, s.centre);
      busy = true;
    }
    const glowTo = s.hover ? 1 : 0;
    if (s.glow !== glowTo) {
      s.glow = Math.abs(glowTo - s.glow) < 0.04 ? glowTo : s.glow + (glowTo - s.glow) * 0.25;
      if (s.glow === 0) s.lit = null;
      busy = true;
    }
    if (s.follow) {
      const to = fitted();
      const v = s.view;
      const gap = Math.abs(to.x - v.x) + Math.abs(to.y - v.y) + Math.abs(to.k - v.k) * 200;
      if (gap > 0.5) {
        s.view = { x: v.x + (to.x - v.x) * 0.12, y: v.y + (to.y - v.y) * 0.12, k: v.k + (to.k - v.k) * 0.12 };
        busy = true;
      }
    }
    draw();
    if (busy) s.frame = requestAnimationFrame(frame);
  }
  const kick = () => {
    const s = sim.current;
    if (!s.frame) s.frame = requestAnimationFrame(frame);
  };
  useEffect(
    () => () => {
      const s = sim.current;
      cancelAnimationFrame(s.frame);
      s.frame = 0;
    },
    [],
  );

  // New data: the simulation keeps the notes it had, places the new ones and warms up again.
  useEffect(() => {
    const s = sim.current;
    const first = s.nodes.length === 0;
    const byPath = new Map<string, Node>();
    const fresh: Node[] = [];
    const nodes = shown.nodes.map((n, i) => {
      let node = s.byPath.get(n.path);
      if (node) {
        node.degree = n.degree;
        node.title = n.title;
        node.project = n.project;
      } else {
        // A sunflower spiral, as d3 lays out new nodes; moved beside a placed neighbour below.
        const r = 10 * Math.sqrt(0.5 + i);
        const angle = i * Math.PI * (3 - Math.sqrt(5));
        node = { ...n, x: r * Math.cos(angle), y: r * Math.sin(angle), vx: 0, vy: 0, fx: null, fy: null };
        fresh.push(node);
      }
      byPath.set(n.path, node);
      return node;
    });
    if (!first) {
      for (const node of fresh) {
        const placed = [...(shown.near.get(node.path) ?? [])]
          .map((p) => s.byPath.get(p))
          .find((n) => n !== undefined && byPath.has(n.path));
        if (!placed) continue;
        const angle = Math.random() * Math.PI * 2;
        node.x = placed.x + Math.cos(angle) * LINK_DISTANCE * 0.6;
        node.y = placed.y + Math.sin(angle) * LINK_DISTANCE * 0.6;
      }
    }
    const count = new Map<Node, number>();
    const pairs = shown.links.flatMap((e) => {
      const [a, b] = [byPath.get(e.from), byPath.get(e.to)];
      if (!a || !b) return [];
      count.set(a, (count.get(a) ?? 0) + 1);
      count.set(b, (count.get(b) ?? 0) + 1);
      return [[a, b] as const];
    });
    s.links = pairs.map(([a, b]) => {
      const [ca, cb] = [count.get(a) ?? 1, count.get(b) ?? 1];
      return { a, b, strength: 1 / Math.min(ca, cb), bias: ca / (ca + cb) };
    });
    const centre = local && selected ? (byPath.get(selected) ?? null) : null;
    // Only a graph that changed moves: the same notes and links (another note opened in the global graph) stay still.
    const changed =
      fresh.length > 0 || nodes.length !== s.nodes.length || pairs.length !== s.links.length || centre !== s.centre;
    s.byPath = byPath;
    s.nodes = nodes;
    s.near = shown.near;
    s.centre = centre;
    if (s.hover && !byPath.has(s.hover.path)) s.hover = null;
    if (s.lit && !byPath.has(s.lit.path)) s.lit = null;
    if (first) {
      // A head start, so the first frame is already a graph rather than a spiral.
      for (let i = 0; i < 40; i++) {
        s.alpha += (0 - s.alpha) * ALPHA_DECAY;
        tick(s.nodes, s.links, s.alpha, s.centre);
      }
      s.view = fitted();
    } else if (changed) {
      s.alpha = Math.max(s.alpha, fresh.length > 0 ? 0.5 : 0.3);
    }
    kick();
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [shown]);

  // Back to following the graph when the kind of graph changes.
  useEffect(() => {
    sim.current.follow = true;
    kick();
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [local, options.depth]);

  useEffect(() => {
    sim.current.selected = selected;
    sim.current.project = project;
    kick();
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, project]);

  // The canvas follows its box; colours follow the theme.
  useEffect(() => {
    const el = box.current;
    const c = canvas.current;
    if (!el || !c) return;
    const read = () => {
      const s = sim.current;
      s.size = { w: el.clientWidth, h: el.clientHeight };
      const dpr = window.devicePixelRatio || 1;
      c.width = s.size.w * dpr;
      c.height = s.size.h * dpr;
      c.style.width = `${s.size.w}px`;
      c.style.height = `${s.size.h}px`;
      draw();
      kick();
    };
    read();
    const resize = new ResizeObserver(read);
    resize.observe(el);
    const theme = new MutationObserver(() => {
      sim.current.colors = null;
      draw();
    });
    theme.observe(document.documentElement, { attributes: true });
    // Scroll and pinch zoom around the pointer; not passive, so the page itself never zooms.
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const s = sim.current;
      const v = s.view;
      const delta = e.deltaY * (e.deltaMode === 1 ? 16 : 1) * (e.ctrlKey ? 0.01 : 0.0018);
      const k = Math.max(0.1, Math.min(6, v.k * Math.exp(-delta)));
      const rect = c.getBoundingClientRect();
      const px = e.clientX - rect.left - s.size.w / 2;
      const py = e.clientY - rect.top - s.size.h / 2;
      s.view = { k, x: px - ((px - v.x) * k) / v.k, y: py - ((py - v.y) * k) / v.k };
      s.follow = false;
      draw();
    };
    c.addEventListener('wheel', wheel, { passive: false });
    return () => {
      resize.disconnect();
      theme.disconnect();
      c.removeEventListener('wheel', wheel);
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pick = (clientX: number, clientY: number): Node | null => {
    const s = sim.current;
    const rect = canvas.current?.getBoundingClientRect();
    if (!rect) return null;
    const { x, y, k } = s.view;
    const [mx, my] = [clientX - rect.left, clientY - rect.top];
    let best: Node | null = null;
    let bestD = Infinity;
    for (const n of s.nodes) {
      const d = Math.hypot(s.size.w / 2 + x + n.x * k - mx, s.size.h / 2 + y + n.y * k - my);
      if (d < Math.max(7, scaled(n, k) + 3) && d < bestD) {
        best = n;
        bestD = d;
      }
    }
    return best;
  };
  const setHover = (n: Node | null) => {
    const s = sim.current;
    if (s.hover === n) return;
    s.hover = n;
    if (n) s.lit = n;
    setHovered(n?.path ?? null);
    if (canvas.current) canvas.current.style.cursor = n ? 'pointer' : 'grab';
    kick();
  };

  const drag = useRef<{ x: number; y: number; node: Node | null; moved: boolean } | null>(null);
  return (
    <div ref={box} className="relative min-h-0 flex-1 overflow-hidden">
      <canvas
        ref={canvas}
        aria-label="Graph of the notes"
        role="img"
        className="block cursor-grab touch-none"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          const node = pick(e.clientX, e.clientY);
          drag.current = { x: e.clientX, y: e.clientY, node, moved: false };
          if (!node) e.currentTarget.style.cursor = 'grabbing';
        }}
        onPointerMove={(e) => {
          const s = sim.current;
          const d = drag.current;
          if (!d) return setHover(pick(e.clientX, e.clientY));
          const [dx, dy] = [e.clientX - d.x, e.clientY - d.y];
          if (!d.moved && Math.abs(dx) + Math.abs(dy) < 4) return;
          if (!d.moved && d.node) {
            // The note follows the pointer; the others make room.
            s.alphaTarget = 0.3;
            s.alpha = Math.max(s.alpha, 0.3);
          }
          d.moved = true;
          if (d.node) {
            const rect = e.currentTarget.getBoundingClientRect();
            d.node.fx = (e.clientX - rect.left - s.size.w / 2 - s.view.x) / s.view.k;
            d.node.fy = (e.clientY - rect.top - s.size.h / 2 - s.view.y) / s.view.k;
          } else {
            s.view = { ...s.view, x: s.view.x + dx, y: s.view.y + dy };
            s.follow = false;
            d.x = e.clientX;
            d.y = e.clientY;
          }
          kick();
        }}
        onPointerUp={(e) => {
          const s = sim.current;
          const d = drag.current;
          drag.current = null;
          e.currentTarget.style.cursor = s.hover ? 'pointer' : 'grab';
          if (!d) return;
          if (d.node && d.moved) {
            d.node.fx = null;
            d.node.fy = null;
            s.alphaTarget = 0;
            kick();
          } else if (d.node && !d.moved) onOpen(d.node.path);
        }}
        onPointerLeave={() => {
          if (!drag.current) setHover(null);
        }}
      />

      <div className="absolute top-3 right-3 flex w-60 flex-col gap-2 rounded-lg border border-border bg-panel/95 p-2 text-xs shadow-sm">
        <div className="flex items-center gap-1">
          <Tabs
            label="Graph scope"
            value={options.scope}
            options={[
              { id: 'local', label: 'This note' },
              { id: 'global', label: 'All notes' },
            ]}
            onChange={(scope) => change({ scope })}
            className="flex-1"
          />
          <button
            type="button"
            title="Fit the graph"
            aria-label="Fit the graph"
            onClick={() => {
              sim.current.follow = true;
              kick();
            }}
            className="grid size-6 shrink-0 place-items-center rounded text-muted hover:bg-hover hover:text-foreground"
          >
            <CrosshairIcon className="size-3.5" />
          </button>
        </div>
        <label className="flex h-7 items-center gap-1.5 rounded-md border border-border bg-window px-2 text-muted focus-within:border-accent">
          <MagnifyingGlassIcon className="size-3.5 shrink-0" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search notes"
            aria-label="Search the graph"
            className="min-w-0 flex-1 bg-transparent text-foreground outline-none placeholder:text-faint"
          />
          {query && (
            <button type="button" aria-label="Clear the search" onClick={() => setQuery('')}>
              <XIcon className="size-3.5 hover:text-foreground" />
            </button>
          )}
        </label>
        <div className="flex items-center gap-2 text-muted">
          <button
            type="button"
            onClick={(e) =>
              openMenu(e, [
                { label: 'Every tag', checked: tag === null, onSelect: () => onTag(null) },
                'separator',
                ...tags.map(([name, n]) => ({
                  label: `#${name}`,
                  hint: String(n),
                  checked: tag === name,
                  onSelect: () => onTag(name),
                })),
              ])
            }
            className={`flex h-6 min-w-0 flex-1 items-center gap-1 rounded-md border border-border px-2 hover:bg-hover ${tag ? 'text-accent' : ''}`}
          >
            <span className="min-w-0 flex-1 truncate text-left">{tag ? `#${tag}` : 'Every tag'}</span>
            <CaretDownIcon className="size-3 shrink-0" />
          </button>
          {local ? (
            <span className="flex items-center gap-0.5" role="group" aria-label="Depth">
              <span className="mr-1 text-faint">Depth</span>
              {[1, 2, 3].map((d) => (
                <button
                  key={d}
                  type="button"
                  aria-pressed={options.depth === d}
                  onClick={() => change({ depth: d })}
                  className="grid size-6 place-items-center rounded tabular-nums hover:bg-hover aria-pressed:bg-hover aria-pressed:text-foreground"
                >
                  {d}
                </button>
              ))}
            </span>
          ) : (
            <button
              type="button"
              aria-pressed={options.orphans}
              onClick={() => change({ orphans: !options.orphans })}
              className="flex h-6 items-center gap-1.5 rounded-md px-1.5 hover:bg-hover hover:text-foreground"
            >
              <span
                className={`grid size-3 place-items-center rounded-sm border ${options.orphans ? 'border-accent bg-accent' : 'border-border-strong'}`}
              >
                {options.orphans && <span className="size-1 rounded-full bg-window" />}
              </span>
              Orphans
            </button>
          )}
        </div>
      </div>

      <div className="pointer-events-none absolute bottom-3 left-3 flex items-center gap-3 text-xs text-faint">
        {hovered ? (
          <span className="font-mono">{hovered}</span>
        ) : (
          <>
            {project && (
              <span className="flex items-center gap-1.5">
                <span className="size-2 rounded-full bg-accent" /> {project}
              </span>
            )}
            <span className="tabular-nums">
              {shown.nodes.length} notes · {shown.links.length} links
            </span>
          </>
        )}
      </div>
    </div>
  );
}
