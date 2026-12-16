import {
  ArrowCounterClockwiseIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  EyeIcon,
  EyeSlashIcon,
  PlusIcon,
  SignOutIcon,
  SlidersHorizontalIcon,
  TrashIcon,
  XIcon,
} from '@getnothing/icons';
import { type ReactNode, useEffect, useState } from 'react';

import { type GitHubProfile, type Profile, type ProfileBlock, type ProfileLink, api } from '@/lib/api';
import { BLOCKS, blocksOf, brandOf, findBlock, mapLink, newId, patchBlock, toUrl } from '@/lib/profile';
import { useAccounts } from '@/lib/useAccounts';

import { MarkdownEditor } from '../MarkdownEditor';
import { COLORS, inkFor } from '../ProjectBanner';
import { type TabOption, Tabs } from '../Tabs';
import { Button, IconButton, Input } from '../ui';
import { Sheet } from './Sheet';

type Props = {
  profile: Profile;
  gh: GitHubProfile | null;
  blocks: ProfileBlock[];
  /** The block whose settings show; `null` for the page's own. */
  selected: ProfileBlock | null;
  /** Changes the latest profile, whatever was saved since this render. */
  onChange: (change: (profile: Profile) => Profile) => void;
  onUpdate: (id: string, patch: Partial<ProfileBlock>) => void;
  onRemove: (block: ProfileBlock) => void;
  /** Opens another block's settings: a stacked widget's, from its stack. */
  onOpen: (id: string) => void;
  /** Takes a widget out of its stack, onto the page. */
  onUnstack: (id: string) => void;
  onReset: () => void;
  onClose: () => void;
  /** The grid's own settings for a block, after its content (a project page's task filter). */
  extra?: (block: ProfileBlock) => ReactNode;
};

/** The settings sheet of edit mode: the page (words and look) or, from a block's toolbar, that block's content. */
export function ProfileInspector(props: Props) {
  const spec = props.selected ? BLOCKS[props.selected.kind] : null;
  return (
    <Sheet title={spec ? spec.label : 'Page'} subtitle={spec?.description} icon={spec?.icon} onClose={props.onClose}>
      {props.selected ? (
        <BlockSettings key={props.selected.id} {...props} block={props.selected} />
      ) : (
        <PageSettings {...props} />
      )}
    </Sheet>
  );
}

