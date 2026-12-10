import {
  Activity,
  AtSign,
  CalendarCheck,
  Layers,
  Map as MapIcon,
  MessageSquareText,
  Music,
  SquarePlay,
  BarChart3,
  FolderGit2,
  Heading,
  Image,
  Link,
  List,
  type LucideIcon,
  MapPin,
  Pin,
  QrCode,
  StickyNote,
  Timer,
  Users,
  LayoutGrid,
  Code2,
  Flame,
  GalleryHorizontal,
  Quote,
  Target,
  Zap,
} from 'lucide-react';
import {
  type SimpleIcon,
  siBehance,
  siBluesky,
  siBuymeacoffee,
  siCaldotcom,
  siCalendly,
  siDevdotto,
  siDiscord,
  siDribbble,
  siFacebook,
  siFigma,
  siGithub,
  siGithubsponsors,
  siGitlab,
  siHashnode,
  siHuggingface,
  siInstagram,
  siKaggle,
  siKofi,
  siLeetcode,
  siLinktree,
  siMastodon,
  siMedium,
  siNotion,
  siNpm,
  siPatreon,
  siProducthunt,
  siReddit,
  siSpotify,
  siStackoverflow,
  siSteam,
  siSubstack,
  siTelegram,
  siThreads,
  siTiktok,
  siTwitch,
  siWhatsapp,
  siX,
  siYoutube,
} from 'simple-icons';

import type { GitHubProfile, Profile, ProfileBlock, ProfileBlockKind } from './api';

export type BlockGroup = 'Widgets' | 'Social' | 'GitHub' | 'Content' | 'AVA';

export type BlockSpec = {
  label: string;
  description: string;
  icon: LucideIcon;
  group: BlockGroup;
  /** Size when added. */
  w: number;
  h: number;
  /** The sizes the widget is drawn well at, as [columns, rows]; the switcher and the resize handle snap to them. */
  sizes: [number, number][];
  /** Only once on a page: the GitHub summaries. */
  single?: boolean;
};

