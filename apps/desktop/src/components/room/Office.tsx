import { ContactShadows, RoundedBox } from '@react-three/drei';
import { useFrame } from '@react-three/fiber';
import { useRef } from 'react';
import type { Group, Mesh, MeshStandardMaterial } from 'three';

import { type Room } from '@/lib/room';

import { CORRIDOR, DOORS, FLOORS, ISLAND, type Point, SLOTS } from './nav';
import { PALETTE } from './palette';

type V3 = [number, number, number];

/** A flat, matte block with rounded edges: every piece of furniture is made of these. */
function Block({
  at,
  size,
  color,
  radius = 0.06,
  cast = true,
  emissive,
}: {
  at: V3;
  size: V3;
  color: string;
  radius?: number;
  cast?: boolean;
  emissive?: string;
}) {
  return (
    <RoundedBox
      args={size}
      radius={Math.min(radius, Math.min(...size) / 2 - 0.001)}
      smoothness={2}
      position={at}
      castShadow={cast}
      receiveShadow
    >
      <meshStandardMaterial color={color} roughness={0.85} emissive={emissive} emissiveIntensity={emissive ? 1 : 0} />
    </RoundedBox>
  );
}

/** A low wall along one axis, from `a` to `b`, at the other axis's `at`. */
function Wall({ axis, at, a, b }: { axis: 'x' | 'z'; at: number; a: number; b: number }) {
  const length = b - a;
  const mid = (a + b) / 2;
  return axis === 'x' ? (
    <Block at={[mid, 0.25, at]} size={[length, 0.5, 0.25]} color={PALETTE.wall} radius={0.04} />
  ) : (
    <Block at={[at, 0.25, mid]} size={[0.25, 0.5, length]} color={PALETTE.wall} radius={0.04} />
  );
}

const half = { x: ISLAND.w / 2, z: ISLAND.d / 2 };
const GAP = 1.2;

function Walls() {
  const north = [DOORS.desks.door[0], DOORS.library.door[0]];
  const south = [DOORS.lab.door[0], DOORS.dorm.door[0], DOORS.launchpad.door[0]];
  const cut = (doors: number[]) => {
    const segments: [number, number][] = [];
    let from = -half.x;
    for (const d of [...doors].sort((p, q) => p - q)) {
      segments.push([from, d - GAP]);
      from = d + GAP;
    }
    segments.push([from, half.x]);
    return segments;
  };
  return (
    <>
      {/* The outer walls stay low so the camera sees everything: the two far sides only, the near ones are kerbs. */}
      <Wall axis="x" at={-half.z} a={-half.x} b={half.x} />
      <Wall axis="z" at={-half.x} a={-half.z} b={half.z} />
      {cut(north).map(([a, b]) => (
        <Wall key={`n${a}`} axis="x" at={-CORRIDOR} a={a} b={b} />
      ))}
      {cut(south).map(([a, b]) => (
        <Wall key={`s${a}`} axis="x" at={CORRIDOR} a={a} b={b} />
      ))}
      <Wall axis="z" at={0} a={-half.z} b={-CORRIDOR} />
      <Wall axis="z" at={-4.5} a={CORRIDOR} b={half.z} />
      <Wall axis="z" at={4.5} a={CORRIDOR} b={half.z} />
    </>
  );
}

function Floors() {
  const rooms: Room[] = ['desks', 'library', 'lab', 'dorm', 'launchpad'];
  return (
    <>
      <RoundedBox
        args={[ISLAND.w + 0.8, 0.6, ISLAND.d + 0.8]}
        radius={0.3}
        smoothness={3}
        position={[0, -0.3, 0]}
        receiveShadow
      >
        <meshStandardMaterial color={PALETTE.island} roughness={0.9} />
      </RoundedBox>
      <Block
        at={[0, 0.02, 0]}
        size={[ISLAND.w, 0.04, CORRIDOR * 2]}
        color={PALETTE.corridor}
        radius={0.01}
        cast={false}
      />
      {rooms.map((room) => {
        const f = FLOORS[room];
        return (
          <Block
            key={room}
            at={[f.x, 0.02, f.z]}
            size={[f.w, 0.04, f.d]}
            color={PALETTE.floor[room]}
            radius={0.01}
            cast={false}
          />
        );
      })}
    </>
  );
}

function Plant({ at }: { at: Point }) {
  return (
    <group position={[at[0], 0, at[1]]}>
      <mesh position={[0, 0.25, 0]} castShadow>
        <cylinderGeometry args={[0.28, 0.2, 0.5, 12]} />
        <meshStandardMaterial color={PALETTE.pot} roughness={0.85} />
      </mesh>
      <mesh position={[0, 0.85, 0]} castShadow>
        <icosahedronGeometry args={[0.45, 1]} />
        <meshStandardMaterial color={PALETTE.plant} roughness={0.85} flatShading />
      </mesh>
    </group>
  );
}

