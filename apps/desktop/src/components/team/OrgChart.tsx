import {
  CornersOutIcon,
  MagnifyingGlassMinusIcon,
  MagnifyingGlassPlusIcon,
  TreeStructureIcon,
  UserIcon,
  XIcon,
} from '@getnothing/icons';
import {
  type KeyboardEvent,
  type PointerEvent,
  type MouseEvent as ReactMouseEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

import { AGENT_NAMES, type Department, type MemberState, type OrgChart } from '@/lib/api';
import { useSettingValue } from '@/lib/appearance';
import { notify } from '@/lib/notify';
import {
  type ChartNode,
  inside,
  layout,
  linkPath,
  makesLoop,
  NODE_HEIGHT,
  NODE_WIDTH,
  type Point,
  withManager,
} from '@/lib/orgChart';
import { DEFAULT_RUNTIME_KEY, defaultRuntime, describeEvent, PRESENCE_LABEL, runtimeOf } from '@/lib/workforce';

import { AgentMark, presenceState } from '../AgentMark';
import { type MenuItem, useOverlay } from '../Overlay';
import { COLORS, inkFor } from '../ProjectBanner';
import { IconButton } from '../ui';

type View = { x: number; y: number; zoom: number };

/** What a press on the canvas started. */
type Drag =
  | { kind: 'pan'; start: Point; origin: View; moved: boolean }
  | { kind: 'node'; id: string; start: Point; origin: Point; moved: boolean }
  | { kind: 'department'; id: string; start: Point; origin: Department; nodes: Map<string, Point>; moved: boolean }
  | { kind: 'resize'; id: string; start: Point; origin: Department; moved: boolean }
  | { kind: 'link'; from: string };

const ZOOM_MIN = 0.3;
const ZOOM_MAX = 2;
const PAD = 48;
/** Fitting the chart never zooms out past this: names stay readable. */
const FIT_MIN = 0.7;
/** The colours a department may take: the covers', without Automatic. */
const DEPARTMENT_COLORS = COLORS.filter((c) => c.hue !== null);

/** Every node pinned where it is now, so nothing laid out moves when another node does. */
function pinned(chart: OrgChart, places: Map<string, Point>): OrgChart {
  return { ...chart, nodes: [...places].map(([id, p]) => ({ id, x: Math.round(p.x), y: Math.round(p.y) })) };
}

/**
 * The team as an org chart on a canvas (the Team page): a node per member, person and agent, dragged to place;
 * departments as named, coloured frames; a line from a manager down to each of its reports, drawn by dragging from a
 * node's handle to another node. Drag the ground to pan, ⌘-scroll or pinch to zoom.
 */
export function OrgChartCanvas({
  nodes,
  chart,
  states,
  selected,
  onSelect,
  onChange,
  nodeMenu,
  addDepartment,
}: {
  nodes: ChartNode[];
  chart: OrgChart;
  states: Record<string, MemberState>;
  selected: string | null;
  onSelect: (id: string | null) => void;
  /** Saves the chart. */
  onChange: (chart: OrgChart) => void;
  nodeMenu: (node: ChartNode) => MenuItem[];
  /** Bumped by the toolbar's Department button: a new frame goes in the middle of the view. */
  addDepartment: number;
}) {
  const overlay = useOverlay();
  const box = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View>({ x: PAD, y: PAD, zoom: 1 });
  const [draft, setDraft] = useState(chart);
  const drag = useRef<Drag | null>(null);
  const [pointer, setPointer] = useState<Point | null>(null);
  const [linking, setLinking] = useState<string | null>(null);
  const [line, setLine] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const fitted = useRef(false);

  // The saved chart wins whenever it changes, unless a drag is under way.
  useEffect(() => {
    if (!drag.current) setDraft(chart);
  }, [chart]);

  const places = layout(nodes, draft);

  const toCanvas = useCallback(
    (clientX: number, clientY: number): Point => {
      const rect = box.current?.getBoundingClientRect();
      return {
        x: (clientX - (rect?.left ?? 0) - view.x) / view.zoom,
        y: (clientY - (rect?.top ?? 0) - view.y) / view.zoom,
      };
    },
    [view],
  );

  const fit = useCallback(() => {
    const element = box.current;
    if (!element) return;
    const all = [
      ...[...places.values()].map((p) => ({ x: p.x, y: p.y, w: NODE_WIDTH, h: NODE_HEIGHT })),
      ...draft.departments.map((d) => ({ x: d.x, y: d.y, w: d.width, h: d.height })),
    ];
    if (!all.length) return;
    const left = Math.min(...all.map((b) => b.x));
    const top = Math.min(...all.map((b) => b.y));
    const right = Math.max(...all.map((b) => b.x + b.w));
    const bottom = Math.max(...all.map((b) => b.y + b.h));
    const { width, height } = element.getBoundingClientRect();
    // Readable first: a chart wider than the view starts at its top left, and the rest is a pan away.
    const zoom = Math.min(
      1,
      Math.max(FIT_MIN, Math.min((width - PAD * 2) / (right - left), (height - PAD * 2) / (bottom - top))),
    );
    const x = (width - (right - left) * zoom) / 2;
    const y = (height - (bottom - top) * zoom) / 2;
    setView({ zoom, x: Math.max(PAD, x) - left * zoom, y: Math.max(PAD, y) - top * zoom });
  }, [places, draft.departments]);

  // Fitted once, when the view first has a size.
  useLayoutEffect(() => {
    if (fitted.current) return;
    fitted.current = true;
    fit();
  }, [fit]);

  // ⌘-scroll and pinch zoom around the pointer; a plain scroll pans. Not passive, so the page does not scroll.
  useEffect(() => {
    const element = box.current;
    if (!element) return undefined;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      if (event.ctrlKey || event.metaKey) {
        const rect = element.getBoundingClientRect();
        const at = { x: event.clientX - rect.left, y: event.clientY - rect.top };
        setView((v) => {
          const zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, v.zoom * Math.exp(-event.deltaY * 0.01)));
          return { zoom, x: at.x - ((at.x - v.x) * zoom) / v.zoom, y: at.y - ((at.y - v.y) * zoom) / v.zoom };
        });
      } else {
        setView((v) => ({ ...v, x: v.x - event.deltaX, y: v.y - event.deltaY }));
      }
    };
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, []);

  // A department made from the toolbar: under the chart, shown and named at once.
  const made = useRef(addDepartment);
  useEffect(() => {
    if (made.current === addDepartment) return;
    made.current = addDepartment;
    // Below everything on the chart, so it frames no one until nodes are dragged in.
    const bottoms = [
      ...[...places.values()].map((p) => p.y + NODE_HEIGHT),
      ...draft.departments.map((d) => d.y + d.height),
    ];
    const lefts = [...[...places.values()].map((p) => p.x), ...draft.departments.map((d) => d.x)];
    const top = bottoms.length ? Math.max(...bottoms) + 40 : 0;
    const left = lefts.length ? Math.min(...lefts) : 0;
    const color = DEPARTMENT_COLORS[(draft.departments.length + 5) % DEPARTMENT_COLORS.length]?.id ?? 'blue';
    const department: Department = {
      id: crypto.randomUUID(),
      name: 'New department',
      color,
      x: Math.round(left),
      y: Math.round(top),
      width: 440,
      height: 200,
    };
    const next = pinned({ ...draft, departments: [...draft.departments, department] }, places);
    setDraft(next);
    onChange(next);
    setRenaming(department.id);
    const rect = box.current?.getBoundingClientRect();
    if (rect) {
      setView((v) => ({
        ...v,
        x: rect.width / 2 - (department.x + department.width / 2) * v.zoom,
        y: rect.height / 2 - (department.y + department.height / 2) * v.zoom,
      }));
    }
  }, [addDepartment, draft, places, onChange]);

  function commit(next: OrgChart) {
    setDraft(next);
    onChange(next);
  }

  function down(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (target.closest('input, button:not([data-handle])')) return;
    const start = { x: event.clientX, y: event.clientY };
    const handle = target.closest<HTMLElement>('[data-handle]');
    const node = target.closest<HTMLElement>('[data-node]');
    const grip = target.closest<HTMLElement>('[data-grip]');
    const corner = target.closest<HTMLElement>('[data-corner]');
    if (handle?.dataset.handle) {
      drag.current = { kind: 'link', from: handle.dataset.handle };
      setLinking(handle.dataset.handle);
      setPointer(toCanvas(event.clientX, event.clientY));
    } else if (node?.dataset.node) {
      const id = node.dataset.node;
      drag.current = { kind: 'node', id, start, origin: places.get(id) ?? { x: 0, y: 0 }, moved: false };
    } else if (corner?.dataset.corner || grip?.dataset.grip) {
      const id = corner?.dataset.corner ?? grip?.dataset.grip ?? '';
      const department = draft.departments.find((d) => d.id === id);
      if (!department) return;
      if (corner) {
        drag.current = { kind: 'resize', id, start, origin: department, moved: false };
      } else {
        const inner = new Map([...places].filter(([, p]) => inside(department, p)));
        drag.current = { kind: 'department', id, start, origin: department, nodes: inner, moved: false };
      }
    } else {
      drag.current = { kind: 'pan', start, origin: view, moved: false };
    }
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d) return;
    if (d.kind === 'link') {
      setPointer(toCanvas(event.clientX, event.clientY));
      return;
    }
    const dx = event.clientX - d.start.x;
    const dy = event.clientY - d.start.y;
    if (!d.moved && Math.hypot(dx, dy) < 3) return;
    d.moved = true;
    if (d.kind === 'pan') {
      setView({ ...d.origin, x: d.origin.x + dx, y: d.origin.y + dy });
      return;
    }
    const [cx, cy] = [dx / view.zoom, dy / view.zoom];
    if (d.kind === 'node') {
      const at = { x: d.origin.x + cx, y: d.origin.y + cy };
      setDraft((c) => ({ ...c, nodes: [...c.nodes.filter((n) => n.id !== d.id), { id: d.id, ...at }] }));
    } else if (d.kind === 'department') {
      setDraft((c) => ({
        ...c,
        departments: c.departments.map((x) => (x.id === d.id ? { ...x, x: d.origin.x + cx, y: d.origin.y + cy } : x)),
        nodes: [
          ...c.nodes.filter((n) => !d.nodes.has(n.id)),
          ...[...d.nodes].map(([id, p]) => ({ id, x: p.x + cx, y: p.y + cy })),
        ],
      }));
    } else {
      setDraft((c) => ({
        ...c,
        departments: c.departments.map((x) =>
          x.id === d.id
            ? {
                ...x,
                width: Math.max(NODE_WIDTH + 32, d.origin.width + cx),
                height: Math.max(NODE_HEIGHT + 48, d.origin.height + cy),
              }
            : x,
        ),
      }));
    }
  }

  function up(event: PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (d.kind === 'link') {
      setLinking(null);
      setPointer(null);
      const over = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-node]');
      const report = over?.dataset.node;
      if (!report || report === d.from) return;
      if (makesLoop(draft, report, d.from)) {
        notify.error('That line would go round in a loop', 'Someone would report to one of their own reports.');
        return;
      }
      commit(pinned(withManager(draft, report, d.from), places));
      return;
    }
    if (!d.moved) {
      if (d.kind === 'node') onSelect(d.id);
      if (d.kind === 'pan') {
        onSelect(null);
        setLine(null);
      }
      return;
    }
    if (d.kind !== 'pan') commit(pinned(draft, places));
  }

  function key(event: KeyboardEvent<HTMLDivElement>) {
    if ((event.key === 'Backspace' || event.key === 'Delete') && line) {
      event.preventDefault();
      removeLine(line);
    }
  }

  function removeLine(report: string) {
    setLine(null);
    commit(withManager(draft, report, null));
  }

  function departmentMenu(event: ReactMouseEvent, department: Department) {
    overlay.openMenu(event, [
      { label: 'Rename', onSelect: () => setRenaming(department.id) },
      {
        label: 'Colour',
        submenu: DEPARTMENT_COLORS.map((c) => ({
          label: c.label,
          checked: department.color === c.id,
          onSelect: () =>
            commit({
              ...draft,
              departments: draft.departments.map((x) => (x.id === department.id ? { ...x, color: c.id } : x)),
            }),
        })),
      },
      'separator',
      {
        label: 'Delete department',
        hint: 'Its members stay',
        danger: true,
        onSelect: () => commit({ ...draft, departments: draft.departments.filter((x) => x.id !== department.id) }),
      },
    ]);
  }

  function rename(department: Department, name: string) {
    setRenaming(null);
    const trimmed = name.trim();
    if (!trimmed || trimmed === department.name) return;
    commit({
      ...draft,
      departments: draft.departments.map((x) => (x.id === department.id ? { ...x, name: trimmed } : x)),
    });
  }

  const zoomBy = (factor: number) => {
    const rect = box.current?.getBoundingClientRect();
    const at = { x: (rect?.width ?? 0) / 2, y: (rect?.height ?? 0) / 2 };
    setView((v) => {
      const zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, v.zoom * factor));
      return { zoom, x: at.x - ((at.x - v.x) * zoom) / v.zoom, y: at.y - ((at.y - v.y) * zoom) / v.zoom };
    });
  };

  const linkFrom = linking ? places.get(linking) : undefined;
  const selectedLine = line ? draft.links.find((l) => l.report === line) : undefined;
  const lineMid = (() => {
    if (!selectedLine) return null;
    const m = places.get(selectedLine.manager);
    const r = places.get(selectedLine.report);
    if (!m || !r) return null;
    return { x: r.x + NODE_WIDTH / 2, y: m.y + NODE_HEIGHT + (r.y - m.y - NODE_HEIGHT) / 2 };
  })();

  return (
    <div className="relative min-h-0 min-w-0 flex-1">
      <div
        ref={box}
        role="application"
        aria-label="The team’s org chart"
        tabIndex={0}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={() => {
          drag.current = null;
          setLinking(null);
          setDraft(chart);
        }}
        onKeyDown={key}
        className="absolute inset-0 cursor-default touch-none overflow-hidden outline-none select-none"
        style={{
          backgroundImage: 'radial-gradient(var(--color-border-strong) 1px, transparent 1px)',
          backgroundSize: `${20 * view.zoom}px ${20 * view.zoom}px`,
          backgroundPosition: `${view.x}px ${view.y}px`,
        }}
      >
        <div
          className="absolute top-0 left-0 origin-top-left"
          style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})` }}
        >
          {draft.departments.map((d) => {
            const ink = inkFor(d.color, d.id);
            return (
              <div
                key={d.id}
                className="absolute rounded-plate"
                style={{
                  left: d.x,
                  top: d.y,
                  width: d.width,
                  height: d.height,
                  background: ink(10),
                  boxShadow: `inset 0 0 0 1px ${ink(45)}`,
                }}
                onContextMenu={(e) => departmentMenu(e, d)}
              >
                {renaming === d.id ? (
                  <input
                    autoFocus
                    aria-label="Department name"
                    defaultValue={d.name}
                    onFocus={(e) => e.currentTarget.select()}
                    onBlur={(e) => rename(d, e.currentTarget.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') rename(d, e.currentTarget.value);
                      if (e.key === 'Escape') setRenaming(null);
                    }}
                    className="absolute top-2 left-2.5 h-6 w-48 rounded-control border border-border-strong bg-panel px-1.5 text-xs font-medium outline-none"
                  />
                ) : (
                  <span
                    data-grip={d.id}
                    onDoubleClick={() => setRenaming(d.id)}
                    title="Drag to move it with its members · double-click to rename"
                    className="absolute top-2 left-2.5 flex h-6 cursor-grab items-center gap-1.5 rounded-chip px-1.5 text-xs font-medium text-foreground active:cursor-grabbing"
                  >
                    <span className="size-2 rounded-full" style={{ background: ink(100) }} />
                    {d.name}
                  </span>
                )}
                <span
                  data-corner={d.id}
                  title="Drag to resize"
                  className="absolute right-0 bottom-0 size-4 cursor-nwse-resize"
                />
              </div>
            );
          })}

          <svg className="pointer-events-none absolute top-0 left-0 overflow-visible" width={1} height={1}>
            <title>Reporting lines</title>
            {draft.links.map((l) => {
              const m = places.get(l.manager);
              const r = places.get(l.report);
              if (!m || !r) return null;
              const d = linkPath(m, r);
              const on = line === l.report;
              return (
                <g
                  key={l.report}
                  className="pointer-events-auto cursor-pointer"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => setLine(l.report)}
                  onContextMenu={(e) =>
                    overlay.openMenu(e, [{ label: 'Remove line', danger: true, onSelect: () => removeLine(l.report) }])
                  }
                >
                  <path d={d} fill="none" stroke="transparent" strokeWidth={12} />
                  <path
                    d={d}
                    fill="none"
                    strokeWidth={on ? 2 : 1.25}
                    style={{ stroke: on ? 'var(--color-accent)' : 'var(--color-faint)' }}
                  />
                </g>
              );
            })}
            {linkFrom && pointer && (
              <path
                d={`M ${linkFrom.x + NODE_WIDTH / 2} ${linkFrom.y + NODE_HEIGHT} L ${pointer.x} ${pointer.y}`}
                fill="none"
                strokeWidth={1.5}
                strokeDasharray="4 4"
                style={{ stroke: 'var(--color-accent)' }}
              />
            )}
          </svg>

          {nodes.map((node) => {
            const at = places.get(node.id);
            if (!at) return null;
            return (
              <NodeCard
                key={node.id}
                node={node}
                at={at}
                state={node.kind === 'member' ? states[node.member.id] : undefined}
                selected={selected === node.id}
                target={linking !== null && linking !== node.id}
                onMenu={(e) => overlay.openMenu(e, nodeMenu(node))}
                onKeyDown={(e) => {
                  if (overlay.menuKey(e, () => nodeMenu(node))) return;
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelect(node.id);
                  }
                }}
              />
            );
          })}

          {lineMid && selectedLine && (
            <button
              type="button"
              aria-label="Remove line"
              title="Remove line (⌫)"
              onClick={() => removeLine(selectedLine.report)}
              className="absolute grid size-5 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-accent text-on-accent"
              style={{ left: lineMid.x, top: lineMid.y }}
            >
              <XIcon className="size-3" />
            </button>
          )}
        </div>
      </div>

      <div className="glass absolute right-3 bottom-3 flex items-center gap-0.5 rounded-control p-0.5">
        <IconButton label="Zoom out" size="sm" onClick={() => zoomBy(1 / 1.2)}>
          <MagnifyingGlassMinusIcon />
        </IconButton>
        <span className="num w-10 text-center text-xs text-muted">{Math.round(view.zoom * 100)}%</span>
        <IconButton label="Zoom in" size="sm" onClick={() => zoomBy(1.2)}>
          <MagnifyingGlassPlusIcon />
        </IconButton>
        <IconButton label="Fit the chart" size="sm" onClick={fit}>
          <CornersOutIcon />
        </IconButton>
      </div>
    </div>
  );
}

/** A node: who it is, one line on what it does, and a handle below to draw a line to one of its reports. */
function NodeCard({
  node,
  at,
  state,
  selected,
  target,
  onMenu,
  onKeyDown,
}: {
  node: ChartNode;
  at: Point;
  state: MemberState | undefined;
  selected: boolean;
  /** A line is being drawn from another node: this one may take it. */
  target: boolean;
  onMenu: (event: ReactMouseEvent) => void;
  /** Enter or Space opens its detail, the menu key its menu: the chart is reachable without a pointer. */
  onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
}) {
  const off = node.kind === 'member' && !node.member.enabled;
  return (
    <div
      data-node={node.id}
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      aria-label={node.name}
      onContextMenu={onMenu}
      onKeyDown={onKeyDown}
      className={`group absolute flex cursor-grab items-center gap-2.5 rounded-plate bg-panel px-3 transition-shadow duration-[120ms] outline-none focus-visible:ring-2 focus-visible:ring-accent active:cursor-grabbing ${
        target ? 'hover:shadow-[inset_0_0_0_1.5px_var(--color-accent)]' : ''
      }`}
      style={{
        left: at.x,
        top: at.y,
        width: NODE_WIDTH,
        height: NODE_HEIGHT,
        boxShadow: selected
          ? 'inset 0 0 0 1.5px var(--color-accent), 0 4px 14px rgb(0 0 0 / 0.12)'
          : 'inset 0 0 0 1px var(--color-border), 0 1px 3px rgb(0 0 0 / 0.06)',
      }}
    >
      <span className={`flex min-w-0 flex-1 items-center gap-2.5 ${off ? 'opacity-55' : ''}`}>
        <NodeMark node={node} state={state} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate font-medium">{node.name}</span>
          <span className="truncate text-xs text-muted">{nodeLine(node, state)}</span>
        </span>
      </span>
      <button
        type="button"
        data-handle={node.id}
        aria-label={`Draw a line from ${node.name} to one of its reports`}
        title="Drag to someone who reports to this one"
        tabIndex={-1}
        className="absolute -bottom-3 left-1/2 grid size-6 -translate-x-1/2 cursor-crosshair place-items-center opacity-0 transition-opacity duration-[120ms] group-hover:opacity-100 [&:hover>span]:border-accent [&:hover>span]:bg-accent"
      >
        <span className="pointer-events-none size-3 rounded-full border border-border-strong bg-panel" />
      </button>
    </div>
  );
}

function NodeMark({ node, state }: { node: ChartNode; state: MemberState | undefined }) {
  // In the project's view: its own default runtime, else the user's.
  const fallback = defaultRuntime(null, useSettingValue(DEFAULT_RUNTIME_KEY));
  if (node.kind === 'member') {
    const presence = node.member.enabled ? (state?.state ?? 'offline') : 'disabled';
    const runtime = runtimeOf(node.member, node.bot, fallback);
    return (
      <AgentMark
        kind={runtime}
        bot={node.bot}
        size={28}
        state={presenceState(presence)}
        title={`${node.name}, on ${AGENT_NAMES[runtime]} · ${PRESENCE_LABEL[presence]}`}
      />
    );
  }
  if (node.kind === 'person' && node.person.avatarUrl) {
    return <img src={node.person.avatarUrl} alt="" className="size-7 shrink-0 squircle object-cover" />;
  }
  let Icon: typeof UserIcon | null = null;
  if (node.kind === 'orchestrator') Icon = TreeStructureIcon;
  if (node.kind === 'you') Icon = UserIcon;
  return (
    <span className="grid size-7 shrink-0 place-items-center bg-hover squircle text-xs font-medium text-muted">
      {Icon ? <Icon className="size-4" /> : node.name.charAt(0).toUpperCase()}
    </span>
  );
}

/** A node's second line: what a member is doing or its role, the orchestrator's job, a person's account. */
export function nodeLine(node: ChartNode, state: MemberState | undefined): string {
  switch (node.kind) {
    case 'you':
      return 'The project’s owner';
    case 'orchestrator':
      return 'Leads the project’s agents';
    case 'person':
      if (node.person.owner) return 'A teammate’s bot';
      return node.person.login ? `@${node.person.login}` : 'Teammate';
    case 'member':
      if (!node.member.enabled) return 'Off in this project';
      if (state?.last) return describeEvent(state.last);
      return node.bot?.role || PRESENCE_LABEL[state?.state ?? 'offline'];
  }
}
