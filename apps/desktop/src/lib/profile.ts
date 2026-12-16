import {
  AtIcon,
  CalendarCheckIcon,
  CalendarDotsIcon,
  ChartBarIcon,
  ChartDonutIcon,
  ChartLineIcon,
  SpeedometerIcon,
  TableIcon,
  CubeIcon,
  HashIcon,
  ListChecksIcon,
  ChatTextIcon,
  ClockIcon,
  CodeIcon,
  CoinsIcon,
  FlameIcon,
  FolderIcon,
  KanbanIcon,
  GaugeIcon,
  ImageIcon,
  LightningIcon,
  LinkIcon,
  ListBulletsIcon,
  MapPinIcon,
  MapTrifoldIcon,
  MedalIcon,
  MonitorPlayIcon,
  MusicNotesIcon,
  NoteIcon,
  PawPrintIcon,
  PulseIcon,
  PushPinIcon,
  QrCodeIcon,
  QuotesIcon,
  RobotIcon,
  RocketIcon,
  SlideshowIcon,
  SquaresFourIcon,
  StackIcon,
  SunIcon,
  TargetIcon,
  TextHIcon,
  TimerIcon,
  TrayIcon,
  TrophyIcon,
  UsersIcon,
} from '@getnothing/icons';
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

import type { IconComponent } from '@/lib/icons';

import type { GitHubProfile, HomeLayout, Profile, ProfileBlock, ProfileBlockKind } from './api';
import { MACHINE } from './platform';

export type BlockGroup =
  | 'Project'
  | 'Monitoring'
  | 'Home'
  | 'Widgets'
  | 'Social'
  | 'GitHub & GitLab'
  | 'Content'
  | 'AVA';

/** The grids that draw blocks: the user's page, Home, and a project's pages. */
export type Surface = 'profile' | 'home' | 'project';

export type BlockSpec = {
  label: string;
  description: string;
  icon: IconComponent;
  group: BlockGroup;
  /** Size when added. */
  w: number;
  h: number;
  /** The sizes the widget is drawn well at, as [columns, rows]; the switcher and the resize handle snap to them. */
  sizes: [number, number][];
  /** Only once on a page: the GitHub summaries. */
  single?: boolean;
  /**
   * Only on this grid; the page and Home when absent (a project's page takes `PAGE_KINDS`). Home's own widgets read the
   * running agents and what needs you, a project's its tasks.
   */
  only?: Surface;
};