function OpenSpace({ lit }: { lit: Point[] }) {
  return (
    <>
      {SLOTS.desks.map(([x, z]) => {
        const on = lit.some(([lx, lz]) => lx === x && lz === z);
        return (
          <group key={`${x}:${z}`}>
            <Block at={[x, 0.37, z - 0.95]} size={[1.9, 0.74, 0.8]} color={PALETTE.wood} />
            <Block
              at={[x, 1.05, z - 1.05]}
              size={[0.9, 0.55, 0.06]}
              color={on ? PALETTE.screenOn : PALETTE.screen}
              emissive={on ? PALETTE.screenOn : undefined}
              radius={0.03}
            />
            <Block at={[x, 0.82, z - 1.05]} size={[0.14, 0.18, 0.14]} color={PALETTE.metal} radius={0.03} />
            <Block at={[x, 0.28, z + 0.05]} size={[0.6, 0.12, 0.6]} color={PALETTE.fabric} radius={0.05} />
          </group>
        );
      })}
      <Plant at={[-13, -8.2]} />
      <Plant at={[-0.9, -8.2]} />
      <Plant at={[-13, -1.9]} />
    </>
  );
}

function Library() {
  const books = (x: number, z: number, shelf: number) =>
    Array.from({ length: 7 }, (_, i) => (
      <Block
        key={`${x}:${shelf}:${i}`}
        at={[x - 0.9 + i * 0.3, 0.45 + shelf * 0.8 + 0.2, z]}
        size={[0.2, 0.5 + ((i * 7 + shelf) % 3) * 0.1, 0.5]}
        color={PALETTE.books[(i + shelf * 2) % PALETTE.books.length] ?? PALETTE.wood}
        radius={0.03}
        cast={false}
      />
    ));
  return (
    <>
      {[3.6, 6.2, 8.8, 11.4].map((x) => (
        <group key={x}>
          <Block at={[x, 0.85, -8.65]} size={[2.2, 1.7, 0.6]} color={PALETTE.shelf} />
          {books(x, -8.65, 0)}
          {books(x, -8.65, 1)}
        </group>
      ))}
      {[
        [5, -3.4],
        [9.5, -3.4],
      ].map(([x = 0, z = 0]) => (
        <group key={x}>
          <Block at={[x, 0.3, z + 0.15]} size={[1.1, 0.6, 1]} color={PALETTE.fabricWarm} radius={0.15} />
          <Block at={[x, 0.75, z - 0.35]} size={[1.1, 0.9, 0.25]} color={PALETTE.fabricWarm} radius={0.12} />
        </group>
      ))}
      <group position={[7.2, 0, -3.2]}>
        <mesh position={[0, 0.6, 0]} castShadow>
          <cylinderGeometry args={[0.04, 0.04, 1.2, 8]} />
          <meshStandardMaterial color={PALETTE.metal} roughness={0.6} />
        </mesh>
        <mesh position={[0, 1.3, 0]}>
          <sphereGeometry args={[0.25, 16, 12]} />
          <meshStandardMaterial color={PALETTE.lamp} emissive={PALETTE.lamp} emissiveIntensity={0.8} roughness={0.6} />
        </mesh>
      </group>
      <Plant at={[13, -2]} />
    </>
  );
}

/** A beaker whose liquid glows slowly while a test runs. */
function Beaker({ at, active, still }: { at: V3; active: boolean; still: boolean }) {
  const liquid = useRef<MeshStandardMaterial>(null);
  useFrame(({ clock }) => {
    if (!liquid.current) return;
    const pulse = still ? 0.6 : 0.5 + 0.5 * Math.sin(clock.elapsedTime * 3);
    liquid.current.emissiveIntensity = active ? pulse : 0.1;
  });
  return (
    <group position={at}>
      <mesh castShadow>
        <cylinderGeometry args={[0.16, 0.18, 0.4, 14]} />
        <meshStandardMaterial color={PALETTE.glass} roughness={0.3} transparent opacity={0.55} />
      </mesh>
      <mesh position={[0, -0.06, 0]}>
        <cylinderGeometry args={[0.145, 0.165, 0.22, 14]} />
        <meshStandardMaterial
          ref={liquid}
          color={PALETTE.liquid}
          emissive={PALETTE.liquid}
          emissiveIntensity={0.1}
          roughness={0.5}
        />
      </mesh>
    </group>
  );
}

