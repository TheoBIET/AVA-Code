import { ArrowDown, ArrowLeft, ArrowUp, Eye, EyeOff, Minus, Plus, RotateCcw, Trash2, X } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';

import { type GitHubProfile, type Profile, type ProfileBlock, type ProfileLink, api } from '@/lib/api';
import { BLOCKS, BLOCK_KINDS, GROUPS, SIZES, brandOf, newBlock, newId, toUrl } from '@/lib/profile';

import { MarkdownEditor } from '../MarkdownEditor';
import { COLORS, inkFor } from '../ProjectBanner';
import { type TabOption, Tabs } from '../Tabs';
import { Button, IconButton, Input } from '../ui';

type Props = {
  profile: Profile;
  gh: GitHubProfile | null;
  blocks: ProfileBlock[];
  selected: ProfileBlock | null;
  onSelect: (id: string | null) => void;
  /** Changes the latest profile, whatever was saved since this render. */
  onChange: (change: (profile: Profile) => Profile) => void;
  onUpdate: (id: string, patch: Partial<ProfileBlock>) => void;
  onRemove: (block: ProfileBlock) => void;
  onReset: () => void;
};

/** The side panel of "Customize": the page (words, look, blocks to add) or, once one is picked, a block's settings. */
export function ProfileInspector(props: Props) {
  return (
    <aside
      aria-label="Customize the page"
      className="flex w-[300px] shrink-0 animate-slide-in flex-col overflow-y-auto border-l border-border bg-panel"
    >
      {props.selected ? (
        <BlockSettings key={props.selected.id} {...props} block={props.selected} />
      ) : (
        <PageSettings {...props} />
      )}
    </aside>
  );
}

function Section({ title, children, aside }: { title: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className="flex flex-col gap-3 border-b border-border px-4 py-4 last:border-b-0">
      <h3 className="flex items-center text-xs font-medium text-muted">
        {title}
        {aside && <span className="ml-auto">{aside}</span>}
      </h3>
      {children}
    </section>
  );
}

/** A text field saved when it loses focus or on Enter. */
function Field({
  label,
  value,
  placeholder,
  onCommit,
  mono = false,
}: {
  label: string;
  value: string | null;
  placeholder?: string;
  onCommit: (value: string | null) => void;
  mono?: boolean;
}) {
  const [draft, setDraft] = useState(value ?? '');
  useEffect(() => setDraft(value ?? ''), [value]);
  const commit = () => {
    const next = draft.trim() === '' ? null : draft.trim();
    if (next !== value) onCommit(next);
  };
  return (
    <label className="flex flex-col gap-1">
      <span className="text-xs text-muted">{label}</span>
      <Input
        value={draft}
        placeholder={placeholder}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
        className={mono ? 'font-mono text-xs' : ''}
      />
    </label>
  );
}

function Choice<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: TabOption<T>[];
  onChange: (value: T) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-[13px]">{label}</span>
      <Tabs label={label} value={value} options={options} onChange={onChange} />
    </div>
  );
}

const COLUMNS = ['2', '3', '4'] as const;

