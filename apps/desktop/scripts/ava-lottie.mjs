// Builds AVA's Lottie animations (src/assets/ava/*.json) from the designer's drawing (src/assets/ava/ava.svg).
// Run it again after the drawing changes: `node apps/desktop/scripts/ava-lottie.mjs`.
//
// The drawing's real outlines become the layers: the body, the tail (cut where it leaves the body and bent rather
// than rotated, so the joint never shows), each eye, its lash, its highlights, and the closed-eye arcs. The glow is
// drawn behind the player in CSS. Every layer stays in the drawing's own coordinates; one null layer (the root) places
// the character in the frame and carries the breathing, the hops and the tilts.

import { readFileSync, writeFileSync } from 'node:fs';

const SOURCE = new URL('../src/assets/ava/ava.svg', import.meta.url);
const OUT = new URL('../src/assets/ava/', import.meta.url);
const FPS = 60;
const SIZE = 400;

// The drawing.

const svg = readFileSync(SOURCE, 'utf8');
const paths = [...svg.matchAll(/<path[^>]*?\sd="([^"]+)"[^>]*>/g)].map((m) => ({ tag: m[0], d: m[1] }));
const byFill = (fill) => {
  const found = paths.find((p) => p.tag.includes(`fill="${fill}"`));
  if (!found) throw new Error(`No path filled with ${fill} in ${SOURCE.pathname}`);
  return found.d;
};

/** An SVG path of M, C and Z commands as closed subpaths of cubic segments, degenerate segments dropped. */
function parse(d) {
  const subpaths = [];
  for (const [, command, args] of d.matchAll(/([MCZmcz])([^MCZmcz]*)/g)) {
    const n = (args.match(/-?\d*\.?\d+(?:e-?\d+)?/g) ?? []).map(Number);
    if (command === 'M') subpaths.push({ start: [n[0], n[1]], segs: [] });
    else if (command === 'C') {
      const sub = subpaths.at(-1);
      for (let i = 0; i < n.length; i += 6) {
        const seg = n.slice(i, i + 6);
        const from = sub.segs.at(-1)?.slice(4) ?? sub.start;
        const still = seg.every((v, j) => Math.abs(v - from[j % 2]) < 0.01);
        if (!still) sub.segs.push(seg);
      }
    } else if (command !== 'Z') throw new Error(`Unsupported path command ${command}`);
  }
  return subpaths;
}

const end = (seg) => [seg[4], seg[5]];
const bbox = (segs, start) => {
  const xs = [start[0], ...segs.map((s) => s[4])];
  const ys = [start[1], ...segs.map((s) => s[5])];
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
};
const centre = (b) => [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2];

/** A cubic from a to b that leaves a along `out` and arrives at b along `into` (unit vectors), smooth on both ends. */
function bridge(a, b, out, into, reach = 0.36) {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]) * reach;
  return [a[0] + out[0] * len, a[1] + out[1] * len, b[0] - into[0] * len, b[1] - into[1] * len, b[0], b[1]];
}
const unit = (x, y) => {
  const l = Math.hypot(x, y) || 1;
  return [x / l, y / l];
};
/** The direction a segment leaves its start, and the one it arrives at its end. */
const leaves = (from, seg) => unit(seg[0] - from[0], seg[1] - from[1]);
const arrives = (seg) => unit(seg[4] - seg[2], seg[5] - seg[3]);

// The outline: body and tail are one path in the drawing. It starts where the tail's left edge meets the head.
const [outline] = parse(byFill('url(#ig)'));
const segs = outline.segs;
const at = (point) => segs.findIndex((s) => Math.abs(s[4] - point[0]) < 0.05 && Math.abs(s[5] - point[1]) < 0.05);
const HEAD_LEFT = [274.62, 146.05]; // where the head's top starts, past the tail's corner
const NOTCH = [381.11, 209.45]; // where the tail's underside leaves the head
const iHead = at(HEAD_LEFT);
const iNotch = at(NOTCH);
if (iHead < 0 || iNotch < 0) throw new Error('The outline changed: update HEAD_LEFT and NOTCH');