/** Every kind of block, in the order the "Add a block" gallery lists them. */
export const BLOCKS: Record<ProfileBlockKind, BlockSpec> = {
  carousel: {
    label: 'Carousel',
    description: 'Your pinned repositories, or pictures with captions, one at a time.',
    icon: GalleryHorizontal,
    group: 'Widgets',
    w: 2,
    h: 2,
    sizes: [
      [2, 1],
      [2, 2],
      [4, 1],
      [4, 2],
    ],
  },
  level: {
    label: 'Level',
    description: 'Your level in AVA: experience, streak and badges.',
    icon: Flame,
    group: 'Widgets',
    w: 2,
    h: 1,
    sizes: [
      [1, 1],
      [2, 1],
      [2, 2],
      [4, 1],
    ],
    single: true,
  },
  ring: {
    label: 'Rings',
    description: 'Today’s time, the streak and the week’s tasks, as closing rings.',
    icon: Target,
    group: 'Widgets',
    w: 1,
    h: 1,
    sizes: [
      [1, 1],
      [2, 1],
      [2, 2],
    ],
    single: true,
  },
  now: {
    label: 'Now working on',
    description: 'The task you have in progress, and the project it belongs to.',
    icon: Zap,
    group: 'Widgets',
    w: 2,
    h: 1,
    sizes: [
      [2, 1],
      [2, 2],
      [4, 1],
    ],
    single: true,
  },
  quote: {
    label: 'Quote',
    description: 'A line you live by, or a few words about you, in Markdown.',
    icon: Quote,
    group: 'Widgets',
    w: 2,
    h: 1,
    sizes: [
      [2, 1],
      [2, 2],
      [4, 1],
      [4, 2],
    ],
  },
  stack: {
    label: 'Stack',
    description: 'Widgets stacked on one tile: they turn on their own, or with a swipe.',
    icon: Layers,
    group: 'Widgets',
    w: 2,
    h: 1,
    sizes: [
      [1, 1],
      [2, 1],
      [1, 2],
      [2, 2],
      [4, 1],
      [4, 2],
    ],
  },
  music: {
    label: 'Music',
    description: 'A Spotify track, album, playlist or artist, with its cover.',
    icon: Music,
    group: 'Social',
    w: 2,
    h: 1,
    sizes: [
      [1, 1],
      [2, 1],
      [2, 2],
    ],
  },
  video: {
    label: 'Video',
    description: 'A YouTube video, its thumbnail on the tile.',
    icon: SquarePlay,
    group: 'Social',
    w: 2,
    h: 2,
    sizes: [
      [1, 1],
      [2, 1],
      [2, 2],
      [4, 2],
    ],
  },
  post: {
    label: 'Post',
    description: 'A post on X or Bluesky, its words on the tile.',
    icon: MessageSquareText,
    group: 'Social',
    w: 2,
    h: 1,
    sizes: [
      [2, 1],
      [1, 2],
      [2, 2],
    ],
  },
  booking: {
    label: 'Book a call',
    description: 'Your Calendly or Cal.com page, with the days ahead.',
    icon: CalendarCheck,
    group: 'Social',
    w: 2,
    h: 1,
    sizes: [
      [1, 1],
      [2, 1],
      [2, 2],
    ],
  },
  map: {
    label: 'Map',
    description: 'Where you are, on a map, with your local time.',
    icon: MapIcon,
    group: 'Content',
    w: 2,
    h: 1,
    sizes: [
      [1, 1],
      [2, 1],
      [2, 2],
      [4, 1],
      [4, 2],
    ],
  },
  stats: {
    label: 'GitHub numbers',
    description: 'Followers, stars, repositories, contributions and streak.',
    icon: BarChart3,
    group: 'GitHub',
    w: 2,
    h: 1,
    single: true,
    sizes: [
      [1, 1],
      [2, 1],
      [2, 2],
      [4, 1],
    ],
  },
  contributions: {
    label: 'Contributions',
    description: 'A year of contributions, day by day, as on GitHub.',
    icon: Activity,
    group: 'GitHub',
    w: 4,
    h: 1,
    single: true,
    sizes: [
      [2, 1],
      [3, 1],
      [4, 1],
      [4, 2],
    ],
  },
  pinned: {
    label: 'Pinned repositories',
    description: 'The repositories pinned on GitHub, else the most starred.',
    icon: Pin,
    group: 'GitHub',
    w: 2,
    h: 2,
    single: true,
    sizes: [
      [2, 1],
      [2, 2],
      [3, 2],
      [4, 2],
      [2, 3],
    ],
  },
  activeRepos: {
    label: 'Working on',
    description: 'Where your commits went this year.',
    icon: FolderGit2,
    group: 'GitHub',
    w: 2,
    h: 1,
    single: true,
    sizes: [
      [2, 1],
      [2, 2],
      [4, 1],
      [4, 2],
    ],
  },
  languages: {
    label: 'Languages',
    description: 'The languages of your own repositories.',
    icon: Code2,
    group: 'GitHub',
    w: 2,
    h: 1,
    single: true,
    sizes: [
      [2, 1],
      [2, 2],
      [4, 1],
    ],
  },
  orgs: {
    label: 'Organizations',
    description: 'The GitHub organizations you belong to.',
    icon: Users,
    group: 'GitHub',
    w: 2,
    h: 1,
    single: true,
    sizes: [
      [2, 1],
      [2, 2],
      [4, 1],
    ],
  },
  repo: {
    label: 'Repository',
    description: 'One repository as a card: stars, forks, language.',
    icon: FolderGit2,
    group: 'GitHub',
    w: 1,
    h: 1,
    sizes: [
      [1, 1],
      [2, 1],
      [1, 2],
      [2, 2],
    ],
  },
  link: {
    label: 'Link',
    description: 'A tile for one link, with the site’s icon.',
    icon: Link,
    group: 'Social',
    w: 1,
    h: 1,
    sizes: [
      [1, 1],
      [2, 1],
      [1, 2],
      [2, 2],
    ],
  },
  links: {
    label: 'Link list',
    description: 'Buttons stacked one above the other, as Linktree.',
    icon: List,
    group: 'Social',
    w: 2,
    h: 2,
    sizes: [
      [2, 1],
      [1, 2],
      [2, 2],
      [2, 3],
    ],
  },
  socials: {
    label: 'Social accounts',
    description: 'Your accounts from GitHub, plus any you add.',
    icon: AtSign,
    group: 'Social',
    w: 1,
    h: 1,
    sizes: [
      [1, 1],
      [2, 1],
      [2, 2],
    ],
  },
  qr: {
    label: 'QR code',
    description: 'A code to scan for your GitHub page, or any link.',
    icon: QrCode,
    group: 'Social',
    w: 1,
    h: 1,
    sizes: [
      [1, 1],
      [1, 2],
      [2, 2],
    ],
  },
  note: {
    label: 'Note',
    description: 'Text in Markdown: what you do, what you look for.',
    icon: StickyNote,
    group: 'Content',
    w: 2,
    h: 1,
    sizes: [
      [1, 1],
      [2, 1],
      [1, 2],
      [2, 2],
      [4, 1],
    ],
  },
  heading: {
    label: 'Section title',
    description: 'A title across the page, to group the blocks under it.',
    icon: Heading,
    group: 'Content',
    w: 4,
    h: 1,
    sizes: [[4, 1]],
  },
  image: {
    label: 'Image',
    description: 'A picture by its address, with a caption and a link.',
    icon: Image,
    group: 'Content',
    w: 2,
    h: 2,
    sizes: [
      [1, 1],
      [2, 1],
      [1, 2],
      [2, 2],
      [4, 2],
    ],
  },
  location: {
    label: 'Location',
    description: 'Where you are and your local time.',
    icon: MapPin,
    group: 'Content',
    w: 1,
    h: 1,
    sizes: [
      [1, 1],
      [2, 1],
    ],
  },
  projects: {
    label: 'AVA projects',
    description: 'The projects you run in AVA.',
    icon: LayoutGrid,
    group: 'AVA',
    w: 2,
    h: 1,
    single: true,
    sizes: [
      [2, 1],
      [2, 2],
      [4, 1],
      [4, 2],
    ],
  },
  time: {
    label: 'Time in AVA',
    description: 'Hours spent on your projects, day by day.',
    icon: Timer,
    group: 'AVA',
    w: 2,
    h: 1,
    single: true,
    sizes: [
      [2, 1],
      [2, 2],
      [4, 1],
    ],
  },
};

