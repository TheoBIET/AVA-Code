/**
 * The types and constants the shared components read. The desktop's `lib/api.ts`, `lib/tasks.ts` and
 * `lib/workforce.ts` re-export them, so both apps speak of the same agents, tasks and bots.
 */

export type AgentKind = 'claude' | 'codex' | 'cursor' | 'antigravity' | 'kilo' | 'opencode';

export const AGENT_NAMES: Record<AgentKind, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  cursor: 'Cursor',
  antigravity: 'Antigravity',
  kilo: 'Kilo',
  opencode: 'OpenCode',
};

export type Presence = 'working' | 'waiting' | 'blocked' | 'idle' | 'offline';

export const PRESENCE_LABEL: Record<Presence | 'disabled', string> = {
  working: 'Working',
  waiting: 'Waiting for you',
  blocked: 'Blocked',
  idle: 'Idle',
  offline: 'Offline',
  disabled: 'Off here',
};

/** The dot's colour: tokens only. */
export const PRESENCE_DOT: Record<Presence | 'disabled', string> = {
  working: 'bg-accent',
  waiting: 'bg-warning',
  blocked: 'bg-danger',
  idle: 'bg-faint',
  offline: 'bg-border-strong',
  disabled: 'bg-border-strong',
};

/** The columns of the default workflow. */
export type DefaultStatus =
  | 'backlog'
  | 'draft'
  | 'todo'
  | 'inProgress'
  | 'inTesting'
  | 'inReview'
  | 'waitingForMerge'
  | 'done';

/** A task's column: one of the default eight, or the id of a column of the project's own workflow. */
export type TaskStatus = DefaultStatus | (string & {});

/** What a column means: what the inbox, Home, claims, CI and automations read instead of its name. */
export type ColumnCategory = 'backlog' | 'todo' | 'started' | 'review' | 'done';

export type TaskType = 'epic' | 'feature' | 'bug' | 'chore' | 'improvement';

export type TaskPriority = 'urgent' | 'high' | 'medium' | 'low';

/** What a task can be, the default (feature) first. Icons and colours: `TaskTypeIcon`. */
export const TASK_TYPES: { id: TaskType; label: string }[] = [
  { id: 'feature', label: 'Feature' },
  { id: 'bug', label: 'Bug' },
  { id: 'improvement', label: 'Improvement' },
  { id: 'chore', label: 'Chore' },
  { id: 'epic', label: 'Epic' },
];

/**
 * A bot as its avatar and its mark read it. `emoji` shows when its avatar is `emoji`; `avatar` is a
 * `data:image/…` URL for a picture; anything else is its AVA (`ava`, drawn by the app) or, in the console, a face
 * made from a seed (`<style>:<seed>`, `botFaces.tsx`); `color` is one of the cover colours.
 */
export type BotLook = { id: string; name: string; emoji: string; color: string; avatar?: string; ava?: AvaLook | null };

/** What an agent is doing, as a mark shows it (`AgentMark`'s state): the app draws its AVA to match. */
export type AvaActivity = 'working' | 'waiting' | 'done' | 'stopped' | 'idle';

/** An AVA as the 3D kit's parts, by their ids in its manifest: what a bot or the companion is drawn from. */
export type AvaLook = { body: string; eyes: string; accessories: string[] };