// The body alone: the outline from the head's top round to the notch, closed by a dome under the tail.
const bodySegs = segs.slice(iHead + 1, iNotch + 1);
const dome = bridge(NOTCH, HEAD_LEFT, arrives(segs[iNotch]), leaves(HEAD_LEFT, segs[iHead + 1]), 0.42);
const body = { start: HEAD_LEFT, segs: [...bodySegs, dome] };

// The tail alone: from the notch over its tip back to the head, then inside the body (hidden under it) to the notch.
const tailSegs = [...segs.slice(iNotch + 1), ...segs.slice(0, iHead + 1)];
const tail = { start: NOTCH, segs: [...tailSegs, [285, 188, 341, 221, NOTCH[0], NOTCH[1]]] };

// The whole outline, for the rim light.
const whole = { start: outline.start, segs };

// The tail bends from its base: a point's share of the bend grows with its distance from the line where it joins.
const BASE_A = outline.start;
const BASE_B = NOTCH;
const PIVOT = [(BASE_A[0] + BASE_B[0]) / 2, (BASE_A[1] + BASE_B[1]) / 2];
const NORMAL = (() => {
  const [dx, dy] = unit(BASE_B[0] - BASE_A[0], BASE_B[1] - BASE_A[1]);
  return [dy, -dx];
})();
function bend([x, y], degrees) {
  const d = (x - BASE_A[0]) * NORMAL[0] + (y - BASE_A[1]) * NORMAL[1];
  const t = Math.min(1, Math.max(0, d / 72));
  const a = ((degrees * t * t * (3 - 2 * t)) / 180) * Math.PI;
  const [px, py] = [x - PIVOT[0], y - PIVOT[1]];
  return [PIVOT[0] + px * Math.cos(a) - py * Math.sin(a), PIVOT[1] + px * Math.sin(a) + py * Math.cos(a)];
}
function bent(sub, degrees) {
  if (!degrees) return sub;
  const move = (x, y) => bend([x, y], degrees);
  return {
    start: move(...sub.start),
    segs: sub.segs.map((s) => [...move(s[0], s[1]), ...move(s[2], s[3]), ...move(s[4], s[5])]),
  };
}

// The eyes: each outline is the eye and its lash in one piece; they are cut apart where the lash joins.
const eyePaths = parse(byFill('url(#ie)'));
// Where each lash joins its eye, in path order: the eye's outline runs from the first point to the second.
const LASH_ROOTS = [
  [
    [324.39, 262.69],
    [327.4, 274.64],
  ],
  [
    [176.4, 282.48],
    [181.28, 270.69],
  ],
];
function splitEye(sub) {
  const n = sub.segs.length;
  const pts = [sub.start, ...sub.segs.map(end)].slice(0, n);
  const find = (p) => pts.findIndex((q) => Math.abs(q[0] - p[0]) < 0.05 && Math.abs(q[1] - p[1]) < 0.05);
  const roots = LASH_ROOTS.map((r) => r.map(find)).find((r) => r[0] >= 0 && r[1] >= 0);
  if (!roots) throw new Error('An eye changed: update LASH_ROOTS');
  const run = (from, to) => {
    const out = [];
    for (let k = from; k !== to; k = (k + 1) % n) out.push(sub.segs[k]);
    return out;
  };
  const [a, b] = roots;
  const ovalSegs = run(a, b);
  const lashSegs = run(b, a);
  // Close the oval smoothly across the lash's root, and the lash with a straight line along it, inside the eye.
  const closeOval = bridge(pts[b], pts[a], arrives(ovalSegs.at(-1)), leaves(pts[a], ovalSegs[0]), 0.4);
  const line = [pts[a][0], pts[a][1], pts[b][0], pts[b][1], pts[b][0], pts[b][1]];
  const oval = { start: pts[a], segs: [...ovalSegs, closeOval] };
  const box = bbox(oval.segs, oval.start);
  const rootY = (pts[a][1] + pts[b][1]) / 2;
  return { oval, lash: { start: pts[b], segs: [...lashSegs, line] }, box, centre: centre(box), rootY };
}
const eyes = eyePaths.map(splitEye).sort((a, b) => a.centre[0] - b.centre[0]);
const [eyeL, eyeR] = eyes;

