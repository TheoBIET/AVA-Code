/**
 * Gitmoji, AVA Code's commit convention: an emoji, then a short message. The list comes from gitmoji.dev (MIT, by
 * Carlos Cuesta); the examples are AVA's.
 */
export const GITMOJI_SITE = 'https://gitmoji.dev/';

/** The skill the commit rules come from, as skills.sh names it: owner/repo/skill. */
export const DEFAULT_COMMIT_SKILL = 'TheoBIET/skills/gitmoji';

export const COMMIT_SKILL_KEY = 'commits.skill';
export const COMMIT_AGENT_KEY = 'commits.agent';
export const COMMIT_MODEL_KEY = 'commits.model';
export const COMMIT_PROMPT_KEY = 'commits.prompt';

export const DEFAULT_COMMIT_PROMPT = `Write the commit message for the changes below, following the rules.

- Say what the change does and, when it is not obvious, why: not how the code looks.
- One subject line; a body only when the subject cannot carry the why.`;

/** The model from settings, else Claude Code's fastest (enough for a message or an inline edit), else the agent's own. */
/** The agent that writes commit messages and answers Ctrl+K (`commits.agent`): Claude Code, Codex or Cursor. */
export type QuickAgent = 'claude' | 'codex' | 'cursor';

export function quickAgent(value: unknown): QuickAgent {
  return value === 'codex' || value === 'cursor' ? value : 'claude';
}

export function quickModel(agent: QuickAgent, model: unknown): string | null {
  if (typeof model === 'string' && model.trim()) return model;
  return agent === 'claude' ? 'haiku' : null;
}

export type Gitmoji = {
  emoji: string;
  code: string;
  description: string;
  example: string;
  /** The version a change of this kind bumps, if any. */
  semver: 'major' | 'minor' | 'patch' | null;
};

