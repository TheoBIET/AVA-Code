import {
  type SimpleIcon,
  siActix,
  siAngular,
  siAstro,
  siBevy,
  siDjango,
  siDocker,
  siDrizzle,
  siElectron,
  siExpo,
  siExpress,
  siFastapi,
  siFastify,
  siFirebase,
  siFlask,
  siGin,
  siGo,
  siGraphql,
  siHono,
  siJest,
  siLeptos,
  siMongodb,
  siNestjs,
  siNextdotjs,
  siNodedotjs,
  siNpm,
  siNuxt,
  siPrisma,
  siPydantic,
  siPython,
  siPytorch,
  siReact,
  siRemix,
  siRust,
  siStorybook,
  siStreamlit,
  siSolid,
  siSupabase,
  siSvelte,
  siTailwindcss,
  siTauri,
  siThreedotjs,
  siTokio,
  siTrpc,
  siTypescript,
  siVite,
  siVitest,
  siVuedotjs,
} from 'simple-icons';

import type { Ecosystem, Service } from './api';

/** The logos a service can show without loading the whole set: its stack's, by the label the backend gives. */
const BY_LABEL: Record<string, SimpleIcon> = {
  'Next.js': siNextdotjs,
  SvelteKit: siSvelte,
  Nuxt: siNuxt,
  Astro: siAstro,
  Remix: siRemix,
  Expo: siExpo,
  'React Native': siReact,
  Tauri: siTauri,
  Electron: siElectron,
  NestJS: siNestjs,
  Express: siExpress,
  Fastify: siFastify,
  Hono: siHono,
  React: siReact,
  Vue: siVuedotjs,
  Svelte: siSvelte,
  Vite: siVite,
  Prisma: siPrisma,
  Drizzle: siDrizzle,
  Tailwind: siTailwindcss,
  Angular: siAngular,
  Solid: siSolid,
  tRPC: siTrpc,
  GraphQL: siGraphql,
  MongoDB: siMongodb,
  Supabase: siSupabase,
  Firebase: siFirebase,
  'Three.js': siThreedotjs,
  TypeScript: siTypescript,
  Vitest: siVitest,
  Jest: siJest,
  Storybook: siStorybook,
  Actix: siActix,
  Leptos: siLeptos,
  Bevy: siBevy,
  Tokio: siTokio,
  Django: siDjango,
  FastAPI: siFastapi,
  Flask: siFlask,
  Streamlit: siStreamlit,
  PyTorch: siPytorch,
  Pydantic: siPydantic,
  Gin: siGin,
};

/** A word in a service's name that says what it is, when its manifest does not. */
const BY_NAME: [RegExp, SimpleIcon][] = [
  [/storybook/i, siStorybook],
  [/docker/i, siDocker],
  [/vitest|tests?\b|e2e/i, siVitest],
  [/tauri|desktop/i, siTauri],
  [/next/i, siNextdotjs],
  [/nest|api\b/i, siNestjs],
  [/react|web\b|ui\b/i, siReact],
];

const BY_ECOSYSTEM: Record<Ecosystem, SimpleIcon> = {
  node: siNpm,
  rust: siRust,
  python: siPython,
  go: siGo,
};

export function techIcon(label: string): SimpleIcon | undefined {
  return BY_LABEL[label];
}

/** The logo a service shows when none is chosen: its stack's first, then its name's, then its ecosystem's. */
export function defaultIcon(service: Service): SimpleIcon | null {
  for (const label of service.manifest?.stack ?? []) {
    const icon = BY_LABEL[label];
    if (icon) return icon;
  }
  const named = BY_NAME.find(([re]) => re.test(service.name))?.[1];
  if (named) return named;
  const ecosystem = service.manifest?.ecosystem;
  if (ecosystem) return BY_ECOSYSTEM[ecosystem];
  return service.manifest ? siNodedotjs : null;
}

/** A logo's colour, readable on the theme: very dark or very light brand colours follow the text. */
export function logoColor(hex: string): string {
  const n = Number.parseInt(hex, 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  return luminance < 0.18 || luminance > 0.92 ? 'currentColor' : `#${hex}`;
}
