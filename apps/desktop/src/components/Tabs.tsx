import { useLayoutEffect, useRef, useState } from 'react';

import type { IconComponent } from '@/lib/icons';

import { useTooltip } from './Floating';

/** `disabled`: shown, but not yet open (what it shows is still starting). */
export type TabOption<T extends string> = { id: T; label: string; icon?: IconComponent; disabled?: boolean };

/**
 * A segmented row of tabs whose highlight slides from the old tab to the new one, a beat behind the click, as
 * Matepedia's FilterTabs do. Arrow keys move between tabs. `compact` shows the icons alone but the active tab's
 * label, the others' in a tooltip; the icons alone when the label has no room.
 */
export function Tabs<T extends string>({
  label,
  value,
  options,
  onChange,
  compact = false,
  className = '',
}: {
  label: string;
  value: T;
  options: TabOption<T>[];
  onChange: (value: T) => void;
  compact?: boolean;
  className?: string;
}) {
  const list = useRef<HTMLDivElement>(null);
  const [pill, setPill] = useState<{ left: number; width: number } | null>(null);
  // The first placement does not slide in from nowhere.
  const [placed, setPlaced] = useState(false);
  const [roomy, setRoomy] = useState(true);
  // The icons' labels, under them after a short wait, kept inside the window.
  const { tipProps, node: tip } = useTooltip({ delay: 300 });

  useLayoutEffect(() => {
    const element = list.current;
    if (!element) return;
    const measure = () => {
      if (compact) {
        const at = settled(element);
        setPill(at);
        if (at) setRoomy(at.roomy);
        return;
      }
      const active = element.querySelector<HTMLElement>('[aria-selected="true"]');
      if (active) setPill({ left: active.offsetLeft, width: active.offsetWidth });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [value, options.length, compact]);

  useLayoutEffect(() => {
    if (pill && !placed) requestAnimationFrame(() => setPlaced(true));
  }, [pill, placed]);

  function onKeyDown(event: React.KeyboardEvent) {
    const open = options.filter((o) => !o.disabled);
    const at = open.findIndex((o) => o.id === value);
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const next = open[(at + step + open.length) % open.length];
    if (!next) return;
    onChange(next.id);
    list.current?.querySelector<HTMLElement>(`[data-tab="${next.id}"]`)?.focus();
  }

  return (
    <div
      ref={list}
      role="tablist"
      aria-label={label}
      onKeyDown={onKeyDown}
      className={`relative flex items-center gap-0.5 rounded-[9px] bg-hover p-0.5 ${className}`}
    >
      {pill && (
        <span
          aria-hidden="true"
          style={{ transform: `translateX(${pill.left - 2}px)`, width: pill.width }}
          className={`absolute top-0.5 bottom-0.5 left-0.5 rounded-[7px] bg-selected shadow-[0_1px_2px_var(--ava-sel-drop),inset_0_0.5px_0_var(--ava-sel-rim)] ${
            placed ? `transition-[transform,width] duration-[260ms] ${EASE}` : ''
          }`}
        />
      )}
      {options.map((option) => {
        const selected = option.id === value;
        const Icon = option.icon;
        const iconOnly = compact && !selected && Icon !== undefined;
        if (compact && Icon) {
          // The label grows and shrinks on the same curve as the highlight slides: nothing jumps.
          return (
            <button
              key={option.id}
              type="button"
              role="tab"
              data-tab={option.id}
              aria-selected={selected}
              tabIndex={selected ? 0 : -1}
              aria-label={option.label}
              disabled={option.disabled}
              onClick={() => onChange(option.id)}
              {...(iconOnly || !roomy ? tipProps(option.label) : {})}
              className={`group/tab relative z-10 flex h-6 items-center rounded-[7px] px-1 text-[13px] font-medium transition-colors duration-150 disabled:pointer-events-none disabled:opacity-35 ${
                selected ? 'text-foreground' : 'text-muted hover:text-foreground'
              }`}
            >
              <Icon
                className={`size-4 shrink-0 transition-colors duration-150 ${selected ? 'text-accent-text' : ''}`}
              />
              <span
                data-label
                style={{ gridTemplateColumns: selected && roomy ? '1fr' : '0fr' }}
                className={`grid ${EASE} ${selected && roomy ? 'opacity-100' : 'opacity-0'} ${
                  placed ? 'transition-[grid-template-columns,opacity] duration-[260ms]' : ''
                }`}
              >
                <span className="overflow-hidden whitespace-nowrap">
                  <span className="pr-1 pl-1.5">{option.label}</span>
                </span>
              </span>
            </button>
          );
        }
        return (
          <button
            key={option.id}
            type="button"
            role="tab"
            data-tab={option.id}
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            aria-label={option.label}
            disabled={option.disabled}
            onClick={() => onChange(option.id)}
            {...(iconOnly ? tipProps(option.label) : {})}
            className={`group/tab relative z-10 flex h-6 items-center gap-1.5 rounded-[7px] text-[13px] font-medium transition-colors duration-150 disabled:pointer-events-none disabled:opacity-35 ${
              iconOnly ? 'w-7 justify-center' : 'px-2.5'
            } ${selected ? 'text-foreground' : 'text-muted hover:text-foreground'}`}
          >
            {Icon && <Icon className={`size-4 transition-colors duration-150 ${selected ? 'text-accent-text' : ''}`} />}
            {!iconOnly && option.label}
          </button>
        );
      })}
      {tip}
    </div>
  );
}

const EASE = 'ease-[cubic-bezier(0.34,1.25,0.5,1)]';

/**
 * Where the highlight ends up in compact tabs, from the labels' natural widths: measuring the tabs themselves would
 * catch them halfway through growing.
 */
function settled(list: HTMLElement): { left: number; width: number; roomy: boolean } | null {
  const tabs = [...list.querySelectorAll<HTMLElement>('[role="tab"]')];
  const first = tabs[0];
  if (!first) return null;
  const gap = parseFloat(getComputedStyle(list).columnGap) || 0;
  let left = first.offsetLeft;
  let pill: { left: number; base: number; label: number } | null = null;
  for (const tab of tabs) {
    const label = tab.querySelector<HTMLElement>('[data-label]');
    const inner = label?.firstElementChild;
    const base = tab.offsetWidth - (label?.offsetWidth ?? 0);
    if (tab.getAttribute('aria-selected') === 'true') pill = { left, base, label: inner?.scrollWidth ?? 0 };
    left += base + gap;
  }
  if (!pill) return null;
  // `left` is now where the icons alone end, a gap further; as much is kept free on the right as on the left.
  const roomy = left - gap + pill.label + first.offsetLeft <= list.clientWidth;
  return { left: pill.left, width: pill.base + (roomy ? pill.label : 0), roomy };
}