// The highlights: a star and a dot per eye.
const sparkles = parse(byFill('#FFFFFF')).map((sub) => {
  const box = bbox(sub.segs, sub.start);
  return { sub, box, centre: centre(box), size: box.x1 - box.x0 };
});
const highlightsOf = (eye) => {
  const mine = sparkles.filter((s) => s.centre[0] > eye.box.x0 - 4 && s.centre[0] < eye.box.x1 + 4);
  const sorted = mine.sort((a, b) => b.size - a.size);
  return { star: sorted[0], dot: sorted[1] };
};

// Lottie building blocks.

const r2 = (v) => Math.round(v * 100) / 100;
const rgb = (hex) => [1, 3, 5].map((i) => r2(parseInt(hex.slice(i, i + 2), 16) / 255));

/** A closed subpath as a Lottie shape (vertices with in and out tangents relative to them). */
function shape(sub, closed = true) {
  const v = [sub.start];
  const o = [];
  const i = [[0, 0]];
  for (const s of sub.segs) {
    const from = v.at(-1);
    o.push([s[0] - from[0], s[1] - from[1]]);
    const to = end(s);
    v.push(to);
    i.push([s[2] - to[0], s[3] - to[1]]);
  }
  if (closed) {
    // The last segment comes back to the start: its arrival tangent belongs to the first vertex.
    const last = v.pop();
    const lastIn = i.pop();
    if (Math.hypot(last[0] - v[0][0], last[1] - v[0][1]) > 0.05) throw new Error('Subpath does not close');
    i[0] = lastIn;
  } else {
    o.push([0, 0]);
  }
  const pt = (p) => p.map((n) => Math.round(n * 10) / 10); // a tenth of a unit is far below a pixel
  return { c: closed, v: v.map(pt), i: i.map(pt), o: o.map(pt) };
}

const EASE = { i: { x: [0.45], y: [1] }, o: { x: [0.55], y: [0] } };
const QUICK = { i: { x: [0.2], y: [1] }, o: { x: [0.4], y: [0] } };
const value = (k) => ({ a: 0, k });
/** Keyframes: [frame, value, ease?], values numbers or arrays; one keyframe is a still value. */
function keys(list) {
  const norm = (v) => (Array.isArray(v) ? v.map(r2) : r2(v));
  if (list.length === 1) return value(norm(list[0][1]));
  const sorted = [...list].sort((a, b) => a[0] - b[0]);
  const wrap = (v) => (Array.isArray(v) ? v.map(r2) : [r2(v)]);
  return {
    a: 1,
    k: sorted.map(([t, v, ease], idx) =>
      idx === sorted.length - 1 ? { t, s: wrap(v) } : { t, s: wrap(v), ...(ease ?? EASE) },
    ),
  };
}
/** The same for a path: values are Lottie shapes. */
function pathKeys(list) {
  if (list.length === 1) return value(list[0][1]);
  return {
    a: 1,
    k: list.map(([t, v, ease], idx) => (idx === list.length - 1 ? { t, s: [v] } : { t, s: [v], ...(ease ?? EASE) })),
  };
}

