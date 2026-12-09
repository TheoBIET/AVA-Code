import { OrbitControls, OrthographicCamera } from '@react-three/drei';
import { Canvas, useThree } from '@react-three/fiber';
import { Building2, RotateCcw, X } from 'lucide-react';
import { type ComponentRef, type RefObject, useEffect, useMemo, useRef, useState } from 'react';

import type { Project } from '@/lib/api';
import { formatAgo } from '@/lib/format';
import { petName, useInstalledPets, usePetFor } from '@/lib/pets';
import { ROOMS } from '@/lib/room';
import { describeEvent, PRESENCE_DOT, PRESENCE_LABEL } from '@/lib/workforce';

import { Button, IconButton } from '../ui';
import { assignSlots, SLOTS } from './nav';
import { Office } from './Office';
import { PetActor } from './PetActor';
import { type RoomAgent, useRoomAgents } from './useRoomAgents';

type Controls = ComponentRef<typeof OrbitControls>;

const START: [number, number, number] = [20, 18, 20];
const AZIMUTH = Math.PI / 4;
const SPREAD = (35 * Math.PI) / 180;

/** Whether the theme is dark, read from its panel colour, and again when the theme changes. */
function useDark(): boolean {
  const read = () => {
    const panel = getComputedStyle(document.documentElement).getPropertyValue('--ava-panel').trim();
    const rgb = /^#([0-9a-f]{6})$/i.exec(panel)?.[1];
    if (!rgb) return window.matchMedia('(prefers-color-scheme: dark)').matches;
    const n = parseInt(rgb, 16);
    return ((n >> 16) * 0.299 + ((n >> 8) & 255) * 0.587 + (n & 255) * 0.114) / 255 < 0.5;
  };
  const [dark, setDark] = useState(read);
  useEffect(() => {
    const observer = new MutationObserver(() => setDark(read()));
    observer.observe(document.documentElement, { attributes: true });
    return () => observer.disconnect();
  }, []);
  return dark;
}

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  useEffect(() => {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    const change = () => setReduced(query.matches);
    query.addEventListener('change', change);
    return () => query.removeEventListener('change', change);
  }, []);
  return reduced;
}

/** The camera and its orbit: it fits the island to the window, turns 35 degrees each way and zooms 0.7 to 2 times. */
function Rig({ reset, controls }: { reset: number; controls: RefObject<Controls | null> }) {
  const size = useThree((s) => s.size);
  const camera = useThree((s) => s.camera);
  const base = Math.max(12, Math.min(size.width / 38, size.height / 27));
  useEffect(() => {
    camera.position.set(...START);
    camera.zoom = base;
    camera.lookAt(0, 0, 0);
    camera.updateProjectionMatrix();
    controls.current?.update();
  }, [reset, base, camera, controls]);
  return (
    <>
      <OrthographicCamera makeDefault position={START} zoom={base} near={-100} far={200} />
      <OrbitControls
        ref={controls}
        makeDefault
        enablePan={false}
        enableDamping
        dampingFactor={0.12}
        minAzimuthAngle={AZIMUTH - SPREAD}
        maxAzimuthAngle={AZIMUTH + SPREAD}
        minPolarAngle={0.5}
        maxPolarAngle={1.2}
        minZoom={base * 0.7}
        maxZoom={base * 2}
      />
    </>
  );
}

function accentColor(): string {
  return getComputedStyle(document.documentElement).getPropertyValue('--ava-accent').trim() || '#5e6ad2';
}

/**
 * The project's room: its agents' pets in an isometric office, in the room that matches what the agent does (desks,
 * library, lab, launch pad, dormitory), walking there when it changes.
 */
