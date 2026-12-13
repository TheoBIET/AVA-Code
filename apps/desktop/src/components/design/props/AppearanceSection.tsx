import { LinkSimpleHorizontalBreakIcon, LinkSimpleHorizontalIcon, PlusIcon, XIcon } from '@getnothing/icons';
import { useState } from 'react';

import { setEach, sharedValue } from '@/lib/design/props';
import type { Node, Shadow, Stroke, StrokeAlign } from '@/lib/design/types';

import { IconButton, Select } from '../../ui';
import { ColorField } from '../ColorField';
import { NumberField, Row, Section } from './Fields';
import type { SectionProps } from './types';

/** The shared list attribute, with the edit that rewrites it on every selected node. */
function useList<T>(props: SectionProps, attr: 'fills' | 'strokes' | 'shadows', get: (n: Node) => T[] | undefined) {
  const shared = sharedValue(props.nodes, get);
  const list = shared.mixed ? null : (shared.value ?? []);
  const write = (label: string, next: T[]) => props.commit(label, setEach(props.ids, attr, next.length ? next : null));
  return { mixed: shared.mixed, list, write };
}

/** The stroke position a select value names. */
function strokeAlign(value: string): StrokeAlign {
  return value === 'center' || value === 'outside' ? value : 'inside';
}

function Mixed({ what, onReset, disabled }: { what: string; onReset: () => void; disabled: boolean }) {
  return (
    <div className="flex items-center justify-between text-xs text-muted">
      <span>Mixed {what}</span>
      <button type="button" disabled={disabled} onClick={onReset} className="text-accent-text disabled:opacity-40">
        Reset
      </button>
    </div>
  );
}

function Remove({ label, onClick, disabled }: { label: string; onClick: () => void; disabled: boolean }) {
  return (
    <IconButton label={label} size="sm" disabled={disabled} onClick={onClick}>
      <XIcon />
    </IconButton>
  );
}