export const GROUPS: BlockGroup[] = ['Widgets', 'Social', 'GitHub', 'Content', 'AVA'];

/** The kinds in the gallery's order. A stack is not there: it is made by dropping a widget onto another. */
export const BLOCK_KINDS: ProfileBlockKind[] = [
  'carousel',
  'level',
  'ring',
  'now',
  'quote',
  'link',
  'socials',
  'music',
  'video',
  'post',
  'booking',
  'links',
  'qr',
  'stats',
  'contributions',
  'pinned',
  'activeRepos',
  'languages',
  'orgs',
  'repo',
  'note',
  'heading',
  'image',
  'map',
  'location',
  'projects',
  'time',
];

/** The sizes a block of this kind offers on a page of `columns` columns, narrower ones folded into the widest. */
export function sizesOf(kind: ProfileBlockKind, columns: number): { w: number; h: number }[] {
  const seen = new Set<string>();
  const list: { w: number; h: number }[] = [];
  for (const [w, h] of BLOCKS[kind].sizes) {
    const size = { w: Math.min(w, columns), h };
    const key = `${size.w}x${size.h}`;
    if (!seen.has(key)) {
      seen.add(key);
      list.push(size);
    }
  }
  return list;
}

export function newId(): string {
  return crypto.randomUUID().slice(0, 8);
}

export function newBlock(kind: ProfileBlockKind, extra: Partial<ProfileBlock> = {}): ProfileBlock {
  const spec = BLOCKS[kind];
  return {
    id: newId(),
    kind,
    w: spec.w,
    h: spec.h,
    hidden: false,
    title: null,
    url: null,
    text: null,
    icon: null,
    links: [],
    image: null,
    items: [],
    ...(kind === 'quote' ? { text: 'Make it work, make it right, make it fast.', title: 'Kent Beck' } : {}),
    ...extra,
  };
}

/** The page before the user arranges it: GitHub's data first, then their projects. */
export function defaultBlocks(): ProfileBlock[] {
  return [
    newBlock('stats', { id: 'stats' }),
    newBlock('location', { id: 'location' }),
    newBlock('socials', { id: 'socials' }),
    newBlock('contributions', { id: 'contributions' }),
    newBlock('pinned', { id: 'pinned' }),
    newBlock('activeRepos', { id: 'activeRepos' }),
    newBlock('languages', { id: 'languages' }),
    newBlock('projects', { id: 'projects' }),
    newBlock('orgs', { id: 'orgs' }),
    newBlock('time', { id: 'time' }),
  ];
}