function PageSettings({ profile, gh, blocks, onChange, onUpdate, onReset }: Props) {
  const present = new Map(blocks.map((b) => [b.kind, b]));
  return (
    <>
      <Section title="About you">
        <Field
          label="Name"
          value={profile.name}
          placeholder={gh?.name ?? gh?.login ?? 'Your name'}
          onCommit={(name) => onChange((p) => ({ ...p, name }))}
        />
        <Field
          label="Headline"
          value={profile.headline}
          placeholder="Product manager at Acme"
          onCommit={(headline) => onChange((p) => ({ ...p, headline }))}
        />
        <Field
          label="Location"
          value={profile.location}
          placeholder={gh?.location ?? 'Paris, France'}
          onCommit={(location) => onChange((p) => ({ ...p, location }))}
        />
        <div className="flex flex-col gap-1">
          <span className="flex items-center text-xs text-muted">
            Bio
            {profile.bio !== null && gh?.bio && (
              <button
                type="button"
                className="ml-auto hover:text-foreground"
                onClick={() => onChange((p) => ({ ...p, bio: null }))}
              >
                Use GitHub’s
              </button>
            )}
          </span>
          <div className="rounded-md border border-border-strong px-2.5 py-1.5 focus-within:border-accent">
            <MarkdownEditor
              key={profile.bio === null ? 'github' : 'own'}
              value={profile.bio ?? gh?.bio ?? ''}
              label="Bio"
              placeholder="What you do, what you look for…"
              onSave={(bio) => onChange((p) => ({ ...p, bio: bio.trim() === '' ? null : bio }))}
            />
          </div>
        </div>
      </Section>

      <Section title="Look">
        <Choice
          label="Layout"
          value={profile.layout}
          options={[
            { id: 'split', label: 'Side' },
            { id: 'centered', label: 'Centered' },
          ]}
          onChange={(layout) => onChange((p) => ({ ...p, layout }))}
        />
        <Choice
          label="Columns"
          value={COLUMNS.find((c) => c === String(profile.columns)) ?? '4'}
          options={[
            { id: '2', label: '2' },
            { id: '3', label: '3' },
            { id: '4', label: '4' },
          ]}
          onChange={(columns) => onChange((p) => ({ ...p, columns: Number(columns) }))}
        />
        <Choice
          label="Cards"
          value={profile.cards}
          options={[
            { id: 'outline', label: 'Outline' },
            { id: 'filled', label: 'Filled' },
            { id: 'plain', label: 'Plain' },
          ]}
          onChange={(cards) => onChange((p) => ({ ...p, cards }))}
        />
        <div className="flex flex-col gap-2">
          <span className="text-[13px]">Accent</span>
          <div className="flex flex-wrap gap-1.5">
            <Swatch
              label="AVA"
              active={profile.accent === null}
              color="#5e6ad2"
              onClick={() => onChange((p) => ({ ...p, accent: null }))}
            />
            {COLORS.map((c) => (
              <Swatch
                key={c.id}
                label={c.label}
                active={profile.accent === c.id}
                color={inkFor(c.id, gh?.login ?? 'you')(100)}
                onClick={() => onChange((p) => ({ ...p, accent: c.id }))}
              />
            ))}
          </div>
        </div>
      </Section>

      <Section title="Add a block">
        {GROUPS.map((group) => (
          <div key={group} className="flex flex-col gap-1">
            <span className="text-[11px] tracking-wide text-faint uppercase">{group}</span>
            {BLOCK_KINDS.filter((kind) => BLOCKS[kind].group === group).map((kind) => {
              const spec = BLOCKS[kind];
              const there = spec.single ? present.get(kind) : undefined;
              const Icon = spec.icon;
              let note = spec.description;
              if (there) note = there.hidden ? 'Hidden: click to show' : 'On the page';
              return (
                <button
                  key={kind}
                  type="button"
                  disabled={there !== undefined && !there.hidden}
                  title={spec.description}
                  onClick={() => {
                    if (there) onUpdate(there.id, { hidden: false });
                    else
                      onChange((p) => {
                        const block = newBlock(kind);
                        return {
                          ...p,
                          blocks: [...(p.blocks ?? blocks), { ...block, w: Math.min(block.w, p.columns) }],
                        };
                      });
                  }}
                  className="flex items-center gap-2.5 rounded-md px-2 py-1.5 text-left transition-colors duration-100 hover:bg-hover disabled:pointer-events-none disabled:opacity-40"
                >
                  <span className="grid size-7 shrink-0 place-items-center rounded-md border border-border text-muted">
                    <Icon className="size-3.5" />
                  </span>
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate">{spec.label}</span>
                    <span className="truncate text-[11px] text-muted">{note}</span>
                  </span>
                  {!there && <Plus className="ml-auto size-3.5 shrink-0 text-faint" />}
                </button>
              );
            })}
          </div>
        ))}
      </Section>

      <Section title="Layout">
        <Button variant="danger" onClick={onReset} className="self-start">
          <RotateCcw /> Reset the blocks
        </Button>
      </Section>
    </>
  );
}

