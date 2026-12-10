import { useLayoutEffect, useRef } from 'react';
import { Color, type InstancedMesh, Object3D } from 'three';

import { Block } from './Block';
import { type Bed, type Point, SLOTS } from './nav';
import { usePalette } from './palette';

export function Plant({ at, size = 1 }: { at: Point; size?: number }) {
  const p = usePalette();
  return (
    <group position={[at[0], 0, at[1]]} scale={size}>
      <mesh position={[0, 0.25, 0]} castShadow receiveShadow>
        <cylinderGeometry args={[0.27, 0.21, 0.5, 8]} />
        <meshStandardMaterial color={p.pot} roughness={0.9} flatShading />
      </mesh>
      <mesh position={[0, 0.49, 0]}>
        <cylinderGeometry args={[0.235, 0.235, 0.02, 8]} />
        <meshStandardMaterial color={p.wood} roughness={1} />
      </mesh>
      {[0, 1, 2, 3, 4, 5].map((i) => (
        <group key={i} rotation={[0, i * 2.4, 0]}>
          <mesh
            position={[0.17, 0.86 + (i % 3) * 0.14, 0]}
            rotation={[0, 0, -0.55 - (i % 2) * 0.25]}
            scale={[0.14, 0.42, 0.07]}
            castShadow
          >
            <icosahedronGeometry args={[1, 0]} />
            <meshStandardMaterial color={i % 2 ? p.leaf : p.plant} roughness={0.9} flatShading />
          </mesh>
        </group>
      ))}
    </group>
  );
}

function Chair() {
  const p = usePalette();
  return (
    <group>
      <Block at={[0, 0.48, 0]} size={[0.68, 0.16, 0.66]} color={p.fabric} radius={0.07} />
      <Block at={[0, 0.88, 0.29]} size={[0.68, 0.68, 0.13]} color={p.fabric} />
      <Block at={[0, 0.24, 0]} size={[0.1, 0.4, 0.1]} color={p.metal} />
      <Block at={[0, 0.1, 0]} size={[0.7, 0.08, 0.12]} color={p.metal} />
      <Block at={[0, 0.1, 0]} size={[0.12, 0.08, 0.7]} color={p.metal} />
      {[-1, 1].map((side) => (
        <Block key={side} at={[side * 0.37, 0.68, 0.03]} size={[0.09, 0.09, 0.45]} color={p.metal} />
      ))}
    </group>
  );
}

/** A window set in the back wall: a pale pane, a frame and a cross of mullions, and a sill. */
function Window({ x }: { x: number }) {
  const p = usePalette();
  const z = -8.875;
  return (
    <group position={[x, 0, z]}>
      <Block at={[0, 1.85, 0.01]} size={[2.6, 1.5, 0.04]} color={p.glass} radius={0.01} cast={false} />
      {[-1.3, 1.3].map((dx) => (
        <Block key={dx} at={[dx, 1.85, 0.05]} size={[0.1, 1.6, 0.1]} color={p.wall} radius={0.02} cast={false} />
      ))}
      {[1.1, 2.6].map((y) => (
        <Block key={y} at={[0, y, 0.05]} size={[2.7, 0.1, 0.1]} color={p.wall} radius={0.02} cast={false} />
      ))}
      <Block at={[0, 1.85, 0.04]} size={[0.05, 1.5, 0.05]} color={p.wall} radius={0.01} cast={false} />
      <Block at={[0, 1.85, 0.04]} size={[2.6, 0.05, 0.05]} color={p.wall} radius={0.01} cast={false} />
      <Block at={[0, 1.04, 0.14]} size={[2.9, 0.08, 0.28]} color={p.wall} radius={0.02} />
    </group>
  );
}