const transform = ({ anchor = [0, 0], position = [0, 0], scale = [100, 100], rotation = 0, opacity = 100 } = {}) => ({
  a: anchor.k ? anchor : value(anchor.map(r2)),
  p: position.k ? position : value(position.map(r2)),
  s: scale.k ? scale : value(scale),
  r: typeof rotation === 'object' ? rotation : value(rotation),
  o: typeof opacity === 'object' ? opacity : value(opacity),
});
const groupTransform = (t) => ({ ty: 'tr', ...transform(t), sk: value(0), sa: value(0) });
const solid = (hex, opacity = 100) => ({ ty: 'fl', c: value([...rgb(hex), 1]), o: value(opacity), r: 1 });
/** A gradient fill; stops are [offset, hex, opacity]. Radial gradients start at the centre and end on the radius. */
function gradient(kind, from, to, stops) {
  const colours = stops.flatMap(([o, hex]) => [o, ...rgb(hex)]);
  const alphas = stops.some(([, , a]) => a !== 1) ? stops.flatMap(([o, , a]) => [o, a]) : [];
  return {
    ty: 'gf',
    t: kind === 'linear' ? 1 : 2,
    s: value(from),
    e: value(to),
    g: { p: stops.length, k: value([...colours, ...alphas]) },
    o: value(100),
    r: 1,
    h: value(0),
    a: value(0),
  };
}
const stroke = (hex, width, opacity = 100) => ({
  ty: 'st',
  c: value([...rgb(hex), 1]),
  o: value(opacity),
  w: value(width),
  lc: 2,
  lj: 2,
  ml: 4,
});
const group = (name, items, t) => ({ ty: 'gr', nm: name, it: [...items, groupTransform(t)] });
const pathItem = (ks) => ({ ty: 'sh', ks });

// The drawing's paints (from ava.svg's gradients).
const BASE = () =>
  gradient(
    'linear',
    [300, 112],
    [190, 440],
    [
      [0, '#E57DF0', 1],
      [0.46, '#A56CF4', 1],
      [1, '#6A5EFA', 1],
    ],
  );
const BLUE = () =>
  gradient(
    'radial',
    [400, 420],
    [650, 420],
    [
      [0, '#5DB2FF', 1],
      [0.45, '#5DB2FF', 0.7],
      [1, '#5DB2FF', 0],
    ],
  );
const SHEEN = () =>
  gradient(
    'radial',
    [200, 185],
    [370, 185],
    [
      [0, '#FFFFFF', 0.42],
      [1, '#FFFFFF', 0],
    ],
  );
const INK = '#160842';

let index = 0;
function layer(name, { type = 4, parent, shapes, ks = {}, masks, className, op }) {
  index += 1;
  return {
    ddd: 0,
    ind: index,
    ty: type,
    nm: name,
    ...(className ? { cl: className } : {}),
    ...(parent ? { parent } : {}),
    sr: 1,
    ks: transform(ks),
    ao: 0,
    ...(masks ? { hasMask: true, masksProperties: masks } : {}),
    ...(shapes ? { shapes } : {}),
    ip: 0,
    op,
    st: 0,
    bm: 0,
  };
}

// The closed-eye arcs: ∩ when happy, ∪ when asleep (same three points, so one morphs into the other).
function arc(eye, kind) {
  const [cx, cy] = eye.centre;
  const w = (eye.box.x1 - eye.box.x0) * 0.4;
  const lift = kind === 'happy' ? -15 : 13;
  const base = kind === 'happy' ? cy + 4 : cy + 2;
  return {
    c: false,
    v: [
      [cx - w, base],
      [cx, base + lift],
      [cx + w, base],
    ].map((p) => p.map(r2)),
    i: [
      [0, 0],
      [-w * 0.55, 0],
      [0, lift * 0.55],
    ].map((p) => p.map(r2)),
    o: [
      [0, lift * 0.55],
      [w * 0.55, 0],
      [0, 0],
    ].map((p) => p.map(r2)),
  };
}

// The animations. Each one is a few timelines, on the same layers.

/**
 * A blink at each frame of `at`: the eye closes in 5 frames, stays shut 2 and opens in 7. Returns the eye's scale,
 * the lash's drop (0 open, 1 shut) and the highlights' opacity as keyframe lists.
 */
function blinks(at, length, shut = 8) {
  const scale = [[0, [100, 100]]];
  const lash = [[0, 0]];
  const shine = [[0, 100]];
  for (const t of at) {
    scale.push([t, [100, 100], QUICK], [t + 5, [100, shut]], [t + 7, [100, shut]], [t + 14, [100, 100]]);
    lash.push([t, 0, QUICK], [t + 5, 1], [t + 7, 1], [t + 14, 0]);
    shine.push([t, 100, QUICK], [t + 4, 0], [t + 8, 0], [t + 14, 100]);
  }
  scale.push([length, [100, 100]]);
  lash.push([length, 0]);
  shine.push([length, 100]);
  return { scale, lash, shine };
}

