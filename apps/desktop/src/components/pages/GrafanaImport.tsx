import { CopyIcon, FileArrowDownIcon, PlusIcon, WarningIcon } from '@getnothing/icons';
import { useEffect, useRef, useState } from 'react';

import {
  type DataSourceKind,
  type GrafanaImport,
  type ProfileBlockKind,
  type Project,
  type ProjectPage,
  api,
  errorMessage,
} from '@/lib/api';
import { canRun, directKind, kindLabel, typeLabel } from '@/lib/dataSources';
import { notify } from '@/lib/notify';
import { keyLabel } from '@/lib/platform';
import { BLOCKS } from '@/lib/profile';

import { Toggle } from '../SettingsParts';
import { Button, Input, Select } from '../ui';
import { AddSourceDialog } from './DataSources';
import { Dialog } from './PageDialog';

const submitLabel = (busy: boolean, updating: boolean) => {
  if (busy) return 'Importing…';
  return updating ? 'Update the page' : 'Import';
};

/** What the page's blocks are, counted by kind: `4 stats, 3 time series, 2 notes`. */
function kindsSummary(kinds: ProfileBlockKind[]): string {
  const counts = new Map<ProfileBlockKind, number>();
  for (const kind of kinds) if (kind !== 'heading') counts.set(kind, (counts.get(kind) ?? 0) + 1);
  const plural = (label: string, n: number) => {
    const word = label.toLowerCase();
    if (n === 1 || word.endsWith('series')) return word;
    return `${word}s`;
  };
  return [...counts.entries()].map(([kind, n]) => `${n} ${plural(BLOCKS[kind].label, n)}`).join(', ');
}

/**
 * Imports a Grafana dashboard into a page: its JSON pasted (⌘V) or picked as a file, each data source it reads mapped
 * once to one of the project's sources (or one added there and then), previewed as the page it makes (its blocks, its
 * variables and what does not come across), then written as the page's YAML. A dashboard imported before updates its
 * page.
 */
