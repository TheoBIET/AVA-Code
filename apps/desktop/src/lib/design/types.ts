// The canvas and the design server as the backend sends them (`src-tauri/src/design/{canvas,edit,layout,open,server}.rs`):
// the same camelCase names, an absent `Option` is a missing field.

/** The canvas colour: AVA's own window colour, a light or dark grey, or a custom `#rrggbb`. */
export type Background = 'auto' | 'light' | 'dark' | `#${string}`;

/** The two greys the canvas offers besides AVA's own colour. */
export const BACKGROUNDS = { light: '#e7e7ea', dark: '#26272b' } as const;

export type Section = {
  id: string;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  hidden?: boolean;
  locked?: boolean;
};

/** A live route of the running app, shown at a viewport size. */
export type Frame = {
  id: string;
  name: string;
  /** A path of the app: `/checkout?step=2`. */
  url: string;
  x: number;
  y: number;
  width: number;
  height: number;
  z: number;
  section?: string;
  /** A variant's label: A, B, C. */
  variant?: string;
  /** The main frame this one shows at another size (same URL). */
  twinOf?: string;
  /** Shown as an installed app (a PWA opened from the home screen), not in a browser. */
  installed?: boolean;
  hidden?: boolean;
  locked?: boolean;
};

export type ImageRef = {
  id: string;
  name: string;
  /** Below the root: `.ava/design/assets/<name>.<ext>`. */
  file: string;
  x: number;
  y: number;
  width: number;
  height: number;
  z: number;
  section?: string;
  hidden?: boolean;
  locked?: boolean;
};

export type Page = { id: string; name: string; sections: Section[]; frames: Frame[]; images: ImageRef[] };

export type AnchorRect = { x: number; y: number; width: number; height: number };

/** What a comment points at in the page: the element's facts, its box in document coordinates. */
export type Anchor = { path: string; component?: string; owners: string[]; text?: string; rect: AnchorRect };

export type Reply = { id: string; author: string; body: string; at: number };

export type Comment = {
  id: string;
  frame: string;
  anchor?: Anchor;
  /** Below the root: `.ava/design/captures/<name>.png`. */
  capture?: string;
  author: string;
  body: string;
  /** Milliseconds since the Unix epoch. */
  at: number;
  replies: Reply[];
  resolved?: boolean;
};

/** A before/after pair of captures that proves a change. */
export type Proof = {
  id: string;
  frame: string;
  path?: string;
  before: string;
  after?: string;
  task?: string;
  comment?: string;
  author: string;
  at: number;
};

export type Canvas = {
  version: number;
  background: Background;
  pages: Page[];
  /** Section id to the frame picked in it. */
  picks: Record<string, string>;
  comments: Comment[];
  proofs: Proof[];
};

/** What the UI shows of an open canvas; also the payload of `ava://design-canvas`. */
export type CanvasState = {
  root: string;
  /** The canvas file's absolute path. */
  file: string;
  exists: boolean;
  /** Grows with every change of this root's canvas: an older state than the one shown is stale. */
  revision: number;
  canvas: Canvas;
  broken: string | null;
  canUndo: boolean;
  canRedo: boolean;
  /** Who made the batch that produced this state; null when none did (the canvas was opened). */
  author: string | null;
  label: string | null;
  touched: string[];
};

export type HistoryItem = { author: string; label: string; at: number; undone: boolean };

export type SectionPatch = Partial<Pick<Section, 'name' | 'x' | 'y' | 'width' | 'height' | 'hidden' | 'locked'>>;

/** `null` clears `section` or `variant`; an absent field is left alone. */
export type FramePatch = Partial<
  Pick<Frame, 'name' | 'url' | 'x' | 'y' | 'width' | 'height' | 'z' | 'hidden' | 'locked' | 'installed'> & {
    section: string | null;
    variant: string | null;
  }
>;

export type ImagePatch = Partial<
  Pick<ImageRef, 'name' | 'x' | 'y' | 'width' | 'height' | 'z' | 'hidden' | 'locked'> & { section: string | null }
>;