/** Every kind of block, in the order the "Add a block" gallery lists them. */
export const BLOCKS: Record<ProfileBlockKind, BlockSpec> = {
  carousel: {
    label: 'Carousel',
    description: 'Your pinned repositories, or pictures with captions, one at a time.',
    icon: SlideshowIcon,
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
    description: 'Your level in AVA: experience, the next badge and the streak.',
    icon: TrophyIcon,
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
    icon: TargetIcon,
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
    icon: LightningIcon,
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
    icon: QuotesIcon,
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
    icon: StackIcon,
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
    icon: MusicNotesIcon,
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
    icon: MonitorPlayIcon,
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
    icon: ChatTextIcon,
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
    icon: CalendarCheckIcon,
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
    icon: MapTrifoldIcon,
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
    label: 'Account numbers',
    description: 'Followers, stars, repositories, contributions and streak, from GitHub or GitLab.',
    icon: ChartBarIcon,
    group: 'GitHub & GitLab',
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
    description: 'A year of contributions, day by day, as on GitHub or GitLab.',
    icon: PulseIcon,
    group: 'GitHub & GitLab',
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
    description: 'The repositories pinned on GitHub, else the most starred (on GitLab, the most starred).',
    icon: PushPinIcon,
    group: 'GitHub & GitLab',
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
    icon: FolderIcon,
    group: 'GitHub & GitLab',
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
    icon: CodeIcon,
    group: 'GitHub & GitLab',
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
    description: 'The GitHub organizations or GitLab groups you belong to.',
    icon: UsersIcon,
    group: 'GitHub & GitLab',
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
    icon: FolderIcon,
    group: 'GitHub & GitLab',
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
    icon: LinkIcon,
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
    icon: ListBulletsIcon,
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
    description: 'Your accounts from GitHub or GitLab, plus any you add.',
    icon: AtIcon,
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
    description: 'A code to scan for your GitHub or GitLab page, or any link.',
    icon: QrCodeIcon,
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
    icon: NoteIcon,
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
    icon: TextHIcon,
    group: 'Content',
    w: 4,
    h: 1,
    sizes: [[4, 1]],
  },
  image: {
    label: 'Image',
    description: 'A picture by its address, with a caption and a link.',
    icon: ImageIcon,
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
    icon: MapPinIcon,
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
    icon: SquaresFourIcon,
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
    icon: TimerIcon,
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
  streak: {
    label: 'Streak',
    description: 'Days in a row with at least a quarter of an hour of work.',
    icon: FlameIcon,
    group: 'AVA',
    w: 1,
    h: 1,
    single: true,
    sizes: [
      [1, 1],
      [2, 1],
    ],
  },
  heatmap: {
    label: 'Your year',
    description: 'Twelve months of work in AVA, a square a day.',
    icon: CalendarDotsIcon,
    group: 'AVA',
    w: 4,
    h: 1,
    single: true,
    sizes: [
      [3, 1],
      [4, 1],
      [6, 1],
      [4, 2],
    ],
  },
  badges: {
    label: 'Achievements',
    description: 'The badges earned, and how close the next ones are.',
    icon: MedalIcon,
    group: 'AVA',
    w: 6,
    h: 1,
    single: true,
    sizes: [
      [2, 1],
      [2, 2],
      [3, 1],
      [4, 1],
      [6, 1],
    ],
  },
  hours: {
    label: 'Time of day',
    description: 'When your hours happen, hour by hour.',
    icon: ClockIcon,
    group: 'AVA',
    w: 2,
    h: 1,
    single: true,
    sizes: [
      [2, 1],
      [3, 1],
      [2, 2],
    ],
  },
  shipped: {
    label: 'Tasks shipped',
    description: 'Tasks moved to Done this week, day by day.',
    icon: RocketIcon,
    group: 'AVA',
    w: 1,
    h: 1,
    single: true,
    sizes: [
      [1, 1],
      [2, 1],
      [2, 2],
    ],
  },
  codeLanguages: {
    label: 'Languages you edit',
    description: 'The languages of the files you open in the Code tab, this week.',
    icon: CodeIcon,
    group: 'AVA',
    w: 2,
    h: 1,
    single: true,
    sizes: [
      [2, 1],
      [3, 1],
      [2, 2],
    ],
  },
  greeting: {
    label: 'Greeting',
    description: 'Your day in a sentence, and the one thing to do next.',
    icon: SunIcon,
    group: 'Home',
    w: 4,
    h: 1,
    single: true,
    only: 'home',
    sizes: [
      [3, 1],
      [4, 1],
      [6, 1],
    ],
  },
  today: {
    label: 'Today',
    description: 'Today’s time against your daily goal, as a ring that closes.',
    icon: GaugeIcon,
    group: 'Home',
    w: 2,
    h: 2,
    single: true,
    only: 'home',
    sizes: [
      [1, 1],
      [2, 1],
      [2, 2],
    ],
  },
  agents: {
    label: 'Agents at work',
    description: `The agents running on this ${MACHINE}: where, and what they do now.`,
    icon: RobotIcon,
    group: 'Home',
    w: 4,
    h: 1,
    single: true,
    only: 'home',
    sizes: [
      [2, 1],
      [3, 1],
      [4, 1],
      [6, 1],
      [2, 2],
      [4, 2],
    ],
  },
  needs: {
    label: 'Needs you',
    description: 'An agent’s question, a review, a task past its date.',
    icon: TrayIcon,
    group: 'Home',
    w: 3,
    h: 2,
    single: true,
    only: 'home',
    sizes: [
      [2, 1],
      [3, 1],
      [2, 2],
      [3, 2],
      [4, 2],
    ],
  },
  inflight: {
    label: 'Projects in flight',
    description: 'Each project’s open work and its last two weeks.',
    icon: KanbanIcon,
    group: 'Home',
    w: 3,
    h: 2,
    single: true,
    only: 'home',
    sizes: [
      [2, 2],
      [3, 2],
      [4, 2],
      [3, 1],
      [6, 2],
    ],
  },
  activity: {
    label: 'Coding activity',
    description: 'Your time a day, stacked by project, over 7 or 30 days.',
    icon: ChartBarIcon,
    group: 'Home',
    w: 4,
    h: 2,
    single: true,
    only: 'home',
    sizes: [
      [3, 2],
      [4, 2],
      [6, 2],
    ],
  },
  usage: {
    label: 'Agents’ usage',
    description: 'What Claude Code and Codex would have cost on the API.',
    icon: CoinsIcon,
    group: 'Home',
    w: 2,
    h: 2,
    single: true,
    only: 'home',
    sizes: [
      [2, 1],
      [2, 2],
      [3, 2],
    ],
  },
  companion: {
    label: 'Companion',
    description: 'Your pet, the agents’ mood, and your time together.',
    icon: PawPrintIcon,
    group: 'Home',
    w: 2,
    h: 1,
    single: true,
    only: 'home',
    sizes: [
      [1, 1],
      [2, 1],
    ],
  },
  taskList: {
    label: 'Tasks',
    description: 'The tasks that pass a filter: status, type, priority, service, tag, assignee.',
    icon: ListChecksIcon,
    group: 'Project',
    w: 3,
    h: 2,
    only: 'project',
    sizes: [
      [2, 1],
      [2, 2],
      [3, 2],
      [4, 2],
      [6, 2],
      [3, 3],
      [6, 3],
    ],
  },
  taskChart: {
    label: 'Chart',
    description: 'Tasks or points by status, service, assignee, tag or week done, as bars or a donut.',
    icon: ChartDonutIcon,
    group: 'Project',
    w: 3,
    h: 2,
    only: 'project',
    sizes: [
      [2, 2],
      [3, 2],
      [4, 2],
      [6, 2],
      [3, 1],
      [4, 1],
    ],
  },
  taskCount: {
    label: 'Count',
    description: 'How many tasks pass a filter, or their points.',
    icon: HashIcon,
    group: 'Project',
    w: 1,
    h: 1,
    only: 'project',
    sizes: [
      [1, 1],
      [2, 1],
    ],
  },
  services: {
    label: 'Services',
    description: 'Each service: its repository, its open work and the checks of its pull or merge requests.',
    icon: CubeIcon,
    group: 'Project',
    w: 3,
    h: 2,
    single: true,
    only: 'project',
    sizes: [
      [2, 2],
      [3, 2],
      [4, 2],
      [6, 2],
      [3, 3],
      [6, 3],
    ],
  },
  metricSeries: {
    label: 'Time series',
    description: 'The project’s metrics over time, a line a series, from its metrics source (PromQL).',
    icon: ChartLineIcon,
    group: 'Monitoring',
    w: 3,
    h: 2,
    only: 'project',
    sizes: [
      [2, 1],
      [3, 1],
      [2, 2],
      [3, 2],
      [4, 2],
      [6, 2],
      [6, 3],
    ],
  },
  metricStat: {
    label: 'Stat',
    description: 'One number from a query, coloured by its thresholds, with its trend.',
    icon: PulseIcon,
    group: 'Monitoring',
    w: 1,
    h: 1,
    only: 'project',
    sizes: [
      [1, 1],
      [2, 1],
    ],
  },
  metricGauge: {
    label: 'Gauge',
    description: 'A value on an arc from its min to its max, coloured by its thresholds.',
    icon: SpeedometerIcon,
    group: 'Monitoring',
    w: 1,
    h: 1,
    only: 'project',
    sizes: [
      [1, 1],
      [2, 1],
      [2, 2],
    ],
  },
  metricTable: {
    label: 'Table',
    description: 'A query’s series now, a row each with their labels and value.',
    icon: TableIcon,
    group: 'Monitoring',
    w: 3,
    h: 2,
    only: 'project',
    sizes: [
      [2, 2],
      [3, 2],
      [4, 2],
      [6, 2],
      [3, 3],
      [6, 3],
    ],
  },
};

export const GROUPS: BlockGroup[] = [
  'Project',
  'Monitoring',
  'Home',
  'Widgets',
  'AVA',
  'GitHub & GitLab',
  'Content',
  'Social',
];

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
  'streak',
  'heatmap',
  'badges',
  'hours',
  'shipped',
  'codeLanguages',
  'greeting',
  'today',
  'agents',
  'needs',
  'inflight',
  'activity',
  'usage',
  'companion',
];