export const GITMOJIS: Gitmoji[] = [
  {
    emoji: '🎨',
    code: ':art:',
    description: 'Improve structure / format of the code',
    example: 'reorder imports in the checkout module',
    semver: null,
  },
  {
    emoji: '⚡️',
    code: ':zap:',
    description: 'Improve performance',
    example: 'cache the project list between renders',
    semver: 'patch',
  },
  {
    emoji: '🔥',
    code: ':fire:',
    description: 'Remove code or files',
    example: 'remove the old onboarding screens',
    semver: null,
  },
  {
    emoji: '🐛',
    code: ':bug:',
    description: 'Fix a bug',
    example: 'fix the total when a coupon is removed',
    semver: 'patch',
  },
  {
    emoji: '🚑️',
    code: ':ambulance:',
    description: 'Critical hotfix',
    example: 'restore login after the token change',
    semver: 'patch',
  },
  {
    emoji: '✨',
    code: ':sparkles:',
    description: 'Introduce new features',
    example: 'add a gitmoji picker to the commit box',
    semver: 'minor',
  },
  {
    emoji: '📝',
    code: ':memo:',
    description: 'Add or update documentation',
    example: 'document the release steps',
    semver: null,
  },
  { emoji: '🚀', code: ':rocket:', description: 'Deploy stuff', example: 'deploy the docs site', semver: null },
  {
    emoji: '💄',
    code: ':lipstick:',
    description: 'Add or update the UI and style files',
    example: 'round the task cards corners',
    semver: 'patch',
  },
  { emoji: '🎉', code: ':tada:', description: 'Begin a project', example: 'begin the project', semver: null },
  {
    emoji: '✅',
    code: ':white_check_mark:',
    description: 'Add, update, or pass tests',
    example: 'cover refunds with tests',
    semver: null,
  },
  {
    emoji: '🔒️',
    code: ':lock:',
    description: 'Fix security or privacy issues',
    example: 'stop logging access tokens',
    semver: 'patch',
  },
  {
    emoji: '🔐',
    code: ':closed_lock_with_key:',
    description: 'Add or update secrets',
    example: 'rotate the signing key',
    semver: null,
  },
  { emoji: '🔖', code: ':bookmark:', description: 'Release / Version tags', example: 'release 0.2.0', semver: null },
  {
    emoji: '🚨',
    code: ':rotating_light:',
    description: 'Fix compiler / linter warnings',
    example: 'fix clippy warnings in the store',
    semver: null,
  },
  {
    emoji: '🚧',
    code: ':construction:',
    description: 'Work in progress',
    example: 'start the Hermes home page',
    semver: null,
  },
  {
    emoji: '💚',
    code: ':green_heart:',
    description: 'Fix CI Build',
    example: 'fix the macOS build in CI',
    semver: null,
  },
  {
    emoji: '⬇️',
    code: ':arrow_down:',
    description: 'Downgrade dependencies',
    example: 'downgrade vite to 6.3',
    semver: 'patch',
  },
  {
    emoji: '⬆️',
    code: ':arrow_up:',
    description: 'Upgrade dependencies',
    example: 'upgrade tauri to 2.6',
    semver: 'patch',
  },
  {
    emoji: '📌',
    code: ':pushpin:',
    description: 'Pin dependencies to specific versions',
    example: 'pin recharts to 3.11.3',
    semver: 'patch',
  },
  {
    emoji: '👷',
    code: ':construction_worker:',
    description: 'Add or update CI build system',
    example: 'add a release workflow',
    semver: null,
  },
  {
    emoji: '📈',
    code: ':chart_with_upwards_trend:',
    description: 'Add or update analytics or track code',
    example: 'track commits generated by agents',
    semver: 'patch',
  },
  { emoji: '♻️', code: ':recycle:', description: 'Refactor code', example: 'extract the docker helpers', semver: null },
  { emoji: '➕', code: ':heavy_plus_sign:', description: 'Add a dependency', example: 'add recharts', semver: 'patch' },
  {
    emoji: '➖',
    code: ':heavy_minus_sign:',
    description: 'Remove a dependency',
    example: 'remove lodash',
    semver: 'patch',
  },
  {
    emoji: '🔧',
    code: ':wrench:',
    description: 'Add or update configuration files',
    example: 'enable strict mode in tsconfig',
    semver: 'patch',
  },
  {
    emoji: '🔨',
    code: ':hammer:',
    description: 'Add or update development scripts',
    example: 'add a bump script',
    semver: null,
  },
  {
    emoji: '🌐',
    code: ':globe_with_meridians:',
    description: 'Internationalization and localization',
    example: 'translate the settings into French',
    semver: 'patch',
  },
  { emoji: '✏️', code: ':pencil2:', description: 'Fix typos', example: 'fix a typo in the README', semver: 'patch' },
  {
    emoji: '💩',
    code: ':poop:',
    description: 'Write bad code that needs to be improved',
    example: 'hardcode the port for now',
    semver: null,
  },
  { emoji: '⏪️', code: ':rewind:', description: 'Revert changes', example: 'revert the new sidebar', semver: 'patch' },
  {
    emoji: '🔀',
    code: ':twisted_rightwards_arrows:',
    description: 'Merge branches',
    example: 'merge main into feat/sessions',
    semver: null,
  },
  {
    emoji: '📦️',
    code: ':package:',
    description: 'Add or update compiled files or packages',
    example: 'rebuild the icon font',
    semver: 'patch',
  },
  {
    emoji: '👽️',
    code: ':alien:',
    description: 'Update code due to external API changes',
    example: 'follow the new GitHub search API',
    semver: 'patch',
  },
  {
    emoji: '🚚',
    code: ':truck:',
    description: 'Move or rename resources (e.g.: files, paths, routes)',
    example: 'move the charts into components/usage',
    semver: null,
  },
  {
    emoji: '📄',
    code: ':page_facing_up:',
    description: 'Add or update license',
    example: 'add the MIT license',
    semver: null,
  },
  {
    emoji: '💥',
    code: ':boom:',
    description: 'Introduce breaking changes',
    example: 'drop the v1 settings format',
    semver: 'major',
  },
  { emoji: '🍱', code: ':bento:', description: 'Add or update assets', example: 'add the app icons', semver: 'patch' },
  {
    emoji: '♿️',
    code: ':wheelchair:',
    description: 'Improve accessibility',
    example: 'label the icon-only buttons',
    semver: 'patch',
  },
  {
    emoji: '💡',
    code: ':bulb:',
    description: 'Add or update comments in source code',
    example: 'explain the retry delay',
    semver: null,
  },
  { emoji: '🍻', code: ':beers:', description: 'Write code drunkenly', example: 'try a rainbow theme', semver: null },
  {
    emoji: '💬',
    code: ':speech_balloon:',
    description: 'Add or update text and literals',
    example: 'reword the empty board message',
    semver: 'patch',
  },
  {
    emoji: '🗃️',
    code: ':card_file_box:',
    description: 'Perform database related changes',
    example: 'add a tasks table',
    semver: 'patch',
  },
  {
    emoji: '🔊',
    code: ':loud_sound:',
    description: 'Add or update logs',
    example: 'log Discord connection errors',
    semver: null,
  },
  { emoji: '🔇', code: ':mute:', description: 'Remove logs', example: 'remove the debug logs', semver: null },
  {
    emoji: '👥',
    code: ':busts_in_silhouette:',
    description: 'Add or update contributor(s)',
    example: 'add the contributors list',
    semver: null,
  },
  {
    emoji: '🚸',
    code: ':children_crossing:',
    description: 'Improve user experience / usability',
    example: 'keep the filter when switching tabs',
    semver: 'patch',
  },
  {
    emoji: '🏗️',
    code: ':building_construction:',
    description: 'Make architectural changes',
    example: 'split the backend into modules',
    semver: null,
  },
  {
    emoji: '📱',
    code: ':iphone:',
    description: 'Work on responsive design',
    example: 'stack the overview cards on narrow windows',
    semver: 'patch',
  },
  {
    emoji: '🤡',
    code: ':clown_face:',
    description: 'Mock things',
    example: 'mock the GitHub API in the browser backend',
    semver: null,
  },
  {
    emoji: '🥚',
    code: ':egg:',
    description: 'Add or update an easter egg',
    example: 'add a konami code theme',
    semver: 'patch',
  },
  {
    emoji: '🙈',
    code: ':see_no_evil:',
    description: 'Add or update a .gitignore file',
    example: 'ignore the .notes folder',
    semver: null,
  },
  {
    emoji: '📸',
    code: ':camera_flash:',
    description: 'Add or update snapshots',
    example: 'update the board snapshots',
    semver: null,
  },
  {
    emoji: '⚗️',
    code: ':alembic:',
    description: 'Perform experiments',
    example: 'try a canvas renderer for the graph',
    semver: 'patch',
  },
  {
    emoji: '🔍️',
    code: ':mag:',
    description: 'Improve SEO',
    example: 'add meta descriptions to the site',
    semver: 'patch',
  },
  {
    emoji: '🏷️',
    code: ':label:',
    description: 'Add or update types',
    example: 'type the docker stats',
    semver: 'patch',
  },
  {
    emoji: '🌱',
    code: ':seedling:',
    description: 'Add or update seed files',
    example: 'seed sample projects',
    semver: null,
  },
  {
    emoji: '🚩',
    code: ':triangular_flag_on_post:',
    description: 'Add, update, or remove feature flags',
    example: 'hide the Hermes home behind a flag',
    semver: 'patch',
  },
  {
    emoji: '🥅',
    code: ':goal_net:',
    description: 'Catch errors',
    example: 'catch a missing gh binary',
    semver: 'patch',
  },
  {
    emoji: '💫',
    code: ':dizzy:',
    description: 'Add or update animations and transitions',
    example: 'animate the picker opening',
    semver: 'patch',
  },
  {
    emoji: '🗑️',
    code: ':wastebasket:',
    description: 'Deprecate code that needs to be cleaned up',
    example: 'deprecate the old settings keys',
    semver: 'patch',
  },
  {
    emoji: '🛂',
    code: ':passport_control:',
    description: 'Work on code related to authorization, roles and permissions',
    example: 'limit merges to the project owner',
    semver: 'patch',
  },
  {
    emoji: '🩹',
    code: ':adhesive_bandage:',
    description: 'Simple fix for a non-critical issue',
    example: 'align the status bar items',
    semver: 'patch',
  },
  {
    emoji: '🧐',
    code: ':monocle_face:',
    description: 'Data exploration/inspection',
    example: 'inspect the usage logs',
    semver: null,
  },
  {
    emoji: '⚰️',
    code: ':coffin:',
    description: 'Remove dead code',
    example: 'remove the unused helpers',
    semver: null,
  },
  {
    emoji: '🧪',
    code: ':test_tube:',
    description: 'Add a failing test',
    example: 'add a failing test for empty diffs',
    semver: null,
  },
  {
    emoji: '👔',
    code: ':necktie:',
    description: 'Add or update business logic',
    example: 'compute the cost per task',
    semver: 'patch',
  },
  {
    emoji: '🩺',
    code: ':stethoscope:',
    description: 'Add or update healthcheck',
    example: 'add a health check to the API',
    semver: null,
  },
  {
    emoji: '🧱',
    code: ':bricks:',
    description: 'Infrastructure related changes',
    example: 'add a Hermes container',
    semver: null,
  },
  {
    emoji: '🧑‍💻',
    code: ':technologist:',
    description: 'Improve developer experience',
    example: 'add a dev:web script',
    semver: null,
  },
  {
    emoji: '💸',
    code: ':money_with_wings:',
    description: 'Add sponsorships or money related infrastructure',
    example: 'add a GitHub Sponsors link',
    semver: null,
  },
  {
    emoji: '🧵',
    code: ':thread:',
    description: 'Add or update code related to multithreading or concurrency',
    example: 'poll docker stats on a worker thread',
    semver: null,
  },
  {
    emoji: '🦺',
    code: ':safety_vest:',
    description: 'Add or update code related to validation',
    example: 'validate the icon colour',
    semver: null,
  },
  {
    emoji: '✈️',
    code: ':airplane:',
    description: 'Improve offline support',
    example: 'keep the last README offline',
    semver: null,
  },
  {
    emoji: '🦖',
    code: ':t-rex:',
    description: 'Code that adds backwards compatibility',
    example: 'read the old task statuses',
    semver: null,
  },
];
