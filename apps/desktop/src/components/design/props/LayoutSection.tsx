import {
  ArrowDownIcon,
  ArrowRightIcon,
  LinkSimpleHorizontalBreakIcon,
  LinkSimpleHorizontalIcon,
} from '@getnothing/icons';
import { useState } from 'react';

import { flowsIn } from '@/lib/design/edits';
import { patchEach, setEach, sharedValue } from '@/lib/design/props';
import type { Layout, SizeMode } from '@/lib/design/types';

import { IconButton, Select } from '../../ui';
import { type FieldValue, NumberField, Row, Section, Segmented } from './Fields';
import type { SectionProps } from './types';

const SIZING: { id: SizeMode; label: string }[] = [
  { id: 'fixed', label: 'Fixed' },
  { id: 'hug', label: 'Hug' },
  { id: 'fill', label: 'Fill' },
];

const asField = (s: ReturnType<typeof sharedValue<number>>): FieldValue => (s.mixed ? 'mixed' : s.value);

/** Position, size and sizing: where a layer is and how it takes its space. */
export function PositionSection({ doc, nodes, ids, disabled, commit }: SectionProps) {
  const placed = ids.every((id) => !flowsIn(doc, id));
  const inFrame = nodes.every((n) => n.parent);
  const icons = nodes.every((n) => n.type === 'icon');
  const anyIcon = nodes.some((n) => n.type === 'icon');
  const number = (label: string, attr: 'x' | 'y' | 'width' | 'height', name: string, min?: number) => {
    const shared = sharedValue(nodes, (n) => n[attr]);
    const horizontal = attr === 'x' || attr === 'width';
    // A hugging or filling axis has no size of its own to type.
    const sized = nodes.every(
      (n) =>
        (horizontal ? n.sizing?.h : n.sizing?.v) === undefined || (horizontal ? n.sizing?.h : n.sizing?.v) === 'fixed',
    );
    return (
      <NumberField
        label={label}
        value={asField(shared)}
        min={min}
        disabled={disabled || ((attr === 'width' || attr === 'height') && !sized)}
        onCommit={(v) => commit(`Change ${name}`, setEach(ids, attr, v))}
      />
    );
  };
  const sizing = (axis: 'h' | 'v') => {
    const shared = sharedValue(nodes, (n) => n.sizing?.[axis] ?? 'fixed');
    return (
      <Select
        aria-label={axis === 'h' ? 'Width sizing' : 'Height sizing'}
        disabled={disabled}
        value={shared.mixed ? '' : (shared.value ?? 'fixed')}
        onChange={(e) =>
          commit(
            axis === 'h' ? 'Change width sizing' : 'Change height sizing',
            patchEach(doc, ids, 'sizing', { [axis]: e.target.value === 'fixed' ? undefined : e.target.value }),
          )
        }
        className="w-full"
      >
        {shared.mixed && <option value="">Mixed</option>}
        {SIZING.filter((o) => o.id !== 'fill' || ids.every((id) => flowsIn(doc, id))).map((o) => (
          <option key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
      </Select>
    );
  };
  return (
    <Section title="Position and size">
      {placed && (
        <div className="grid grid-cols-2 gap-1.5">
          {number('X', 'x', 'X')}
          {number('Y', 'y', 'Y')}
        </div>
      )}
      <div className="grid grid-cols-2 gap-1.5">
        {number('W', 'width', 'width', 0)}
        {!icons && number('H', 'height', 'height', 0)}
      </div>
      {inFrame && !anyIcon && (
        <div className="grid grid-cols-2 gap-1.5">
          {sizing('h')}
          {sizing('v')}
        </div>
      )}
    </Section>
  );
}

const ALIGN: Layout['align'][] = ['start', 'center', 'end', 'stretch'];
const JUSTIFY: Layout['justify'][] = ['start', 'center', 'end', 'between'];

/** A frame's flex layout: direction, gap, padding, alignment, wrap. */
export function LayoutSection({ doc, nodes, ids, disabled, commit }: SectionProps) {
  const [linked, setLinked] = useState(true);
  const flex = sharedValue(nodes, (n) => !!n.layout && (n.layout.mode ?? 'flex') === 'flex');
  const on = !flex.mixed && flex.value === true;
  const patch = (label: string, p: Record<string, unknown>) =>
    commit(label, patchEach(doc, ids, 'layout', p, { mode: 'flex' }));
  const direction = sharedValue(nodes, (n) => n.layout?.direction ?? 'column');
  const gap = sharedValue(nodes, (n) => n.layout?.gap ?? 0);
  const padding = sharedValue(nodes, (n) => n.layout?.padding ?? [0, 0, 0, 0]);
  const align = sharedValue(nodes, (n) => n.layout?.align ?? 'start');
  const justify = sharedValue(nodes, (n) => n.layout?.justify ?? 'start');
  const wrap = sharedValue(nodes, (n) => n.layout?.wrap ?? false);
  const pad = padding.mixed ? null : (padding.value ?? [0, 0, 0, 0]);
  const allEqual = pad !== null && pad.every((p) => p === pad[0]);
  const setPad = (side: number | null, v: number | null) => {
    const base = pad ?? [0, 0, 0, 0];
    const next = side === null ? [v ?? 0, v ?? 0, v ?? 0, v ?? 0] : base.map((p, i) => (i === side ? (v ?? 0) : p));
    patch('Change padding', { padding: next });
  };
  return (
    <Section
      title="Layout"
      action={
        <label className="flex items-center gap-1.5 text-xs text-muted">
          Flex
          <input
            type="checkbox"
            aria-label="Flex layout"
            disabled={disabled}
            checked={on}
            onChange={(e) =>
              commit(
                e.target.checked ? 'Turn flex on' : 'Turn flex off',
                patchEach(doc, ids, 'layout', { mode: e.target.checked ? 'flex' : 'none' }, {}),
              )
            }
            className="accent-(--color-accent)"
          />
        </label>
      }
    >
      {on && (
        <>
          <Row label="Direction">
            <Segmented
              label="Direction"
              disabled={disabled}
              value={direction.mixed ? null : (direction.value ?? 'column')}
              options={[
                { id: 'row', title: 'Row', label: <ArrowRightIcon /> },
                { id: 'column', title: 'Column', label: <ArrowDownIcon /> },
              ]}
              onChange={(v) => patch('Change direction', { direction: v })}
            />
            <label className="ml-auto flex items-center gap-1.5 text-xs text-muted">
              Wrap
              <input
                type="checkbox"
                aria-label="Wrap"
                disabled={disabled}
                checked={!wrap.mixed && wrap.value === true}
                onChange={(e) => patch('Change wrap', { wrap: e.target.checked ? true : undefined })}
                className="accent-(--color-accent)"
              />
            </label>
          </Row>
          <div className="grid grid-cols-2 gap-1.5">
            <NumberField
              label="Gap"
              min={0}
              disabled={disabled}
              value={gap.mixed ? 'mixed' : gap.value}
              onCommit={(v) => patch('Change gap', { gap: v ?? 0 })}
              className="[&>span]:w-8"
            />
          </div>
          <div className="flex items-start gap-1">
            <div className="grid min-w-0 flex-1 grid-cols-2 gap-1.5">
              {linked && (allEqual || padding.mixed) ? (
                <NumberField
                  label="Pad"
                  min={0}
                  disabled={disabled}
                  value={padding.mixed || !pad ? 'mixed' : pad[0]}
                  onCommit={(v) => setPad(null, v)}
                  className="[&>span]:w-8"
                />
              ) : (
                (['T', 'R', 'B', 'L'] as const).map((s, i) => (
                  <NumberField
                    key={s}
                    label={s}
                    min={0}
                    disabled={disabled}
                    value={pad ? pad[i] : 'mixed'}
                    onCommit={(v) => setPad(i, v)}
                  />
                ))
              )}
            </div>
            <IconButton
              label={linked ? 'Edit each side' : 'Link the sides'}
              size="sm"
              disabled={disabled}
              onClick={() => setLinked(!linked)}
              className="mt-0.5"
            >
              {linked ? <LinkSimpleHorizontalIcon /> : <LinkSimpleHorizontalBreakIcon />}
            </IconButton>
          </div>
          <Row label="Align">
            <Select
              aria-label="Align items"
              disabled={disabled}
              value={align.mixed ? '' : (align.value ?? 'start')}
              onChange={(e) => patch('Change align', { align: e.target.value })}
              className="w-full"
            >
              {align.mixed && <option value="">Mixed</option>}
              {ALIGN.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </Select>
          </Row>
          <Row label="Justify">
            <Select
              aria-label="Justify content"
              disabled={disabled}
              value={justify.mixed ? '' : (justify.value ?? 'start')}
              onChange={(e) => patch('Change justify', { justify: e.target.value })}
              className="w-full"
            >
              {justify.mixed && <option value="">Mixed</option>}
              {JUSTIFY.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </Select>
          </Row>
        </>
      )}
    </Section>
  );
}