function Swatch({
  label,
  color,
  active,
  onClick,
}: {
  label: string;
  color: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      onClick={onClick}
      className={`size-6 rounded-full transition-transform duration-100 hover:scale-110 ${
        active ? 'ring-2 ring-foreground ring-offset-2 ring-offset-panel' : ''
      }`}
      style={{ background: color }}
    />
  );
}

function BlockSettings({
  block,
  profile,
  gh,
  blocks,
  onSelect,
  onChange,
  onUpdate,
  onRemove,
}: Props & { block: ProfileBlock }) {
  const spec = BLOCKS[block.kind];
  const Icon = spec.icon;
  const index = blocks.findIndex((b) => b.id === block.id);
  const update = (patch: Partial<ProfileBlock>) => onUpdate(block.id, patch);
  const move = (step: number) =>
    onChange((p) => {
      const list = [...(p.blocks ?? blocks)];
      const from = list.findIndex((b) => b.id === block.id);
      const to = from + step;
      if (from < 0 || to < 0 || to >= list.length) return p;
      const [moved] = list.splice(from, 1);
      if (moved) list.splice(to, 0, moved);
      return { ...p, blocks: list };
    });

  /** A link's own icon, fetched from its site unless a brand logo stands for it. */
  const iconFor = async (url: string): Promise<string | null> =>
    url.startsWith('http') && !brandOf(url) ? await api.linkIcon(url).catch(() => null) : null;

  return (
    <>
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-2">
        <IconButton label="Back to the page" onClick={() => onSelect(null)}>
          <ArrowLeft className="size-4" />
        </IconButton>
        <Icon className="size-4 text-muted" />
        <span className="truncate font-medium">{spec.label}</span>
        <IconButton label="Close" className="ml-auto" onClick={() => onSelect(null)}>
          <X className="size-4" />
        </IconButton>
      </div>
      <p className="px-4 pt-3 text-xs text-muted">{spec.description}</p>

      <Section title="Content">
        {block.kind === 'heading' ? (
          <Field label="Title" value={block.text} placeholder="Section" onCommit={(text) => update({ text })} />
        ) : (
          <Field
            label={block.kind === 'image' ? 'Caption' : 'Title'}
            value={block.title}
            placeholder={block.kind === 'image' ? 'None' : spec.label}
            onCommit={(title) => update({ title })}
          />
        )}

        {block.kind === 'link' && (
          <Field
            label="Address"
            value={block.url}
            placeholder="https://… or name@example.com"
            mono
            onCommit={(value) => {
              const url = value ? toUrl(value) : null;
              update({ url, icon: null });
              if (url) void iconFor(url).then((icon) => icon && update({ icon }));
            }}
          />
        )}
        {block.kind === 'qr' && (
          <Field
            label="Link to encode"
            value={block.url}
            placeholder={gh?.url ?? 'https://…'}
            mono
            onCommit={(value) => update({ url: value ? toUrl(value) : null })}
          />
        )}
        {block.kind === 'image' && (
          <>
            <Field
              label="Image address"
              value={block.url}
              placeholder="https://…/picture.jpg"
              mono
              onCommit={(value) => update({ url: value ? toUrl(value) : null })}
            />
            <Field
              label="Opens"
              value={block.links[0]?.url ?? null}
              placeholder="Nothing"
              mono
              onCommit={(value) =>
                update({ links: value ? [{ id: 'target', label: '', url: toUrl(value), icon: null }] : [] })
              }
            />
          </>
        )}
        {block.kind === 'location' && (
          <Field
            label="Place"
            value={block.text}
            placeholder={profile.location ?? gh?.location ?? 'Paris, France'}
            onCommit={(text) => update({ text })}
          />
        )}
        {block.kind === 'repo' && <RepoField block={block} gh={gh} onCommit={(url) => update({ url })} />}
        {block.kind === 'note' && (
          <div className="flex flex-col gap-1">
            <span className="text-xs text-muted">Text</span>
            <div className="rounded-md border border-border-strong px-2.5 py-1.5 focus-within:border-accent">
              <MarkdownEditor
                value={block.text ?? ''}
                label="Note"
                placeholder="Markdown: **bold**, lists, links…"
                onSave={(text) => update({ text: text.trim() === '' ? null : text })}
              />
            </div>
          </div>
        )}
        {(block.kind === 'links' || block.kind === 'socials') && (
          <LinksEditor
            links={block.links}
            hint={block.kind === 'socials' ? 'Your GitHub accounts show first; add others here.' : null}
            onChange={(links) => update({ links })}
            onAdded={(link) =>
              void iconFor(link.url).then(
                (icon) =>
                  icon &&
                  onChange((p) => ({
                    ...p,
                    blocks: (p.blocks ?? blocks).map((b) =>
                      b.id === block.id
                        ? { ...b, links: b.links.map((l) => (l.id === link.id ? { ...l, icon } : l)) }
                        : b,
                    ),
                  })),
              )
            }
          />
        )}
      </Section>

      {block.kind !== 'heading' && (
        <Section title="Size">
          <div className="grid grid-cols-5 gap-1">
            {SIZES.map((s) => {
              const w = Math.min(s.w, profile.columns);
              const active = block.w === w && block.h === s.h;
              return (
                <button
                  key={s.label}
                  type="button"
                  aria-pressed={active}
                  onClick={() => update({ w, h: s.h })}
                  className={`flex flex-col items-center gap-1 rounded-md py-1.5 text-[11px] transition-colors duration-100 ${
                    active ? 'bg-active text-foreground' : 'text-muted hover:bg-hover hover:text-foreground'
                  }`}
                >
                  <span
                    className="rounded-[2px] border-[1.5px] border-current"
                    style={{ width: s.w === 4 ? 18 : s.w * 8, height: s.h * 8 }}
                  />
                  {s.label}
                </button>
              );
            })}
          </div>
          <Stepper
            label="Width"
            value={block.w}
            min={1}
            max={profile.columns}
            unit="column"
            onChange={(w) => update({ w })}
          />
          <Stepper label="Height" value={block.h} min={1} max={3} unit="row" onChange={(h) => update({ h })} />
        </Section>
      )}

      <Section title="Block">
        <div className="flex flex-wrap gap-1.5">
          <Button disabled={index <= 0} onClick={() => move(-1)}>
            <ArrowUp /> Earlier
          </Button>
          <Button disabled={index < 0 || index >= blocks.length - 1} onClick={() => move(1)}>
            <ArrowDown /> Later
          </Button>
          <Button onClick={() => update({ hidden: !block.hidden })}>
            {block.hidden ? (
              <>
                <Eye /> Show
              </>
            ) : (
              <>
                <EyeOff /> Hide
              </>
            )}
          </Button>
        </div>
        <Button variant="danger" className="self-start" onClick={() => onRemove(block)}>
          <Trash2 /> Remove block
        </Button>
      </Section>
    </>
  );
}