export function GrafanaImportDialog({
  project: given,
  pages,
  onImported,
  onClose,
}: {
  project: Project;
  pages: ProjectPage[];
  onImported: (page: ProjectPage) => void;
  onClose: () => void;
}) {
  const [project, setProject] = useState(given);
  const [json, setJson] = useState<string | null>(null);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<GrafanaImport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [title, setTitle] = useState<string | null>(null);
  const [update, setUpdate] = useState(true);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState<{ uid: string; type: DataSourceKind['type'] | null } | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const sources = project.sources ?? [];

  // ⌘V anywhere in the dialog brings the JSON in, without a text area.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const text = e.clipboardData?.getData('text/plain');
      if (!text) return;
      if (e.target instanceof HTMLInputElement && e.target.type === 'text' && !text.trim().startsWith('{')) return;
      e.preventDefault();
      setJson(text);
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, []);

  const sourceKey = sources.map((x) => x.id).join();
  useEffect(() => {
    if (json === null) return;
    let gone = false;
    api.grafanaPreview(project.id, json, mapping).then(
      (next) => {
        if (gone) return;
        setPreview(next);
        setError(null);
      },
      (e: unknown) => {
        if (gone) return;
        setPreview(null);
        setError(errorMessage(e));
      },
    );
    return () => {
      gone = true;
    };
  }, [project.id, json, mapping, sourceKey]);

  const paste = () =>
    void navigator.clipboard.readText().then(
      (text) => setJson(text),
      () => setError(`Press ${keyLabel('⌘V')} to paste the JSON.`),
    );
  const pick = (picked: File | undefined) => {
    if (!picked) return;
    picked.text().then(setJson, (e: unknown) => setError(errorMessage(e)));
  };
  const updating = preview?.update && update ? preview.update : null;
  const defaultTitle = updating?.title ?? preview?.doc.title ?? '';
  const submit = () => {
    if (json === null || !preview) return;
    setBusy(true);
    const named = title?.trim();
    api
      .importGrafanaPage(project.id, json, named && named !== defaultTitle ? named : null, mapping, Boolean(updating))
      .then(
        (page) => {
          notify.success(`${updating ? 'Updated' : 'Imported'} “${page.title}”`, page.file ?? undefined);
          onImported(page);
        },
        (e: unknown) => {
          setBusy(false);
          setError(errorMessage(e));
        },
      );
  };

  if (adding)
    return (
      <AddSourceDialog
        project={project}
        type={adding.type}
        onClose={() => setAdding(null)}
        onAdded={(next, id) => {
          setProject(next);
          setMapping((m) => ({ ...m, [adding.uid]: id }));
          setAdding(null);
        }}
      />
    );

  const entries = preview?.doc.datasources ?? [];
  const unmapped = entries.filter((e) => !e.source).length;
  const variables = preview?.doc.variables ?? [];
  const existing = preview?.update ? pages.find((p) => p.slug === preview.update?.slug) : null;
  return (
    <Dialog
      wide
      title="Import a Grafana dashboard"
      detail={
        <>
          Its panels become blocks, each data source it reads mapped to one of {project.name}’s sources. The page is
          saved as YAML{project.path ? ' in .ava/pages/' : ''}.
        </>
      }
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={!preview || busy}>
            {submitLabel(busy, Boolean(updating))}
          </Button>
        </>
      }
    >
      {!preview && (
        <div className="flex flex-col items-center gap-3 rounded-plate border border-dashed border-border-strong px-4 py-5 text-center">
          <p className="text-[13px] text-muted">
            Paste the dashboard’s JSON ({keyLabel('⌘V')}) or choose its file: Grafana’s Export › Export as JSON, or the
            API’s answer.
          </p>
          <div className="flex gap-2">
            <Button variant="ghost" onClick={paste}>
              Paste
            </Button>
            <Button variant="ghost" onClick={() => file.current?.click()}>
              <FileArrowDownIcon /> Choose a file…
            </Button>
            <input
              ref={file}
              type="file"
              accept="application/json,.json"
              className="hidden"
              onChange={(e) => {
                pick(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
          </div>
        </div>
      )}
      {error && (
        <p className="flex items-start gap-2 text-[13px]">
          <WarningIcon className="mt-0.5 size-4 shrink-0 text-warning" />
          <span>{error}</span>
        </p>
      )}
      {preview && (
        <>
          <p className="text-[13px]">
            <span className="font-medium">{preview.doc.title}</span>: {preview.panels}{' '}
            {preview.panels === 1 ? 'panel' : 'panels'} → {kindsSummary(preview.doc.blocks.map((b) => b.kind))}.
          </p>
          {preview.update && (
            <div className="flex items-center justify-between gap-3 rounded-control bg-well px-3 py-2">
              <span className="flex flex-col">
                <span className="text-[13px]">Imported before as “{preview.update.title}”</span>
                <span className="text-xs text-muted">
                  {update
                    ? `Its blocks, variables and map are replaced${existing?.file ? ` in ${existing.file}` : ''}.`
                    : 'A new page is made beside it.'}
                </span>
              </span>
              <Toggle label="Update that page" on={update} onChange={setUpdate} />
            </div>
          )}
          <label className="flex flex-col gap-1">
            <span className="text-xs text-muted">Page title</span>
            <Input value={title ?? defaultTitle} onChange={(e) => setTitle(e.target.value)} aria-label="Page title" />
          </label>
          {entries.length > 0 && (
            <section className="flex flex-col gap-1.5">
              <h3 className="text-xs text-muted">
                Data sources{unmapped > 0 ? ` · ${unmapped} without a source: their blocks say so until mapped` : ''}
              </h3>
              <ul className="flex flex-col divide-y divide-border rounded-plate bg-panel shadow-[inset_0_0_0_1px_var(--color-border)]">
                {entries.map((entry) => {
                  const kind = directKind(entry.type);
                  const n = preview.uses[entry.uid] ?? 0;
                  return (
                    <li key={entry.uid} className="flex flex-wrap items-center gap-2 px-3 py-2">
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate text-[13px]">{entry.name ?? entry.uid}</span>
                        <span className="truncate text-xs text-muted">
                          {typeLabel(entry.type)} · {n} {n === 1 ? 'panel' : 'panels'}
                        </span>
                      </span>
                      <Select
                        aria-label={`Source for ${entry.name ?? entry.uid}`}
                        className="h-7 w-56"
                        value={entry.source ?? ''}
                        onChange={(e) => setMapping((m) => ({ ...m, [entry.uid]: e.target.value }))}
                      >
                        <option value="">None yet</option>
                        {sources.map((x) => (
                          <option key={x.id} value={x.id} disabled={!canRun(x, entry.type)}>
                            {x.name} · {kindLabel(x.type)}
                            {canRun(x, entry.type) ? '' : ' (can’t run it)'}
                          </option>
                        ))}
                      </Select>
                      <Button variant="ghost" onClick={() => setAdding({ uid: entry.uid, type: kind })}>
                        <PlusIcon /> Add a source
                      </Button>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
          {variables.length > 0 && (
            <section className="flex flex-col gap-1.5">
              <h3 className="text-xs text-muted">Variables, as pickers at the page’s top</h3>
              <ul className="flex flex-wrap gap-1.5">
                {variables.map((v) => (
                  <li
                    key={v.name}
                    className="flex items-center gap-1 rounded-chip bg-well px-2 py-0.5 text-xs"
                    title={v.query ?? undefined}
                  >
                    <span className="font-mono">${v.name}</span>
                    <span className="text-muted">
                      {v.type}
                      {v.multi ? ', several' : ''}
                      {v.hide ? ', hidden' : ''}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {preview.notes.length > 0 && (
            <ul className="flex list-disc flex-col gap-1 pl-5 text-[13px] text-muted">
              {preview.notes.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          )}
          <details className="text-[13px]">
            <summary className="cursor-default text-muted select-none hover:text-foreground">The page’s YAML</summary>
            <pre className="mt-2 max-h-72 overflow-auto rounded-control bg-well p-3 font-mono text-xs leading-5 whitespace-pre">
              {preview.yaml}
            </pre>
          </details>
          <Button
            variant="ghost"
            className="self-start"
            onClick={() => {
              setJson(null);
              setPreview(null);
              setMapping({});
              setTitle(null);
            }}
          >
            Another dashboard…
          </Button>
        </>
      )}
    </Dialog>
  );
}

/** A page's monitoring blocks as YAML, to copy into another page, another project or a review. */
export function MonitoringExportDialog({
  project,
  page,
  onClose,
}: {
  project: Project;
  page: ProjectPage;
  onClose: () => void;
}) {
  const [yaml, setYaml] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.pageMonitoringYaml(project.id, page.slug).then(setYaml, (e: unknown) => setError(errorMessage(e)));
  }, [project.id, page.slug]);
  return (
    <Dialog
      title="Monitoring blocks as YAML"
      detail={`The monitoring blocks of “${page.title}”: an agent's page_write takes them, or paste them into a page’s file.`}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
          <Button
            disabled={!yaml}
            onClick={() =>
              void navigator.clipboard.writeText(yaml ?? '').then(
                () => notify.success('Copied the YAML'),
                (e: unknown) => notify.error('Couldn’t copy the YAML', e),
              )
            }
          >
            <CopyIcon /> Copy
          </Button>
        </>
      }
    >
      {error ? (
        <p className="text-[13px] text-muted">{error}</p>
      ) : (
        <pre className="max-h-[60vh] min-h-24 overflow-auto rounded-control bg-well p-3 font-mono text-xs leading-5 whitespace-pre">
          {yaml ?? 'Reading…'}
        </pre>
      )}
    </Dialog>
  );
}