export function RoomView({
  project,
  visible,
  onOpenTeam,
  onOpenSession,
}: {
  project: Project;
  visible: boolean;
  onOpenTeam: (memberId: string) => void;
  onOpenSession: (path: string) => void;
}) {
  const { agents, events } = useRoomAgents(project);
  const dark = useDark();
  const reduced = useReducedMotion();
  const accent = useMemo(accentColor, [dark]);
  const [selected, setSelected] = useState<string | null>(null);
  const [reset, setReset] = useState(0);
  const controls = useRef<Controls | null>(null);

  const slots = useMemo(() => assignSlots(agents), [agents]);
  const chosen = agents.find((a) => a.key === selected) ?? null;
  const lit = agents
    .flatMap((a) => (a.room === 'desks' && a.presence === 'working' ? [slots.get(a.key)] : []))
    .filter((p) => p !== undefined);
  const counts = (room: string) => agents.filter((a) => a.room === room).length;

  return (
    <div className="relative min-h-0 flex-1 overflow-hidden bg-panel">
      <Canvas
        shadows
        dpr={[1, 2]}
        frameloop={visible ? 'always' : 'never'}
        gl={{ antialias: true }}
        onPointerMissed={() => setSelected(null)}
      >
        <Rig reset={reset} controls={controls} />
        <Office
          dark={dark}
          lit={lit}
          testing={agents.some((a) => a.room === 'lab')}
          launching={agents.some((a) => a.room === 'launchpad')}
          still={reduced}
        />
        {agents.map((agent, index) => (
          <PetActor
            key={agent.key}
            projectId={project.id}
            agent={agent}
            slot={slots.get(agent.key) ?? SLOTS.desks[0] ?? [0, 0]}
            index={index}
            dark={dark}
            reduced={reduced}
            selected={selected === agent.key}
            accent={accent}
            onSelect={setSelected}
          />
        ))}
      </Canvas>

      <div className="pointer-events-none absolute inset-x-4 top-4 flex items-start justify-between gap-3">
        <ul className="pointer-events-auto flex flex-wrap gap-1.5">
          {ROOMS.map((room) => (
            <li
              key={room.id}
              title={room.detail}
              className="flex items-center gap-1.5 rounded-md border border-border bg-panel px-2 py-1 text-[12px]"
            >
              <span className="text-muted">{room.label}</span>
              <span className="tabular-nums">{counts(room.id)}</span>
            </li>
          ))}
        </ul>
        <IconButton label="Reset the view" onClick={() => setReset((n) => n + 1)} className="pointer-events-auto">
          <RotateCcw className="size-4" />
        </IconButton>
      </div>

      {agents.length === 0 && (
        <div className="pointer-events-none absolute inset-0 grid place-items-center">
          <p className="flex max-w-xs flex-col items-center gap-2 text-center text-balance text-muted">
            <Building2 className="size-5" />
            Add members in Team or start a session: their pets move in here.
          </p>
        </div>
      )}

      {chosen && (
        <AgentCard
          project={project}
          agent={chosen}
          events={events
            .filter((e) => (chosen.memberId ? e.memberId === chosen.memberId : e.cwd === chosen.sessionPath))
            .slice(0, 5)}
          onClose={() => setSelected(null)}
          onOpen={() =>
            chosen.memberId ? onOpenTeam(chosen.memberId) : chosen.sessionPath && onOpenSession(chosen.sessionPath)
          }
        />
      )}
    </div>
  );
}

function AgentCard({
  project,
  agent,
  events,
  onClose,
  onOpen,
}: {
  project: Project;
  agent: RoomAgent;
  events: import('@/lib/api').AgentEvent[];
  onClose: () => void;
  onOpen: () => void;
}) {
  const slug = usePetFor(project.id, agent.petKey);
  const { pets } = useInstalledPets();
  return (
    <aside className="absolute top-14 right-4 bottom-4 flex w-[280px] animate-enter flex-col gap-4 overflow-y-auto rounded-lg border border-border bg-panel p-4 shadow-lg">
      <header className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[15px] font-semibold">{agent.name}</h2>
          <p className="text-muted">{slug ? `${petName(pets, slug)}, its pet` : 'Looking for a pet'}</p>
        </div>
        <IconButton label="Close" onClick={onClose}>
          <X className="size-4" />
        </IconButton>
      </header>
      <p className="flex items-center gap-2">
        <span className={`size-2 rounded-full ${PRESENCE_DOT[agent.presence]}`} />
        {PRESENCE_LABEL[agent.presence]}
        <span className="text-muted">· {ROOMS.find((r) => r.id === agent.room)?.label}</span>
      </p>
      <div className="flex flex-col gap-2">
        <h3 className="text-[12px] font-medium text-muted">Latest</h3>
        {events.length === 0 ? (
          <p className="text-muted">Nothing yet.</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {events.map((e) => (
              <li key={e.id} className="text-[13px]">
                <span className="text-muted">{formatAgo(e.at / 1000)} </span>
                {describeEvent(e)}
              </li>
            ))}
          </ul>
        )}
      </div>
      <Button className="mt-auto" onClick={onOpen}>
        {agent.memberId ? 'Open in Team' : 'Open session'}
      </Button>
    </aside>
  );
}
