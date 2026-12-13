import {
  BoundingBoxIcon,
  CaretUpIcon,
  ChatCircleIcon,
  CursorClickIcon,
  CursorIcon,
  HandIcon,
  HashStraightIcon,
  ImageIcon,
} from '@getnothing/icons';
import { memo, type ReactNode, useState } from 'react';

import { canvasColor, zoomLabel } from '@/lib/design/canvasView';
import { type Background, PRESETS, type PresetId } from '@/lib/design/types';
import type { IconComponent } from '@/lib/icons';
import type { Rect } from '@/lib/placement';

import { rectOf, useTooltip } from '../Floating';
import { BackgroundMenu, Swatch } from './BackgroundMenu';
import { MenuRow, Popover } from './Popover';
import { type ZoomAction, ZoomMenu } from './ZoomMenu';

export type { ZoomAction } from './ZoomMenu';

/** The canvas's tools. The image tool picks a file, then a click places it; the comment tool comes with comments. */
export type Tool = 'move' | 'hand' | 'frame' | 'section' | 'comment' | 'image';

/** The tools in the bar's order, each with its key (the `design.tool.*` commands). */
export const TOOLS: { id: Tool; label: string; key: string; icon: IconComponent }[] = [
  { id: 'move', label: 'Move', key: 'V', icon: CursorIcon },
  { id: 'hand', label: 'Hand', key: 'H', icon: HandIcon },
  { id: 'frame', label: 'Frame', key: 'F', icon: HashStraightIcon },
  { id: 'section', label: 'Section', key: 'S', icon: BoundingBoxIcon },
  { id: 'comment', label: 'Comment', key: 'C', icon: ChatCircleIcon },
  { id: 'image', label: 'Image', key: 'I', icon: ImageIcon },
];

/** The frame tool's presets, the default pair first. */
const PRESET_MENU: { id: PresetId; hint: string }[] = [
  { id: 'desktop', hint: 'with its Phone twin' },
  { id: 'laptop', hint: 'with its Phone twin' },
  { id: 'tablet', hint: 'alone' },
  { id: 'phone', hint: 'with its Desktop twin' },
];

type Menu = 'zoom' | 'background' | 'preset';

/** A tooltip's text: the name, and the key in faint type ("Move V"). */
function Tip({ label, keys }: { label: string; keys?: string }) {
  return (
    <span className="flex items-center gap-2">
      {label}
      {keys && <kbd className="font-sans text-faint">{keys}</kbd>}
    </span>
  );
}

const FOCUS = 'outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent';
const BUTTON = `grid shrink-0 place-items-center rounded-control transition-colors duration-100 ${FOCUS}`;
const ON = 'bg-selected text-accent-text shadow-[0_1px_2px_var(--ava-sel-drop),inset_0_0.5px_0_var(--ava-sel-rim)]';
const OFF = 'text-muted hover:bg-hover hover:text-foreground';

/**
 * The canvas's floating bar, at the bottom centre (Figma UI3): the tools, interact mode, the canvas colour and the
 * zoom. Tooltips open above the buttons with the tool's key; the menus open upward. On a narrow canvas it tightens
 * (28 px buttons, thinner gaps, the zoom without its caret), and past that it scrolls sideways rather than being cut.
 */