/**
 * What a project's page holds, in its gallery's order (mirrors `profile.rs`): its task blocks and services, the content
 * blocks, and Home's widgets that read the time and tasks of the projects they are given (a page gives its own).
 */
export const PAGE_KINDS: ProfileBlockKind[] = [
  'taskList',
  'taskChart',
  'taskCount',
  'services',
  'metricSeries',
  'metricStat',
  'metricGauge',
  'metricTable',
  'note',
  'heading',
  'link',
  'links',
  'image',
  'quote',
  'repo',
  'activity',
  'shipped',
  'heatmap',
  'hours',
  'codeLanguages',
  'time',
];

/** The kinds a grid can hold, in the gallery's order: Home's own first on Home. */
export function kindsFor(surface: Surface): ProfileBlockKind[] {
  if (surface === 'project') return PAGE_KINDS;
  const allowed = BLOCK_KINDS.filter((k) => (BLOCKS[k].only ?? surface) === surface);
  if (surface === 'profile') return allowed;
  return [...allowed.filter((k) => BLOCKS[k].only === 'home'), ...allowed.filter((k) => BLOCKS[k].only !== 'home')];
}

/** The gallery's tabs on a grid: Home's own group only on Home, a project's only on its pages. */
export const groupsFor = (surface: Surface): BlockGroup[] => {
  const kinds = kindsFor(surface);
  return GROUPS.filter((g) => kinds.some((k) => BLOCKS[k].group === g));
};