/** A gentle in-out breath, `cycles` times over the length, squashing from the bottom. */
function breathe(length, cycles, depth = 1.6) {
  const list = [];
  for (let c = 0; c < cycles; c++) {
    const t = (length / cycles) * c;
    list.push([t, [100, 100]], [t + length / cycles / 2, [100 - depth * 0.6, 100 + depth]]);
  }
  list.push([length, [100, 100]]);
  return list;
}

const ROOT_ANCHOR = [261, 425]; // the bottom of the body, so it squashes from the floor
const ROOT_AT = [SIZE / 2, SIZE - 24];

function build(name, spec) {
  index = 0;
  const length = spec.length;
  const op = length;
  const eyesOf = [
    { eye: eyeR, tag: 'right' },
    { eye: eyeL, tag: 'left' },
  ];

  const root = layer('root', {
    type: 3,
    op,
    ks: {
      anchor: ROOT_ANCHOR,
      position: keys(spec.position ?? [[0, ROOT_AT]]),
      scale: keys(spec.scale ?? breathe(length, 2)),
      rotation: keys(spec.rotation ?? [[0, 0]]),
    },
  });
  const layers = [root];
  const lookLayers = {};
  for (const { tag } of eyesOf) {
    const look = layer(`look ${tag}`, {
      type: 3,
      parent: root.ind,
      op,
      ks: { position: keys(spec.look ?? [[0, [0, 0]]]) },
    });
    lookLayers[tag] = look;
    layers.push(look);
  }

  const blink = blinks(spec.blinks ?? [], length);
  const eyeScale = spec.eyeScale ?? blink.scale;
  const eyeOpacity = spec.eyeOpacity ?? [[0, 100]];
  const shine = spec.shine ?? blink.shine;
  const lashDrop = spec.lashDrop ?? blink.lash;
  const front = [];
  const lids = [];
  const eyeLayers = [];
  for (const { eye, tag } of eyesOf) {
    const parent = lookLayers[tag].ind;
    const { star, dot } = highlightsOf(eye);
    const twinkle = spec.twinkle?.[tag] ?? [[0, 100]];
    const highlights = layer(`highlights ${tag}`, {
      parent,
      op,
      className: 'ava-eye',
      ks: {
        anchor: eye.centre,
        position: eye.centre,
        scale: keys(eyeScale),
        opacity: keys(shine.map(([t, v, e]) => [t, Math.min(v, 100), e])),
      },
      shapes: [
        group('star', [pathItem(value(shape(star.sub))), solid('#FFFFFF')], {
          anchor: star.centre,
          position: star.centre,
          scale: keys(twinkle.map(([t, v, e]) => [t, [v, v], e])),
          rotation: keys(twinkle.map(([t, v, e]) => [t, (v - 100) * 0.8, e])),
        }),
        group('dot', [pathItem(value(shape(dot.sub))), solid('#FFFFFF')], {}),
      ],
    });
    const drop = eye.centre[1] - eye.rootY; // a closed eye is a line through its centre: the lash follows its root
    const lash = layer(`lash ${tag}`, {
      parent,
      op,
      className: 'ava-eye',
      ks: { position: keys(lashDrop.map(([t, v, e]) => [t, [0, v * drop], e])) },
      shapes: [group('lash', [pathItem(value(shape(eye.lash))), solid(INK)], {})],
    });
    const oval = layer(`eye ${tag}`, {
      parent,
      op,
      className: 'ava-eye',
      ks: { anchor: eye.centre, position: eye.centre, scale: keys(eyeScale), opacity: keys(eyeOpacity) },
      shapes: [
        group(
          'eye',
          [
            pathItem(value(shape(eye.oval))),
            gradient(
              'linear',
              [250, 240],
              [250, 350],
              [
                [0, '#120640', 1],
                [1, '#1A0A5C', 1],
              ],
            ),
          ],
          {},
        ),
      ],
    });
    const lid = layer(`closed ${tag}`, {
      parent,
      op,
      className: 'ava-eye',
      ks: { opacity: keys(spec.lidOpacity ?? [[0, 0]]) },
      shapes: [
        group(
          'arc',
          [
            pathItem(pathKeys((spec.lid ?? [[0, 'sleep']]).map(([t, kind, e]) => [t, arc(eye, kind), e]))),
            stroke(INK, 9),
          ],
          {},
        ),
      ],
    });
    front.push(highlights);
    eyeLayers.push(lash, oval);
    lids.push(lid);
  }

  const tailBend = spec.tail ?? [[0, 0]]; // degrees of bend at the tip
  const outlineKeys = (sub) => pathKeys(tailBend.map(([t, deg, e]) => [t, shape(bent(sub, deg)), e]));
  const rimPath = outlineKeys(whole);
  const rim = layer('rim', {
    parent: root.ind,
    op,
    masks: [{ inv: false, mode: 'a', pt: rimPath, o: value(100), x: value(0), nm: 'body' }],
    shapes: [group('rim', [pathItem(rimPath), ...[44, 36, 28, 21, 15, 10, 6].map((w) => stroke('#FFFFFF', w, 4))], {})],
  });
  const bodyLayer = layer('body', {
    parent: root.ind,
    op,
    shapes: [group('body', [pathItem(value(shape(body))), SHEEN(), BLUE(), BASE()], {})],
  });
  const tailLayer = layer('tail', {
    parent: root.ind,
    op,
    shapes: [group('tail', [pathItem(outlineKeys(tail)), SHEEN(), BLUE(), BASE()], {})],
  });

  // Lottie draws the first layer on top.
  const ordered = [...front, ...lids, ...eyeLayers, rim, bodyLayer, tailLayer, ...layers.slice(1).reverse(), root];
  for (const l of ordered) l.op = op;
  const data = {
    v: '5.12.0',
    fr: FPS,
    ip: 0,
    op,
    w: SIZE,
    h: SIZE,
    nm: `AVA ${name}`,
    ddd: 0,
    assets: [],
    layers: ordered,
    markers: [],
  };
  const json = JSON.stringify(data);
  writeFileSync(new URL(`${name}.json`, OUT), json);
  console.log(`${name}.json  ${(json.length / 1024).toFixed(1)} KB  ${(length / FPS).toFixed(2)} s`);
}

