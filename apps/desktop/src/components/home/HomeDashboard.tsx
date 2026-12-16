import { ArrowCounterClockwiseIcon, PencilSimpleIcon, SparkleIcon } from '@getnothing/icons';
import { useEffect, useState } from 'react';

import {
  type GitHubProfile,
  type HomeLayout,
  type Profile,
  type ProfileBlock,
  type ProfileBlockKind,
  type Project,
  api,
} from '@/lib/api';
import { keep, peek } from '@/lib/cache';
import { optimistic } from '@/lib/optimistic';
import { keyLabel } from '@/lib/platform';
import {
  BLOCKS,
  EMPTY_PROFILE,
  filledHome,
  findBlock,
  homeBlocksOf,
  newBlock,
  patchBlock,
  stackOnto,
  unstack,
  withoutBlock,
  accountProfile,
  profileOf,
} from '@/lib/profile';
import { useAccounts } from '@/lib/useAccounts';

import { useOverlay } from '../Overlay';
import { EditBar, useLayoutEditor } from '../profile/LayoutEditor';
import { BlockBody } from '../profile/ProfileBlocks';
import { ProfileGrid } from '../profile/ProfileGrid';
import { ProfileInspector } from '../profile/ProfileInspector';
import { WidgetGallery } from '../profile/WidgetGallery';
import type { ProjectTab } from '../projectTabs';
import { Button } from '../ui';

const DEFAULT: HomeLayout = { origin: 'user', columns: 6, blocks: null };
const today = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric' });

/** The kinds that read the primary account (GitHub or GitLab): Home loads it only when one is on the dashboard. */
const GITHUB_KINDS = new Set<ProfileBlockKind>([
  'stats',
  'contributions',
  'pinned',
  'activeRepos',
  'languages',
  'orgs',
]);

/**
 * Home's dashboard: the user's page's widgets on a six-column grid across the canvas, arranged the same way (Customize,
 * ⌘E or a long press: drag, resize, add from the gallery, remove). The layout is data in settings, so your agent can lay
 * out the morning's Home one day; `origin` then says so.
 */