export function Section({ title, children, aside }: { title: string; children: ReactNode; aside?: ReactNode }) {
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

function PageSettings({ profile, gh, onChange, onReset }: Props) {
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
                Use {gh.provider === 'gitlab' ? 'GitLab' : 'GitHub'}’s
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

      <Section title="Blocks">
        <Button variant="danger" onClick={onReset} className="self-start">
          <ArrowCounterClockwiseIcon /> Reset the blocks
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
  onClose,
  onChange,
  onUpdate,
  onRemove,
  onOpen,
  onUnstack,
  extra,
}: Props & { block: ProfileBlock }) {
  const spec = BLOCKS[block.kind];
  const update = (patch: Partial<ProfileBlock>) => onUpdate(block.id, patch);
  const stack = blocks.find((b) => b.items.some((i) => i.id === block.id)) ?? null;
  const [status, setStatus] = useState<string | null>(null);

  /**
   * Reads what the link shows (title, words, picture) and fills what the user has not written: a music card's track
   * and cover, a video's title and thumbnail, a post's author and words.
   */
  const preview = (url: string) => {
    setStatus('Reading the link…');
    api.linkPreview(url).then(
      (p) => {
        setStatus(null);
        onChange((profile) => {
          const list = blocksOf(profile);
          const now = findBlock(list, block.id);
          if (!now || now.url !== url) return profile;
          const patch: Partial<ProfileBlock> = { image: p.image };
          if (block.kind === 'post') {
            patch.title = now.title ?? p.author;
            patch.text = p.description;
          } else if (block.kind === 'music' || block.kind === 'video') {
            patch.title = p.title ?? now.title;
            patch.text = (block.kind === 'video' ? p.author : p.description) ?? p.author ?? now.text;
          } else {
            patch.title = now.title ?? p.title;
            patch.text = p.description;
          }
          return { ...profile, blocks: patchBlock(list, block.id, patch) };
        });
      },
      () => setStatus('The link could not be read; the card shows its address.'),
    );
  };

  const findPlace = (place: string | null) => {
    update({ text: place });
    if (!place) {
      update({ url: null });
      return;
    }
    setStatus('Finding the place…');
    api.geocode(place).then(
      (found) => {
        if (!found) {
          setStatus(`No place called “${place}” on OpenStreetMap.`);
          return;
        }
        setStatus(`Shown at ${found.label}.`);
        update({ url: mapLink(found.lat, found.lon) });
      },
      () => setStatus('OpenStreetMap could not be reached.'),
    );
  };

  /** A link's own icon, fetched from its site unless a brand logo stands for it. */
  const iconFor = async (url: string): Promise<string | null> =>
    url.startsWith('http') && !brandOf(url) ? await api.linkIcon(url).catch(() => null) : null;

  return (
    <>
      <Section title="Content">
        {block.kind === 'heading' && (
          <Field label="Title" value={block.text} placeholder="Section" onCommit={(text) => update({ text })} />
        )}
        {block.kind !== 'heading' && block.kind !== 'map' && block.kind !== 'stack' && (
          <Field
            label={{ image: 'Caption', quote: 'Author' }[block.kind as string] ?? 'Title'}
            value={block.title}
            placeholder={{ image: 'None', quote: 'Anonymous' }[block.kind as string] ?? spec.label}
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
              update({ url, icon: null, image: null, text: null });
              if (url) void iconFor(url).then((icon) => icon && update({ icon }));
              if (url?.startsWith('http')) preview(url);
            }}
          />
        )}
        {(block.kind === 'music' || block.kind === 'video' || block.kind === 'post') && (
          <Field
            label={{ music: 'Spotify link', video: 'YouTube link', post: 'Address of the post' }[block.kind]}
            value={block.url}
            placeholder={
              {
                music: 'https://open.spotify.com/track/…',
                video: 'https://youtube.com/watch?v=…',
                post: 'https://x.com/… or https://bsky.app/…',
              }[block.kind]
            }
            mono
            onCommit={(value) => {
              const url = value ? toUrl(value) : null;
              update({ url, image: null, text: null, title: block.kind === 'post' ? block.title : null });
              if (url) preview(url);
            }}
          />
        )}
        {block.kind === 'booking' && (
          <>
            <Field
              label="Booking page"
              value={block.url}
              placeholder="https://calendly.com/… or https://cal.com/…"
              mono
              onCommit={(value) => update({ url: value ? toUrl(value) : null })}
            />
            <Field
              label="Details"
              value={block.text}
              placeholder="30 min · video call"
              onCommit={(text) => update({ text })}
            />
          </>
        )}
        {block.kind === 'map' && (
          <Field
            label="Place"
            value={block.text}
            placeholder={profile.location ?? gh?.location ?? 'Lyon, France'}
            onCommit={findPlace}
          />
        )}
        {block.kind === 'stack' && (
          <StackEditor
            stack={block}
            onReorder={(items) => update({ items })}
            onOpen={onOpen}
            onUnstack={onUnstack}
            onRemove={onRemove}
          />
        )}
        {status && (
          <p role="status" className="text-xs text-muted">
            {status}
          </p>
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
        {(block.kind === 'note' || block.kind === 'quote') && (
          <div className="flex flex-col gap-1">
            <span className="text-xs text-muted">{block.kind === 'quote' ? 'Quote' : 'Text'}</span>
            <div className="rounded-md border border-border-strong px-2.5 py-1.5 focus-within:border-accent">
              <MarkdownEditor
                value={block.text ?? ''}
                label={block.kind === 'quote' ? 'Quote' : 'Note'}
                placeholder="Markdown: **bold**, lists, links…"
                onSave={(text) => update({ text: text.trim() === '' ? null : text })}
              />
            </div>
          </div>
        )}
        {(block.kind === 'links' || block.kind === 'socials' || block.kind === 'carousel') && (
          <LinksEditor
            links={block.links}
            title={block.kind === 'carousel' ? 'Slides' : 'Links'}
            addressPlaceholder={block.kind === 'carousel' ? 'https://…/picture.jpg' : 'https://… or name@example.com'}
            hint={
              {
                socials: 'Your GitHub or GitLab accounts show first; add others here.',
                carousel: 'Pictures by their address, with a caption. Without any, it shows your pinned repositories.',
              }[block.kind as string] ?? null
            }
            onChange={(links) => update({ links })}
            onAdded={(link) => {
              if (block.kind === 'carousel') return;
              void iconFor(link.url).then(
                (icon) =>
                  icon &&
                  onChange((p) => {
                    const list = blocksOf(p);
                    const now = findBlock(list, block.id);
                    if (!now) return p;
                    const links = now.links.map((l) => (l.id === link.id ? { ...l, icon } : l));
                    return { ...p, blocks: patchBlock(list, block.id, { links }) };
                  }),
              );
            }}
          />
        )}
      </Section>

      {extra?.(block)}

      <Section title={stack ? 'In a stack' : 'Block'}>
        <div className="flex flex-wrap gap-1.5">
          {stack && (
            <>
              <Button onClick={() => onOpen(stack.id)}>
                <ArrowUpIcon /> Back to the stack
              </Button>
              <Button
                onClick={() => {
                  onUnstack(block.id);
                  onClose();
                }}
              >
                <SignOutIcon /> Take out
              </Button>
            </>
          )}
          {!stack && (
            <Button onClick={() => update({ hidden: !block.hidden })}>
              {block.hidden ? (
                <>
                  <EyeIcon /> Show
                </>
              ) : (
                <>
                  <EyeSlashIcon /> Hide
                </>
              )}
            </Button>
          )}
          <Button
            variant="danger"
            onClick={() => {
              onRemove(block);
              onClose();
            }}
          >
            <TrashIcon /> Remove
          </Button>
        </div>
      </Section>
    </>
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
  // The primary account's repositories: a GitLab's named with their host (`gitlab.com/group/project`), as AVA reads them.
  const { primary } = useAccounts();
  const gitlabHost = primary?.forge === 'gitlab' ? primary.host : null;
  useEffect(() => {
    if (primary === undefined) return undefined;
    let current = true;
    (gitlabHost ? api.gitLabRepos(gitlabHost) : api.gitHubRepos()).then(
      (repos) => current && setAll(repos.map((r) => (gitlabHost ? `${gitlabHost}/${r.fullName}` : r.fullName))),
      () => {},
    );
    return () => {
      current = false;
    };
  }, [primary, gitlabHost]);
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
            // A GitHub link as `owner/name`, any other (a GitLab's) as `host/path`.
            const path =
              value
                ?.replace(/^https?:\/\/github\.com\//, '')
                .replace(/^https?:\/\//, '')
                .replace(/\/$/, '') ?? null;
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
  title,
  addressPlaceholder,
  hint,
  onChange,
  onAdded,
}: {
  links: ProfileLink[];
  title: string;
  addressPlaceholder: string;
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
      <span className="text-xs text-muted">{title}</span>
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
                <ArrowUpIcon className="size-3.5" />
              </IconButton>
              <IconButton size="sm" label="Move down" disabled={i === links.length - 1} onClick={() => move(i, 1)}>
                <ArrowDownIcon className="size-3.5" />
              </IconButton>
              <IconButton
                size="sm"
                variant="danger"
                label="Remove link"
                onClick={() => onChange(links.filter((x) => x.id !== l.id))}
              >
                <XIcon className="size-3.5" />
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
            placeholder={addressPlaceholder}
            className="flex-1 font-mono text-xs"
            onChange={(e) => setUrl(e.target.value)}
          />
          <Button type="submit" disabled={url.trim() === ''}>
            <PlusIcon /> Add
          </Button>
        </div>
      </form>
    </div>
  );
}

/** A stack's widgets, in the order they turn: open one's settings, move it, take it out or remove it. */
function StackEditor({
  stack,
  onReorder,
  onOpen,
  onUnstack,
  onRemove,
}: {
  stack: ProfileBlock;
  onReorder: (items: ProfileBlock[]) => void;
  onOpen: (id: string) => void;
  onUnstack: (id: string) => void;
  onRemove: (block: ProfileBlock) => void;
}) {
  const move = (i: number, step: number) => {
    const next = [...stack.items];
    const [moved] = next.splice(i, 1);
    if (moved) next.splice(i + step, 0, moved);
    onReorder(next);
  };
  return (
    <div className="flex flex-col gap-2">
      <span className="text-xs text-muted">Widgets, in the order they turn</span>
      <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
        {stack.items.map((item, i) => {
          const spec = BLOCKS[item.kind];
          const Icon = spec.icon;
          return (
            <li key={item.id} className="flex items-center gap-2 py-1.5 pr-1 pl-2">
              <span className="grid size-7 shrink-0 place-items-center rounded-md border border-border text-muted">
                <Icon className="size-3.5" />
              </span>
              <button
                type="button"
                onClick={() => onOpen(item.id)}
                className="flex min-w-0 flex-1 flex-col text-left hover:underline"
              >
                <span className="truncate text-[13px]">{item.title ?? spec.label}</span>
                {item.title && <span className="truncate text-[11px] text-muted">{spec.label}</span>}
              </button>
              <IconButton size="sm" label="Settings" onClick={() => onOpen(item.id)}>
                <SlidersHorizontalIcon className="size-3.5" />
              </IconButton>
              <IconButton size="sm" label="Move up" disabled={i === 0} onClick={() => move(i, -1)}>
                <ArrowUpIcon className="size-3.5" />
              </IconButton>
              <IconButton
                size="sm"
                label="Move down"
                disabled={i === stack.items.length - 1}
                onClick={() => move(i, 1)}
              >
                <ArrowDownIcon className="size-3.5" />
              </IconButton>
              <IconButton size="sm" label="Take out of the stack" onClick={() => onUnstack(item.id)}>
                <SignOutIcon className="size-3.5" />
              </IconButton>
              <IconButton size="sm" variant="danger" label="Remove" onClick={() => onRemove(item)}>
                <XIcon className="size-3.5" />
              </IconButton>
            </li>
          );
        })}
      </ul>
      <p className="text-[11px] text-faint">Drop another widget onto the stack to add it; one left, the stack goes.</p>
    </div>
  );
}
