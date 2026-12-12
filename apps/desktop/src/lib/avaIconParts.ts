// The kit's parts as SVG text, in a chunk of their own: loaded the first time an AVA icon is drawn.
const files = import.meta.glob<string>('../assets/ava-icon/*/*.svg', { query: '?raw', import: 'default', eager: true });

/** A part's drawing without its root element and title, ready to stack in one SVG: its ids are already prefixed. */
function inner(svg: string): string {
  const start = svg.indexOf('>', svg.indexOf('<svg')) + 1;
  return svg
    .slice(start, svg.lastIndexOf('</svg>'))
    .replace(/<title>[\s\S]*?<\/title>/, '')
    .trim();
}

/** Each part's drawing, by its id in the manifest. */
export const PART_SVGS = new Map(
  Object.entries(files).map(([path, svg]) => [path.slice(path.lastIndexOf('/') + 1, -'.svg'.length), inner(svg)]),
);
