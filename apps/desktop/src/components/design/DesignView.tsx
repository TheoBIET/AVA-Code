import { ArrowUUpLeftIcon, ArrowUUpRightIcon, MoonIcon, PenNibIcon, SunIcon, WarningIcon } from '@getnothing/icons';
import { useEffect, useMemo, useState } from 'react';

import { type Project, api } from '@/lib/api';
import { isTextField } from '@/lib/commands';
import { useTouched } from '@/lib/design/activity';
import { fontFamiliesOf } from '@/lib/design/fonts';
import { chainOf } from '@/lib/design/selection';
import { mergeTokens } from '@/lib/design/tokens';
import type { Mode, RepoTokens } from '@/lib/design/types';
import { useDesign } from '@/lib/design/useDesign';
import { useDesignFonts } from '@/lib/design/useDesignFonts';
import type { ProjectActions } from '@/lib/useProjects';

import { FolderField } from '../FolderField';
import { Tabs } from '../Tabs';
import { Button, IconButton, Select } from '../ui';
import { Canvas, type Selection } from './Canvas';
import { CodePanel } from './CodePanel';
import { HistoryPanel } from './HistoryPanel';
import { LayersPanel } from './LayersPanel';
import { PropertiesPanel } from './PropertiesPanel';
import { TokensPanel } from './TokensPanel';
import { useDesignCommands } from './useDesignCommands';

const PANELS = [
  { id: 'design' as const, label: 'Design' },
  { id: 'code' as const, label: 'Code' },
  { id: 'tokens' as const, label: 'Tokens' },
  { id: 'history' as const, label: 'History' },
];

const MODES = [
  { id: 'light' as const, label: 'Light', icon: SunIcon },
  { id: 'dark' as const, label: 'Dark', icon: MoonIcon },
];

/** The view's message when there is no canvas to show: no design yet, no folder, or an error. */
function Notice({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="grid flex-1 place-items-center p-8">
      <div className="flex max-w-sm flex-col items-center gap-2 text-center">
        <PenNibIcon className="size-6 text-faint" />
        <p className="font-medium">{title}</p>
        {children}
      </div>
    </div>
  );
}

/**
 * A project's designs: app screens an agent draws, shown as real HTML and CSS on a canvas to look around, select and
 * edit by hand in, the pages, screens and layers on the left, properties, code, tokens and history on the right.
 */