function Stepper({
  label,
  value,
  min,
  max,
  unit,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  unit: string;
  onChange: (value: number) => void;
}) {
  return (
    <div className="flex items-center justify-between">
      <span className="text-[13px]">{label}</span>
      <span className="flex items-center gap-1">
        <IconButton
          size="sm"
          label={`Narrower ${label.toLowerCase()}`}
          disabled={value <= min}
          onClick={() => onChange(value - 1)}
        >
          <Minus className="size-3.5" />
        </IconButton>
        <span className="w-20 text-center text-xs text-muted tabular-nums">
          {value} {unit}
          {value > 1 ? 's' : ''}
        </span>
        <IconButton
          size="sm"
          label={`Larger ${label.toLowerCase()}`}
          disabled={value >= max}
          onClick={() => onChange(value + 1)}
        >
          <Plus className="size-3.5" />
        </IconButton>
      </span>
    </div>
  );
}

/** A repository by `owner/name`, with the account's repositories offered as suggestions. */
function RepoField({
  block,
  gh,
  onCommit,
}: {
  block: ProfileBlock;
  gh: GitHubProfile | null;
  onCommit: (path: string | null) => void;
}) {
  const [all, setAll] = useState<string[]>([]);
  useEffect(() => {
    let current = true;
    api.gitHubRepos().then(
      (repos) => current && setAll(repos.map((r) => r.fullName)),
      () => {},
    );
    return () => {
      current = false;
    };
  }, []);
  const suggestions = [...new Set([...(gh?.pinned ?? []), ...(gh?.topRepos ?? [])].map((r) => r.fullName).concat(all))];
  const listId = `repos-${block.id}`;
  return (
    <>
      <label className="flex flex-col gap-1">
        <span className="text-xs text-muted">Repository</span>
        <RepoInput
          value={block.url}
          listId={listId}
          onCommit={(value) => {
            const path = value?.replace(/^https?:\/\/github\.com\//, '').replace(/\/$/, '') ?? null;
            onCommit(path);
          }}
        />
      </label>
      <datalist id={listId}>
        {suggestions.map((s) => (
          <option key={s} value={s} />
        ))}
      </datalist>
    </>
  );
}

function RepoInput({
  value,
  listId,
  onCommit,
}: {
  value: string | null;
  listId: string;
  onCommit: (value: string | null) => void;
}) {
  const [draft, setDraft] = useState(value ?? '');
  useEffect(() => setDraft(value ?? ''), [value]);
  return (
    <Input
      list={listId}
      value={draft}
      placeholder="owner/name"
      className="font-mono text-xs"
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        const next = draft.trim() || null;
        if (next !== value) onCommit(next);
      }}
      onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
    />
  );
}

