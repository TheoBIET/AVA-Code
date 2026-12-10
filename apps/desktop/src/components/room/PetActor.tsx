import { Billboard, Html } from '@react-three/drei';
import { useFrame } from '@react-three/fiber';
import { memo, type RefObject, useEffect, useRef, useState } from 'react';
import { type Group, type MeshBasicMaterial, SRGBColorSpace, type Texture, TextureLoader, Vector3 } from 'three';

import { ANIMS, FRAME_H, FRAME_W, type PetAnim, petFrame, usePetFor, usePetSheet } from '@/lib/pets';
import { animFor, sleeps } from '@/lib/room';
import { PRESENCE_DOT, describeEvent, PRESENCE_LABEL } from '@/lib/workforce';

import { type Point, pathTo } from './nav';
import type { RoomAgent } from './useRoomAgents';

const HEIGHT = 1.6;
const SPEED = 2.4;
/** The bases of the textures by sprite URL: each actor clones its own to step the frame independently. */
const bases = new Map<string, Promise<Texture>>();

function baseTexture(url: string): Promise<Texture> {
  let found = bases.get(url);
  if (!found) {
    found = new TextureLoader()
      .setCrossOrigin('anonymous')
      .loadAsync(url)
      .then((texture) => {
        texture.colorSpace = SRGBColorSpace;
        return texture;
      });
    bases.set(url, found);
  }
  return found;
}

