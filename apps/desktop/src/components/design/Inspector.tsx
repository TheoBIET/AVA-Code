import {
  ArrowSquareOutIcon,
  ArrowsLeftRightIcon,
  CameraIcon,
  CameraPlusIcon,
  CaretLeftIcon,
  ChatCircleIcon,
  ClipboardIcon,
  DownloadSimpleIcon,
  PlusIcon,
  SparkleIcon,
  StarIcon,
  XIcon,
} from '@getnothing/icons';
import { memo, type ReactNode, useEffect, useRef, useState } from 'react';

import type { RunEdit } from '@/lib/design/editQueue';
import { framePath } from '@/lib/design/frameUrl';
import type { AlignEdge } from '@/lib/design/geometry';
import { draftAfter, renameChange, renameValue } from '@/lib/design/layers';
import { pickChange, pickTarget } from '@/lib/design/picks';
import { openProof } from '@/lib/design/proofs';
import type { ElementFacts as Facts } from '@/lib/design/protocol';
import { itemOf, resizeChanges, resizePreview } from '@/lib/design/selection';
import { addTwinChanges, groupOf } from '@/lib/design/twins';
import {
  type Change,
  type Comment,
  type Frame,
  type Page,
  PRESETS,
  type PresetId,
  type Proof,
  type ServerStatus,
} from '@/lib/design/types';
import { timeAgo } from '@/lib/time';

import { MarkdownEditor } from '../MarkdownEditor';
import { Button, IconButton, Input, Select } from '../ui';
import { ElementFacts } from './ElementFacts';
import { AlignButtons } from './SelectionView';
import { copyPng, exportPng } from './shots';

const PRESET_IDS: PresetId[] = ['desktop', 'laptop', 'tablet', 'phone'];
const MAX_VARIANT = 24;

/** The preset a frame's size is, either way round, or null for a free size. */
function presetOf(frame: Frame): PresetId | null {
  return (
    PRESET_IDS.find((id) => {
      const p = PRESETS[id];
      return (
        (p.width === frame.width && p.height === frame.height) || (p.width === frame.height && p.height === frame.width)
      );
    }) ?? null
  );
}

/** A titled block of the panel, under a hairline. */
function Block({ title, children, action }: { title?: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="flex flex-col gap-2 border-t border-border px-3 py-3 first:border-t-0">
      {(title || action) && (
        <div className="flex min-h-5 items-center justify-between gap-2">
          {title && <h3 className="text-[11px] font-medium text-faint">{title}</h3>}
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

/** A label left, its field right, on one 30 px line. */
function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex min-h-[30px] items-center gap-2">
      <span className="w-14 shrink-0 text-[12px] text-muted">{label}</span>
      <div className="flex min-w-0 flex-1 items-center gap-1">{children}</div>
    </label>
  );
}

/** A text field kept on Enter or blur (Escape puts the value back); `check` says why a value is refused. */
function CommitField({
  value,
  label,
  onCommit,
  check,
  mono = false,
  maxLength,
  placeholder,
}: {
  value: string;
  label: string;
  onCommit: (value: string) => void;
  check?: (value: string) => string | null;
  mono?: boolean;
  maxLength?: number;
  placeholder?: string;
}) {
  const [text, setText] = useState(value);
  const [error, setError] = useState<string | null>(null);
  // A new value (an agent's batch) shows unless the user is typing: their text is not replaced under them.
  const shown = useRef(value);
  useEffect(() => {
    const before = shown.current;
    shown.current = value;
    setText((t) => draftAfter(t, before, value));
    setError(null);
  }, [value]);
  const commit = () => {
    if (text === value) return;
    const why = check?.(text) ?? null;
    setError(why);
    if (!why) onCommit(text);
  };
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      <Input
        aria-label={label}
        aria-invalid={error ? true : undefined}
        value={text}
        maxLength={maxLength}
        placeholder={placeholder}
        onChange={(e) => {
          setText(e.target.value);
          setError(null);
        }}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
          else if (e.key === 'Escape') {
            setText(value);
            setError(null);
            e.currentTarget.blur();
          }
          e.stopPropagation();
        }}
        className={`h-7 w-full ${mono ? 'font-mono text-[12px]' : ''}`}
      />
      {error && <p className="text-[11px] text-danger">{error}</p>}
    </div>
  );
}