/** Fills, strokes, radius, shadows and opacity: how a layer looks. */
export function AppearanceSection(props: SectionProps) {
  const { nodes, ids, tokens, mode, disabled, commit } = props;
  const fills = useList(props, 'fills', (n) => n.fills);
  const strokes = useList(props, 'strokes', (n) => n.strokes);
  const shadows = useList(props, 'shadows', (n) => n.shadows);
  const [linked, setLinked] = useState(true);
  const colored = nodes.every((n) => n.type !== 'image');
  const single = nodes.every((n) => n.type === 'text' || n.type === 'icon');
  const rounded = nodes.every((n) => n.type !== 'ellipse' && n.type !== 'text' && n.type !== 'icon');
  const radius = sharedValue(nodes, (n) => n.radius ?? [0, 0, 0, 0]);
  const rad = radius.mixed ? null : (radius.value ?? [0, 0, 0, 0]);
  const opacity = sharedValue(nodes, (n) => n.opacity ?? 1);
  const setRadius = (corner: number | null, v: number | null) => {
    const base = rad ?? [0, 0, 0, 0];
    const n = v ?? 0;
    commit(
      'Change radius',
      setEach(ids, 'radius', corner === null ? [n, n, n, n] : base.map((r, i) => (i === corner ? n : r))),
    );
  };

  return (
    <>
      {colored && (
        <Section
          title={single ? 'Colour' : 'Fill'}
          action={
            <IconButton
              label="Add a fill"
              size="sm"
              disabled={disabled || (single && (fills.list?.length ?? 0) >= 1)}
              onClick={() => fills.write('Add a fill', [...(fills.list ?? []), { color: '#d4d4d8' }])}
            >
              <PlusIcon />
            </IconButton>
          }
        >
          {fills.mixed && (
            <Mixed
              what="fills"
              disabled={disabled}
              onReset={() => fills.write('Reset fills', [{ color: '#d4d4d8' }])}
            />
          )}
          {fills.list?.map((fill, i) => (
            <div key={i} className="flex items-center gap-1">
              {fill.gradient ? (
                <span className="flex-1 text-xs text-muted">Gradient</span>
              ) : (
                <ColorField
                  label="Fill colour"
                  value={fill.color}
                  tokens={tokens}
                  mode={mode}
                  disabled={disabled}
                  onChange={(color) =>
                    fills.write(
                      'Change fill',
                      (fills.list ?? []).map((f, j) => (j === i ? { ...f, color } : f)),
                    )
                  }
                />
              )}
              <div className="w-16 shrink-0">
                <NumberField
                  label="%"
                  min={0}
                  max={100}
                  integer
                  disabled={disabled}
                  value={Math.round((fill.opacity ?? 1) * 100)}
                  onCommit={(v) =>
                    fills.write(
                      'Change fill opacity',
                      (fills.list ?? []).map((f, j) => (j === i ? { ...f, opacity: (v ?? 100) / 100 } : f)),
                    )
                  }
                />
              </div>
              <Remove
                label="Remove the fill"
                disabled={disabled}
                onClick={() =>
                  fills.write(
                    'Remove a fill',
                    (fills.list ?? []).filter((_, j) => j !== i),
                  )
                }
              />
            </div>
          ))}
        </Section>
      )}
      {!nodes.some((n) => n.type === 'text' || n.type === 'icon') && (
        <Section
          title="Stroke"
          action={
            <IconButton
              label="Add a stroke"
              size="sm"
              disabled={disabled}
              onClick={() => strokes.write('Add a stroke', [...(strokes.list ?? []), { color: '#71717a', width: 1 }])}
            >
              <PlusIcon />
            </IconButton>
          }
        >
          {strokes.mixed && (
            <Mixed
              what="strokes"
              disabled={disabled}
              onReset={() => strokes.write('Reset strokes', [{ color: '#71717a', width: 1 }])}
            />
          )}
          {strokes.list?.map((stroke, i) => {
            const edit = (label: string, patch: Partial<Stroke>) =>
              strokes.write(
                label,
                (strokes.list ?? []).map((s, j) => (j === i ? { ...s, ...patch } : s)),
              );
            return (
              <div key={i} className="flex flex-col gap-1">
                <div className="flex items-center gap-1">
                  <ColorField
                    label="Stroke colour"
                    value={stroke.color}
                    tokens={tokens}
                    mode={mode}
                    disabled={disabled}
                    onChange={(color) => edit('Change stroke', { color })}
                  />
                  <Remove
                    label="Remove the stroke"
                    disabled={disabled}
                    onClick={() =>
                      strokes.write(
                        'Remove a stroke',
                        (strokes.list ?? []).filter((_, j) => j !== i),
                      )
                    }
                  />
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <NumberField
                    label="W"
                    min={0}
                    disabled={disabled}
                    value={stroke.width}
                    onCommit={(v) => edit('Change stroke width', { width: v ?? 0 })}
                  />
                  <Select
                    aria-label="Stroke position"
                    disabled={disabled}
                    value={stroke.align ?? 'inside'}
                    onChange={(e) => edit('Change stroke position', { align: strokeAlign(e.target.value) })}
                  >
                    <option value="inside">Inside</option>
                    <option value="center">Center</option>
                    <option value="outside">Outside</option>
                  </Select>
                </div>
              </div>
            );
          })}
        </Section>
      )}
      <Section title="Appearance">
        {rounded && (
          <div className="flex items-start gap-1">
            <div className="grid min-w-0 flex-1 grid-cols-2 gap-1.5">
              {linked && (radius.mixed || (rad && rad.every((r) => r === rad[0]))) ? (
                <NumberField
                  label="Radius"
                  min={0}
                  disabled={disabled}
                  value={radius.mixed || !rad ? 'mixed' : rad[0]}
                  onCommit={(v) => setRadius(null, v)}
                  className="col-span-2 [&>span]:w-12"
                />
              ) : (
                (['TL', 'TR', 'BR', 'BL'] as const).map((c, i) => (
                  <NumberField
                    key={c}
                    label={c}
                    min={0}
                    disabled={disabled}
                    value={rad ? rad[i] : 'mixed'}
                    onCommit={(v) => setRadius(i, v)}
                    className="[&>span]:w-7"
                  />
                ))
              )}
            </div>
            <IconButton
              label={linked ? 'Edit each corner' : 'Link the corners'}
              size="sm"
              disabled={disabled}
              onClick={() => setLinked(!linked)}
              className="mt-0.5"
            >
              {linked ? <LinkSimpleHorizontalIcon /> : <LinkSimpleHorizontalBreakIcon />}
            </IconButton>
          </div>
        )}
        <NumberField
          label="Opacity %"
          min={0}
          max={100}
          integer
          disabled={disabled}
          value={opacity.mixed ? 'mixed' : Math.round((opacity.value ?? 1) * 100)}
          onCommit={(v) => commit('Change opacity', setEach(ids, 'opacity', v === null || v === 100 ? null : v / 100))}
          className="[&>span]:w-20 [&>span]:text-left"
        />
      </Section>
      {!nodes.some((n) => n.type === 'text' || n.type === 'icon' || n.type === 'image') && (
        <Section
          title="Shadows"
          action={
            <IconButton
              label="Add a shadow"
              size="sm"
              disabled={disabled}
              onClick={() =>
                shadows.write('Add a shadow', [...(shadows.list ?? []), { y: 4, blur: 12, color: '#00000033' }])
              }
            >
              <PlusIcon />
            </IconButton>
          }
        >
          {shadows.mixed && (
            <Mixed
              what="shadows"
              disabled={disabled}
              onReset={() => shadows.write('Reset shadows', [{ y: 4, blur: 12, color: '#00000033' }])}
            />
          )}
          {shadows.list?.map((shadow, i) => {
            const edit = (label: string, patch: Partial<Shadow>) =>
              shadows.write(
                label,
                (shadows.list ?? []).map((s, j) => (j === i ? { ...s, ...patch } : s)),
              );
            return (
              <div key={i} className="flex flex-col gap-1">
                <div className="flex items-center gap-1">
                  <ColorField
                    label="Shadow colour"
                    value={shadow.color}
                    tokens={tokens}
                    mode={mode}
                    disabled={disabled}
                    onChange={(color) => edit('Change shadow', { color })}
                  />
                  <Remove
                    label="Remove the shadow"
                    disabled={disabled}
                    onClick={() =>
                      shadows.write(
                        'Remove a shadow',
                        (shadows.list ?? []).filter((_, j) => j !== i),
                      )
                    }
                  />
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <NumberField
                    label="X"
                    disabled={disabled}
                    value={shadow.x ?? 0}
                    onCommit={(v) => edit('Change shadow', { x: v ?? 0 })}
                  />
                  <NumberField
                    label="Y"
                    disabled={disabled}
                    value={shadow.y ?? 0}
                    onCommit={(v) => edit('Change shadow', { y: v ?? 0 })}
                  />
                  <NumberField
                    label="B"
                    min={0}
                    disabled={disabled}
                    value={shadow.blur ?? 0}
                    onCommit={(v) => edit('Change shadow', { blur: v ?? 0 })}
                  />
                  <NumberField
                    label="S"
                    disabled={disabled}
                    value={shadow.spread ?? 0}
                    onCommit={(v) => edit('Change shadow', { spread: v ?? 0 })}
                  />
                </div>
                <Row label="Inset">
                  <input
                    type="checkbox"
                    aria-label="Inset shadow"
                    disabled={disabled}
                    checked={shadow.inset === true}
                    onChange={(e) => edit('Change shadow', { inset: e.target.checked ? true : undefined })}
                    className="accent-(--color-accent)"
                  />
                </Row>
              </div>
            );
          })}
        </Section>
      )}
    </>
  );
}