export function DesignView({
  project,
  actions,
  visible,
}: {
  project: Project;
  actions: ProjectActions;
  visible: boolean;
}) {
  // The project itself is passed for its identity: a new one (a switch stored by the backend) checks the copy again.
  const { state, missing, error, files, setFile, create, undo, redo, apply } = useDesign(project.id, null, project);
  const [mode, setMode] = useState<Mode>('light');
  const [selection, setSelection] = useState<{ file: string; ids: Selection }>({ file: '', ids: [] });
  const [panel, setPanel] = useState<(typeof PANELS)[number]['id']>('design');
  const [page, setPage] = useState<string | null>(null);
  const [focus, setFocus] = useState<{ id: string; n: number } | null>(null);
  const [repo, setRepo] = useState<{ key: string; tokens: RepoTokens } | null>(null);

  // The repository's theme, read again when the file or the theme files it names change.
  const relative = state?.relative ?? null;
  const themeKey = `${project.id}\n${relative}\n${JSON.stringify(state?.doc.themeFiles ?? [])}`;
  useEffect(() => {
    if (relative === null) return;
    let live = true;
    api.designRepoTokens(project.id, relative).then(
      (tokens) => live && setRepo({ key: themeKey, tokens }),
      () => live && setRepo(null),
    );
    return () => {
      live = false;
    };
  }, [project.id, relative, themeKey]);

  const doc = state?.doc ?? null;
  const docTokens = doc?.tokens;
  const repoTokens = repo?.key === themeKey ? repo.tokens : null;
  const tokens = useMemo(() => mergeTokens(docTokens ?? { light: {}, dark: {} }, repoTokens), [docTokens, repoTokens]);
  useDesignFonts(useMemo(() => (doc ? fontFamiliesOf(doc, tokens, mode) : []), [doc, tokens, mode]));

  // The selection belongs to its file, and keeps only the nodes the document still has.
  const ids = useMemo(
    () => (state && selection.file === state.file ? selection.ids.filter((id) => state.doc.nodes[id]) : []),
    [state, selection],
  );

  const select = (next: Selection) => state && setSelection({ file: state.file, ids: next });
  useDesignCommands({ active: visible, state, selection: ids, apply, undo, redo, onSelect: select });

  // The screens an agent touched in the last five seconds, for the dots of the screens list.
  const touched = useTouched(state?.file ?? '');
  const busy = useMemo(() => {
    const screens = new Set<string>();
    if (state)
      for (const id of touched.keys()) {
        const screen = chainOf(state.doc, id)[0];
        if (screen) screens.add(screen);
      }
    return screens;
  }, [touched, state]);

  let body: React.ReactNode;
  if (state) {
    body = (
      <div className="flex min-h-0 flex-1 gap-2">
        {/* ⌘C, ⌘V and ⌘D work on the canvas and the layers only: in the panels, ⌘C copies text. ⌘Z works in the
            whole view. A press on a layer lets go of text selected elsewhere, as the canvas does (WebKit keeps it on a
            button). */}
        <aside
          aria-label="Screens and layers"
          data-command-scope="design"
          onPointerDown={(e) => {
            if (!isTextField(e.target instanceof Element ? e.target : null)) window.getSelection()?.removeAllRanges();
          }}
          className="flex w-60 shrink-0 flex-col overflow-hidden rounded-plate bg-panel shadow-[inset_0_0_0_1px_var(--color-border)]"
        >
          <LayersPanel
            doc={state.doc}
            page={page}
            onPage={setPage}
            selection={ids}
            onSelect={select}
            onFocus={(id) => setFocus((f) => ({ id, n: (f?.n ?? 0) + 1 }))}
            busy={busy}
            readOnly={state.broken !== null}
            apply={apply}
          />
        </aside>
        <div data-command-scope="design" className="relative flex min-w-0 flex-1 flex-col">
          <Canvas
            key={state.file}
            state={state}
            tokens={tokens}
            mode={mode}
            projectId={project.id}
            page={page}
            focus={focus}
            onShow={(id) => setFocus((f) => ({ id, n: (f?.n ?? 0) + 1 }))}
            selection={ids}
            onSelect={select}
            readOnly={state.broken !== null}
            apply={apply}
          />
          {state.broken !== null && (
            <div
              role="status"
              className="absolute top-13 left-1/2 flex max-w-[80%] -translate-x-1/2 items-center gap-2 rounded-control px-3 py-1.5 text-[13px] glass-strong"
            >
              <WarningIcon className="size-4 shrink-0 text-warning" />
              <span className="min-w-0 truncate" title={state.broken}>
                <span className="font-medium">Read-only.</span> {state.broken}
              </span>
            </div>
          )}
        </div>
        <aside
          aria-label="Properties"
          className="flex w-70 shrink-0 flex-col overflow-hidden rounded-plate bg-panel shadow-[inset_0_0_0_1px_var(--color-border)]"
        >
          <div className="shrink-0 border-b border-border p-2">
            <Tabs
              label="Panel"
              value={panel}
              options={PANELS}
              onChange={setPanel}
              className="w-full [&>button]:flex-1"
            />
          </div>
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
            {panel === 'design' && (
              <PropertiesPanel
                doc={state.doc}
                ids={ids}
                tokens={tokens}
                mode={mode}
                readOnly={state.broken !== null}
                apply={apply}
              />
            )}
            {panel === 'code' && (
              <CodePanel
                projectId={project.id}
                file={state.relative}
                node={ids.length === 1 ? (ids[0] ?? null) : null}
                revision={state.revision}
              />
            )}
            {panel === 'tokens' && (
              <TokensPanel
                tokens={state.doc.tokens}
                themeFiles={state.doc.themeFiles ?? []}
                repo={repoTokens}
                readOnly={state.broken !== null}
                apply={apply}
              />
            )}
            {panel === 'history' && (
              <HistoryPanel projectId={project.id} file={state.relative} revision={state.revision} />
            )}
          </div>
        </aside>
      </div>
    );
  } else if (missing) {
    body = (
      <Notice title="No design yet">
        <p className="text-[13px] text-muted">
          An agent can draw this project&rsquo;s screens here, or start one yourself, ready to adjust and hand back to
          the code.
        </p>
        <Button variant="primary" className="mt-2" onClick={() => void create('app')}>
          Create design
        </Button>
      </Notice>
    );
  } else if (error) {
    body = (
      <Notice title={project.path ? 'The design could not be opened' : 'No folder on this Mac'}>
        <p className="text-[13px] text-muted">{error}</p>
        {!project.path && <FolderField project={project} actions={actions} />}
      </Notice>
    );
  } else {
    body = <div className="flex-1" />;
  }

  return (
    <div
      data-command-scope="designView"
      className={`min-h-0 flex-1 flex-col gap-2 pr-2 pb-2 ${visible ? 'flex animate-enter' : 'hidden'}`}
    >
      {state && (
        <div className="flex h-8 shrink-0 items-center gap-1">
          {files.length > 1 ? (
            <Select
              aria-label="Design file"
              value={state.relative}
              onChange={(e) => setFile(e.target.value)}
              className="max-w-64"
            >
              {files.map((f) => (
                <option key={f.relative} value={f.relative}>
                  {f.relative}
                </option>
              ))}
            </Select>
          ) : (
            <span className="truncate px-1.5 font-mono text-xs text-muted">{state.relative}</span>
          )}
          <div className="ml-auto flex items-center gap-1">
            <IconButton label="Undo" disabled={!state.canUndo || state.broken !== null} onClick={undo}>
              <ArrowUUpLeftIcon />
            </IconButton>
            <IconButton label="Redo" disabled={!state.canRedo || state.broken !== null} onClick={redo}>
              <ArrowUUpRightIcon />
            </IconButton>
            <Tabs label="The design's theme" value={mode} options={MODES} onChange={setMode} compact />
          </div>
        </div>
      )}
      {body}
    </div>
  );
}