/** A number field kept on Enter or blur. */
function NumberField({ value, label, onCommit }: { value: number; label: string; onCommit: (n: number) => void }) {
  return (
    <CommitField
      value={String(Math.round(value))}
      label={label}
      mono
      check={(t) => (/^\d{1,5}$/.test(t.trim()) ? null : 'A whole number')}
      onCommit={(t) => onCommit(Number(t.trim()))}
    />
  );
}

export type ElementSelection = { frameId: string; facts: Facts };

export type InspectorProps = {
  projectId: string;
  root: string;
  page: Page;
  picks: Record<string, string>;
  comments: Comment[];
  proofs: Proof[];
  server: ServerStatus | null;
  selected: string[];
  element: ElementSelection | null;
  run: RunEdit;
  newId: () => string;
  units: number;
  onAlign: (edge: AlignEdge) => void;
  onDistribute: (axis: 'x' | 'y') => void;
  onClearElement: () => void;
  onComment: () => void;
  onOpenComment: (id: string) => void;
  onCaptureBefore: () => void;
  onCaptureAfter: () => void;
  onAsk: (ask: string) => void;
  onBrowse: ((frame: Frame) => void) | null;
};

/**
 * The Design view's right panel, a plate beside the canvas: what is selected. A frame: its name, URL path, size (preset,
 * orientation, width and height), twins, section, variant, the pick star and Export PNG. Several items: align and
 * distribute. An element of a frame's page: its facts (read only), its comments, Comment, Capture, Export PNG, Capture
 * before and after (a proof), and Ask an agent.
 */
function InspectorView(props: InspectorProps) {
  const { page, selected, element } = props;
  const frame = element ? page.frames.find((f) => f.id === element.frameId) : undefined;
  let body: ReactNode;
  if (element && frame) body = <ElementPanel {...props} element={element} frame={frame} />;
  else if (selected.length >= 2) body = <ManyPanel {...props} />;
  else if (selected.length === 1) {
    const found = itemOf(page, selected[0] ?? '');
    const one = page.frames.find((f) => f.id === selected[0]);
    if (one) body = <FramePanel {...props} frame={one} />;
    else if (found) {
      body = (
        <Block>
          <p className="truncate font-medium" title={found.item.name}>
            {found.item.name}
          </p>
          <p className="num text-[12px] text-muted">
            {found.kind === 'section' ? 'Section' : 'Image'} · {Math.round(found.item.width)} ×{' '}
            {Math.round(found.item.height)}
          </p>
        </Block>
      );
    }
  }
  body ??= (
    <Block>
      <p className="text-[12px] text-muted">
        Select a frame to see its page and size. Click inside a frame to select an element of its page; press C to
        comment on one.
      </p>
    </Block>
  );
  return (
    <aside
      aria-label="Selection"
      data-command-scope="design"
      className="flex w-64 shrink-0 flex-col overflow-x-hidden overflow-y-auto rounded-plate bg-panel text-[13px] shadow-[inset_0_0_0_1px_var(--color-border)] max-xl:w-56"
    >
      {body}
    </aside>
  );
}

/** Memoised: the canvas re-renders on every frame of a pan or zoom, this only when its props change. */
export const Inspector = memo(InspectorView);

function ManyPanel({ units, onAlign, onDistribute, selected }: InspectorProps) {
  return (
    <Block title={`${selected.length} selected`}>
      <AlignButtons canDistribute={units >= 3} onAlign={onAlign} onDistribute={onDistribute} />
    </Block>
  );
}

function ExportButtons({ onExport }: { onExport: (ratio: 1 | 2) => void }) {
  return (
    <div className="flex items-center gap-1">
      <Button onClick={() => onExport(1)}>
        <DownloadSimpleIcon />
        1×
      </Button>
      <Button onClick={() => onExport(2)}>2×</Button>
    </div>
  );
}