// idle: breathing, the tail sways, a blink and later a double blink, the highlights twinkle in turn.
build('idle', {
  length: 300,
  scale: breathe(300, 2),
  tail: [
    [0, -3],
    [150, 5],
    [300, -3],
  ],
  blinks: [84, 222, 240],
  twinkle: {
    right: [
      [0, 100],
      [30, 100],
      [60, 116],
      [100, 100],
    ],
    left: [
      [0, 100],
      [150, 100],
      [180, 114],
      [220, 100],
    ],
  },
});

// look: a glance left, right, up and back, a blink between; the body leans a little with the eyes.
const glance = [
  [0, [0, 0]],
  [24, [0, 0], QUICK],
  [40, [-11, 1]],
  [110, [-11, 1], QUICK],
  [128, [11, 1]],
  [200, [11, 1], QUICK],
  [216, [0, -9]],
  [276, [0, -9], QUICK],
  [294, [0, 0]],
  [360, [0, 0]],
];
build('look', {
  length: 360,
  scale: breathe(360, 3),
  look: glance,
  rotation: [
    [0, 0],
    [24, 0],
    [44, -1.5],
    [110, -1.5],
    [132, 1.5],
    [200, 1.5],
    [220, 0],
    [360, 0],
  ],
  tail: [
    [0, -2],
    [180, 4],
    [360, -2],
  ],
  blinks: [116, 282],
  twinkle: {
    right: [
      [0, 100],
      [150, 100],
      [175, 114],
      [210, 100],
    ],
    left: [[0, 100]],
  },
});