export function blocksOf(profile: Profile): ProfileBlock[] {
  return profile.blocks ?? defaultBlocks();
}

/** A block from an older save or the page's cache, given the fields added since (an older one has no `items`). */
function filled(block: ProfileBlock): ProfileBlock {
  const old = block as Omit<ProfileBlock, 'links' | 'image' | 'items'> & Partial<ProfileBlock>;
  return { ...old, links: old.links ?? [], image: old.image ?? null, items: (old.items ?? []).map(filled) };
}

/** A profile from an older save or the page's cache, with every field the page reads. */
export function filledProfile(profile: Profile): Profile {
  return { ...profile, blocks: profile.blocks ? profile.blocks.map(filled) : profile.blocks };
}

/** The current and the longest run of days with a contribution; today without one yet does not break the run. */
export function streaks(days: { date: string; count: number }[]): { current: number; longest: number } {
  let longest = 0;
  let run = 0;
  for (const d of days) {
    run = d.count > 0 ? run + 1 : 0;
    longest = Math.max(longest, run);
  }
  let current = 0;
  for (let i = days.length - 1; i >= 0; i--) {
    const d = days[i];
    if (!d) break;
    if (d.count > 0) current++;
    else if (i === days.length - 1) continue;
    else break;
  }
  return { current, longest };
}

const BRANDS: [RegExp, SimpleIcon][] = [
  [/(^|\.)github\.com$/, siGithub],
  [/(^|\.)(x|twitter)\.com$/, siX],
  [/(^|\.)bsky\.(app|social)$/, siBluesky],
  [/(^|\.)youtube\.com$|(^|\.)youtu\.be$/, siYoutube],
  [/(^|\.)instagram\.com$/, siInstagram],
  [/(^|\.)discord\.(gg|com)$/, siDiscord],
  [/(^|\.)twitch\.tv$/, siTwitch],
  [/(^|\.)dribbble\.com$/, siDribbble],
  [/(^|\.)behance\.net$/, siBehance],
  [/(^|\.)medium\.com$/, siMedium],
  [/(^|\.)dev\.to$/, siDevdotto],
  [/(^|\.)stackoverflow\.com$/, siStackoverflow],
  [/(^|\.)reddit\.com$/, siReddit],
  [/(^|\.)threads\.(net|com)$/, siThreads],
  [/(^|\.)tiktok\.com$/, siTiktok],
  [/(^|\.)spotify\.com$/, siSpotify],
  [/(^|\.)hashnode\.(com|dev)$/, siHashnode],
  [/(^|\.)substack\.com$/, siSubstack],
  [/(^|\.)patreon\.com$/, siPatreon],
  [/(^|\.)ko-fi\.com$/, siKofi],
  [/(^|\.)buymeacoffee\.com$/, siBuymeacoffee],
  [/(^|\.)gitlab\.com$/, siGitlab],
  [/(^|\.)producthunt\.com$/, siProducthunt],
  [/(^|\.)t\.me$|(^|\.)telegram\.org$/, siTelegram],
  [/(^|\.)wa\.me$|(^|\.)whatsapp\.com$/, siWhatsapp],
  [/(^|\.)facebook\.com$/, siFacebook],
  [/(^|\.)npmjs\.com$/, siNpm],
  [/(^|\.)calendly\.com$/, siCalendly],
  [/(^|\.)cal\.com$/, siCaldotcom],
  [/(^|\.)linktr\.ee$/, siLinktree],
  [/(^|\.)kaggle\.com$/, siKaggle],
  [/(^|\.)huggingface\.co$/, siHuggingface],
  [/(^|\.)leetcode\.com$/, siLeetcode],
  [/(^|\.)figma\.com$/, siFigma],
  [/(^|\.)notion\.(so|site)$/, siNotion],
  [/(^|\.)steamcommunity\.com$/, siSteam],
];

