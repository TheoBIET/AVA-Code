import {
  Activity,
  AtSign,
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

export type BlockGroup = 'Widgets' | 'GitHub' | 'Links' | 'Content' | 'AVA';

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
    group: 'Links',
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
    group: 'Links',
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
    group: 'Links',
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
    group: 'Links',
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

export const GROUPS: BlockGroup[] = ['Widgets', 'GitHub', 'Links', 'Content', 'AVA'];

/** The kinds in the gallery's order. */
export const BLOCK_KINDS: ProfileBlockKind[] = [
  'carousel',
  'level',
  'ring',
  'now',
  'quote',
  'stats',
  'contributions',
  'pinned',
  'activeRepos',
  'languages',
  'orgs',
  'repo',
  'link',
  'links',
  'socials',
  'qr',
  'note',
  'heading',
  'image',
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