/** The links of a list: label and address, reordered with the arrows. */
function LinksEditor({
  links,
  hint,
  onChange,
  onAdded,
}: {
  links: ProfileLink[];
  hint: string | null;
  onChange: (links: ProfileLink[]) => void;
  onAdded: (link: ProfileLink) => void;
}) {
  const [label, setLabel] = useState('');
  const [url, setUrl] = useState('');
  const add = () => {
    const address = toUrl(url);
    if (!address) return;
    const link = { id: newId(), label: label.trim(), url: address, icon: null };
    onChange([...links, link]);
    onAdded(link);
    setLabel('');
    setUrl('');
  };
  const move = (i: number, step: number) => {
    const next = [...links];
    const [moved] = next.splice(i, 1);
    if (moved) next.splice(i + step, 0, moved);
    onChange(next);
  };
  return (
    <div className="flex flex-col gap-2">
      <span className="text-xs text-muted">Links</span>
      {hint && <p className="text-[11px] text-faint">{hint}</p>}
      {links.length > 0 && (
        <ul className="flex flex-col divide-y divide-border rounded-md border border-border">
          {links.map((l, i) => (
            <li key={l.id} className="group flex items-center gap-1 py-1 pr-1 pl-2.5">
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-[13px]">{l.label || l.url.replace(/^(https?:\/\/|mailto:)/, '')}</span>
                {l.label && <span className="truncate font-mono text-[11px] text-faint">{l.url}</span>}
              </span>
              <IconButton size="sm" label="Move up" disabled={i === 0} onClick={() => move(i, -1)}>
                <ArrowUp className="size-3.5" />
              </IconButton>
              <IconButton size="sm" label="Move down" disabled={i === links.length - 1} onClick={() => move(i, 1)}>
                <ArrowDown className="size-3.5" />
              </IconButton>
              <IconButton
                size="sm"
                variant="danger"
                label="Remove link"
                onClick={() => onChange(links.filter((x) => x.id !== l.id))}
              >
                <X className="size-3.5" />
              </IconButton>
            </li>
          ))}
        </ul>
      )}
      <form
        className="flex flex-col gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <Input value={label} placeholder="Label (optional)" onChange={(e) => setLabel(e.target.value)} />
        <div className="flex gap-1.5">
          <Input
            value={url}
            placeholder="https://… or name@example.com"
            className="flex-1 font-mono text-xs"
            onChange={(e) => setUrl(e.target.value)}
          />
          <Button type="submit" disabled={url.trim() === ''}>
            <Plus /> Add
          </Button>
        </div>
      </form>
    </div>
  );
}