/** The brand logo of a known site (GitHub Sponsors before GitHub), else `null`. */
export function brandOf(url: string): SimpleIcon | null {
  let host: string;
  let path: string;
  try {
    const parsed = new URL(url);
    host = parsed.hostname.replace(/^www\./, '');
    path = parsed.pathname;
  } catch {
    return null;
  }
  if (host === 'github.com' && path.startsWith('/sponsors/')) return siGithubsponsors;
  if (/^(mastodon|fosstodon|hachyderm)\./.test(host) || /\/@[^/]+$/.test(path)) {
    if (!host.includes('medium.com') && !host.includes('youtube.com') && !host.includes('tiktok.com'))
      return siMastodon;
  }
  return BRANDS.find(([re]) => re.test(host))?.[1] ?? null;
}

/** `https://www.acme.dev/about` gives `acme.dev/about`. */
export function shortUrl(url: string): string {
  return url
    .replace(/^mailto:/, '')
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .replace(/\/$/, '');
}

/** `acme.dev` gives `https://acme.dev`; an address with `@` gives a `mailto:` link. */
export function toUrl(input: string): string {
  const value = input.trim();
  if (value === '') return '';
  if (/^(https?:|mailto:)/i.test(value)) return value;
  if (/^[^\s@/]+@[^\s@/]+\.[^\s@/]+$/.test(value)) return `mailto:${value}`;
  return `https://${value}`;
}

/** The social links GitHub knows: its socials, the website and X/Twitter, then the GitHub page itself. */
export function githubSocials(gh: GitHubProfile): { label: string; url: string }[] {
  const links = [
    { label: 'GitHub', url: gh.url },
    ...gh.socials.map((s) => ({ label: s.label ?? shortUrl(s.url), url: s.url })),
  ];
  if (gh.twitter && !links.some((l) => /(twitter|x)\.com/.test(l.url)))
    links.push({ label: `@${gh.twitter}`, url: `https://x.com/${gh.twitter}` });
  if (gh.website) links.push({ label: shortUrl(gh.website), url: toUrl(gh.website) });
  return links;
}

/** What a brand's card offers to do, as on Bento: follow an account, listen, book. */
const CALLS: [RegExp, string][] = [
  [/(^|\.)(youtube\.com|youtu\.be|substack\.com)$/, 'Subscribe'],
  [/(^|\.)spotify\.com$/, 'Listen'],
  [/(^|\.)(calendly\.com|cal\.com)$/, 'Book'],
  [/(^|\.)(patreon\.com|ko-fi\.com|buymeacoffee\.com)$/, 'Support'],
  [/(^|\.)(medium\.com|dev\.to|hashnode\.(com|dev))$/, 'Read'],
  [/(^|\.)linkedin\.com$/, 'Connect'],
  [
    /(^|\.)(github\.com|x\.com|twitter\.com|bsky\.app|instagram\.com|threads\.(net|com)|tiktok\.com|twitch\.tv|dribbble\.com|behance\.net)$/,
    'Follow',
  ],
];

export function callOf(url: string): string | null {
  try {
    const { hostname, pathname } = new URL(url);
    const host = hostname.replace(/^www\./, '');
    if (host === 'github.com' && pathname.startsWith('/sponsors/')) return 'Sponsor';
    // A repository or a post is not an account to follow.
    if (/^(github\.com|x\.com|twitter\.com)$/.test(host) && pathname.split('/').filter(Boolean).length > 1) return null;
    return CALLS.find(([re]) => re.test(host))?.[1] ?? null;
  } catch {
    return null;
  }
}

/** Kinds drawn edge to edge, without the card's padding: pictures and maps. */
const BARE = new Set<ProfileBlockKind>(['heading', 'image', 'map', 'video', 'music', 'stack']);
export const isBare = (kind: ProfileBlockKind) => BARE.has(kind);

/** Whether a widget can go in a stack: not a section title, and stacks do not nest. */
export const stackable = (kind: ProfileBlockKind) => kind !== 'heading' && kind !== 'stack';
export const MAX_STACK = 8;

/** A block of the page by its id, a stacked widget included. */
export function findBlock(blocks: ProfileBlock[], id: string): ProfileBlock | null {
  for (const b of blocks) {
    if (b.id === id) return b;
    const inner = b.items.find((i) => i.id === id);
    if (inner) return inner;
  }
  return null;
}

