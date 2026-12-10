import { OrbitControls, OrthographicCamera } from '@react-three/drei';
import { Canvas, useThree } from '@react-three/fiber';
import { CircleHelp, ListTodo, Play, Plus, RotateCcw, SquareTerminal, X } from 'lucide-react';
import { type ComponentRef, type MouseEvent, type RefObject, useEffect, useMemo, useRef, useState } from 'react';

import type { AgentEvent, Member, Presence, Project } from '@/lib/api';
import { formatAgo } from '@/lib/format';
import { optimistic } from '@/lib/optimistic';
import { petName, useInstalledPets, usePetFor } from '@/lib/pets';
import { ROOMS } from '@/lib/room';
import { taskFields } from '@/lib/tasks';
import type { ProjectActions } from '@/lib/useProjects';
import { describeEvent, PRESENCE_DOT, PRESENCE_LABEL } from '@/lib/workforce';

import { Creature, type CreatureState } from '../Creature';
import { useOverlay } from '../Overlay';
import { BotAvatar } from '../team/BotAvatar';
import { Button, IconButton } from '../ui';
import { assignBeds, assignSlots, SLOTS } from './nav';
import { Office } from './Office';
import { PaletteContext, useRoomPalette } from './palette';
import { PetActor } from './PetActor';
import { type RoomAgent, useRoomAgents } from './useRoomAgents';

type Controls = ComponentRef<typeof OrbitControls>;

const START: [number, number, number] = [20, 18, 20];
const AZIMUTH = Math.PI / 4;
const SPREAD = (35 * Math.PI) / 180;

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

/** Whether the room's guide was put away: it opens by itself until then, and from its button after. */
const GUIDE_SEEN = 'ava.room.guideSeen';

/**
 * The project's room: its agents' pets in an isometric office, in the room that matches what the agent does (desks,
 * library, lab, launch pad, dormitory), walking there when it changes. A guide says so the first time, and how to put
 * a bot to work; a pet's card says who it is and what it does, and starts it or opens its session.
 */
export function RoomView({
  project,
  visible,
  actions,
  onOpenTeam,
  onOpenTasks,
  onOpenSession,
  onStart,
}: {
  project: Project;
  visible: boolean;
  actions: ProjectActions;
  /** Team, on a member or on the list (to add a bot). */
  onOpenTeam: (memberId: string | null) => void;
  onOpenTasks: () => void;
  onOpenSession: (path: string) => void;
  /** Starts a member: in a new session for the task, or where the project is. */
  onStart: (member: Member, taskId: string | null) => Promise<void>;
}) {
  const { agents, events } = useRoomAgents(project);
  const palette = useRoomPalette();
  const { dark, accent } = palette;
  const reduced = useReducedMotion();
  const [selected, setSelected] = useState<string | null>(null);
  const [reset, setReset] = useState(0);
  const controls = useRef<Controls | null>(null);
  // The pets' name tags' layer, as the ref drei's `Html` takes; the pets wait for it.
  const [layer, setLayer] = useState<HTMLDivElement | null>(null);
  const labels = useMemo(() => (layer ? { current: layer } : null), [layer]);

  const beds = useMemo(() => assignBeds(agents), [agents]);
  const slots = useMemo(() => assignSlots(agents, beds), [agents, beds]);
  const chosen = agents.find((a) => a.key === selected) ?? null;
  const lit = agents
    .flatMap((a) => (a.room === 'desks' && a.presence === 'working' ? [slots.get(a.key)] : []))
    .filter((p) => p !== undefined);
  const counts = (room: string) => agents.filter((a) => a.room === room).length;
  const [guide, setGuide] = useState(() => localStorage.getItem(GUIDE_SEEN) === null);
  const closeGuide = () => {
    setGuide(false);
    localStorage.setItem(GUIDE_SEEN, '1');
  };
  const members = project.team?.members ?? [];

  return (
    <div className="relative mb-2 min-h-0 flex-1 overflow-hidden rounded-plate bg-panel">
      <Canvas
        shadows
        flat
        dpr={[1, 1.5]}
        frameloop={visible ? 'always' : 'never'}
        gl={{ antialias: true }}
        onPointerMissed={() => setSelected(null)}
      >
        <Rig reset={reset} controls={controls} />
        <PaletteContext value={palette}>
          <Office
            beds={beds}
            dark={dark}
            lit={lit}
            testing={agents.some((a) => a.room === 'lab')}
            launching={agents.some((a) => a.room === 'launchpad')}
            still={reduced}
          />
        </PaletteContext>
        {labels &&
          agents.map((agent, index) => (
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
              labels={labels}
            />
          ))}
      </Canvas>
      <div ref={setLayer} className="pointer-events-none absolute inset-0 overflow-hidden" />

      <div className="pointer-events-none absolute inset-x-4 top-4 z-30 flex items-start justify-between gap-3">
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
        <div className="pointer-events-auto flex items-center gap-0.5">
          {agents.length > 0 && (
            <IconButton label="How the room works" onClick={() => (guide ? closeGuide() : setGuide(true))}>
              <CircleHelp className="size-4" />
            </IconButton>
          )}
          <IconButton label="Reset the view" onClick={() => setReset((n) => n + 1)}>
            <RotateCcw className="size-4" />
          </IconButton>
        </div>
      </div>

      {agents.length === 0 ? (
        <div className="pointer-events-none absolute inset-0 z-30 grid place-items-center p-6">
          <RoomGuide
            project={project}
            empty
            onAddBot={() => onOpenTeam(null)}
            onAssign={onOpenTasks}
            className="pointer-events-auto w-[400px]"
          />
        </div>
      ) : (
        guide && (
          <RoomGuide
            project={project}
            empty={false}
            onAddBot={() => onOpenTeam(null)}
            onAssign={onOpenTasks}
            onClose={closeGuide}
            className="absolute bottom-4 left-4 z-30 w-[360px]"
          />
        )
      )}

      {chosen && (
        <AgentCard
          project={project}
          agent={chosen}
          member={members.find((m) => m.id === chosen.memberId) ?? null}
          actions={actions}
          events={events
            .filter((e) => (chosen.memberId ? e.memberId === chosen.memberId : e.cwd === chosen.sessionPath))
            .slice(0, 5)}
          onClose={() => setSelected(null)}
          onOpenTeam={() => chosen.memberId && onOpenTeam(chosen.memberId)}
          onOpenSession={() => chosen.sessionPath && onOpenSession(chosen.sessionPath)}
          onStart={(member, taskId) =>
            void optimistic({ call: () => onStart(member, taskId), error: `Couldn’t start ${chosen.name}` })
          }
        />
      )}
    </div>
  );
}