/** A page nobody has written yet: GitHub's data in the default layout. */
export const EMPTY_PROFILE: Profile = {
  name: null,
  headline: null,
  bio: null,
  location: null,
  cover: null,
  accent: null,
  layout: 'split',
  columns: 4,
  cards: 'outline',
  blocks: null,
};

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

/**
 * The morning's dashboard on six columns: the day and its goal first, then the agents and what waits for you, the
 * projects, where the time went, and the game. Dense packing fills each row.
 */
export function defaultHomeBlocks(): ProfileBlock[] {
  const at = (kind: ProfileBlockKind, w: number, h: number) => newBlock(kind, { id: kind, w, h });
  return [
    at('greeting', 4, 1),
    at('today', 2, 2),
    at('streak', 1, 1),
    at('level', 2, 1),
    at('shipped', 1, 1),
    at('agents', 6, 1),
    at('needs', 3, 2),
    at('inflight', 3, 2),
    at('activity', 4, 2),
    at('usage', 2, 2),
    at('heatmap', 4, 1),
    at('companion', 2, 1),
    at('badges', 4, 1),
    at('hours', 2, 1),
  ];
}

export function homeBlocksOf(layout: HomeLayout): ProfileBlock[] {
  return layout.blocks ?? defaultHomeBlocks();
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

export function filledHome(layout: HomeLayout): HomeLayout {
  return { ...layout, blocks: layout.blocks ? layout.blocks.map(filled) : layout.blocks };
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

/** The social links the account knows: its socials, the website and X/Twitter, then its GitHub or GitLab page. */
export function githubSocials(gh: GitHubProfile): { label: string; url: string }[] {
  const links = [
    { label: siteOf(gh), url: gh.url },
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

/** Kinds drawn on the ground, without a card: a section title, Home's greeting. */
const CARDLESS = new Set<ProfileBlockKind>(['heading', 'greeting']);
export const isCardless = (kind: ProfileBlockKind) => CARDLESS.has(kind);

/** Kinds drawn edge to edge, without the card's padding: pictures and maps. */
const BARE = new Set<ProfileBlockKind>([
  'heading',
  'image',
  'map',
  'video',
  'music',
  'stack',
  'greeting',
  // Lists drawn edge to edge, their rows' hover reaching the card's sides.
  'agents',
  'needs',
  'inflight',
  'taskList',
  'services',
  'metricTable',
]);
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

/**
 * The account the page's account blocks read: the primary one's (GitHub's, or a GitLab's through
 * `gitlab_profile.rs`, in the same shape). Without one named, GitHub's when it is linked, else the first linked GitLab
 * account's. Fails as GitHub does when neither is linked.
 */
export async function accountProfile(
  account?: { forge: 'github' | 'gitlab'; host: string } | null,
): Promise<GitHubProfile> {
  // Loaded when called: the sample data the browser backend loads with `api` take their blocks from this module.
  const { api } = await import('./api');
  if (account?.forge === 'gitlab') return api.gitLabProfile(account.host);
  if (account?.forge === 'github') return api.gitHubProfile();
  try {
    return await api.gitHubProfile();
  } catch (e) {
    if (!String(e).includes('Connect your GitHub account')) throw e;
    const accounts = await api.gitLabAccounts().catch(() => []);
    if (accounts.length === 0) throw e;
    return api.gitLabProfile(accounts[0]?.host);
  }
}

/** Whether a profile read before is the given account's: the same site and login. */
export function profileOf(
  gh: Pick<GitHubProfile, 'provider' | 'login'> | null | undefined,
  account: { forge: 'github' | 'gitlab'; login: string } | null | undefined,
): boolean {
  if (!gh || !account) return false;
  return (
    (gh.provider === 'gitlab') === (account.forge === 'gitlab') &&
    gh.login.toLowerCase() === account.login.toLowerCase()
  );
}

/** Where the page's data comes from, for its words: "GitHub" or "GitLab". */
export const siteOf = (gh: Pick<GitHubProfile, 'provider'> | null | undefined): 'GitHub' | 'GitLab' =>
  gh?.provider === 'gitlab' ? 'GitLab' : 'GitHub';
