import { ContactShadows, RoundedBox } from '@react-three/drei';
import { useFrame } from '@react-three/fiber';
import { useRef } from 'react';
import type { Group, Mesh, MeshStandardMaterial } from 'three';

import { type Room } from '@/lib/room';

import { Block } from './Block';
import { Dorm, Library, OpenSpace, Plant } from './Furniture';
import { CORRIDOR, DOORS, FLOORS, ISLAND, type Point, type Bed } from './nav';
import { usePalette } from './palette';

type V3 = [number, number, number];

/** A wall along one axis, from `a` to `b`, at the other axis's `at`: low between rooms, tall at the back. */
function Wall({
  axis,
  at,
  a,
  b,
  height = 0.5,
}: {
  axis: 'x' | 'z';
  at: number;
  a: number;
  b: number;
  height?: number;
}) {
  const PALETTE = usePalette();
  const length = b - a;
  const mid = (a + b) / 2;
  return axis === 'x' ? (
    <Block at={[mid, height / 2, at]} size={[length, height, 0.25]} color={PALETTE.wall} radius={0.04} />
  ) : (
    <Block at={[at, height / 2, mid]} size={[0.25, height, length]} color={PALETTE.wall} radius={0.04} />
  );
}

/** The back walls' height: the camera always looks from the front corner, so they frame the rooms and hide nothing. */
export const BACK_WALL = 3.2;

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
      {/* Only the two far sides have walls, like a doll's house; the near ones stay open. */}
      <Wall axis="x" at={-half.z} a={-half.x - 0.125} b={half.x} height={BACK_WALL} />
      <Wall axis="z" at={-half.x} a={-half.z} b={half.z} height={BACK_WALL} />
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
  const PALETTE = usePalette();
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

/** A beaker whose liquid glows slowly while a test runs. */
function Beaker({ at, active, still }: { at: V3; active: boolean; still: boolean }) {
  const PALETTE = usePalette();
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

/** A lab bench: a cabinet with a recessed plinth under a worktop that overhangs it a little. */
function Bench({ at, width, depth }: { at: V3; width: number; depth: number }) {
  const PALETTE = usePalette();
  return (
    <group position={at}>
      <Block at={[0, 0.05, 0]} size={[width - 0.16, 0.1, depth - 0.16]} color={PALETTE.metal} radius={0.02} />
      <Block at={[0, 0.47, 0]} size={[width - 0.08, 0.74, depth - 0.08]} color={PALETTE.bench} radius={0.04} />
      <Block at={[0, 0.87, 0]} size={[width, 0.06, depth]} color={PALETTE.metal} radius={0.02} />
    </group>
  );
}

function Lab({ active, still }: { active: boolean; still: boolean }) {
  const PALETTE = usePalette();
  return (
    <>
      {[-11.6, -9.2, -6.8].map((x) => (
        <group key={x}>
          <Bench at={[x, 0, 2.75]} width={2} depth={0.9} />
          <Beaker at={[x - 0.4, 1.1, 2.75]} active={active} still={still} />
          <Beaker at={[x + 0.35, 1.1, 2.7]} active={active} still={still} />
        </group>
      ))}
      <Bench at={[-9.2, 0, 6.4]} width={2.4} depth={0.8} />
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

/** The rocket lifts 1.5 units in 8 s loops while anyone ships, with a flame and a puff of steam. */
function LaunchPad({ launching, still }: { launching: boolean; still: boolean }) {
  const PALETTE = usePalette();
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

/**
 * One shadow map for the whole island, from a sun behind the camera's right shoulder so the faces the camera sees are
 * lit. The sky light fills the shadows softly; the canvas is flat, so these values map straight to the colours.
 */
function Lights({ dark }: { dark: boolean }) {
  const PALETTE = usePalette();
  return (
    <>
      <hemisphereLight args={[PALETTE.lamp, PALETTE.island, dark ? 2.5 : 1.75]} />
      <directionalLight
        position={[9, 16, 12]}
        intensity={dark ? 1.7 : 1.45}
        color={PALETTE.lamp}
        castShadow
        shadow-mapSize={[2048, 2048]}
        shadow-radius={4}
        shadow-bias={-0.0005}
        shadow-normalBias={0.02}
        shadow-camera-left={-19}
        shadow-camera-right={19}
        shadow-camera-top={19}
        shadow-camera-bottom={-19}
        shadow-camera-near={1}
        shadow-camera-far={60}
      />
    </>
  );
}

/** The whole office. `lit` are the desks with someone working; `launching` while anyone ships. */
export function Office({
  beds,
  dark,
  lit,
  testing,
  launching,
  still,
}: {
  beds: Map<string, Bed>;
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
      <Dorm beds={beds} />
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
