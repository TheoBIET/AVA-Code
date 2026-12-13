import {
  CaretDownIcon,
  CircleIcon,
  CursorIcon,
  DeviceMobileIcon,
  HashStraightIcon,
  ImageIcon,
  SquareIcon,
  StarIcon,
  TextTIcon,
} from '@getnothing/icons';
import { useState } from 'react';

import { PRESETS, type InsertKind, type Preset } from '@/lib/design/edits';
import type { IconComponent } from '@/lib/icons';

import { useOverlay } from '../Overlay';
import { IconPicker } from './IconPicker';

/** The canvas's tools: select, or one that inserts a kind of node. */
export type Tool = 'select' | InsertKind;

/** The tools in the bar's order, each with its key. */
export const TOOLS: { id: Tool; label: string; key: string; icon: IconComponent }[] = [
  { id: 'select', label: 'Select', key: 'V', icon: CursorIcon },
  { id: 'frame', label: 'Frame', key: 'F', icon: HashStraightIcon },
  { id: 'rect', label: 'Rectangle', key: 'R', icon: SquareIcon },
  { id: 'ellipse', label: 'Ellipse', key: 'O', icon: CircleIcon },
  { id: 'text', label: 'Text', key: 'T', icon: TextTIcon },
  { id: 'image', label: 'Image', key: 'I', icon: ImageIcon },
  { id: 'icon', label: 'Icon', key: 'K', icon: StarIcon },
];

const PRESET_IDS: Preset[] = ['iphone', 'android', 'tablet', 'desktop'];

/**
 * The canvas's floating bar, centred at its top: the tools (their key in the tooltip) and a new screen from a preset.
 * Image asks for a file first and Icon for an icon; either then waits for a click on the canvas, like the others.
 */
export function Toolbar({
  tool,
  disabled,
  iconOpen,
  onTool,
  onImage,
  onIconOpen,
  onIcon,
  onNewScreen,
}: {
  tool: Tool;
  /** Read-only: every tool but Select is off. */
  disabled: boolean;
  iconOpen: boolean;
  onTool: (tool: Tool) => void;
  onImage: () => void;
  onIconOpen: (open: boolean) => void;
  onIcon: (name: string) => void;
  onNewScreen: (preset: Preset) => void;
}) {
  const { openMenuAt } = useOverlay();
  const [iconButton, setIconButton] = useState<HTMLButtonElement | null>(null);

  const choose = (id: Tool) => {
    if (id === 'image') onImage();
    else if (id === 'icon') onIconOpen(!iconOpen);
    else onTool(id);
  };

  const button = 'grid size-7 place-items-center rounded-control transition-colors duration-100 disabled:opacity-40';

  return (
    <div
      role="toolbar"
      aria-label="Design tools"
      className="glass absolute top-2 left-1/2 z-10 flex -translate-x-1/2 items-center gap-0.5 rounded-glass p-1"
    >
      {TOOLS.map(({ id, label, key, icon: Icon }) => {
        const on = tool === id;
        return (
          <button
            key={id}
            ref={id === 'icon' ? setIconButton : undefined}
            type="button"
            title={`${label} (${key})`}
            aria-label={label}
            aria-pressed={on}
            disabled={disabled && id !== 'select'}
            className={`${button} ${
              on
                ? 'bg-selected text-accent-text shadow-[0_1px_2px_var(--ava-sel-drop),inset_0_0.5px_0_var(--ava-sel-rim)]'
                : 'text-muted hover:bg-hover hover:text-foreground'
            }`}
            onClick={() => choose(id)}
          >
            <Icon className="size-4" />
          </button>
        );
      })}
      <div className="mx-1 h-4 w-px bg-border" />
      <button
        type="button"
        title="New screen"
        aria-label="New screen"
        disabled={disabled}
        className="flex h-7 items-center gap-0.5 rounded-control px-1.5 text-muted transition-colors duration-100 hover:bg-hover hover:text-foreground disabled:opacity-40"
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          openMenuAt(
            r.left,
            r.bottom + 4,
            PRESET_IDS.map((id) => ({
              label: PRESETS[id].label,
              hint: `${PRESETS[id].width} × ${PRESETS[id].height}`,
              onSelect: () => onNewScreen(id),
            })),
          );
        }}
      >
        <DeviceMobileIcon className="size-4" />
        <CaretDownIcon className="size-3" />
      </button>
      {iconOpen && <IconPicker anchor={iconButton} onPick={onIcon} onClose={() => onIconOpen(false)} />}
    </div>
  );
}
