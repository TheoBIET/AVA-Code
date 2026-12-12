/*
 * The CSS of a node, as inline React styles. It is the counterpart of `src-tauri/src/design/codegen.rs`: the same
 * node gets the same CSS in the exported code, so the canvas looks like what the code will. Pure, no DOM.
 */
import type { CSSProperties } from 'react';

import { resolveValue, type TokenSet } from './tokens';
import type { Mode, Node, SizeMode } from './types';

/** What contains a node: nothing (a screen), a flex frame, or a frame that leaves its children where they are. */
type Parent = { kind: 'screen' } | { kind: 'plain' } | { kind: 'flex'; row: boolean };

function parentOf(node: Node, parent: Node | null): Parent {
  if (!node.parent && !parent) return { kind: 'screen' };
  if (node.absolute || !parent) return { kind: 'plain' };
  const layout = parent.layout;
  if (layout && (layout.mode ?? 'flex') === 'flex') return { kind: 'flex', row: layout.direction === 'row' };
  return { kind: 'plain' };
}

/** A colour as CSS: the token resolved, `transparent` when it cannot be, mixed with transparent below full opacity. */
function colour(color: string, opacity: number, tokens: TokenSet, mode: Mode): string {
  const value = resolveValue(color, tokens, mode);
  if (value === null || value === '') return 'transparent';
  if (opacity < 1) return `color-mix(in oklab, ${value} ${Math.round(opacity * 100)}%, transparent)`;
  return value;
}

/** Width or height. Fill on the parent's main axis is `flex: 1 1 0`, across it a stretch; see codegen's `size_axis`. */
function sizeAxis(style: CSSProperties, node: Node, parent: Parent, horizontal: boolean) {
  const css = horizontal ? 'width' : 'height';
  const size = horizontal ? node.width : node.height;
  const declared: SizeMode = (horizontal ? node.sizing?.h : node.sizing?.v) ?? 'fixed';
  const mode = parent.kind === 'screen' ? 'fixed' : declared;
  const main = parent.kind === 'flex' && parent.row === horizontal;
  if (mode === 'fill' && parent.kind === 'flex') {
    if (main) {
      style.flex = '1 1 0';
      if (horizontal) style.minWidth = 0;
      else style.minHeight = 0;
    } else style.alignSelf = 'stretch';
  } else if (mode === 'fill') {
    style[css] = '100%';
  } else if (mode === 'fixed' && size !== undefined) {
    style[css] = size;
    if (main) style.flexShrink = 0;
  } else {
    style[css] = 'fit-content';
    if (main) style.flexShrink = 0;
  }
}

/**
 * The inline style of `node` inside `parent` (null for a screen). `hasAbsoluteChild` makes a frame a positioning
 * context, as the export does.
 */