function FramePanel(props: InspectorProps & { frame: Frame }) {
  const { frame, page, picks, run, server, root, newId } = props;
  const main = (frame.twinOf && page.frames.find((f) => f.id === frame.twinOf)) || frame;
  const twins = page.frames.filter((f) => f.twinOf === main.id);
  const preset = presetOf(frame);
  const landscape = frame.width > frame.height;
  const target = pickTarget(page, frame.id);
  const picked = target !== null && picks[target.section] === target.frame;

  const edit = (label: string, build: (p: Page, picks: Record<string, string>) => Change[]) => void run(label, build);
  const resize = (width: number, height: number) =>
    edit(`Resize ${frame.name}`, (p) => {
      const f = p.frames.find((x) => x.id === frame.id);
      if (!f) return [];
      return resizeChanges(p, resizePreview(p, [f.id], f, { ...f, width, height }, { x: 1, y: 1 }));
    });
  const groupSet = (label: string, set: Extract<Change, { op: 'updateFrame' }>['set']) =>
    edit(label, (p) => groupOf(p, main.id).map((id): Change => ({ op: 'updateFrame', id, set })));

  return (
    <>
      <Block>
        <CommitField
          label="Frame name"
          value={frame.name}
          onCommit={(text) =>
            edit('Rename', (p) => {
              const name = renameValue(text, frame.name);
              const change = name === null ? null : renameChange(p, frame.id, name);
              return change ? [change] : [];
            })
          }
        />
        <Field label="URL">
          <CommitField
            label="URL path"
            value={main.url}
            mono
            check={(t) => (framePath(t, server?.upstream ?? null) ? null : 'A path of the app, like /checkout')}
            onCommit={(t) => {
              const url = framePath(t, server?.upstream ?? null);
              if (url) groupSet('Change the URL', { url });
            }}
          />
          {props.onBrowse && (
            <IconButton size="sm" label="Open in the browser" onClick={() => props.onBrowse?.(frame)}>
              <ArrowSquareOutIcon />
            </IconButton>
          )}
        </Field>
      </Block>
      <Block title="Size">
        <div className="flex items-center gap-1">
          <Select
            aria-label="Preset"
            value={preset ?? 'custom'}
            className="min-w-0 flex-1"
            onChange={(e) => {
              const id = PRESET_IDS.find((x) => x === e.target.value);
              if (!id) return;
              const p = PRESETS[id];
              const wide = landscape && p.width < p.height;
              resize(wide ? p.height : p.width, wide ? p.width : p.height);
            }}
          >
            {PRESET_IDS.map((id) => (
              <option key={id} value={id}>
                {PRESETS[id].name}
              </option>
            ))}
            <option value="custom">Custom</option>
          </Select>
          <IconButton
            size="sm"
            label={landscape ? 'Portrait' : 'Landscape'}
            disabled={frame.width === frame.height}
            onClick={() => resize(frame.height, frame.width)}
          >
            <ArrowsLeftRightIcon />
          </IconButton>
        </div>
        <div className="flex items-start gap-2">
          <label className="flex min-w-0 flex-1 items-center gap-1.5">
            <span className="text-[12px] text-faint">W</span>
            <NumberField label="Width" value={frame.width} onCommit={(w) => resize(w, frame.height)} />
          </label>
          <label className="flex min-w-0 flex-1 items-center gap-1.5">
            <span className="text-[12px] text-faint">H</span>
            <NumberField label="Height" value={frame.height} onCommit={(h) => resize(frame.width, h)} />
          </label>
        </div>
        <Field label="Shown as">
          <Select
            aria-label="Shown as"
            value={frame.installed ? 'app' : 'browser'}
            className="min-w-0 flex-1"
            onChange={(e) => {
              const installed = e.target.value === 'app';
              edit(installed ? `Show ${frame.name} as an app` : `Show ${frame.name} in a browser`, () => [
                { op: 'updateFrame', id: frame.id, set: { installed } },
              ]);
            }}
          >
            <option value="browser">Browser</option>
            <option value="app">Installed app (PWA)</option>
          </Select>
        </Field>
      </Block>
      <Block title="Twins">
        {frame.twinOf ? (
          <p className="text-[12px] text-muted">
            Shows the page of <span className="font-medium text-foreground">{main.name}</span>{' '}
            {frame.installed ? 'as an installed app.' : 'at another size.'}
          </p>
        ) : (
          <>
            {twins.length === 0 && <p className="text-[12px] text-faint">No twin: the page at one size only.</p>}
            <ul className="flex flex-col">
              {twins.map((t) => (
                <li key={t.id} className="group flex h-7 items-center gap-2">
                  <span className="min-w-0 flex-1 truncate" title={t.name}>
                    {t.name}
                  </span>
                  <span className="num shrink-0 text-[12px] text-faint">
                    {Math.round(t.width)} × {Math.round(t.height)}
                  </span>
                  <IconButton
                    size="sm"
                    label={`Remove ${t.name}`}
                    onClick={() => edit(`Remove ${t.name}`, () => [{ op: 'removeFrame', id: t.id }])}
                  >
                    <XIcon />
                  </IconButton>
                </li>
              ))}
            </ul>
            <div className="flex flex-wrap gap-1">
              {(['phone', 'tablet', 'desktop'] as const)
                .filter((id) => presetOf(main) !== id && !twins.some((t) => !t.installed && presetOf(t) === id))
                .map((id) => (
                  <Button
                    key={id}
                    variant="ghost"
                    className="h-6 px-1.5 text-[12px]"
                    onClick={() => edit(`Add a ${PRESETS[id].name} twin`, (p) => addTwinChanges(p, main.id, id, newId))}
                  >
                    <PlusIcon />
                    {PRESETS[id].name}
                  </Button>
                ))}
              {!main.installed && !twins.some((t) => t.installed) && (
                <Button
                  variant="ghost"
                  className="h-6 px-1.5 text-[12px]"
                  onClick={() => edit('Add an app twin', (p) => addTwinChanges(p, main.id, 'phone', newId, true))}
                >
                  <PlusIcon />
                  App (PWA)
                </Button>
              )}
            </div>
          </>
        )}
      </Block>
      <Block title="Review">
        <Field label="Section">
          <Select
            aria-label="Section"
            value={main.section ?? ''}
            className="min-w-0 flex-1"
            onChange={(e) => {
              const section = e.target.value || null;
              edit('Change the section', (p, currentPicks) => {
                const changes: Change[] = [];
                const old = p.frames.find((f) => f.id === main.id)?.section;
                const ids = groupOf(p, main.id);
                if (old && ids.includes(currentPicks[old] ?? '')) {
                  changes.push({ op: 'setPick', section: old, frame: null });
                }
                for (const id of ids) changes.push({ op: 'updateFrame', id, set: { section } });
                return changes;
              });
            }}
          >
            <option value="">None</option>
            {page.sections.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Variant">
          <CommitField
            label="Variant label"
            value={main.variant ?? ''}
            placeholder="A, B, C…"
            maxLength={MAX_VARIANT}
            onCommit={(t) => groupSet('Label the variant', { variant: t.trim() || null })}
          />
        </Field>
        <Button
          variant={picked ? 'secondary' : 'ghost'}
          disabled={!target}
          title={target ? undefined : 'Put the frame in a section to pick it'}
          aria-pressed={picked}
          className="h-auto min-h-7 justify-start py-1 text-left whitespace-normal"
          onClick={() =>
            target &&
            edit(picked ? 'Take back the pick' : `Pick for ${target.sectionName}`, (p, currentPicks) => {
              const change = pickChange(p, currentPicks, frame.id);
              return change ? [change] : [];
            })
          }
        >
          <StarIcon variant={picked ? 'fill' : 'regular'} className={picked ? 'text-accent' : ''} />
          <span>{target ? `${picked ? 'Picked' : 'Pick'} for ${target.sectionName}` : 'Pick for its section'}</span>
        </Button>
      </Block>
      <Block title="Export PNG">
        <ExportButtons onExport={(ratio) => void exportPng({ root, frame, server }, null, ratio)} />
      </Block>
    </>
  );
}

function ElementPanel(props: InspectorProps & { element: ElementSelection; frame: Frame }) {
  const { element, frame, comments, proofs, root } = props;
  const { facts } = element;
  const [ask, setAsk] = useState('');
  const mine = comments
    .map((c, i) => ({ c, n: i + 1 }))
    .filter(({ c }) => c.frame === frame.id && c.anchor?.path === facts.path);
  const open = openProof(proofs, frame.id, facts.path);
  const what = facts.component ?? `<${facts.tag}>`;
  const target = { kind: 'element', path: facts.path } as const;
  const send = () => {
    if (!ask.trim()) return;
    props.onAsk(ask);
    setAsk('');
  };
  return (
    <>
      <div className="flex h-9 shrink-0 items-center gap-1 border-b border-border pr-2 pl-1.5">
        <IconButton size="sm" label={`Back to ${frame.name}`} onClick={props.onClearElement}>
          <CaretLeftIcon />
        </IconButton>
        <span className="min-w-0 truncate text-[12px] text-muted" title={frame.name}>
          {frame.name}
        </span>
      </div>
      <Block>
        <ElementFacts facts={facts} />
      </Block>
      <Block
        title={mine.length ? `Comments · ${mine.length}` : 'Comments'}
        action={
          <Button variant="ghost" className="h-6 px-1.5 text-[12px]" onClick={props.onComment}>
            <ChatCircleIcon />
            Comment
          </Button>
        }
      >
        {mine.length === 0 ? (
          <p className="text-[12px] text-faint">None on this element.</p>
        ) : (
          <ul className="flex flex-col">
            {mine.map(({ c, n }) => (
              <li key={c.id}>
                <button
                  type="button"
                  title={c.body}
                  className="flex w-full items-center gap-2 rounded-control px-1 py-1 text-left transition-colors duration-100 outline-none hover:bg-hover focus-visible:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
                  onClick={() => props.onOpenComment(c.id)}
                >
                  <span
                    className={`grid size-4 shrink-0 place-items-center rounded-full text-[10px] font-semibold ${c.resolved ? 'bg-hover text-faint' : 'bg-accent text-on-accent'}`}
                  >
                    {n}
                  </span>
                  <span className={`min-w-0 flex-1 truncate ${c.resolved ? 'text-faint' : ''}`}>{c.body}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Block>
      <Block title="Capture">
        <div className="flex flex-wrap items-center gap-1">
          <Button onClick={() => void copyPng({ root, frame, server: props.server }, target, what)}>
            <ClipboardIcon />
            Copy PNG
          </Button>
          <ExportButtons onExport={(ratio) => void exportPng({ root, frame, server: props.server }, facts, ratio)} />
        </div>
      </Block>
      <Block title="Before and after">
        <div className="flex flex-wrap items-center gap-1">
          <Button onClick={props.onCaptureBefore}>
            <CameraIcon />
            Capture before
          </Button>
          <Button disabled={!open} title={open ? undefined : 'Capture before first'} onClick={props.onCaptureAfter}>
            <CameraPlusIcon />
            Capture after
          </Button>
        </div>
        <p className="text-[11px] text-faint">
          {open
            ? `Before taken ${timeAgo(new Date(open.at).toISOString())}. Change the page, then capture after.`
            : 'The same element captured before and after a change, side by side.'}
        </p>
      </Block>
      <Block title="Ask an agent">
        <div className="min-h-16 rounded-control bg-plate-2 px-2.5 py-1.5 shadow-[inset_0_0_0_1px_var(--color-border)] focus-within:shadow-[inset_0_0_0_1px_var(--color-accent)]">
          <MarkdownEditor
            label="What to ask about the element"
            placeholder={`Make ${what} …`}
            value={ask}
            onChange={setAsk}
            onSubmit={send}
          />
        </div>
        <Button variant="primary" className="self-end" disabled={!ask.trim()} onClick={send}>
          <SparkleIcon />
          Ask
        </Button>
      </Block>
    </>
  );
}