export function OpenSpace({ lit }: { lit: Point[] }) {
  const p = usePalette();
  return (
    <>
      {SLOTS.desks.map(([x, z]) => {
        const on = lit.some(([lx, lz]) => lx === x && lz === z);
        return (
          <group key={`${x}:${z}`} position={[x, 0, z]}>
            <Block at={[0, 0.83, -0.95]} size={[2.05, 0.14, 1.05]} color={p.wood} />
            {[-0.8, 0.8].map((dx) => (
              <Block key={dx} at={[dx, 0.43, -0.95]} size={[0.12, 0.72, 0.8]} color={p.metal} radius={0.03} />
            ))}
            <Block at={[0, 1.3, -1.15]} size={[1, 0.62, 0.12]} color={p.metal} radius={0.04} />
            <Block
              at={[0, 1.3, -1.08]}
              size={[0.9, 0.51, 0.025]}
              color={on ? p.screenOn : p.screen}
              emissive={on ? p.screenOn : undefined}
              radius={0.01}
              cast={false}
            />
            <Block at={[0, 1, -1.15]} size={[0.1, 0.2, 0.1]} color={p.metal} />
            <Block at={[0, 0.93, -1.1]} size={[0.42, 0.04, 0.26]} color={p.metal} />
            <Block at={[0, 0.93, -0.67]} size={[0.65, 0.04, 0.24]} color={p.bench} radius={0.02} cast={false} />
            <group position={[0, 0, 0.3]}>
              <Chair />
            </group>
          </group>
        );
      })}
      <Window x={-10} />
      <Window x={-4.3} />
      <Plant at={[-13, -8.2]} />
      <Plant at={[-0.9, -8.2]} />
      <Plant at={[-13, -1.9]} />
    </>
  );
}

/** The library's bookcase: one built-in unit along the back wall, four bays of three shelves. */
const CASE = { x: 7.5, back: -8.87, depth: 0.55, bay: 2.3, board: 0.06, height: 2.5 };
const BAYS = [-1.5, -0.5, 0.5, 1.5].map((i) => CASE.x + i * (CASE.bay + CASE.board));
/** The top of each shelf board, the floor of a row of books. */
const ROWS = [0.2, 0.96, 1.72];
const ROW_HEIGHT = 0.7;
const TOP = 1.72 + ROW_HEIGHT;
const FRONT = CASE.back + CASE.depth;
const STEP = CASE.bay + CASE.board;
/** The two sides and the dividers between bays. */
const UPRIGHTS = [-2, -1, 0, 1, 2].map((i) => CASE.x + i * STEP);

type Book = { at: [number, number, number]; size: [number, number, number]; tilt: number; color: number };

/** A small deterministic random, so the shelves look the same on every launch. */
function seeded(seed: number) {
  let state = seed;
  return () => {
    state = (state * 16807) % 2147483647;
    return (state - 1) / 2147483646;
  };
}

/**
 * Fill every row of every bay: upright books of varied widths and heights aligned to the shelf's front, a gap now and
 * then, a book leaning on the last one, and a lying stack in some rows. All bottoms rest on the board.
 */