/**
 * What the room is and how to use it: who lives here, what each room means, and the two steps that put a bot to
 * work, with the way to each. Alone in an empty room; in a corner the first time, then behind its button.
 */
function RoomGuide({
  project,
  empty,
  onAddBot,
  onAssign,
  onClose,
  className,
}: {
  project: Project;
  empty: boolean;
  onAddBot: () => void;
  onAssign: () => void;
  onClose?: () => void;
  className: string;
}) {
  return (
    <section
      aria-label="How the room works"
      className={`glass flex animate-lift flex-col gap-3.5 rounded-glass p-4 glass-strong ${className}`}
    >
      <header className="flex items-start gap-2">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h2 className="text-[14px] font-semibold">{empty ? 'No one is in the room yet' : 'How the room works'}</h2>
          <p className="text-muted">
            Everyone working on {project.name} lives here: the bots of its team and the agents of its sessions. Where
            each one stands says what it is doing.
          </p>
        </div>
        {onClose && (
          <IconButton label="Close the guide" onClick={onClose}>
            <X className="size-4" />
          </IconButton>
        )}
      </header>
      <ul className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
        {ROOMS.map((room) => (
          <li key={room.id} className="contents">
            <span className="font-medium">{room.label}</span>
            <span className="text-muted">{room.detail}</span>
          </li>
        ))}
      </ul>
      <div className="flex flex-col gap-1.5">
        <h3 className="text-xs font-medium text-muted">Put a bot to work</h3>
        <ol className="flex flex-col gap-1.5">
          {[
            ['1', 'Give it a task: assign the bot to a task on the board.'],
            ['2', 'Start it: “Start” on its card opens a session where it works on the task. It walks to its desk.'],
            ['3', 'Click a pet or its name to see what it is doing and open its session.'],
          ].map(([n, text]) => (
            <li key={n} className="flex gap-2">
              <span className="num grid size-[18px] shrink-0 place-items-center rounded-full bg-hover text-[11px] font-medium">
                {n}
              </span>
              <span>{text}</span>
            </li>
          ))}
        </ol>
      </div>
      <footer className="flex flex-wrap items-center gap-2">
        <Button variant="primary" onClick={onAssign}>
          <ListTodo /> Assign a task
        </Button>
        <Button onClick={onAddBot}>
          <Plus /> Add a bot
        </Button>
        {onClose && (
          <Button variant="ghost" className="ml-auto" onClick={onClose}>
            Got it
          </Button>
        )}
      </footer>
    </section>
  );
}

const CREATURE: Record<Presence, CreatureState> = {
  working: 'working',
  waiting: 'waiting',
  blocked: 'waiting',
  idle: 'idle',
  offline: 'idle',
};

