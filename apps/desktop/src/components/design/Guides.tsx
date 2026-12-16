import { type Camera, type Distance, type Guide, type Rect, rectToScreen } from '@/lib/design/geometry';

/** A gap shorter than this on screen draws its line but no number. */
const LABEL_MIN = 14;

/**
 * What a drag shows on the canvas's screen-space layer: smart guides (the lines the moved box shares with others, 1 px
 * at any zoom), the gaps to its neighbours with their size in world pixels, the copies an ⌥-drag will leave, and the
 * marquee.
 */
export function Guides({
  camera,
  guides,
  distances,
  ghosts,
  marquee,
}: {
  camera: Camera;
  guides: Guide[];
  distances: Distance[];
  ghosts: Rect[];
  marquee: Rect | null;
}) {
  const sx = (x: number) => x * camera.zoom + camera.x;
  const sy = (y: number) => y * camera.zoom + camera.y;
  return (
    <>
      {ghosts.map((g, i) => {
        const r = rectToScreen(g, camera);
        return (
          <div
            key={`${g.x},${g.y},${i}`}
            className="absolute border border-accent bg-accent/8"
            style={{ left: r.x, top: r.y, width: r.width, height: r.height }}
          />
        );
      })}
      {guides.map((g) => (
        <div
          key={`${g.axis}${g.at}`}
          className="absolute bg-accent"
          style={
            g.axis === 'x'
              ? { left: Math.round(sx(g.at)) - 0.5, top: sy(g.from), width: 1, height: (g.to - g.from) * camera.zoom }
              : { top: Math.round(sy(g.at)) - 0.5, left: sx(g.from), height: 1, width: (g.to - g.from) * camera.zoom }
          }
        />
      ))}
      {distances.map((d) => (
        <Gap key={`${d.axis}${d.from}${d.to}`} distance={d} sx={sx} sy={sy} zoom={camera.zoom} />
      ))}
      {marquee && (
        <div
          className="absolute border border-accent bg-accent/8"
          style={{ left: marquee.x, top: marquee.y, width: marquee.width, height: marquee.height }}
        />
      )}
    </>
  );
}

/** One gap: a line with a tick at each end, and its length in a chip at its middle. */
function Gap({
  distance: d,
  sx,
  sy,
  zoom,
}: {
  distance: Distance;
  sx: (x: number) => number;
  sy: (y: number) => number;
  zoom: number;
}) {
  const length = (d.to - d.from) * zoom;
  if (length < 1) return null;
  const horizontal = d.axis === 'x';
  const line = horizontal
    ? { left: sx(d.from), top: Math.round(sy(d.at)) - 0.5, width: length, height: 1 }
    : { left: Math.round(sx(d.at)) - 0.5, top: sy(d.from), width: 1, height: length };
  const tick = (at: number) =>
    horizontal
      ? { left: sx(at) - 0.5, top: Math.round(sy(d.at)) - 4, width: 1, height: 8 }
      : { left: Math.round(sx(d.at)) - 4, top: sy(at) - 0.5, width: 8, height: 1 };
  const middle = horizontal
    ? { left: sx((d.from + d.to) / 2), top: sy(d.at) }
    : { left: sx(d.at), top: sy((d.from + d.to) / 2) };
  return (
    <>
      <div className="absolute bg-accent" style={line} />
      <div className="absolute bg-accent" style={tick(d.from)} />
      <div className="absolute bg-accent" style={tick(d.to)} />
      {length >= LABEL_MIN && (
        <span
          className="num absolute -translate-x-1/2 -translate-y-1/2 rounded-[3px] bg-accent px-1 text-[10px] leading-4 font-medium whitespace-nowrap text-on-accent"
          style={middle}
        >
          {Math.round(d.to - d.from)}
        </span>
      )}
    </>
  );
}
