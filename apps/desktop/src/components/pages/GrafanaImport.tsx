import { CopyIcon, FileArrowDownIcon, WarningIcon } from '@getnothing/icons';
import { type ReactNode, useEffect, useRef, useState } from 'react';

import {
  type GrafanaImport,
  type ProfileBlockKind,
  type Project,
  type ProjectPage,
  api,
  errorMessage,
} from '@/lib/api';
import { notify } from '@/lib/notify';
import { keyLabel } from '@/lib/platform';
import { BLOCKS } from '@/lib/profile';

import { Toggle } from '../SettingsParts';
import { Button, Input } from '../ui';

/** A dialog on the glass, as AVA's others: Escape or a click outside closes it. */
function Dialog({
  title,
  detail,
  onClose,
  footer,
  children,
}: {
  title: string;
  detail?: ReactNode;
  onClose: () => void;
  footer?: ReactNode;
  children: ReactNode;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div
      className="fixed inset-0 z-[60] grid animate-fade place-items-center bg-black/30 p-6 backdrop-blur-[4px]"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="glass relative flex max-h-[88vh] w-full max-w-xl animate-sheet flex-col rounded-sheet glass-strong"
      >
        <header className="flex flex-col gap-1 px-5 pt-5 pb-3">
          <h2 className="text-[15px] font-semibold">{title}</h2>
          {detail && <p className="text-[13px] text-muted">{detail}</p>}
        </header>
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 pb-4">{children}</div>
        {footer && <footer className="flex items-center justify-end gap-2 px-5 pt-1 pb-5">{footer}</footer>}
      </div>
    </div>
  );
}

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
 * Imports a Grafana dashboard into a page: its JSON pasted (⌘V) or picked as a file, previewed as the page it makes
 * (its blocks, its variables and what does not come across), then written as the page's YAML.
 */
export function GrafanaImportDialog({
  project,
  onImported,
  onClose,
}: {
  project: Project;
  onImported: (page: ProjectPage) => void;
  onClose: () => void;
}) {
  const [json, setJson] = useState<string | null>(null);
  const [substitute, setSubstitute] = useState(true);
  const [preview, setPreview] = useState<GrafanaImport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);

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

  useEffect(() => {
    if (json === null) return;
    let gone = false;
    api.grafanaPreview(json, substitute).then(
      (next) => {
        if (gone) return;
        setPreview(next);
        setError(null);
        setTitle((t) => t || next.doc.title);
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
  }, [json, substitute]);

  const paste = () =>
    void navigator.clipboard.readText().then(
      (text) => setJson(text),
      () => setError(`Press ${keyLabel('⌘V')} to paste the JSON.`),
    );
  const pick = (picked: File | undefined) => {
    if (!picked) return;
    picked.text().then(setJson, (e: unknown) => setError(errorMessage(e)));
  };
  const submit = () => {
    if (json === null || !preview) return;
    setBusy(true);
    api.importGrafanaPage(project.id, json, substitute, title.trim() || null).then(
      (page) => {
        notify.success(`Imported “${page.title}”`, page.file ?? undefined);
        onImported(page);
      },
      (e: unknown) => {
        setBusy(false);
        setError(errorMessage(e));
      },
    );
  };

  const metricBlocks = preview?.doc.blocks.filter((b) => b.kind.startsWith('metric')).length ?? 0;
  return (
    <Dialog
      title="Import a Grafana dashboard"
      detail={
        <>
          Its panels become blocks, its queries read {project.name}’s metrics source. The page is saved as YAML
          {project.path ? ' in .ava/pages/' : ''}.
        </>
      }
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={!preview || busy}>
            {busy ? 'Importing…' : 'Import'}
          </Button>
        </>
      }
    >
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
      {error && (
        <p className="flex items-start gap-2 text-[13px]">
          <WarningIcon className="mt-0.5 size-4 shrink-0 text-warning" />
          <span>{error}</span>
        </p>
      )}
      {preview && (
        <>
          <label className="flex flex-col gap-1">
            <span className="text-xs text-muted">Page title</span>
            <Input value={title} onChange={(e) => setTitle(e.target.value)} aria-label="Page title" />
          </label>
          <p className="text-[13px]">
            {preview.panels} {preview.panels === 1 ? 'panel' : 'panels'} →{' '}
            {kindsSummary(preview.doc.blocks.map((b) => b.kind))}.
            {metricBlocks > 0 && !project.metrics && (
              <span className="text-muted"> Set the project’s metrics source in Settings for them to show data.</span>
            )}
          </p>
          <div className="flex items-center justify-between gap-3">
            <span className="flex flex-col">
              <span className="text-[13px]">Put the variables’ current values in the queries</span>
              <span className="text-xs text-muted">Off leaves $variables as they are written.</span>
            </span>
            <Toggle label="Substitute variables" on={substitute} onChange={setSubstitute} />
          </div>
          {preview.variables.length > 0 && (
            <ul className="flex flex-col gap-0.5 rounded-control bg-well px-3 py-2 font-mono text-xs">
              {preview.variables.map((v) => (
                <li key={v.name} className="flex gap-2">
                  <span className="text-foreground">${v.name}</span>
                  <span className="truncate text-muted">{v.value === null ? 'left as written' : `= ${v.value}`}</span>
                </li>
              ))}
            </ul>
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