function AgentCard({
  project,
  agent,
  member,
  actions,
  events,
  onClose,
  onOpenTeam,
  onOpenSession,
  onStart,
}: {
  project: Project;
  agent: RoomAgent;
  member: Member | null;
  actions: ProjectActions;
  events: AgentEvent[];
  onClose: () => void;
  onOpenTeam: () => void;
  onOpenSession: () => void;
  onStart: (member: Member, taskId: string | null) => void;
}) {
  const slug = usePetFor(project.id, agent.petKey);
  const { pets } = useInstalledPets();
  const overlay = useOverlay();
  const open = project.tasks.filter((t) => t.status !== 'done' && !t.archived);
  const mine = member ? open.filter((t) => t.assignees?.includes(member.id)) : [];
  const room = ROOMS.find((r) => r.id === agent.room);
  const idle = agent.memberId ? 'Not started yet.' : 'Nothing yet.';

  // The open tasks no one has, then the others': picking one gives it to this member.
  function assignMenu(event: MouseEvent) {
    if (!member) return;
    const free = open.filter((t) => !t.assignees?.includes(member.id));
    overlay.openMenu(
      event,
      free.length
        ? free.slice(0, 12).map((task) => ({
            label: task.title,
            hint: task.assignees?.length ? 'Shared with others' : undefined,
            onSelect: () =>
              void actions.updateTask(project.id, task.id, {
                ...taskFields(task),
                assignees: [...(task.assignees ?? []), member.id],
              }),
          }))
        : [{ label: 'No open task left', disabled: true }],
    );
  }

  return (
    <aside className="glass absolute top-14 right-4 bottom-4 z-30 flex w-[300px] animate-lift flex-col gap-4 overflow-y-auto rounded-glass p-4 glass-strong">
      <header className="flex items-start gap-3">
        {agent.bot ? (
          <BotAvatar bot={agent.bot} size={40} presence={agent.presence} />
        ) : (
          <Creature kind={agent.runtime} state={CREATURE[agent.presence]} size={40} />
        )}
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[15px] font-semibold">{agent.name}</h2>
          <p className="truncate text-muted">{agent.role || (agent.memberId ? 'Team member' : 'Session')}</p>
        </div>
        <IconButton label="Close" onClick={onClose}>
          <X className="size-4" />
        </IconButton>
      </header>

      <div className="flex flex-col gap-1 rounded-plate bg-panel p-3 shadow-[inset_0_0_0_1px_var(--color-border)]">
        <p className="flex items-center gap-2">
          <span className={`size-2 rounded-full ${PRESENCE_DOT[agent.presence]}`} />
          <span className="font-medium">{PRESENCE_LABEL[agent.presence]}</span>
          <span className="text-muted">· {room?.label}</span>
        </p>
        <p className="text-muted">{agent.last ? describeEvent(agent.last) : idle}</p>
        <p className="text-xs text-faint">
          {slug ? `${petName(pets, slug)} stands for it here.` : 'Its pet comes with the first one you install.'}
        </p>
      </div>

      {member && (
        <div className="flex flex-col gap-2">
          <h3 className="flex items-center text-[12px] font-medium text-muted">
            <span className="flex-1">Its tasks</span>
            <button type="button" onClick={assignMenu} className="rounded-chip px-1 text-accent-text hover:bg-hover">
              Assign a task…
            </button>
          </h3>
          {mine.length === 0 ? (
            <p className="text-muted">No task yet. Assign one, then start it on the task.</p>
          ) : (
            <ul className="flex flex-col divide-y divide-border rounded-plate bg-panel shadow-[inset_0_0_0_1px_var(--color-border)]">
              {mine.slice(0, 5).map((task) => (
                <li key={task.id} className="flex items-center gap-2 py-1.5 pr-1.5 pl-3">
                  <span className="min-w-0 flex-1 truncate">{task.title}</span>
                  <Button
                    variant="ghost"
                    disabled={!member.enabled}
                    onClick={() => onStart(member, task.id)}
                    title={`Start ${agent.name} on this task, in a session of its own`}
                  >
                    <Play /> Start
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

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

      <footer className="mt-auto flex flex-col gap-1.5">
        {agent.sessionPath ? (
          <Button variant="primary" onClick={onOpenSession}>
            <SquareTerminal /> Open its session
          </Button>
        ) : (
          member && (
            <Button variant="primary" disabled={!member.enabled} onClick={() => onStart(member, null)}>
              <Play /> Start a session
            </Button>
          )
        )}
        {member && <Button onClick={onOpenTeam}>Open in Team</Button>}
      </footer>
    </aside>
  );
}
