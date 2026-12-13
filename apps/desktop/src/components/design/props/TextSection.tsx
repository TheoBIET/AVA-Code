import { TextAlignCenterIcon, TextAlignLeftIcon, TextAlignRightIcon, TextItalicIcon } from '@getnothing/icons';

import { fontChoices, patchEach, setEach, sharedValue } from '@/lib/design/props';
import type { Font, ImageFit, TextAlign } from '@/lib/design/types';

import { IconButton, Select } from '../../ui';
import { NumberField, Row, Section, Segmented, TextField } from './Fields';
import type { SectionProps } from './types';

const BASE_FONT: Font = { family: '', size: 16, weight: 400 };
const WEIGHTS = [100, 200, 300, 400, 500, 600, 700, 800, 900];

/** Typography of text layers; `families` are the Mac's fonts. */
export function TextSection(props: SectionProps & { families: string[] }) {
  const { doc, nodes, ids, tokens, mode, disabled, commit, families } = props;
  const font = (label: string, patch: Partial<Font>) => commit(label, patchEach(doc, ids, 'font', patch, BASE_FONT));
  const family = sharedValue(nodes, (n) => n.font?.family ?? '');
  const size = sharedValue(nodes, (n) => n.font?.size ?? 16);
  const weight = sharedValue(nodes, (n) => n.font?.weight ?? 400);
  const italic = sharedValue(nodes, (n) => n.font?.italic ?? false);
  const lineHeight = sharedValue(nodes, (n) => n.font?.lineHeight);
  const spacing = sharedValue(nodes, (n) => n.font?.letterSpacing);
  const align = sharedValue(nodes, (n) => n.textAlign ?? 'left');
  const choices = fontChoices(families, tokens, mode);
  const current = family.mixed ? '' : (family.value ?? '');
  const known =
    !current || choices.tokens.some((t) => `var(--${t.name})` === current) || choices.families.includes(current);
  return (
    <Section title="Text">
      <Row label="Font">
        <Select
          aria-label="Font family"
          disabled={disabled}
          value={family.mixed ? '' : current}
          onChange={(e) => font('Change font', { family: e.target.value })}
          className="w-full"
        >
          {family.mixed && <option value="">Mixed</option>}
          {!family.mixed && !current && <option value="">Choose…</option>}
          {!known && <option value={current}>{current}</option>}
          {choices.tokens.length > 0 && (
            <optgroup label="Tokens">
              {choices.tokens.map((t) => (
                <option key={t.name} value={`var(--${t.name})`}>
                  {t.name}
                </option>
              ))}
            </optgroup>
          )}
          <optgroup label="Fonts">
            {choices.families.map((f) => (
              <option key={f} value={f}>
                {f}
              </option>
            ))}
          </optgroup>
        </Select>
      </Row>
      <div className="grid grid-cols-2 gap-1.5">
        <NumberField
          label="Size"
          min={1}
          disabled={disabled}
          value={size.mixed ? 'mixed' : size.value}
          onCommit={(v) => font('Change font size', { size: v ?? 16 })}
          className="[&>span]:w-8"
        />
        <Select
          aria-label="Font weight"
          disabled={disabled}
          value={weight.mixed ? '' : String(weight.value ?? 400)}
          onChange={(e) => font('Change font weight', { weight: Number(e.target.value) })}
        >
          {weight.mixed && <option value="">Mixed</option>}
          {WEIGHTS.map((w) => (
            <option key={w} value={w}>
              {w}
            </option>
          ))}
        </Select>
        <NumberField
          label="Line"
          min={0}
          disabled={disabled}
          step={0.05}
          value={lineHeight.mixed ? 'mixed' : lineHeight.value}
          placeholder="Auto"
          onCommit={(v) => font('Change line height', { lineHeight: v ?? undefined })}
          className="[&>span]:w-8"
        />
        <NumberField
          label="Track"
          disabled={disabled}
          step={0.1}
          value={spacing.mixed ? 'mixed' : spacing.value}
          placeholder="0"
          onCommit={(v) => font('Change letter spacing', { letterSpacing: v ?? undefined })}
          className="[&>span]:w-10"
        />
      </div>
      <div className="flex items-center gap-1">
        <Segmented<TextAlign>
          label="Text align"
          disabled={disabled}
          value={align.mixed ? null : (align.value ?? 'left')}
          options={[
            { id: 'left', title: 'Align left', label: <TextAlignLeftIcon /> },
            { id: 'center', title: 'Align center', label: <TextAlignCenterIcon /> },
            { id: 'right', title: 'Align right', label: <TextAlignRightIcon /> },
          ]}
          onChange={(v) => commit('Change text align', setEach(ids, 'textAlign', v === 'left' ? null : v))}
        />
        <IconButton
          label="Italic"
          aria-pressed={!italic.mixed && italic.value === true}
          disabled={disabled}
          onClick={() => font('Toggle italic', { italic: italic.mixed || !italic.value ? true : undefined })}
          className={!italic.mixed && italic.value ? 'bg-selected text-foreground' : ''}
        >
          <TextItalicIcon />
        </IconButton>
      </div>
    </Section>
  );
}

/** An image's fit. */
export function ImageSection({ nodes, ids, disabled, commit }: SectionProps) {
  const fit = sharedValue(nodes, (n) => n.fit ?? 'cover');
  return (
    <Section title="Image">
      <Row label="Fit">
        <Segmented<ImageFit>
          label="Image fit"
          disabled={disabled}
          value={fit.mixed ? null : (fit.value ?? 'cover')}
          options={[
            { id: 'cover', title: 'Cover', label: 'Cover' },
            { id: 'contain', title: 'Contain', label: 'Contain' },
            { id: 'fill', title: 'Fill', label: 'Fill' },
          ]}
          onChange={(v) => commit('Change image fit', setEach(ids, 'fit', v === 'cover' ? null : v))}
        />
      </Row>
    </Section>
  );
}

/** An icon's name (getnothing's) and stroke width, drawn in the getnothing style closest to it (`iconVariant`). */
export function IconSection({ nodes, ids, disabled, commit }: SectionProps) {
  const name = sharedValue(nodes, (n) => n.icon ?? '');
  const stroke = sharedValue(nodes, (n) => n.iconStroke);
  return (
    <Section title="Icon">
      <Row label="Name">
        <TextField
          label="Icon name"
          disabled={disabled}
          value={name.mixed ? '' : (name.value ?? '')}
          placeholder={name.mixed ? 'Mixed' : 'house'}
          onCommit={(v) => commit('Change icon', setEach(ids, 'icon', v.trim() || null))}
        />
      </Row>
      <NumberField
        label="Stroke"
        min={0.25}
        max={4}
        step={0.25}
        disabled={disabled}
        value={stroke.mixed ? 'mixed' : stroke.value}
        placeholder="1.5"
        onCommit={(v) => commit('Change icon stroke', setEach(ids, 'iconStroke', v))}
        className="[&>span]:w-10"
      />
    </Section>
  );
}