/** One edit of a batch; a batch applies all-or-nothing. */
export type Change =
  | { op: 'addPage'; page: Page }
  | { op: 'updatePage'; id: string; name: string }
  | { op: 'removePage'; id: string }
  | { op: 'addSection'; page: string; section: Section }
  | { op: 'updateSection'; id: string; set: SectionPatch }
  | { op: 'removeSection'; id: string }
  | { op: 'addFrame'; page: string; frame: Frame }
  | { op: 'updateFrame'; id: string; set: FramePatch }
  | { op: 'removeFrame'; id: string }
  | { op: 'addImage'; page: string; image: ImageRef }
  | { op: 'updateImage'; id: string; set: ImagePatch }
  | { op: 'removeImage'; id: string }
  | { op: 'setPick'; section: string; frame: string | null }
  | { op: 'addComment'; comment: Comment }
  | { op: 'replyComment'; id: string; reply: Reply }
  | { op: 'resolveComment'; id: string; resolved: boolean }
  | { op: 'removeComment'; id: string }
  | { op: 'addProof'; proof: Proof }
  | { op: 'updateProof'; id: string; after: string | null; task: string | null }
  | { op: 'setBackground'; background: Background };

export type PresetId = 'desktop' | 'laptop' | 'tablet' | 'phone';

export const PRESETS: Record<PresetId, { name: string; width: number; height: number }> = {
  desktop: { name: 'Desktop', width: 1440, height: 900 },
  laptop: { name: 'Laptop', width: 1280, height: 800 },
  tablet: { name: 'Tablet', width: 834, height: 1194 },
  phone: { name: 'Phone', width: 390, height: 844 },
};

export const DEFAULT_PRESET: PresetId = 'desktop';

/** A frame to add (`design_frame_add`): only the URL is needed; the rest defaults to the Desktop and Phone pair. */
export type NewFrame = {
  page?: string | null;
  name?: string | null;
  url: string;
  preset?: PresetId | null;
  width?: number | null;
  height?: number | null;
  section?: string | null;
  variant?: string | null;
  /** The twin's preset, or `'none'`; absent picks one from the width. */
  twin?: PresetId | 'none' | null;
  x?: number | null;
  y?: number | null;
};

export type ServerState = 'stopped' | 'starting' | 'running' | 'exited';

/** A design server: the project's dev server run in a session terminal, framed through AVA's proxy. */
export type ServerStatus = {
  state: ServerState;
  /** The folder it serves (a session's worktree, or the main copy). */
  folder: string;
  command: string;
  /** Where the dev server answers: `http://localhost:3000`. */
  upstream: string | null;
  /** Where frames load it: the proxy's `http://127.0.0.1:<port>`; it changes when the server restarts. */
  proxy: string | null;
  terminal: number | null;
  /** The last 40 lines of its output. */
  log: string[];
  error: string | null;
  exitCode: number | null;
};

/** How the project's dev server starts, kept in `ava.json`. */
export type DesignServerConfig = {
  command: string;
  /** The folder it runs in, below the session's; empty is the folder itself. */
  dir: string;
  /** Where it answers, when its log does not say. */
  url?: string | null;
};

/** The frame a capture asks for, as the backend's canvas has it: the page and the viewport to load it at. */
/** An element picked in a page, as finding its code takes: it and those it is in, outwards. */
export type Picked = {
  trail: { tag: string; classes: string[] }[];
  names: string[];
  text: string | null;
  /** How many of `names` it is the outermost element of. */
  root: number;
};

/** Where an element's text is written: in its JSX, or in a file of translations. */
export type TextPlace = { file: string; hash: string; start: number; value: string };

/** Where an element is written in the project's code (`design/source.rs`). */
export type SourcePlace = {
  file: string;
  line: number;
  start: number;
  hash: string;
  name: string;
  component: string | null;
  /** How many times the code uses that component. */
  uses: number;
  /** The classes it always has. */
  classes: string[];
  editable: boolean;
  /** A use of this component (its own classes put together elsewhere): a change is written on this use only. */
  instance: string | null;
  text: TextPlace | null;
};

export type SourceWrite =
  | { kind: 'classes'; edit: { remove: string[]; add: string[] } }
  | { kind: 'text'; text: string };

export type CaptureFrame = { url: string; width: number; height: number; installed?: boolean };

/**
 * A screenshot the backend asks for (`ava://design-capture`): of the element at the CSS `path` of a frame (null: the
 * whole viewport), with the frame (null when the canvas has none of that id) and the root's design server, for loading
 * it offscreen when it is not live on the canvas.
 */
export type CaptureRequest = {
  requestId: string;
  root: string;
  frameId: string;
  path: string | null;
  ratio: number;
  frame?: CaptureFrame | null;
  server?: ServerStatus | null;
};

/** The backend asks the UI to run the design server in a terminal tab (`design-server-run`). */
export type ServerRun = { projectId: string; folder: string; command: string; dir: string; action: 'start' };