/** Changes one block, on the page or in a stack. */
export function patchBlock(blocks: ProfileBlock[], id: string, patch: Partial<ProfileBlock>): ProfileBlock[] {
  return blocks.map((b) => {
    if (b.id === id) return { ...b, ...patch };
    if (b.items.some((i) => i.id === id))
      return { ...b, items: b.items.map((i) => (i.id === id ? { ...i, ...patch } : i)) };
    return b;
  });
}

/** A stack left with one widget turns back into that widget, at the stack's size; an empty one goes. */
function tidy(blocks: ProfileBlock[]): ProfileBlock[] {
  return blocks.flatMap((b) => {
    if (b.kind !== 'stack') return [b];
    const [only, ...more] = b.items;
    if (!only) return [];
    return more.length === 0 ? [{ ...only, w: b.w, h: b.h }] : [b];
  });
}

/** Takes a block off the page, or out of its stack. */
export function withoutBlock(blocks: ProfileBlock[], id: string): ProfileBlock[] {
  return tidy(
    blocks
      .filter((b) => b.id !== id)
      .map((b) => (b.items.some((i) => i.id === id) ? { ...b, items: b.items.filter((i) => i.id !== id) } : b)),
  );
}

/**
 * Drops one block onto another, as on an iPhone: onto a stack it joins it, onto a widget the two become a stack of
 * the target's size, in the target's place. `null` when they cannot stack.
 */
export function stackOnto(blocks: ProfileBlock[], draggedId: string, targetId: string): ProfileBlock[] | null {
  const dragged = blocks.find((b) => b.id === draggedId);
  const target = blocks.find((b) => b.id === targetId);
  if (!dragged || !target || dragged === target) return null;
  if (dragged.kind === 'heading' || target.kind === 'heading') return null;
  const incoming = dragged.kind === 'stack' ? dragged.items : [dragged];
  const base = target.kind === 'stack' ? target.items : [target];
  if (base.length + incoming.length > MAX_STACK) return null;
  const stack: ProfileBlock =
    target.kind === 'stack'
      ? { ...target, items: [...base, ...incoming] }
      : newBlock('stack', { w: target.w, h: target.h, items: [...base, ...incoming] });
  return blocks.filter((b) => b.id !== draggedId).map((b) => (b.id === targetId ? stack : b));
}

/** Takes a widget out of its stack, onto the page right after it. */
export function unstack(blocks: ProfileBlock[], itemId: string): ProfileBlock[] {
  const at = blocks.findIndex((b) => b.items.some((i) => i.id === itemId));
  const stack = blocks[at];
  const item = stack?.items.find((i) => i.id === itemId);
  if (!stack || !item) return blocks;
  const next = [...blocks];
  next[at] = { ...stack, items: stack.items.filter((i) => i.id !== itemId) };
  next.splice(at + 1, 0, item);
  return tidy(next);
}

/** `https://open.spotify.com/intl-fr/playlist/…` gives `Playlist`. */
export function spotifyKind(url: string | null): string | null {
  if (!url) return null;
  const match = /open\.spotify\.com\/(?:intl-[a-z-]+\/)?(track|album|playlist|artist|episode|show)\//.exec(url);
  const kind = match?.[1];
  if (!kind) return null;
  return kind === 'show' ? 'Podcast' : kind.charAt(0).toUpperCase() + kind.slice(1);
}

/** A YouTube video's id, from any of its addresses. */
export function youtubeId(url: string | null): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^(www|m)\./, '');
    if (host === 'youtu.be') return u.pathname.slice(1) || null;
    if (host !== 'youtube.com') return null;
    return u.searchParams.get('v') ?? /^\/(?:shorts|embed|live)\/([\w-]+)/.exec(u.pathname)?.[1] ?? null;
  } catch {
    return null;
  }
}

/** A map widget keeps its place as an OpenStreetMap link, which opens the map when clicked. */
export function mapLink(lat: number, lon: number): string {
  const [a, b] = [lat.toFixed(5), lon.toFixed(5)];
  return `https://www.openstreetmap.org/?mlat=${a}&mlon=${b}#map=12/${a}/${b}`;
}

export function coordsOf(url: string | null): { lat: number; lon: number } | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    const lat = Number(u.searchParams.get('mlat'));
    const lon = Number(u.searchParams.get('mlon'));
    if (!u.searchParams.has('mlat') || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    return { lat, lon };
  } catch {
    return null;
  }
}