function Lab({ active, still }: { active: boolean; still: boolean }) {
  return (
    <>
      {[-11.6, -9.2, -6.8].map((x) => (
        <group key={x}>
          <Block at={[x, 0.45, 2.75]} size={[2, 0.9, 0.9]} color={PALETTE.bench} />
          <Beaker at={[x - 0.4, 1.1, 2.75]} active={active} still={still} />
          <Beaker at={[x + 0.35, 1.1, 2.7]} active={active} still={still} />
        </group>
      ))}
      <Block at={[-9.2, 0.45, 6.4]} size={[2.4, 0.9, 0.8]} color={PALETTE.bench} />
      <group position={[-12.3, 0, 1.5]}>
        <Block at={[0, 1.5, 0]} size={[2.6, 1.3, 0.08]} color={PALETTE.rocket} radius={0.03} />
        <Block at={[-1.1, 0.4, 0]} size={[0.08, 0.8, 0.08]} color={PALETTE.metal} radius={0.02} />
        <Block at={[1.1, 0.4, 0]} size={[0.08, 0.8, 0.08]} color={PALETTE.metal} radius={0.02} />
        {[0, 1, 2].map((i) => (
          <Block
            key={i}
            at={[-0.6 + i * 0.6, 1.55 + (i % 2) * 0.15, 0.06]}
            size={[0.4, 0.05, 0.02]}
            color={PALETTE.books[i] ?? PALETTE.wood}
            radius={0.01}
            cast={false}
          />
        ))}
      </group>
      <Plant at={[-13, 8.2]} />
    </>
  );
}