export function nodeStyle(
  node: Node,
  parent: Node | null,
  tokens: TokenSet,
  mode: Mode,
  hasAbsoluteChild = false,
): CSSProperties {
  const s: CSSProperties = { boxSizing: 'border-box' };
  const context = parentOf(node, parent);
  const isFrame = node.type === 'frame';
  const col = (c: string, opacity = 1) => colour(c, opacity, tokens, mode);

  // Layout and position.
  const flex = isFrame && node.layout && (node.layout.mode ?? 'flex') === 'flex' ? node.layout : null;
  if (node.absolute && node.parent) {
    s.position = 'absolute';
    s.left = node.x ?? 0;
    s.top = node.y ?? 0;
  } else if (isFrame && (!flex || hasAbsoluteChild)) {
    s.position = 'relative';
  }
  if (flex) {
    s.display = 'flex';
    s.flexDirection = flex.direction === 'row' ? 'row' : 'column';
    if (flex.wrap) s.flexWrap = 'wrap';
    const align = { start: 'flex-start', center: 'center', end: 'flex-end', stretch: undefined }[flex.align ?? 'start'];
    if (align) s.alignItems = align;
    const justify = { start: undefined, center: 'center', end: 'flex-end', between: 'space-between' }[
      flex.justify ?? 'start'
    ];
    if (justify) s.justifyContent = justify;
  }

  // Sizing.
  if (node.type === 'icon') {
    const size = node.width ?? node.height ?? 24;
    s.width = size;
    s.height = size;
    s.flexShrink = 0;
  } else {
    sizeAxis(s, node, context, true);
    sizeAxis(s, node, context, false);
  }
  if (node.minWidth !== undefined) s.minWidth = node.minWidth;
  if (node.maxWidth !== undefined) s.maxWidth = node.maxWidth;
  if (node.minHeight !== undefined) s.minHeight = node.minHeight;
  if (node.maxHeight !== undefined) s.maxHeight = node.maxHeight;

  // Spacing.
  if (flex) {
    if (flex.gap) s.gap = flex.gap;
    const [t, r, b, l] = flex.padding ?? [0, 0, 0, 0];
    if (t || r || b || l) s.padding = `${t}px ${r}px ${b}px ${l}px`;
  }

  // Colours: text and icons take the first fill as their colour, images none, the rest a background.
  const fill = node.fills?.[0];
  if (node.type === 'text' || node.type === 'icon') {
    if (fill?.color !== undefined) s.color = col(fill.color, fill.opacity ?? 1);
  } else if (node.type !== 'image' && fill) {
    if (fill.gradient) {
      const stops = fill.gradient.stops.map((st) => `${col(st.color)} ${st.at * 100}%`);
      s.background = `linear-gradient(${fill.gradient.angle}deg, ${stops.join(', ')})`;
    } else if (fill.color !== undefined) {
      s.backgroundColor = col(fill.color, fill.opacity ?? 1);
    }
  }

  // Border: centre and outside strokes here, an inside one joins the shadows below.
  const stroke = node.strokes?.[0];
  const drawn = stroke && stroke.width > 0 ? stroke : undefined;
  if (drawn) {
    if (drawn.align === 'center') s.border = `${drawn.width}px solid ${col(drawn.color)}`;
    else if (drawn.align === 'outside') s.outline = `${drawn.width}px solid ${col(drawn.color)}`;
  }

  // Radius.
  const radius = node.radius ?? [0, 0, 0, 0];
  if (node.type === 'ellipse') s.borderRadius = 9999;
  else if (radius.some((r) => r !== 0)) {
    const [tl, tr, br, bl] = radius;
    if (tl === tr && tr === br && br === bl) s.borderRadius = tl;
    else {
      if (tl) s.borderTopLeftRadius = tl;
      if (tr) s.borderTopRightRadius = tr;
      if (br) s.borderBottomRightRadius = br;
      if (bl) s.borderBottomLeftRadius = bl;
    }
  }

  // Effects.
  const shadows: string[] = [];
  if (drawn && (drawn.align ?? 'inside') === 'inside')
    shadows.push(`inset 0px 0px 0px ${drawn.width}px ${col(drawn.color)}`);
  for (const sh of node.shadows ?? []) {
    shadows.push(
      `${sh.inset ? 'inset ' : ''}${sh.x ?? 0}px ${sh.y ?? 0}px ${sh.blur ?? 0}px ${sh.spread ?? 0}px ${col(sh.color)}`,
    );
  }
  if (shadows.length) s.boxShadow = shadows.join(', ');
  if (node.opacity !== undefined && node.opacity < 1) s.opacity = node.opacity;
  if (node.type === 'image') s.objectFit = node.fit ?? 'cover';

  // Text.
  if (node.type === 'text') typography(s, node, tokens, mode);
  return s;
}

function typography(s: CSSProperties, node: Node, tokens: TokenSet, mode: Mode) {
  s.margin = 0;
  const f = node.font;
  if (f) {
    const family = f.family.trim();
    if (family.includes('var(')) {
      const value = resolveValue(family, tokens, mode);
      if (value) s.fontFamily = value;
    } else if (family) {
      const plain = family.replace(/^['"]+|['"]+$/g, '');
      s.fontFamily = plain.includes(',') ? plain : `'${plain}'`;
    }
    s.fontSize = f.size;
    s.fontWeight = f.weight;
    if (f.italic) s.fontStyle = 'italic';
    if (f.lineHeight !== undefined) s.lineHeight = f.lineHeight;
    if (f.letterSpacing !== undefined) s.letterSpacing = `${f.letterSpacing}px`;
  }
  if (node.textAlign === 'center' || node.textAlign === 'right') s.textAlign = node.textAlign;
  if (node.text?.includes('\n')) s.whiteSpace = 'pre-line';
}