/** A pet in the room: a billboard of its sheet that walks the corridors to the place its agent works in. */
export const PetActor = memo(function PetActor({
  projectId,
  agent,
  slot,
  index,
  dark,
  reduced,
  selected,
  accent,
  onSelect,
  labels,
}: {
  projectId: string;
  agent: RoomAgent;
  slot: Point;
  /** Its place in the list: pets set off 150 ms apart. */
  index: number;
  dark: boolean;
  reduced: boolean;
  selected: boolean;
  accent: string;
  onSelect: (key: string) => void;
  /**
   * The layer its name tag is drawn in: a div of the room's own, not the canvas's parent, which the renderer's
   * teardown re-targets mid-unmount (a DOM removal of a node already gone when leaving the Room).
   */
  labels: RefObject<HTMLElement>;
}) {
  const slug = usePetFor(projectId, agent.petKey);
  // The sheet comes from the same loader as the overlay's: a blob URL WebGL may read, and its frame size.
  const { sheet } = usePetSheet(slug);
  const [texture, setTexture] = useState<Texture | null>(null);
  const [hover, setHover] = useState(false);
  const group = useRef<Group>(null);
  const material = useRef<MeshBasicMaterial>(null);
  const position = useRef(new Vector3(slot[0], 0, slot[1]));
  const path = useRef<Point[]>([]);
  const speed = useRef(0);
  const animRef = useRef<PetAnim>('idle');
  const fade = useRef(1);
  const fading = useRef<Point | null>(null);
  const placed = useRef(false);
  const view = useRef({ room: agent.room, presence: agent.presence });
  view.current = { room: agent.room, presence: agent.presence };

  useEffect(() => {
    if (!sheet) return undefined;
    let live = true;
    let clone: Texture | null = null;
    void baseTexture(sheet.url).then(
      (base) => {
        if (!live) return;
        clone = base.clone();
        clone.needsUpdate = true;
        clone.repeat.set(sheet.frameW / sheet.width, sheet.frameH / sheet.height);
        setTexture(clone);
      },
      () => {},
    );
    return () => {
      live = false;
      clone?.dispose();
    };
  }, [sheet]);

  // A new place: set off after its turn, along the doors; with reduced motion it fades out and back in instead.
  const [sx, sz] = slot;
  useEffect(() => {
    if (!placed.current) {
      placed.current = true;
      position.current.set(sx, 0, sz);
      return undefined;
    }
    const timer = window.setTimeout(
      () => {
        if (reduced) fading.current = [sx, sz];
        else path.current = pathTo([position.current.x, position.current.z], view.current.room, [sx, sz]);
      },
      reduced ? 0 : index * 150,
    );
    return () => window.clearTimeout(timer);
  }, [sx, sz, reduced, index]);

  useFrame(({ clock, camera }, delta) => {
    const dt = Math.min(delta, 0.1);
    const here = position.current;
    let dx = 0;
    let moving = false;
    const next = path.current[0];
    if (next) {
      const toX = next[0] - here.x;
      const toZ = next[1] - here.z;
      const distance = Math.hypot(toX, toZ);
      // Slow down for the last waypoint, speed up from rest.
      const last = path.current.length === 1;
      const wanted = last ? Math.min(SPEED, 0.6 + distance * 2.2) : SPEED;
      speed.current += (wanted - speed.current) * Math.min(1, dt * 8);
      const step = Math.min(distance, speed.current * dt);
      if (distance < 0.05) {
        path.current.shift();
      } else {
        here.x += (toX / distance) * step;
        here.z += (toZ / distance) * step;
        // Left or right on the screen, whatever the orbit.
        const right = new Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
        dx = (toX / distance) * right.x + (toZ / distance) * right.z;
        moving = true;
      }
    } else {
      speed.current = 0;
    }

    if (fading.current) {
      fade.current = Math.max(0, fade.current - dt / 0.15);
      if (fade.current === 0) {
        here.set(fading.current[0], 0, fading.current[1]);
        fading.current = null;
      }
    } else if (fade.current < 1) {
      fade.current = Math.min(1, fade.current + dt / 0.15);
    }

    const { room, presence } = view.current;
    const wanted = animFor(room, presence, moving, dx);
    if (wanted !== animRef.current) {
      animRef.current = wanted;
    }

    const g = group.current;
    if (g) {
      const bob = moving ? Math.abs(Math.sin(clock.elapsedTime * 10)) * 0.07 : 0;
      g.position.set(here.x, (sleeps(room) && !moving ? 0.35 : 0) + bob, here.z);
    }
    const mat = material.current;
    if (mat) {
      mat.opacity = fade.current * (sleeps(room) && !moving ? 0.6 : 1);
      // The shared sheet is lit by nothing: dim it by hand at dusk.
      const tone = dark ? 0.82 : 1;
      mat.color.setScalar(sleeps(room) && !moving ? tone * 0.75 : tone);
    }
    if (texture && sheet) {
      const { frames, ms } = ANIMS[animRef.current];
      const index = reduced ? 0 : Math.floor(((clock.elapsedTime * 1000) / ms) * frames) % frames;
      const { x, y, h } = petFrame(sheet, animRef.current, index);
      texture.offset.set(x / sheet.width, 1 - (y + h) / sheet.height);
    }
  });

  const width = (HEIGHT * FRAME_W) / FRAME_H;
  const asleep = sleeps(agent.room);
  return (
    <group ref={group} position={[slot[0], 0, slot[1]]}>
      <mesh position={[0, 0.03, 0]} rotation={[-Math.PI / 2, 0, 0]} scale={[0.9, 0.55, 1]}>
        <circleGeometry args={[0.5, 24]} />
        <meshBasicMaterial color="black" transparent opacity={0.22} depthWrite={false} />
      </mesh>
      {selected && (
        <mesh position={[0, 0.04, 0]} rotation={[-Math.PI / 2, 0, 0]}>
          <ringGeometry args={[0.7, 0.8, 40]} />
          <meshBasicMaterial color={accent} toneMapped={false} />
        </mesh>
      )}
      <Billboard position={[0, HEIGHT / 2 + 0.02, 0]}>
        <mesh
          onClick={(e) => {
            e.stopPropagation();
            onSelect(agent.key);
          }}
          onPointerOver={() => {
            setHover(true);
            document.body.style.cursor = 'pointer';
          }}
          onPointerOut={() => {
            setHover(false);
            document.body.style.cursor = '';
          }}
        >
          <planeGeometry args={[width, HEIGHT]} />
          <meshBasicMaterial
            ref={material}
            map={texture}
            transparent
            alphaTest={0.05}
            toneMapped={false}
            depthWrite={false}
            visible={texture !== null}
          />
        </mesh>
      </Billboard>
      <Html
        portal={labels}
        position={[0, HEIGHT + 0.35, 0]}
        center
        zIndexRange={[20, 0]}
        style={{ pointerEvents: 'none' }}
      >
        <div className="flex flex-col items-center gap-1 whitespace-nowrap">
          {asleep && (
            <span className="text-[11px] font-medium text-muted" style={{ animation: 'room-z 2.4s ease-out infinite' }}>
              z
            </span>
          )}
          {/* The tag answers like the pet: hovering says who it is and what it does, a click opens its card. */}
          <button
            type="button"
            onClick={() => onSelect(agent.key)}
            onPointerEnter={() => setHover(true)}
            onPointerLeave={() => setHover(false)}
            className="pointer-events-auto flex flex-col items-start gap-0.5 rounded-control bg-panel px-1.5 py-0.5 text-left text-[11px] shadow-[0_0_0_1px_var(--color-border),0_2px_6px_rgb(0_0_0/0.12)]"
          >
            <span className="flex items-center gap-1.5">
              <span className={`size-1.5 rounded-full ${PRESENCE_DOT[agent.presence]}`} />
              <span className="font-medium">{agent.name}</span>
              {hover && agent.role && <span className="text-muted">{agent.role}</span>}
            </span>
            {hover && (
              <>
                <span className="text-muted">
                  {agent.last ? describeEvent(agent.last) : PRESENCE_LABEL[agent.presence]}
                </span>
                <span className="text-faint">Click for its card</span>
              </>
            )}
          </button>
        </div>
      </Html>
    </group>
  );
});