function Dorm() {
  return (
    <>
      <mesh position={[0, 0.045, 4]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
        <circleGeometry args={[1.9, 32]} />
        <meshStandardMaterial color={PALETTE.rug} roughness={1} />
      </mesh>
      {SLOTS.dorm.map(([x, z]) => (
        <group key={x}>
          <Block at={[x, 0.2, z + 0.5]} size={[1.3, 0.4, 2.2]} color={PALETTE.bed} radius={0.1} />
          <Block at={[x, 0.45, z + 0.95]} size={[1.2, 0.15, 1.2]} color={PALETTE.blanket} radius={0.07} cast={false} />
          <Block at={[x, 0.6, z - 0.45]} size={[1.1, 0.3, 0.4]} color={PALETTE.rocket} radius={0.12} cast={false} />
        </group>
      ))}
      <mesh position={[0, 0.7, 8.55]}>
        <sphereGeometry args={[0.18, 16, 12]} />
        <meshStandardMaterial color={PALETTE.nightLight} emissive={PALETTE.nightLight} emissiveIntensity={0.9} />
      </mesh>
    </>
  );
}

/** The rocket lifts 1.5 units in 8 s loops while anyone ships, with a flame and a puff of steam. */
function LaunchPad({ launching, still }: { launching: boolean; still: boolean }) {
  const rocket = useRef<Group>(null);
  const flame = useRef<Mesh>(null);
  const steam = useRef<Group>(null);
  const puffs = useRef<(MeshStandardMaterial | null)[]>([]);
  useFrame(({ clock }) => {
    const t = still || !launching ? 0 : (clock.elapsedTime % 8) / 8;
    // Up in the first third, hovering, then down gently.
    const lift = Math.min(1, t / 0.3, (1 - t) / 0.3);
    const eased = lift * lift * (3 - 2 * lift);
    if (rocket.current) rocket.current.position.y = 0.35 + 1.5 * eased;
    if (flame.current) {
      flame.current.visible = eased > 0.02;
      flame.current.scale.set(1, 0.7 + 0.5 * Math.abs(Math.sin(clock.elapsedTime * 18)), 1);
    }
    if (steam.current) {
      steam.current.visible = eased > 0.02 || (t > 0 && t < 0.85);
      steam.current.children.forEach((puff, i) => {
        const age = (clock.elapsedTime * 0.5 + i * 0.33) % 1;
        puff.position.set(Math.cos(i * 2.1) * (0.5 + age), 0.2 + age * 1.2, Math.sin(i * 2.1) * (0.5 + age));
        puff.scale.setScalar(0.25 + age * 0.35);
        const material = puffs.current[i];
        if (material) material.opacity = 0.55 * (1 - age);
      });
    }
  });
  const [px, pz] = [9.25, 5.6];
  return (
    <group position={[px, 0, pz]}>
      <mesh position={[0, 0.1, 0]} receiveShadow castShadow>
        <cylinderGeometry args={[2.2, 2.3, 0.2, 40]} />
        <meshStandardMaterial color={PALETTE.metal} roughness={0.85} />
      </mesh>
      <mesh position={[0, 0.215, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <ringGeometry args={[1.8, 2, 40]} />
        <meshStandardMaterial color={PALETTE.hazard} roughness={0.85} />
      </mesh>
      <group ref={rocket} position={[0, 0.35, 0]}>
        <mesh position={[0, 1.1, 0]} castShadow>
          <cylinderGeometry args={[0.45, 0.45, 2.2, 20]} />
          <meshStandardMaterial color={PALETTE.rocket} roughness={0.85} />
        </mesh>
        <mesh position={[0, 2.5, 0]} castShadow>
          <coneGeometry args={[0.45, 0.8, 20]} />
          <meshStandardMaterial color={PALETTE.rocketAccent} roughness={0.85} />
        </mesh>
        {[0, 1, 2].map((i) => (
          <mesh
            key={i}
            position={[Math.cos((i * Math.PI * 2) / 3) * 0.5, 0.3, Math.sin((i * Math.PI * 2) / 3) * 0.5]}
            rotation={[0, -(i * Math.PI * 2) / 3, 0]}
            castShadow
          >
            <boxGeometry args={[0.35, 0.7, 0.08]} />
            <meshStandardMaterial color={PALETTE.rocketAccent} roughness={0.85} />
          </mesh>
        ))}
        <mesh position={[0, 1.4, 0.43]}>
          <circleGeometry args={[0.16, 16]} />
          <meshStandardMaterial color={PALETTE.glass} roughness={0.4} />
        </mesh>
        <mesh ref={flame} position={[0, -0.25, 0]} rotation={[Math.PI, 0, 0]} visible={false}>
          <coneGeometry args={[0.3, 0.9, 14]} />
          <meshStandardMaterial color={PALETTE.flame} emissive={PALETTE.flame} emissiveIntensity={1.2} />
        </mesh>
      </group>
      <group ref={steam} visible={false}>
        {[0, 1, 2].map((i) => (
          <mesh key={i}>
            <sphereGeometry args={[1, 12, 10]} />
            <meshStandardMaterial
              ref={(m) => {
                puffs.current[i] = m;
              }}
              color={PALETTE.rocket}
              transparent
              opacity={0.4}
              roughness={1}
            />
          </mesh>
        ))}
      </group>
      {/* The gantry beside it. */}
      <Block at={[1.9, 1.5, -0.2]} size={[0.25, 3, 0.25]} color={PALETTE.metal} radius={0.04} />
      <Block at={[1.35, 2.6, -0.2]} size={[1.2, 0.18, 0.18]} color={PALETTE.metal} radius={0.04} />
      <Block at={[1.35, 1.6, -0.2]} size={[1.2, 0.12, 0.12]} color={PALETTE.metal} radius={0.03} />
    </group>
  );
}

/** Lights: a hemisphere and a sun by day, a dim blue dusk with warm pools of light in the evening. */
function Lights({ dark }: { dark: boolean }) {
  return (
    <>
      <hemisphereLight args={dark ? ['#4a5578', '#1c1a26', 0.9] : ['#ffffff', '#c9c4d6', 1.1]} />
      <directionalLight
        position={dark ? [-12, 14, 8] : [10, 18, 6]}
        intensity={dark ? 0.8 : 2.1}
        color={dark ? '#b8a8ff' : '#fff4e0'}
        castShadow
        shadow-mapSize={[2048, 2048]}
        shadow-radius={5}
        shadow-bias={-0.0004}
        shadow-camera-left={-20}
        shadow-camera-right={20}
        shadow-camera-top={20}
        shadow-camera-bottom={-20}
        shadow-camera-near={1}
        shadow-camera-far={60}
      />
      {dark &&
        (
          [
            [-7, 3, -5],
            [7, 2.5, -3.4],
            [-9, 3, 5],
            [0, 2.5, 6],
            [9.25, 4, 5.6],
          ] as V3[]
        ).map((p, i) => (
          <pointLight key={i} position={p} intensity={28} distance={13} decay={2} color={PALETTE.lamp} />
        ))}
    </>
  );
}

/** The whole office. `lit` are the desks with someone working; `launching` while anyone ships. */
export function Office({
  dark,
  lit,
  testing,
  launching,
  still,
}: {
  dark: boolean;
  lit: Point[];
  testing: boolean;
  launching: boolean;
  still: boolean;
}) {
  return (
    <>
      <Lights dark={dark} />
      <Floors />
      <Walls />
      <OpenSpace lit={lit} />
      <Library />
      <Lab active={testing} still={still} />
      <Dorm />
      <LaunchPad launching={launching} still={still} />
      <ContactShadows
        position={[0, 0.06, 0]}
        width={32}
        height={22}
        blur={2.4}
        opacity={0.35}
        far={3}
        resolution={512}
        frames={1}
      />
    </>
  );
}
