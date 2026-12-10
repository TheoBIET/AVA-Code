import { RoundedBox } from '@react-three/drei';

type V3 = [number, number, number];

/** A flat, matte block with rounded edges: every piece of furniture is made of these. */
export function Block({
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
