/*
 * Pets for `pnpm dev:web`: a handful of petdex.dev's curated pets and some of its catalogue, with their real asset
 * paths so the demo draws real spritesheets. The app reads them from the Codex pets folder and the live catalogue.
 */
import type { Pet } from './api';

const ASSETS = 'https://assets.petdex.dev';

type Row = { slug: string; name: string; sprite: string; description: string };

export const INSTALLED_PETS: Row[] = [
  {
    slug: 'boba',
    name: 'Boba',
    sprite: 'curated/boba/sprite-v2.webp',
    description: 'A tiny otter sipping bubble tea while keeping you company.',
  },
  {
    slug: 'cache-capy',
    name: 'Cache Capy',
    sprite: 'curated/cache-capy/sprite-v2.webp',
    description: 'A calm capybara that remembers where you left things.',
  },
  {
    slug: 'byte-bunny',
    name: 'Byte Bunny',
    sprite: 'curated/byte-bunny/spritesheet.webp',
    description: 'A bunny that hops between your commits.',
  },
  {
    slug: 'prompt-penguin',
    name: 'Prompt Penguin',
    sprite: 'curated/prompt-penguin/spritesheet.webp',
    description: 'A penguin waiting for the next prompt.',
  },
  {
    slug: 'pixel-panda',
    name: 'Pixel Panda',
    sprite: 'curated/pixel-panda/sprite-v2.webp',
    description: 'A panda made of very large pixels.',
  },
  {
    slug: 'boxcat',
    name: 'Boxcat',
    sprite: 'curated/boxcat/spritesheet.webp',
    description: 'A cat that lives in any box you leave open.',
  },
];

/** Some of the rest of the catalogue, not installed. */
export const CATALOG_PETS: Row[] = [
  { slug: 'scoop', name: 'Scoop', sprite: 'curated/scoop/spritesheet.webp', description: '' },
  {
    slug: 'silver-fly-shin',
    name: 'Silver Fly Shin',
    sprite: 'pets/silver-fly-shin-dba9303507d5/sprite.webp',
    description: '',
  },
  { slug: 'cookie-ann', name: 'Cookie Ann', sprite: 'pets/cookie-ann-050bfb53a9b2/sprite.webp', description: '' },
  { slug: 'hana', name: 'Hana', sprite: 'pets/hana-92c7b2f06472/sprite.webp', description: '' },
  { slug: 'aqua', name: 'Aqua', sprite: 'pets/aqua-e921e78b803e/sprite.webp', description: '' },
  { slug: 'lanxi-pixel', name: 'Lanxi Pixel', sprite: 'pets/lanxi-pixel-2f2663694301/sprite.webp', description: '' },
  { slug: 'ruby-3', name: 'Ruby', sprite: 'pets/ruby-529e5e5e9091/sprite.webp', description: '' },
  { slug: 'orange-mouse', name: 'Orange Mouse', sprite: 'pets/orange-mouse-33d17c1df94a/sprite.png', description: '' },
  { slug: 'exdream', name: 'Exdream', sprite: 'pets/exdream-612df3ea4041/sprite.webp', description: '' },
  { slug: 'jinwoo', name: 'JINWOO', sprite: 'pets/jinwoo-465b780d3345/sprite.webp', description: '' },
  { slug: 'gollum', name: 'gollum', sprite: 'pets/gollum-c00917c0bb18/sprite.webp', description: '' },
  { slug: 'butter-bot', name: 'Butter Bot', sprite: 'pets/butter-bot-a5668e57502e/sprite.png', description: '' },
  { slug: 'susuro', name: 'Sussurro 苏苏洛', sprite: 'pets/susuro-cc7c62a880c6/sprite.webp', description: '' },
  {
    slug: 'hunger-knot-card',
    name: 'Hunger Knot Card',
    sprite: 'pets/hunger-knot-card-6099c07d3e57/sprite.webp',
    description: '',
  },
  {
    slug: 'ultraman-tiga',
    name: 'Ultraman Tiga',
    sprite: 'pets/ultraman-tiga-2d59cdaaeaa4/sprite.webp',
    description: '',
  },
  { slug: 'capy', name: 'Capy', sprite: 'pets/capy-c8b8801eb785/sprite.webp', description: '' },
  { slug: 'shelly', name: 'Shelly', sprite: 'pets/shelly-948f842194aa/sprite.webp', description: '' },
  { slug: 'kla-llama', name: 'KLA llama', sprite: 'pets/kla-llama-c79bf54735d2/sprite.webp', description: '' },
  { slug: 'crumbly', name: 'Crumbly', sprite: 'pets/crumbly-ae2ca8b1456f/sprite.webp', description: '' },
  { slug: 'brigbeak', name: 'Brigbeak', sprite: 'pets/brigbeak-9a9dd21fc579/sprite.webp', description: '' },
  {
    slug: 'enamel-card-cradle',
    name: 'Enamel Card Cradle',
    sprite: 'pets/enamel-card-cradle-2e18293d246a/sprite.webp',
    description: '',
  },
  {
    slug: 'paper-ledger-spacer',
    name: 'Paper Ledger Spacer',
    sprite: 'pets/paper-ledger-spacer-b136344e85e5/sprite.webp',
    description: '',
  },
  { slug: 'homelander', name: 'Homelander', sprite: 'pets/homelander-dbbb6a60a484/sprite.webp', description: '' },
  { slug: 'mecha-xiaobai', name: '机甲小白', sprite: 'pets/mecha-xiaobai-d9c53c86fadc/sprite.webp', description: '' },
];

export const spriteUrl = (row: Row) => `${ASSETS}/${row.sprite}`;

export const thumbUrl = (slug: string) => `${ASSETS}/pets/${slug}/thumb.webp`;

export function toPet(row: Row, source: Pet['source']): Pet {
  return {
    slug: row.slug,
    displayName: row.name,
    description: row.description,
    source,
    thumbUrl: thumbUrl(row.slug),
  };
}