export function HomeDashboard({
  projects,
  onOpen,
  onOpenAccounts,
}: {
  projects: Project[];
  onOpen: (projectId: string, tab: ProjectTab) => void;
  /** Settings › GitHub & GitLab, for the account blocks' connect button when no account is connected. */
  onOpenAccounts: () => void;
}) {
  const { confirm, openMenu } = useOverlay();
  const editor = useLayoutEditor<HomeLayout>(
    (next, load) =>
      void optimistic({
        call: () => api.saveHomeLayout(next),
        commit: (done) => keep('home.layout', done),
        rollback: () => void api.homeLayout().then((answer) => load(keep('home.layout', filledHome(answer)))),
        error: 'Couldn’t save Home',
        id: 'home-layout',
      }),
    (() => {
      const cached = peek<HomeLayout>('home.layout');
      return cached ? filledHome(cached) : null;
    })(),
  );
  const { doc, latest, load, editing, startEditing, finish, selected, setSelected, sheet, setSheet } = editor;
  useEffect(() => {
    api.homeLayout().then(
      (answer) => load(keep('home.layout', filledHome(answer))),
      () => load(latest.current ?? DEFAULT),
    );
  }, [latest, load]);

  // The page's own words (a location, a quote) and the account's data, for the widgets Home borrows from the page.
  const [profile] = useState<Profile>(() => peek<Profile>('profile') ?? EMPTY_PROFILE);
  const [gh, setGh] = useState<GitHubProfile | null>(() => peek('profile.github'));
  const layout = doc ?? DEFAULT;
  const blocks = homeBlocksOf(layout);
  const wantsGitHub = blocks.some((b) => GITHUB_KINDS.has(b.kind) || b.items.some((i) => GITHUB_KINDS.has(i.kind)));
  // The blocks read the primary account, GitHub's or a GitLab's: read again when it changes.
  const { primary } = useAccounts();
  const shownGh = profileOf(gh, primary) ? gh : null;
  const loadGitHub = () => {
    if (!primary) {
      onOpenAccounts();
      return;
    }
    void accountProfile(primary).then(
      (p) => setGh(keep('profile.github', p)),
      () => {},
    );
  };
  useEffect(() => {
    if (!wantsGitHub || !primary || profileOf(gh, primary)) return;
    void accountProfile(primary).then(
      (p) => setGh(keep('profile.github', p)),
      () => {},
    );
  }, [wantsGitHub, gh, primary]);

  // A change of the user's is theirs, whoever arranged the dashboard before.
  const change = (update: (blocks: ProfileBlock[]) => ProfileBlock[]) =>
    editor.change((l) => {
      const before = homeBlocksOf(l);
      const next = update(before);
      return next === before ? l : { ...l, origin: 'user', blocks: next };
    });
  const updateBlock = (id: string, patch: Partial<ProfileBlock>) => change((list) => patchBlock(list, id, patch));
  function removeBlock(block: ProfileBlock) {
    if (selected === block.id) setSelected(null);
    change((list) => withoutBlock(list, block.id));
    editor.setRemoved({ label: block.title ?? BLOCKS[block.kind].label, key: Date.now() });
  }
  const selectedBlock = selected && !sheet ? findBlock(blocks, selected) : null;
  editor.removeSelected.current = selectedBlock ? () => removeBlock(selectedBlock) : null;
  function addBlock(kind: ProfileBlockKind, w: number, h: number) {
    const block = newBlock(kind, { w, h });
    change((list) => [...list, block]);
    setSheet(null);
    setSelected(block.id);
    setTimeout(
      () =>
        document.querySelector(`[data-block="${block.id}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }),
      80,
    );
  }
  async function reset() {
    const ok = await confirm({
      title: 'Reset Home?',
      body: 'The widgets go back to the default dashboard.',
      confirmLabel: 'Reset layout',
      danger: true,
    });
    if (!ok) return;
    setSelected(null);
    editor.change((l) => ({ ...l, origin: 'user', blocks: null }));
  }

  const settingsBlock = typeof sheet === 'object' && sheet ? findBlock(blocks, sheet.block) : null;
  const shared = {
    gh: shownGh,
    linked: Boolean(primary),
    profile,
    projects,
    onOpenProject: (id: string) => onOpen(id, 'overview'),
    onConnect: loadGitHub,
  };
  // The inspector edits a page: Home's blocks stand in for the page's, and its changes come back to them.
  const asPage = (list: ProfileBlock[]): Profile => ({ ...profile, blocks: list });

  return (
    <div className="relative min-h-0 flex-1">
      <div
        data-scroll
        className="absolute inset-0 overflow-y-auto"
        onClick={(e) => {
          if (editing && e.target === e.currentTarget) setSelected(null);
        }}
      >
        <div className={`flex flex-col gap-2 pt-2 pr-8 pl-6 ${editing ? 'pb-40' : 'pb-14'}`}>
          <div className="flex h-7 items-center gap-3 pl-1 text-xs text-faint">
            <span className="num">{today.format(new Date())}</span>
            {layout.origin === 'agent' && (
              <span className="flex items-center gap-1 text-muted" title="Your agent arranged this morning’s Home">
                <SparkleIcon className="size-3.5 text-accent-text" /> Arranged by your agent
              </span>
            )}
            {!editing && (
              <Button
                variant="ghost"
                className="ml-auto h-7"
                onClick={startEditing}
                title={keyLabel('Customize Home (⌘E)')}
              >
                <PencilSimpleIcon /> Customize
              </Button>
            )}
          </div>
          <ProfileGrid
            columns={layout.columns}
            cards="outline"
            blocks={blocks}
            editing={editing}
            selected={selected}
            onSelect={setSelected}
            onReorder={(next) => change(() => next)}
            onUpdate={updateBlock}
            onRemove={removeBlock}
            onStack={(draggedId, targetId, order) => {
              change((list) => stackOnto(order, draggedId, targetId) ?? list);
              setSelected(null);
            }}
            onSettings={(b) => setSheet({ block: b.id })}
            onLongPress={startEditing}
            onMenu={(e, block) =>
              openMenu(e, [
                ...(editing ? [] : [{ label: 'Customize Home', onSelect: startEditing }, 'separator' as const]),
                {
                  label: 'Settings…',
                  onSelect: () => {
                    setSelected(null);
                    setSheet({ block: block.id });
                  },
                },
                {
                  label: block.hidden ? 'Show on Home' : 'Hide from Home',
                  onSelect: () => updateBlock(block.id, { hidden: !block.hidden }),
                },
                ...(editing
                  ? ['separator' as const, { label: 'Remove', danger: true, onSelect: () => removeBlock(block) }]
                  : []),
              ])
            }
            render={(block, isSelected) => (
              <BlockBody
                {...shared}
                block={block}
                editing={editing}
                selected={isSelected}
                onUpdate={(patch) => updateBlock(block.id, patch)}
              />
            )}
          />
        </div>
      </div>

      {editing && (
        <EditBar
          label="Customize Home"
          removed={editor.removed}
          canUndo={editor.canUndo}
          onUndo={editor.undo}
          onAdd={() => setSheet('gallery')}
          onDone={finish}
        >
          <Button variant="ghost" onClick={() => void reset()}>
            <ArrowCounterClockwiseIcon /> Reset
          </Button>
        </EditBar>
      )}

      {sheet === 'gallery' && (
        <WidgetGallery
          surface="home"
          columns={layout.columns}
          blocks={blocks}
          cards="outline"
          preview={shared}
          onAdd={addBlock}
          onShow={(id) => {
            updateBlock(id, { hidden: false });
            setSheet(null);
            setSelected(id);
          }}
          onClose={() => setSheet(null)}
        />
      )}
      {settingsBlock && (
        <ProfileInspector
          profile={asPage(blocks)}
          gh={shownGh}
          blocks={blocks}
          selected={settingsBlock}
          onChange={(update) => change((list) => update(asPage(list)).blocks ?? list)}
          onUpdate={updateBlock}
          onRemove={removeBlock}
          onOpen={(id) => setSheet({ block: id })}
          onUnstack={(id) => change((list) => unstack(list, id))}
          onClose={() => setSheet(null)}
          onReset={() => void reset()}
        />
      )}
    </div>
  );
}
