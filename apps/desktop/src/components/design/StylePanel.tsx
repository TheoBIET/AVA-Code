import { TextAlignCenterIcon, TextAlignLeftIcon, TextAlignRightIcon } from '@getnothing/icons';
import { useEffect, useMemo, useRef, useState } from 'react';

import type { ElementFacts } from '@/lib/design/protocol';
import { type ResizeTarget, setResizeTarget } from '@/lib/design/resizing';
import {
  colorClass,
  hexOf,
  radiusClass,
  spacingClass,
  textSizeClass,
  type Theme,
  weightClass,
} from '@/lib/design/styling';
import type { Frame, SourcePlace } from '@/lib/design/types';

import { IconButton, Input, Select } from '../ui';
import { Block, CommitField, Field, PixelField } from './fields';
import { Popover } from './Popover';
import { type ElementEdit, type LookChange, useElementEdit } from './useElementEdit';

const px = (value: string | undefined): number | null => {
  const n = parseFloat(value ?? '');
  return Number.isFinite(n) ? n : null;
};

const WEIGHTS: [number, string][] = [
  [300, 'Light'],
  [400, 'Regular'],
  [500, 'Medium'],
  [600, 'Semibold'],
  [700, 'Bold'],
  [800, 'Extrabold'],
  [900, 'Black'],
];

const ALIGNS = [
  ['left', 'Align left', TextAlignLeftIcon],
  ['center', 'Centre', TextAlignCenterIcon],
  ['right', 'Align right', TextAlignRightIcon],
] as const;

const JUSTIFY: Record<string, string> = {
  'flex-start': 'justify-start',
  center: 'justify-center',
  'flex-end': 'justify-end',
  'space-between': 'justify-between',
};
const ITEMS: Record<string, string> = {
  stretch: 'items-stretch',
  'flex-start': 'items-start',
  center: 'items-center',
  'flex-end': 'items-end',
};
const EDGES: [string, string][] = [
  ['flex-start', 'Start'],
  ['center', 'Centre'],
  ['flex-end', 'End'],
];

type Flow = 'block' | 'row' | 'column' | 'grid';
const FLOWS: Record<Flow, { name: string; style: Record<string, string>; utilities: string[] }> = {
  block: { name: 'Stacked', style: { display: 'block' }, utilities: ['block'] },
  row: { name: 'Row', style: { display: 'flex', 'flex-direction': 'row' }, utilities: ['flex', 'flex-row'] },
  column: { name: 'Column', style: { display: 'flex', 'flex-direction': 'column' }, utilities: ['flex', 'flex-col'] },
  grid: { name: 'Grid', style: { display: 'grid' }, utilities: ['grid'] },
};
const FLOW_IDS: Flow[] = ['block', 'row', 'column', 'grid'];

function flowOf(style: Record<string, string>): Flow {
  const display = style.display ?? '';
  if (display.includes('grid')) return 'grid';
  if (display.includes('flex')) return style['flex-direction']?.startsWith('column') ? 'column' : 'row';
  return 'block';
}

/** `justify-content: normal` and the like, as the edge it comes to. */
const edgeOf = (value: string | undefined, normal: string) =>
  value === undefined || value === 'normal' ? normal : value.replace(/^(start|end)$/, 'flex-$1');