function layBooks(): Book[] {
  const books: Book[] = [];
  const random = seeded(7);
  BAYS.forEach((bx, bay) =>
    ROWS.forEach((floor, row) => {
      const left = bx - CASE.bay / 2 + 0.06;
      const right = bx + CASE.bay / 2 - 0.06;
      // Every third row has a lying stack, at the left in odd bays and the right in even ones.
      const side = bay % 2 ? 'left' : 'right';
      const stackAt = (bay + row) % 3 === 0 ? side : null;
      let x = left;
      const end = stackAt === 'right' ? right - 0.5 : right;
      if (stackAt === 'left') x = left + 0.5;
      // A row stops short of its end most of the time, leaving room to breathe.
      const stop = end - (random() < 0.6 ? 0.25 + random() * 0.45 : 0);
      let last = 0.4;
      while (x < stop) {
        const width = 0.07 + random() * 0.07;
        const height = 0.36 + random() * 0.24;
        if (x + width > stop) break;
        const depth = 0.28 + random() * 0.08;
        books.push({
          at: [x + width / 2, floor + height / 2, FRONT - 0.04 - depth / 2],
          size: [width, height, depth],
          tilt: 0,
          color: Math.floor(random() * 6),
        });
        last = height;
        x += width + (random() < 0.12 ? 0.08 : 0.005);
      }
      // The last book leans left against its neighbour, if there is room for it.
      if (random() < 0.5 && x + 0.3 < end) {
        const width = 0.08;
        const height = Math.min(last, 0.5) - 0.04;
        const tilt = 0.3;
        // It stands on its bottom-left corner; its top-left edge touches the previous book.
        const pivot = x + height * Math.sin(tilt);
        const cx = pivot + (width / 2) * Math.cos(tilt) - (height / 2) * Math.sin(tilt);
        const cy = floor + (width / 2) * Math.sin(tilt) + (height / 2) * Math.cos(tilt);
        books.push({ at: [cx, cy, FRONT - 0.2], size: [width, height, 0.3], tilt, color: Math.floor(random() * 6) });
      }
      if (stackAt) {
        const cx = stackAt === 'left' ? left + 0.24 : right - 0.24;
        let y = floor;
        for (let i = 0; i < 3; i++) {
          const thick = 0.06 + random() * 0.03;
          const long = 0.42 - i * 0.04 - random() * 0.04;
          books.push({
            at: [cx + (random() - 0.5) * 0.04, y + thick / 2, FRONT - 0.2],
            size: [long, thick, 0.3 - i * 0.02],
            tilt: 0,
            color: Math.floor(random() * 6),
          });
          y += thick;
        }
      }
    }),
  );
  return books;
}

const BOOKS = layBooks();

