import {
  ArrowCounterClockwiseIcon,
  DotsThreeIcon,
  PencilSimpleIcon,
  PlusIcon,
  SparkleIcon,
  WarningIcon,
} from '@getnothing/icons';
import { isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { type ComponentProps, useCallback, useEffect, useRef, useState } from 'react';

import {
  type PageTemplate,
  type ProfileBlock,
  type ProfileBlockKind,
  type Project,
  type ProjectPage,
  api,
} from '@/lib/api';
import { keep, peek } from '@/lib/cache';
import { notify } from '@/lib/notify';
import { optimistic } from '@/lib/optimistic';
import { COARSE, unitOf } from '@/lib/pageGrid';
import { keyLabel } from '@/lib/platform';
import {
  BLOCKS,
  EMPTY_PROFILE,
  findBlock,
  newBlock,
  patchBlock,
  stackOnto,
  unstack,
  withoutBlock,
} from '@/lib/profile';
import type { ProjectActions } from '@/lib/useProjects';

import { AssigneesProvider } from '../Assignees';
import { useOverlay } from '../Overlay';
import { EditBar, useLayoutEditor } from '../profile/LayoutEditor';
import { BlockBody } from '../profile/ProfileBlocks';
import { ProfileGrid } from '../profile/ProfileGrid';
import { ProfileInspector } from '../profile/ProfileInspector';
import { WidgetGallery } from '../profile/WidgetGallery';
import { ProjectOverview } from '../ProjectOverview';
import { Tabs } from '../Tabs';
import { TaskModal } from '../TaskModal';
import { Button, IconButton, Input } from '../ui';
import { GrafanaImportDialog, MonitoringExportDialog } from './GrafanaImport';
import { MetricBlockSettings } from './MetricSettings';
import { MonitoringBar, MonitoringContext, SourceMapDialog, hasMonitoring, useMonitoringState } from './Monitoring';
import { PageContext } from './PageBlocks';
import { TaskBlockSettings } from './PageSettings';

const OVERVIEW = 'overview';
const isMetricKind = (kind: ProfileBlockKind) => kind.startsWith('metric');
/** The page a project's Overview had open (view state). */
const openKey = (projectId: string) => `overview.page.${projectId}`;

/** The project's pages, read again when an agent changes them (`ava://pages`) and when the window comes back. */
function usePages(projectId: string) {
  const [pages, setPages] = useState<ProjectPage[] | null>(() => peek(`pages.${projectId}`));
  const reload = useCallback(
    () =>
      api.projectPages(projectId).then(
        (list) => setPages(keep(`pages.${projectId}`, list)),
        () => setPages((p) => p ?? []),
      ),
    [projectId],
  );
  useEffect(() => {
    void reload();
    const onFocus = () => void reload();
    window.addEventListener('focus', onFocus);
    let stop: (() => void) | null = null;
    let gone = false;
    if (isTauri())
      void listen<string>('ava://pages', (e) => {
        if (e.payload === projectId) void reload();
      }).then((unlisten) => {
        if (gone) unlisten();
        else stop = unlisten;
      });
    return () => {
      gone = true;
      window.removeEventListener('focus', onFocus);
      stop?.();
    };
  }, [projectId, reload]);
  return { pages: pages ?? [], setPages, reload };
}

/**
 * A project's Overview as tabs: the overview itself first, then the pages the team adds (dashboards of blocks on Home's
 * grid, each a YAML file in `.ava/pages/`), and a "+" that makes one from a template.
 */
export function ProjectOverviewTabs(props: ComponentProps<typeof ProjectOverview>) {
  const { project, actions, shown } = props;
  const { openMenu } = useOverlay();
  const { pages, setPages, reload } = usePages(project.id);
  const [open, setOpenState] = useState<string>(() => peek<string>(openKey(project.id)) ?? OVERVIEW);
  const setOpen = (slug: string) => setOpenState(keep(openKey(project.id), slug));
  const [templates, setTemplates] = useState<PageTemplate[]>([]);
  useEffect(() => {
    api.pageTemplates().then(setTemplates, () => {});
  }, []);
  const page = pages.find((p) => p.slug === open) ?? null;
  const current = page ? page.slug : OVERVIEW;
  const [importing, setImporting] = useState(false);

  const create = (template: PageTemplate) =>
    void api.createProjectPage(project.id, '', template.id).then(
      (made) => {
        setPages((list) => [...(list ?? []), made]);
        setOpen(made.slug);
      },
      (e) => notify.error('Couldn’t add the page', e),
    );
  const addMenu = (e: React.MouseEvent) =>
    openMenu(e, [
      ...templates.map((t) => ({ label: t.label, hint: t.about, onSelect: () => create(t) })),
      'separator' as const,
      {
        label: 'Import a Grafana dashboard…',
        hint: 'Its panels as monitoring blocks, from its JSON.',
        onSelect: () => setImporting(true),
      },
    ]);

  return (
    <div className={`flex min-h-0 min-w-0 flex-1 flex-col ${shown ? '' : 'hidden'}`}>
      <div className="flex shrink-0 items-center gap-1.5 px-4 pt-2">
        <Tabs
          label="Overview pages"
          value={current}
          options={[{ id: OVERVIEW, label: 'Overview' }, ...pages.map((p) => ({ id: p.slug, label: p.title }))]}
          onChange={setOpen}
          className="min-w-0 overflow-x-auto"
        />
        <IconButton label="Add a page" onClick={addMenu} disabled={templates.length === 0}>
          <PlusIcon className="size-4" />
        </IconButton>
      </div>
      <ProjectOverview
        {...props}
        shown={shown && current === OVERVIEW}
        titleBar={props.titleBar && current === OVERVIEW}
      />
      {/* Only the project on screen: a page's editor listens to ⌘E and Delete on the window, and every opened project
          stays mounted, hidden. */}
      {props.titleBar && page && (
        <AssigneesProvider project={project}>
          <PageView
            key={`${page.slug}|${page.error ?? ''}`}
            project={project}
            actions={actions}
            page={page}
            onSaved={(saved) => setPages((list) => (list ?? []).map((p) => (p.slug === saved.slug ? saved : p)))}
            onDeleted={() => {
              setOpen(OVERVIEW);
              void reload();
            }}
          />
        </AssigneesProvider>
      )}
      {importing && (
        <GrafanaImportDialog
          project={project}
          onClose={() => setImporting(false)}
          pages={pages}
          onImported={(made) => {
            setImporting(false);
            setPages((list) => [...(list ?? []).filter((p) => p.slug !== made.slug), made]);
            setOpen(made.slug);
          }}
        />
      )}
    </div>
  );
}

/** One page: its blocks on the grid, arranged as Home's are (Customize or ⌘E: drag, resize, add, remove). */
function PageView({
  project,
  actions,
  page,
  onSaved,
  onDeleted,
}: {
  project: Project;
  actions: ProjectActions;
  page: ProjectPage;
  onSaved: (page: ProjectPage) => void;
  onDeleted: () => void;
}) {
  const { confirm, openMenu } = useOverlay();
  const editor = useLayoutEditor<ProjectPage>(
    (next, load) =>
      void optimistic({
        call: () => api.saveProjectPage(project.id, next),
        commit: onSaved,
        rollback: () =>
          void api.projectPages(project.id).then((list) => {
            const back = list.find((p) => p.slug === next.slug);
            if (back) load(back);
          }),
        error: 'Couldn’t save the page',
        id: `page:${page.slug}`,
      }),
    page,
  );
  const { doc, load, editing, startEditing, finish, selected, setSelected, sheet, setSheet } = editor;
  // A page an agent (or a hand) changed shows at once, unless it is being arranged.
  const arranging = useRef(editing);
  arranging.current = editing;
  useEffect(() => {
    if (!arranging.current) load(page);
  }, [page, load]);
  const [renaming, setRenaming] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [openTask, setOpenTask] = useState<string | null>(null);
  const layout = doc ?? page;
  const blocks = layout.blocks;
  const monitoringShown = !page.error && hasMonitoring(blocks);
  const monitor = useMonitoringState(project, page.slug, layout);

  const change = (update: (list: ProfileBlock[]) => ProfileBlock[]) =>
    editor.change((p) => {
      const next = update(p.blocks);
      return next === p.blocks ? p : { ...p, origin: 'user', blocks: next };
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
    // The gallery sizes on the coarse grid: a fine page's (12 or 24 columns) takes its multiple.
    const block = newBlock(kind, { w: Math.min(layout.columns, w * unitOf(layout.columns)), h });
    change((list) => [...list, block]);
    setSheet(null);
    setSelected(block.id);
  }
  const rename = (title: string) => {
    setRenaming(false);
    const next = title.trim();
    if (next && next !== layout.title) editor.change((p) => ({ ...p, title: next }));
  };
  async function remove() {
    const ok = await confirm({
      title: `Delete “${layout.title}”?`,
      body: layout.file ? `Its file, ${layout.file}, goes too.` : 'The page and its blocks go.',
      confirmLabel: 'Delete page',
      danger: true,
    });
    if (!ok) return;
    finish();
    api.deleteProjectPage(project.id, page.slug).then(onDeleted, (e) => notify.error('Couldn’t delete the page', e));
  }

  const shared = {
    gh: null,
    linked: false,
    profile: EMPTY_PROFILE,
    projects: [project],
    onOpenProject: () => {},
    onConnect: () => {},
  };
  const settingsBlock = typeof sheet === 'object' && sheet ? findBlock(blocks, sheet.block) : null;
  const task = project.tasks.find((t) => t.id === openTask);
  const asPage = (list: ProfileBlock[]) => ({ ...EMPTY_PROFILE, blocks: list });

  return (
    <PageContext value={{ onOpenTask: setOpenTask }}>
      <MonitoringContext value={monitor.monitoring}>
        <div className="relative min-h-0 flex-1 animate-enter">
          <div
            data-scroll
            className="absolute inset-0 overflow-y-auto"
            onClick={(e) => {
              if (editing && e.target === e.currentTarget) setSelected(null);
            }}
          >
            <div className={`flex flex-col gap-2 px-4 pt-2 ${editing ? 'pb-40' : 'pb-10'}`}>
              <div className="flex h-8 items-center gap-3 pl-1">
                {renaming ? (
                  <Input
                    autoFocus
                    defaultValue={layout.title}
                    aria-label="Page title"
                    className="h-8 max-w-80 text-base font-semibold"
                    onBlur={(e) => rename(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') e.currentTarget.blur();
                      if (e.key === 'Escape') setRenaming(false);
                    }}
                  />
                ) : (
                  <h1
                    className="truncate text-base font-semibold tracking-[-0.01em]"
                    onDoubleClick={() => !page.error && setRenaming(true)}
                    title={page.error ? undefined : 'Double-click to rename'}
                  >
                    {layout.title}
                  </h1>
                )}
                {layout.origin === 'agent' && (
                  <span
                    className="flex shrink-0 items-center gap-1 text-xs text-muted"
                    title="An agent arranged it last"
                  >
                    <SparkleIcon className="size-3.5 text-accent-text" /> Arranged by an agent
                  </span>
                )}
                {layout.grafana && (
                  <span className="shrink-0 text-xs text-faint" title={`Grafana dashboard ${layout.grafana.uid}`}>
                    From Grafana
                  </span>
                )}
                <span className="ml-auto" />
                {!editing && !page.error && (
                  <Button
                    variant="ghost"
                    className="h-7"
                    onClick={startEditing}
                    title={keyLabel('Customize the page (⌘E)')}
                  >
                    <PencilSimpleIcon /> Customize
                  </Button>
                )}
                <IconButton
                  label="Page"
                  onClick={(e) =>
                    openMenu(e, [
                      // A file that can't be read is left as it is: fixed by hand or by an agent, or deleted.
                      ...(page.error
                        ? []
                        : [
                            { label: 'Rename…', onSelect: () => setRenaming(true) },
                            {
                              label: editing ? 'Done arranging' : 'Customize',
                              onSelect: editing ? finish : startEditing,
                            },
                          ]),
                      ...(!page.error &&
                      blocks.some((b) => isMetricKind(b.kind) || b.items.some((i) => isMetricKind(i.kind)))
                        ? [{ label: 'Monitoring blocks as YAML…', onSelect: () => setExporting(true) }]
                        : []),
                      ...(layout.file
                        ? [
                            {
                              label: 'Copy the file’s path',
                              hint: layout.file,
                              onSelect: () => void navigator.clipboard.writeText(layout.file ?? ''),
                            },
                          ]
                        : []),
                      'separator' as const,
                      { label: 'Delete page…', danger: true, onSelect: () => void remove() },
                    ])
                  }
                >
                  <DotsThreeIcon className="size-4" />
                </IconButton>
              </div>
              {monitoringShown && <MonitoringBar project={project} doc={layout} state={monitor} />}
              {page.error && (
                <div className="flex items-start gap-2 rounded-plate bg-panel px-4 py-3.5 text-[13px] shadow-[inset_0_0_0_1px_var(--color-border)]">
                  <WarningIcon className="mt-0.5 size-4 shrink-0 text-warning" />
                  <span className="flex min-w-0 flex-col gap-1">
                    <span>{page.file ?? 'The page'} can’t be read.</span>
                    <span className="font-mono text-xs break-words text-muted">{page.error}</span>
                  </span>
                </div>
              )}
              {!page.error && blocks.length === 0 && !editing && (
                <div className="flex flex-col items-center gap-3 rounded-plate bg-panel px-6 py-12 text-center shadow-[inset_0_0_0_1px_var(--color-border)]">
                  <p className="text-muted">
                    An empty page. Add task lists, charts, counts, notes and services, or ask an agent to lay it out.
                  </p>
                  <Button
                    onClick={() => {
                      startEditing();
                      setSheet('gallery');
                    }}
                  >
                    <PlusIcon /> Add a block
                  </Button>
                </div>
              )}
              {!page.error && (blocks.length > 0 || editing) && (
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
                      ...(editing
                        ? []
                        : [{ label: 'Customize the page', onSelect: startEditing }, 'separator' as const]),
                      {
                        label: 'Settings…',
                        onSelect: () => {
                          setSelected(null);
                          setSheet({ block: block.id });
                        },
                      },
                      {
                        label: block.hidden ? 'Show on the page' : 'Hide from the page',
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
              )}
            </div>
          </div>

          {editing && !page.error && (
            <EditBar
              label="Customize the page"
              removed={editor.removed}
              canUndo={editor.canUndo}
              onUndo={editor.undo}
              onAdd={() => setSheet('gallery')}
              onDone={finish}
            >
              {page.template && page.template !== 'blank' && (
                <Button
                  variant="ghost"
                  title="Put back the template's blocks"
                  onClick={() =>
                    void (async () => {
                      const ok = await confirm({
                        title: 'Reset the page?',
                        body: 'Its blocks go back to its template’s.',
                        confirmLabel: 'Reset page',
                        danger: true,
                      });
                      if (!ok) return;
                      const fresh = await api.pageTemplate(page.template ?? 'blank');
                      setSelected(null);
                      change(() => fresh.blocks);
                    })().catch((e: unknown) => notify.error('Couldn’t reset the page', e))
                  }
                >
                  <ArrowCounterClockwiseIcon /> Reset
                </Button>
              )}
            </EditBar>
          )}

          {sheet === 'gallery' && (
            <WidgetGallery
              surface="project"
              columns={Math.min(COARSE, layout.columns)}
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
              gh={null}
              blocks={blocks}
              selected={settingsBlock}
              onChange={(update) => change((list) => update(asPage(list)).blocks ?? list)}
              onUpdate={updateBlock}
              onRemove={removeBlock}
              onOpen={(id) => setSheet({ block: id })}
              onUnstack={(id) => change((list) => unstack(list, id))}
              onClose={() => setSheet(null)}
              onReset={() => {}}
              extra={(block) => (
                <>
                  <TaskBlockSettings
                    project={project}
                    block={block}
                    onUpdate={(patch) => updateBlock(block.id, patch)}
                  />
                  <MetricBlockSettings
                    project={project}
                    block={block}
                    onUpdate={(patch) => updateBlock(block.id, patch)}
                  />
                </>
              )}
            />
          )}
          {exporting && <MonitoringExportDialog project={project} page={page} onClose={() => setExporting(false)} />}
          {monitor.fixing && (
            <SourceMapDialog
              project={project}
              doc={layout}
              focus={monitor.fixing.uid}
              adding={monitor.fixing.add}
              onChange={(datasources) => editor.change((p) => ({ ...p, datasources }))}
              onClose={() => monitor.setFixing(null)}
            />
          )}
          {task && (
            <TaskModal
              key={task.id}
              project={project}
              task={task}
              actions={actions}
              onOpen={setOpenTask}
              onClose={() => setOpenTask(null)}
            />
          )}
        </div>
      </MonitoringContext>
    </PageContext>
  );
}