/** The system's colour picker: kept when it closes (the native `change`), not at each colour passed over. */
function ColorInput({ label, value, onPick }: { label: string; value: string; onPick: (color: string) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const pick = useRef(onPick);
  pick.current = onPick;
  useEffect(() => {
    const el = input.current;
    if (!el) return;
    const onChange = () => pick.current(el.value);
    el.addEventListener('change', onChange);
    return () => el.removeEventListener('change', onChange);
  }, []);
  return (
    <input
      ref={input}
      type="color"
      aria-label={label}
      defaultValue={value}
      className="size-7 shrink-0 cursor-pointer rounded-control border-0 bg-transparent p-0"
    />
  );
}

/** A colour of the element: the theme's by name, or another by its hex. */
function ColorField({
  label,
  value,
  theme,
  onPick,
}: {
  label: string;
  value: string;
  theme: Theme;
  onPick: (color: string, css: string) => void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const names = useMemo(() => Object.entries(theme.colors), [theme]);
  const name = names.find(([, css]) => css === value)?.[0];
  const none = /^rgba\(.*, 0\)$|^transparent$/.test(value);
  const hex = hexOf(value);
  const r = open ? button.current?.getBoundingClientRect() : undefined;
  return (
    <>
      <button
        ref={button}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`${label}: ${name ?? hex ?? (none ? 'none' : value)}`}
        onClick={() => setOpen((o) => !o)}
        className="flex h-7 min-w-0 flex-1 items-center gap-2 rounded-control px-1.5 text-left transition-colors duration-100 outline-none hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent"
      >
        <span
          className="size-4 shrink-0 rounded-[4px] shadow-[inset_0_0_0_1px_var(--color-border-strong)]"
          style={{ background: none ? 'transparent' : value }}
        />
        <span className={`min-w-0 truncate ${name || none ? '' : 'font-mono text-[12px]'}`}>
          {name ?? (none ? 'None' : (hex ?? value))}
        </span>
      </button>
      {r && (
        <Popover
          anchor={{ left: r.left, top: r.top, width: r.width, height: r.height }}
          button={button.current}
          label={label}
          side="bottom"
          role="dialog"
          className="w-60"
          onClose={() => setOpen(false)}
        >
          <div className="flex items-center gap-2 p-1">
            <ColorInput label={`${label}: any colour`} value={hex ?? '#808080'} onPick={(c) => onPick(c, c)} />
            <Input
              aria-label={`${label}: hex`}
              defaultValue={hex ?? ''}
              placeholder="#000000"
              maxLength={7}
              className="h-7 w-full font-mono text-[12px]"
              onKeyDown={(e) => {
                e.stopPropagation();
                const typed = e.currentTarget.value.trim();
                if (e.key !== 'Enter' || !/^#[0-9a-f]{6}$/i.test(typed)) return;
                onPick(typed, typed);
                setOpen(false);
              }}
            />
          </div>
          {names.length > 0 && (
            <ul className="grid max-h-64 grid-cols-1 overflow-y-auto">
              {names.map(([n, css]) => (
                <li key={n}>
                  <button
                    type="button"
                    aria-pressed={n === name}
                    onClick={() => {
                      onPick(n, css);
                      setOpen(false);
                    }}
                    className={`flex h-7 w-full items-center gap-2.5 rounded-[7px] px-2 text-left outline-none hover:bg-hover focus-visible:bg-hover ${n === name ? 'bg-hover' : ''}`}
                  >
                    <span
                      className="size-4 shrink-0 rounded-[4px] shadow-[inset_0_0_0_1px_var(--color-border-strong)]"
                      style={{ background: css }}
                    />
                    <span className="truncate">{n}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Popover>
      )}
    </>
  );
}

type FieldsProps = { look: NonNullable<ElementEdit['look']>; edit: ElementEdit };

/** A length: its preview and its write are the same styles and classes, at the number typed. */
function Length({
  label,
  mark,
  value,
  css,
  prefix,
  make,
  min,
  edit,
  look,
}: FieldsProps & {
  label: string;
  mark: string;
  value: string | undefined;
  css: string[];
  prefix?: string;
  make?: (n: number, theme: Theme) => string;
  /** Below zero for a margin. */
  min?: number;
}) {
  const styles = (n: number) => Object.fromEntries(css.map((name) => [name, `${n}px`]));
  return (
    <PixelField
      label={label}
      mark={mark}
      value={px(value)}
      min={min}
      onPreview={(n) => edit.preview(n === null ? null : styles(n))}
      onCommit={(n) =>
        edit.change({
          label: `Change the ${label.toLowerCase()}`,
          style: styles(n),
          utilities: [make ? make(n, look.theme) : spacingClass(prefix ?? '', n, look.theme)],
        })
      }
    />
  );
}

const MODES: Record<string, string> = { auto: 'auto', full: 'fill', fit: 'hug' };

function SizeFields({ look, edit }: FieldsProps) {
  const axis = (name: 'width' | 'height', letter: 'w' | 'h') => {
    const said = [...look.active].reverse().find((c) => new RegExp(`(^|:)${letter}-`).test(c));
    const value = said?.slice(said.lastIndexOf(`${letter}-`) + 2);
    const mode = MODES[value ?? 'auto'] ?? 'fixed';
    const size = Math.round(px(look.style[name]) ?? 0);
    const set = (css: string, utility: string) =>
      edit.change({ label: `Change the ${name}`, style: { [name]: css }, utilities: [utility] });
    return (
      <Field label={name === 'width' ? 'Width' : 'Height'}>
        <Select
          aria-label={`${name} mode`}
          value={mode}
          className="w-[76px] shrink-0"
          onChange={(e) => {
            const to = e.target.value;
            if (to === 'auto') set('auto', `${letter}-auto`);
            else if (to === 'fill') set('100%', `${letter}-full`);
            else if (to === 'hug') set('fit-content', `${letter}-fit`);
            else set(`${size}px`, spacingClass(letter, size, look.theme));
          }}
        >
          <option value="auto">Auto</option>
          <option value="fill">Fill</option>
          <option value="hug">Hug</option>
          <option value="fixed">Fixed</option>
        </Select>
        <Length label={name} mark="" value={look.style[name]} css={[name]} prefix={letter} look={look} edit={edit} />
      </Field>
    );
  };
  return (
    <>
      {axis('width', 'w')}
      {axis('height', 'h')}
    </>
  );
}

function LayoutFields({ look, edit }: FieldsProps) {
  const { style } = look;
  const flow = flowOf(style);
  const columns = (style['grid-template-columns'] ?? '').split(' ').filter((c) => /\dpx$/.test(c)).length || 1;
  const justify = edgeOf(style['justify-content'], 'flex-start');
  const items = edgeOf(style['align-items'], 'stretch');
  return (
    <>
      <Field label="Flow">
        <Select
          aria-label="Flow"
          value={flow}
          className="min-w-0 flex-1"
          onChange={(e) => {
            const to = FLOW_IDS.find((id) => id === e.target.value);
            if (to) edit.change({ label: 'Change the layout', ...FLOWS[to] });
          }}
        >
          {FLOW_IDS.map((id) => (
            <option key={id} value={id}>
              {FLOWS[id].name}
            </option>
          ))}
        </Select>
      </Field>
      {flow !== 'block' && (
        <Field label="Gap">
          <Length
            label="Gap"
            mark=""
            value={flow === 'column' ? style['row-gap'] : style['column-gap']}
            css={['column-gap', 'row-gap']}
            prefix="gap"
            look={look}
            edit={edit}
          />
        </Field>
      )}
      {flow === 'grid' && (
        <Field label="Columns">
          <CommitField
            label="Columns"
            mono
            value={String(columns)}
            check={(t) => (/^([1-9]|1[0-2])$/.test(t.trim()) ? null : 'From 1 to 12')}
            onCommit={(t) =>
              edit.change({
                label: 'Change the columns',
                style: { 'grid-template-columns': `repeat(${t.trim()}, minmax(0, 1fr))` },
                utilities: [`grid-cols-${t.trim()}`],
              })
            }
          />
        </Field>
      )}
      {(flow === 'row' || flow === 'column') && (
        <>
          <Field label="Along">
            <Select
              aria-label={flow === 'row' ? 'Place along the row' : 'Place along the column'}
              value={justify in JUSTIFY ? justify : 'other'}
              className="min-w-0 flex-1"
              onChange={(e) => {
                const to = JUSTIFY[e.target.value];
                if (!to) return;
                edit.change({
                  label: 'Change the alignment',
                  style: { 'justify-content': e.target.value },
                  utilities: [to],
                });
              }}
            >
              {EDGES.map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
              <option value="space-between">Spread</option>
              {!(justify in JUSTIFY) && <option value="other">{justify}</option>}
            </Select>
          </Field>
          <Field label="Across">
            <Select
              aria-label={flow === 'row' ? 'Place across the row' : 'Place across the column'}
              value={items in ITEMS ? items : 'other'}
              className="min-w-0 flex-1"
              onChange={(e) => {
                const to = ITEMS[e.target.value];
                if (!to) return;
                edit.change({
                  label: 'Change the alignment',
                  style: { 'align-items': e.target.value },
                  utilities: [to],
                });
              }}
            >
              <option value="stretch">Stretch</option>
              {EDGES.map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
              {!(items in ITEMS) && <option value="other">{items}</option>}
            </Select>
          </Field>
        </>
      )}
    </>
  );
}

/** Padding, or margin (`kind`): both sides of an axis together while they are even, else each side. */
function SpaceFields({ look, edit, kind }: FieldsProps & { kind: 'padding' | 'margin' }) {
  const { style } = look;
  const at = (side: string) => style[`${kind}-${side}`];
  const even = at('left') === at('right') && at('top') === at('bottom');
  const [sides, setSides] = useState(false);
  const name = kind === 'padding' ? 'Padding' : 'Margin';
  const letter = kind === 'padding' ? 'p' : 'm';
  const side = (label: string, mark: string, edges: string[], prefix: string) => (
    <Length
      label={`${name} ${label}`}
      mark={mark}
      value={at(edges[0] ?? '')}
      css={edges.map((e) => `${kind}-${e}`)}
      prefix={`${letter}${prefix}`}
      min={kind === 'margin' ? -9999 : 0}
      look={look}
      edit={edit}
    />
  );
  return (
    <div className="flex flex-col gap-1.5">
      {even && !sides ? (
        <div className="flex gap-2">
          {side('left and right', '↔', ['left', 'right'], 'x')}
          {side('top and bottom', '↕', ['top', 'bottom'], 'y')}
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-x-2 gap-y-1.5">
          {side('left', 'L', ['left'], 'l')}
          {side('top', 'T', ['top'], 't')}
          {side('right', 'R', ['right'], 'r')}
          {side('bottom', 'B', ['bottom'], 'b')}
        </div>
      )}
      {even && (
        <button
          type="button"
          aria-pressed={sides}
          onClick={() => setSides((s) => !s)}
          className="self-start rounded-control text-[11px] text-muted outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-accent"
        >
          {sides ? 'Sides together' : 'Each side'}
        </button>
      )}
    </div>
  );
}

function TextFields({ look, edit }: FieldsProps) {
  const { style } = look;
  const weight = Number(style['font-weight'] ?? 400);
  const align = (style['text-align'] ?? 'left').replace('start', 'left').replace('end', 'right');
  const written = edit.place?.text;
  return (
    <>
      {written ? (
        <CommitField key={written.file} label="Text" value={written.value} maxLength={2000} onCommit={edit.setText} />
      ) : (
        <p className="text-[12px] text-faint">This text comes from data or code: it can’t be changed here.</p>
      )}
      <Field label="Size">
        <Length
          label="Text size"
          mark=""
          value={style['font-size']}
          css={['font-size']}
          make={textSizeClass}
          look={look}
          edit={edit}
        />
        <Select
          aria-label="Weight"
          value={weight}
          className="min-w-0 flex-1"
          onChange={(e) =>
            edit.change({
              label: 'Change the weight',
              style: { 'font-weight': e.target.value },
              utilities: [weightClass(Number(e.target.value))],
            })
          }
        >
          {!WEIGHTS.some(([w]) => w === weight) && <option value={weight}>{weight}</option>}
          {WEIGHTS.map(([w, name]) => (
            <option key={w} value={w}>
              {name}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Align">
        {ALIGNS.map(([id, name, Icon]) => (
          <IconButton
            key={id}
            size="sm"
            label={name}
            aria-pressed={align === id}
            className={align === id ? 'bg-hover text-foreground' : ''}
            onClick={() =>
              edit.change({ label: 'Align the text', style: { 'text-align': id }, utilities: [`text-${id}`] })
            }
          >
            <Icon />
          </IconButton>
        ))}
      </Field>
    </>
  );
}

/** While its size can be written, the element can be resized on the canvas too (`ElementHandles`). */
function useResizable(frameId: string, path: string, edit: ElementEdit | null, theme: Theme | null) {
  const latest = useRef({ edit, theme });
  latest.current = { edit, theme };
  const can = edit !== null && theme !== null;
  useEffect(() => {
    if (!can) return;
    const target: ResizeTarget = {
      frameId,
      path,
      preview: (style) => latest.current.edit?.preview(style),
      resize: ({ width, height }) => {
        const { edit: now, theme: scale } = latest.current;
        if (!now || !scale) return;
        const style: Record<string, string> = {};
        const utilities: string[] = [];
        if (width !== undefined) {
          style.width = `${width}px`;
          utilities.push(spacingClass('w', width, scale));
        }
        if (height !== undefined) {
          style.height = `${height}px`;
          utilities.push(spacingClass('h', height, scale));
        }
        now.change({ label: 'Resize', style, utilities });
      },
    };
    setResizeTarget(target);
    return () => setResizeTarget(null, target);
  }, [can, frameId, path]);
}

/** A place to write in, as the list names it: the file, or which uses of a component it changes. */
function placeName(p: SourcePlace): string {
  const at = `${p.file.split('/').slice(-2).join('/')}:${p.line}`;
  if (p.instance) return `Only this ${p.instance} · ${at}`;
  if (p.uses > 1 && p.component) return `Every ${p.component} (${p.uses}) · ${at}`;
  return at;
}

const colorChange = (prefix: 'bg' | 'text', color: string, css: string): LookChange => ({
  label: prefix === 'bg' ? 'Change the fill' : 'Change the colour',
  style: { [prefix === 'bg' ? 'background-color' : 'color']: css },
  utilities: [colorClass(prefix, color)],
});

/**
 * The selected element's look, changed by hand: its text, size, layout, padding, type, colours and corners. A change
 * shows in the page at once and is written in the project's code, for the sizes the frame stands for. Where the code
 * was not found, it says so: the agent below can do it.
 */
export function StylePanel({
  projectId,
  root,
  frame,
  facts,
}: {
  projectId: string;
  root: string;
  frame: Frame;
  facts: ElementFacts;
}) {
  const edit = useElementEdit(projectId, root, frame, facts);
  const { look, places, place, note } = edit;
  useResizable(frame.id, facts.path, look && place?.editable ? edit : null, look?.theme ?? null);
  if (!look || !places)
    return <Block title="Edit">{<p className="text-[12px] text-faint">Finding its code…</p>}</Block>;
  const several = places.length > 1;
  const alone = places.some((p) => p.instance);
  const where = several && (
    <>
      <Field label="In">
        <Select
          aria-label="Where it is written"
          value={place ? places.indexOf(place) : ''}
          className="min-w-0 flex-1"
          onChange={(e) => edit.choose(Number(e.target.value))}
        >
          {!place && <option value="">Choose…</option>}
          {places.map((p, i) => (
            <option key={`${p.file}:${p.start}`} value={i}>
              {placeName(p)}
            </option>
          ))}
        </Select>
      </Field>
      {!place && (
        <p className="text-[12px] text-muted">
          {alone
            ? 'Change it in its component, for every use, or on this use only?'
            : 'Several places fit this element: choose the one to change.'}
        </p>
      )}
    </>
  );
  if (!place && several) return <Block title="Edit">{where}</Block>;
  if (!place || !place.editable) {
    return (
      <Block title="Edit">
        {where}
        <p className="text-[12px] text-muted">
          {place
            ? `Its classes are put together in ${place.file}:${place.line}, so they can’t be changed here.`
            : 'AVA didn’t find where it is written.'}{' '}
          Say what to change under “Ask an agent”.
        </p>
      </Block>
    );
  }
  const fields = { look, edit };
  return (
    <>
      <Block title="Edit">
        {where || (
          <p className="truncate font-mono text-[11.5px] text-muted" title={`${place.file}:${place.line}`}>
            {place.file.split('/').pop()}:{place.line}
          </p>
        )}
        {place.instance && (
          <p className="text-[12px] text-muted">Written on this {place.instance} only: the others stay as they are.</p>
        )}
        {place.uses > 1 && place.component && (
          <p className="text-[12px] text-warning">
            {place.component} is used in {place.uses} places: a change shows in all of them.
          </p>
        )}
        {note && (
          <p role="status" className={`text-[12px] break-words ${note.bad ? 'text-danger' : 'text-muted'}`}>
            {note.text}
          </p>
        )}
      </Block>
      {look.text !== null && (
        <Block title="Text">
          <TextFields {...fields} />
        </Block>
      )}
      <Block title="Size">
        <SizeFields {...fields} />
      </Block>
      {look.text === null && (
        <Block title="Layout">
          <LayoutFields {...fields} />
        </Block>
      )}
      <Block title="Padding">
        <SpaceFields kind="padding" {...fields} />
      </Block>
      <Block title="Margin">
        <SpaceFields kind="margin" {...fields} />
      </Block>
      <Block title="Colours">
        <Field label="Text">
          <ColorField
            label="Text colour"
            value={look.style.color ?? ''}
            theme={look.theme}
            onPick={(color, css) => edit.change(colorChange('text', color, css))}
          />
        </Field>
        <Field label="Fill">
          <ColorField
            label="Fill"
            value={look.style['background-color'] ?? ''}
            theme={look.theme}
            onPick={(color, css) => edit.change(colorChange('bg', color, css))}
          />
        </Field>
        <Field label="Corners">
          <Length
            label="Corners"
            mark=""
            value={look.style['border-top-left-radius']}
            css={['border-radius']}
            make={radiusClass}
            {...fields}
          />
        </Field>
      </Block>
    </>
  );
}