function CanvasToolbarView({
  tool,
  onTool,
  interact,
  onInteract,
  zoom,
  onZoom,
  background,
  onBackground,
  onPreviewBackground,
  framePreset,
  onFramePreset,
  compact = false,
}: {
  tool: Tool;
  onTool: (tool: Tool) => void;
  interact: boolean;
  onInteract: (on: boolean) => void;
  zoom: number;
  onZoom: (action: ZoomAction) => void;
  background: Background;
  onBackground: (background: Background) => void;
  onPreviewBackground: (color: `#${string}` | null) => void;
  framePreset: PresetId;
  onFramePreset: (preset: PresetId) => void;
  /** The canvas is narrow: the tight layout. */
  compact?: boolean;
}) {
  const { tipProps, hide, node } = useTooltip({ side: 'top', delay: 350 });
  const [menu, setMenu] = useState<{ kind: Menu; anchor: Rect; button: HTMLElement } | null>(null);
  const toggle = (kind: Menu, button: HTMLElement) => {
    hide();
    setMenu((m) => (m?.kind === kind ? null : { kind, anchor: rectOf(button), button }));
  };
  const close = () => setMenu(null);
  const separator = <div aria-hidden className={`h-5 w-px shrink-0 bg-border ${compact ? 'mx-0.5' : 'mx-1'}`} />;
  const size = compact ? 'size-7' : 'size-8';

  const toolButton = ({ id, label, key, icon: Icon }: (typeof TOOLS)[number], extra?: ReactNode) => (
    <div key={id} className="flex shrink-0 items-center">
      <button
        type="button"
        aria-label={label}
        aria-keyshortcuts={key}
        aria-pressed={tool === id}
        className={`${BUTTON} ${size} ${tool === id ? ON : OFF}`}
        onClick={() => onTool(id)}
        {...tipProps(<Tip label={label} keys={key} />)}
      >
        <Icon className="size-[18px]" variant={tool === id ? 'fill' : 'regular'} />
      </button>
      {extra}
    </div>
  );

  return (
    <div
      role="toolbar"
      aria-label="Design tools"
      className="glass absolute bottom-2 left-1/2 z-20 flex max-w-[calc(100%-16px)] -translate-x-1/2 [scrollbar-width:none] items-center gap-0.5 overflow-x-auto rounded-glass p-1 glass-strong"
      onPointerDown={(e) => e.stopPropagation()}
    >
      {TOOLS.slice(0, 2).map((t) => toolButton(t))}
      {separator}
      {toolButton(
        TOOLS[2] ?? { id: 'frame', label: 'Frame', key: 'F', icon: HashStraightIcon },
        <button
          type="button"
          aria-label="Frame size"
          aria-haspopup="menu"
          aria-expanded={menu?.kind === 'preset'}
          className={`grid w-4 shrink-0 place-items-center rounded-control text-faint transition-colors duration-100 hover:bg-hover hover:text-foreground ${FOCUS} ${
            compact ? 'h-7' : 'h-8'
          } ${menu?.kind === 'preset' ? 'bg-hover text-foreground' : ''}`}
          onClick={(e) => toggle('preset', e.currentTarget)}
          {...tipProps(<Tip label={`Frame size: ${PRESETS[framePreset].name}`} />)}
        >
          <CaretUpIcon className="size-3" />
        </button>,
      )}
      {TOOLS.slice(3).map((t) => toolButton(t))}
      {separator}
      <button
        type="button"
        aria-label="Interact with the pages"
        aria-pressed={interact}
        className={`${BUTTON} ${size} ${interact ? ON : OFF}`}
        onClick={() => onInteract(!interact)}
        {...tipProps(
          <Tip
            label={interact ? 'Back to the canvas' : 'Interact with the pages'}
            keys={interact ? 'Esc' : 'Hold Z'}
          />,
        )}
      >
        <CursorClickIcon className="size-[18px]" variant={interact ? 'fill' : 'regular'} />
      </button>
      {separator}
      <button
        type="button"
        aria-label="Canvas background"
        aria-haspopup="menu"
        aria-expanded={menu?.kind === 'background'}
        className={`${BUTTON} ${size} ${menu?.kind === 'background' ? 'bg-hover' : OFF}`}
        onClick={(e) => toggle('background', e.currentTarget)}
        {...tipProps(<Tip label="Canvas background" />)}
      >
        <Swatch color={canvasColor(background)} className="size-4 rounded-full" />
      </button>
      <button
        type="button"
        aria-label={`Zoom ${zoomLabel(zoom)}`}
        aria-haspopup="menu"
        aria-expanded={menu?.kind === 'zoom'}
        className={`num flex shrink-0 items-center justify-center gap-1 rounded-control text-[12px] font-medium transition-colors duration-100 ${FOCUS} ${
          compact ? 'h-7 min-w-11 px-1.5' : 'h-8 min-w-[4.25rem] px-2'
        } ${menu?.kind === 'zoom' ? 'bg-hover text-foreground' : OFF}`}
        onClick={(e) => toggle('zoom', e.currentTarget)}
        {...tipProps(<Tip label="Zoom" />)}
      >
        {zoomLabel(zoom)}
        {!compact && <CaretUpIcon className="size-3 text-faint" />}
      </button>
      {node}
      {menu?.kind === 'zoom' && <ZoomMenu anchor={menu.anchor} button={menu.button} onZoom={onZoom} onClose={close} />}
      {menu?.kind === 'background' && (
        <BackgroundMenu
          anchor={menu.anchor}
          button={menu.button}
          background={background}
          onBackground={onBackground}
          onPreview={onPreviewBackground}
          onClose={() => {
            onPreviewBackground(null);
            close();
          }}
        />
      )}
      {menu?.kind === 'preset' && (
        <Popover anchor={menu.anchor} button={menu.button} label="Frame size" onClose={close} className="w-72">
          <p className="px-2 pt-1 pb-1.5 text-[11px] font-medium text-faint">New frames</p>
          {PRESET_MENU.map(({ id, hint }) => (
            <MenuRow
              key={id}
              label={`${PRESETS[id].name} ${PRESETS[id].width} × ${PRESETS[id].height}`}
              hint={hint}
              checked={framePreset === id}
              onSelect={() => {
                close();
                onFramePreset(id);
                onTool('frame');
              }}
            />
          ))}
        </Popover>
      )}
    </div>
  );
}

/** Memoised: the canvas re-renders on every frame of a pan or zoom, this only when its props change. */
export const CanvasToolbar = memo(CanvasToolbarView);