// happy: a squash, a hop with a stretch, happy arcs for eyes, a landing squash, then back as it was.
const Y = ROOT_AT[1];
build('happy', {
  length: 100,
  position: [
    [0, [ROOT_AT[0], Y]],
    [12, [ROOT_AT[0], Y], { i: { x: [0.3], y: [1] }, o: { x: [0.2], y: [0.6] } }],
    [30, [ROOT_AT[0], Y - 30], { i: { x: [0.6], y: [0.2] }, o: { x: [0.4], y: [0] } }],
    [46, [ROOT_AT[0], Y]],
    [100, [ROOT_AT[0], Y]],
  ],
  scale: [
    [0, [100, 100]],
    [12, [107, 91]],
    [22, [96, 105]],
    [32, [100, 100]],
    [46, [108, 91], QUICK],
    [58, [97, 104]],
    [70, [101, 99]],
    [82, [100, 100]],
    [100, [100, 100]],
  ],
  tail: [
    [0, 0],
    [14, -6],
    [32, 12],
    [52, -5],
    [72, 2],
    [88, 0],
    [100, 0],
  ],
  eyeScale: [
    [0, [100, 100]],
    [6, [100, 100], QUICK],
    [12, [100, 6]],
    [76, [100, 6], QUICK],
    [86, [100, 100]],
    [100, [100, 100]],
  ],
  eyeOpacity: [
    [0, 100],
    [10, 100],
    [12, 0],
    [76, 0],
    [78, 100],
    [100, 100],
  ],
  shine: [
    [0, 100],
    [6, 100],
    [10, 0],
    [78, 0],
    [88, 100],
    [100, 100],
  ],
  lashDrop: [
    [0, 0],
    [6, 0, QUICK],
    [12, 0.75],
    [76, 0.75, QUICK],
    [86, 0],
    [100, 0],
  ],
  lid: [[0, 'happy']],
  lidOpacity: [
    [0, 0],
    [9, 0],
    [13, 100],
    [75, 100],
    [79, 0],
    [100, 0],
  ],
});

// thinking: the eyes up and to the left, the head tilted, a small working bob and a slow blink.
build('thinking', {
  length: 240,
  position: [
    [0, ROOT_AT],
    [60, [ROOT_AT[0], ROOT_AT[1] - 4]],
    [120, ROOT_AT],
    [180, [ROOT_AT[0], ROOT_AT[1] - 4]],
    [240, ROOT_AT],
  ],
  scale: breathe(240, 2, 1.2),
  rotation: [
    [0, -4],
    [120, -5.5],
    [240, -4],
  ],
  look: [
    [0, [-9, -9]],
    [80, [-11, -7]],
    [160, [-7, -10]],
    [240, [-9, -9]],
  ],
  tail: [
    [0, 2],
    [60, 6],
    [120, 2],
    [180, 6],
    [240, 2],
  ],
  blinks: [150],
  twinkle: {
    right: [
      [0, 100],
      [20, 100],
      [50, 115],
      [90, 100],
    ],
    left: [
      [0, 100],
      [140, 100],
      [170, 115],
      [210, 100],
    ],
  },
});

// sleep: eyes shut, slow deep breaths, the head a little dropped, the tail at rest.
build('sleep', {
  length: 300,
  scale: [
    [0, [100, 100]],
    [150, [98.8, 102.4]],
    [300, [100, 100]],
  ],
  rotation: [
    [0, 2.5],
    [150, 3.5],
    [300, 2.5],
  ],
  look: [[0, [0, 6]]],
  tail: [
    [0, -4],
    [150, -1],
    [300, -4],
  ],
  eyeOpacity: [[0, 0]],
  eyeScale: [[0, [100, 8]]],
  shine: [[0, 0]],
  lashDrop: [[0, 0.9]],
  lid: [[0, 'sleep']],
  lidOpacity: [[0, 100]],
});
