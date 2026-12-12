/*
 * TypeScript mirrors of the Rust design types (`src-tauri/src/design/`). Fields the backend leaves out when they hold
 * their default are optional here; the backend's `Option` fields in a `Change` arrive as `null`.
 */

export type NodeType = 'frame' | 'text' | 'rect' | 'ellipse' | 'image' | 'icon';
export type SizeMode = 'fixed' | 'hug' | 'fill';
export type Sizing = { h?: SizeMode; v?: SizeMode };
export type Stop = { color: string; at: number };
export type Gradient = { angle: number; stops: Stop[] };
/** A colour (literal or `var(--token)`) or a gradient. */
export type Fill = { color?: string; gradient?: Gradient; opacity?: number };
export type StrokeAlign = 'inside' | 'center' | 'outside';
export type Stroke = { color: string; width: number; align?: StrokeAlign };
export type Shadow = { x?: number; y?: number; blur?: number; spread?: number; color: string; inset?: boolean };
export type Layout = {
  mode?: 'flex' | 'none';
  direction?: 'row' | 'column';
  gap?: number;
  /** Top, right, bottom, left. */
  padding?: [number, number, number, number];
  align?: 'start' | 'center' | 'end' | 'stretch';
  justify?: 'start' | 'center' | 'end' | 'between';
  wrap?: boolean;
};
export type Font = {
  family: string;
  size: number;
  weight: number;
  italic?: boolean;
  lineHeight?: number;
  letterSpacing?: number;
};
export type TextAlign = 'left' | 'center' | 'right';
export type ImageFit = 'cover' | 'contain' | 'fill';

export type Node = {
  id: string;
  type: NodeType;
  name?: string;
  /** The containing frame; null for a page's top-level nodes. */
  parent?: string | null;
  children?: string[];
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  sizing?: Sizing;
  minWidth?: number;
  maxWidth?: number;
  minHeight?: number;
  maxHeight?: number;
  absolute?: boolean;
  visible?: boolean;
  locked?: boolean;
  opacity?: number;
  fills?: Fill[];
  strokes?: Stroke[];
  /** Top-left, top-right, bottom-right, bottom-left. */
  radius?: [number, number, number, number];
  shadows?: Shadow[];
  layout?: Layout;
  text?: string;
  font?: Font;
  textAlign?: TextAlign;
  /** An image's file, relative to the repository, under `design/assets/`. */
  src?: string;
  fit?: ImageFit;
  icon?: string;
  iconStroke?: number;
};

export type Page = { id: string; name: string; children: string[] };
export type TokenMap = Record<string, string>;
export type Tokens = { light: TokenMap; dark: TokenMap };
export type Mode = 'light' | 'dark';

export type Doc = {
  version: number;
  pages: Page[];
  nodes: Record<string, Node>;
  tokens: Tokens;
  themeFiles?: string[];
};

/** One change; a batch is applied all-or-nothing by the backend. */
export type Change =
  | { op: 'add'; node: Node; parent?: string | null; page?: string | null; index?: number | null }
  | { op: 'set'; id: string; attr: string; value: unknown }
  | { op: 'remove'; id: string }
  | { op: 'move'; id: string; parent?: string | null; page?: string | null; index?: number | null }
  | { op: 'put'; node: Node }
  | { op: 'delete'; id: string }
  | { op: 'setPages'; pages: Page[] }
  | { op: 'setToken'; mode: Mode; name: string; value?: string | null }
  | { op: 'setThemeFiles'; files: string[] };

/** What the view shows of an open design; also the payload of `ava://design`. */
export type DesignState = {
  /** The file's absolute path. */
  file: string;
  /** The file below the root, `design/app.design.json` say. */
  relative: string;
  revision: number;
  doc: Doc;
  broken: string | null;
  canUndo: boolean;
  canRedo: boolean;
  /** Who made the batch that produced this state; null when the file was only opened. */
  author: string | null;
  label: string | null;
  /** The nodes that batch added or changed. */
  touched: string[];
};

export type HistoryItem = { author: string; label: string; at: number; undone: boolean };
export type DesignFile = { relative: string; screens: number };

/** The repository's own theme: CSS variables, the files read and the Tailwind colour classes. */
export type RepoTokens = {
  light: TokenMap;
  dark: TokenMap;
  files: string[];
  classes: Record<string, string>;
};

/** A design and its repository's theme, what the screenshot of a node is rendered from. */
export type CaptureSource = { state: DesignState; repoTokens: RepoTokens };

/** What the backend asks of the UI for a screenshot (`ava://design-capture`). */
export type CaptureRequest = { requestId: string; file: string; node: string };

export type CodeFormat = 'react' | 'html';

/** The error `designOpen` fails with when the file does not exist. */
export const NO_DESIGN_YET = 'No design yet';

/** The error a hand edit fails with when the view's copy of the project moved since the design was opened. */
export const DESIGN_MOVED = 'The design changed under you — reopen it.';