/** Every book shares one geometry, material and draw call. */
function Books() {
  const ref = useRef<InstancedMesh>(null);
  const p = usePalette();
  useLayoutEffect(() => {
    const mesh = ref.current;
    if (!mesh) return;
    const transform = new Object3D();
    const colors = [...p.books, p.paper];
    BOOKS.forEach((book, i) => {
      transform.position.set(...book.at);
      transform.rotation.set(0, 0, book.tilt);
      transform.scale.set(...book.size);
      transform.updateMatrix();
      mesh.setMatrixAt(i, transform.matrix);
      mesh.setColorAt(i, new Color(colors[book.color % colors.length]));
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
  }, [p]);
  return (
    <instancedMesh ref={ref} args={[undefined, undefined, BOOKS.length]} castShadow receiveShadow>
      <boxGeometry />
      <meshStandardMaterial roughness={0.85} />
    </instancedMesh>
  );
}

function Bookcase() {
  const p = usePalette();
  const width = BAYS.length * STEP + CASE.board;
  const z = CASE.back + CASE.depth / 2;
  return (
    <group>
      {/* The back, a shade apart from the frame so the books stand out against it. */}
      <Block
        at={[CASE.x, CASE.height / 2, CASE.back + 0.02]}
        size={[width, CASE.height, 0.04]}
        color={p.shelf}
        radius={0.01}
        cast={false}
      />
      {/* A plinth, the shelves and a top that overhangs slightly. */}
      <Block at={[CASE.x, 0.1, z + 0.01]} size={[width, 0.2, CASE.depth - 0.04]} color={p.wood} radius={0.02} />
      {ROWS.slice(1).map((y) => (
        <Block
          key={y}
          at={[CASE.x, y - CASE.board / 2, z]}
          size={[width, CASE.board, CASE.depth]}
          color={p.wood}
          radius={0.015}
        />
      ))}
      <Block
        at={[CASE.x, TOP + 0.04, z + 0.02]}
        size={[width + 0.08, 0.08, CASE.depth + 0.04]}
        color={p.wood}
        radius={0.02}
      />
      {UPRIGHTS.map((ux) => (
        <Block
          key={ux}
          at={[ux, CASE.height / 2, z]}
          size={[CASE.board + 0.02, CASE.height, CASE.depth]}
          color={p.wood}
          radius={0.015}
        />
      ))}
      <Books />
    </group>
  );
}

function Lamp({ at }: { at: Point }) {
  const p = usePalette();
  return (
    <group position={[at[0], 0, at[1]]}>
      <mesh position={[0, 0.04, 0]} castShadow receiveShadow>
        <cylinderGeometry args={[0.26, 0.28, 0.06, 24]} />
        <meshStandardMaterial color={p.metal} roughness={0.7} />
      </mesh>
      <mesh position={[0, 0.9, 0]} castShadow>
        <cylinderGeometry args={[0.025, 0.025, 1.7, 8]} />
        <meshStandardMaterial color={p.metal} roughness={0.7} />
      </mesh>
      <mesh position={[0, 1.86, 0]} castShadow>
        <cylinderGeometry args={[0.2, 0.32, 0.4, 24, 1, true]} />
        <meshStandardMaterial
          color={p.lampShade}
          emissive={p.lampShade}
          emissiveIntensity={p.dark ? 0.35 : 0.1}
          roughness={0.9}
          side={2}
        />
      </mesh>
    </group>
  );
}

/** A sofa facing +z: a base, a back, two arms and two seat cushions, all softly rounded. */
function Sofa({ at }: { at: Point }) {
  const p = usePalette();
  return (
    <group position={[at[0], 0, at[1]]}>
      <Block at={[0, 0.06, 0]} size={[2.1, 0.1, 0.92]} color={p.metal} radius={0.04} />
      <Block at={[0, 0.25, 0]} size={[2.2, 0.3, 1]} color={p.fabric} radius={0.1} />
      <Block at={[0, 0.72, -0.38]} size={[2.2, 0.8, 0.26]} color={p.fabric} radius={0.12} />
      {[-0.98, 0.98].map((dx) => (
        <Block key={dx} at={[dx, 0.55, 0.02]} size={[0.26, 0.5, 0.98]} color={p.fabric} radius={0.12} />
      ))}
      {[-0.43, 0.43].map((dx) => (
        <Block key={dx} at={[dx, 0.48, 0.08]} size={[0.84, 0.18, 0.78]} color={p.fabricWarm} radius={0.08} />
      ))}
    </group>
  );
}

export function Library() {
  const p = usePalette();
  return (
    <>
      <Bookcase />
      <Block at={[7.2, 0.06, -3.8]} size={[7.4, 0.04, 3.4]} color={p.rug} radius={0.02} cast={false} />
      <Sofa at={[5, -3.6]} />
      <Sofa at={[9.5, -3.6]} />
      <Lamp at={[7.25, -4.2]} />
      <Plant at={[13.1, -8.1]} />
      <Plant at={[13, -2]} size={0.85} />
    </>
  );
}

/** A round cushion bed: a low base, a padded rim and a domed cushion at the height sleeping pets lie at. */
function PetBed({ bed, color }: { bed: Bed; color: string }) {
  const p = usePalette();
  return (
    <group position={[bed.at[0], 0.04, bed.at[1]]} scale={[bed.scale, 1, bed.scale]}>
      <mesh position={[0, 0.05, 0]} castShadow receiveShadow>
        <cylinderGeometry args={[0.66, 0.68, 0.1, 32]} />
        <meshStandardMaterial color={color} roughness={0.95} />
      </mesh>
      <mesh position={[0, 0.2, 0]} rotation={[-Math.PI / 2, 0, 0]} castShadow receiveShadow>
        <torusGeometry args={[0.5, 0.17, 12, 32]} />
        <meshStandardMaterial color={color} roughness={0.95} />
      </mesh>
      <mesh position={[0, 0.2, 0]} scale={[1, 0.25, 1]} receiveShadow>
        <sphereGeometry args={[0.42, 24, 12]} />
        <meshStandardMaterial color={p.cushion} roughness={1} />
      </mesh>
    </group>
  );
}

export function Dorm({ beds }: { beds: Map<string, Bed> }) {
  const p = usePalette();
  return (
    <>
      <Block at={[0, 0.06, 5.2]} size={[7.6, 0.04, 6]} color={p.rug} radius={0.02} cast={false} />
      {[...beds].map(([key, bed], i) => (
        <PetBed key={key} bed={bed} color={p.beds[i % p.beds.length] ?? p.fabric} />
      ))}
      <Lamp at={[3.9, 8.4]} />
      <Plant at={[-3.9, 8.4]} />
    </>
  );
}
