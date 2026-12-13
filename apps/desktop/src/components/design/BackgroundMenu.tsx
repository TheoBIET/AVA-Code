import { CheckIcon } from '@getnothing/icons';
import { useEffect, useRef } from 'react';

import { canvasColor, isHexColor } from '@/lib/design/canvasView';
import { type Background, BACKGROUNDS } from '@/lib/design/types';
import type { Rect } from '@/lib/placement';

import { MenuRow, MenuSeparator, Popover } from './Popover';

/** A colour chip, with a hairline so a colour close to the menu's still shows its edge. */
export function Swatch({ color, className = 'size-4' }: { color: string; className?: string }) {
  return (
    <span
      aria-hidden
      className={`shrink-0 rounded-[5px] shadow-[inset_0_0_0_1px_var(--color-border-strong)] ${className}`}
      style={{ background: color }}
    />
  );
}

/**
 * The canvas's colour, kept in the canvas file: AVA's own window colour (Auto), a light or a dark grey, or a custom
 * colour. It paints the canvas only; frames stay white under their pages. A custom colour previews while it is picked
 * and is kept when the picker closes.
 */
export function BackgroundMenu({
  anchor,
  button,
  background,
  onBackground,
  onPreview,
  onClose,
}: {
  anchor: Rect;
  button: HTMLElement | null;
  background: Background;
  onBackground: (background: Background) => void;
  /** A colour being picked, not kept yet; null when the picking is over. */
  onPreview: (color: `#${string}` | null) => void;
  onClose: () => void;
}) {
  const custom = isHexColor(background) ? background : null;
  const input = useRef<HTMLInputElement>(null);
  const pick = (next: Background) => {
    onClose();
    if (next !== background) onBackground(next);
  };

  // `change` fires once the picker closes on a colour (React's onChange is every `input`).
  const keep = useRef(onBackground);
  keep.current = onBackground;
  const preview = useRef(onPreview);
  preview.current = onPreview;
  useEffect(() => {
    const el = input.current;
    if (!el) return;
    const onChange = () => {
      if (isHexColor(el.value)) keep.current(el.value);
      preview.current(null);
    };
    el.addEventListener('change', onChange);
    return () => el.removeEventListener('change', onChange);
  }, []);

  return (
    <Popover anchor={anchor} button={button} label="Canvas background" onClose={onClose} className="w-60">
      <p className="px-2 pt-1 pb-1.5 text-[11px] font-medium text-faint">Canvas background</p>
      <MenuRow
        label="Auto"
        hint="Follows the theme"
        mark={<Swatch color={canvasColor('auto')} />}
        checked={background === 'auto'}
        onSelect={() => pick('auto')}
      />
      <MenuRow
        label="Light grey"
        mark={<Swatch color={BACKGROUNDS.light} />}
        checked={background === 'light'}
        onSelect={() => pick('light')}
      />
      <MenuRow
        label="Dark grey"
        mark={<Swatch color={BACKGROUNDS.dark} />}
        checked={background === 'dark'}
        onSelect={() => pick('dark')}
      />
      <MenuSeparator />
      <label className="relative flex h-[30px] w-full cursor-default items-center gap-2.5 rounded-[7px] px-2 transition-colors duration-[120ms] focus-within:bg-hover hover:bg-hover">
        <Swatch color={custom ?? 'conic-gradient(#f87171, #fbbf24, #4ade80, #60a5fa, #c084fc, #f87171)'} />
        <span className="flex min-w-0 flex-1 items-baseline gap-2">
          <span className="truncate">Custom</span>
          {custom && <span className="num truncate font-mono text-xs text-faint">{custom}</span>}
        </span>
        <input
          ref={input}
          type="color"
          aria-label="Custom colour"
          defaultValue={custom ?? '#808080'}
          onChange={(e) => {
            const value = e.currentTarget.value;
            if (isHexColor(value)) onPreview(value);
          }}
          className="absolute inset-0 cursor-default opacity-0"
        />
        <CheckIcon
          aria-hidden
          variant="bold"
          className={`size-3.5 shrink-0 text-accent-text ${custom ? '' : 'invisible'}`}
        />
      </label>
    </Popover>
  );
}
