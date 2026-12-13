import {
  ArrowCounterClockwiseIcon,
  ArrowSquareInIcon,
  FileCodeIcon,
  MagnifyingGlassIcon,
  PlusIcon,
  WarningCircleIcon,
  XIcon,
} from '@getnothing/icons';
import { useEffect, useState } from 'react';

import { type EditorKeybindings, api } from '@/lib/api';
import {
  COMMANDS,
  type Command,
  type CommandId,
  allBindings,
  conflictsOf,
  pressChords,
  shortcutLabel,
} from '@/lib/commands';
import {
  changedByUser,
  keybindingEntries,
  keybindingProblems,
  saveKeybindings,
  useKeybindingsVersion,
  withDefaults,
  withKey,
  withoutKey,
} from '@/lib/keybindings';
import { notify } from '@/lib/notify';
import { keyLabel } from '@/lib/platform';
import { importVsCodeKeybindings, mergeKeybindings } from '@/lib/vscodeKeymap';

import { Card, Keys, Section } from './SettingsParts';
import { type TabOption, Tabs } from './Tabs';
import { Button, IconButton, Input } from './ui';

const GROUPS: Command['group'][] = [
  'General',
  'Navigation',
  'Projects',
  'Views',
  'Files',
  'Editor',
  'Editing',
  'Testing',
  'Appearance',
  'Design',
];

type Filter = 'all' | 'changed' | 'conflicts';

const FILTERS: TabOption<Filter>[] = [
  { id: 'all', label: 'All' },
  { id: 'changed', label: 'Changed' },
  { id: 'conflicts', label: 'Conflicts' },
];

const label = (id: CommandId) => COMMANDS.find((c) => c.id === id)?.label ?? id;

/** A key being recorded: for which command, in place of which of its keys (null: one more), and what was pressed. */
type Recording = { id: CommandId; replacing: string | null; chords: string[] };

/**
 * Settings › Keyboard: every command and its keys. Click a key to record another in its place, + to add one, × to take
 * it away; two commands on the same key where both could run are marked. Import from VS Code reads VS Code's, Cursor's
 * or Windsurf's keybindings.json into AVA's and says which of their commands AVA has no equivalent of.
 */
export function KeyboardSettings() {
  useKeybindingsVersion();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [recording, setRecording] = useState<Recording | null>(null);
  const entries = keybindingEntries();
  const problems = keybindingProblems();

  const q = query.trim().toLowerCase();
  const shown = COMMANDS.filter((c) => {
    if (c.hidden) return false;
    if (filter === 'changed' && !changedByUser(entries, c.id)) return false;
    if (filter === 'conflicts' && conflictsOf(c.id).length === 0) return false;
    return !q || `${c.label} ${c.group} ${c.id} ${c.keys.map(shortcutLabel).join(' ')}`.toLowerCase().includes(q);
  });

  async function save(next: unknown[]) {
    try {
      await saveKeybindings(next);
    } catch (e) {
      notify.error('Couldn’t save keybindings.json', e);
    }
  }

  return (
    <div className="flex flex-col gap-8">
      <Section
        title="Keyboard shortcuts"
        detail={keyLabel(
          'All commands, also in the ⌘K palette. Click a key to change it. Saved in keybindings.json, which takes VS Code’s format and command ids.',
        )}
        action={
          <Button onClick={() => void api.openKeybindingsFile()}>
            <FileCodeIcon className="size-3.5" />
            Edit keybindings.json
          </Button>
        }
      >
        {problems.length > 0 && (
          <div className="flex gap-2 rounded-lg border border-warning/40 bg-warning/8 px-3 py-2 text-xs leading-[17px]">
            <WarningCircleIcon className="mt-px size-3.5 shrink-0 text-warning" />
            <span className="flex flex-col">
              {problems.slice(0, 4).map((p) => (
                <span key={p}>{p}</span>
              ))}
              {problems.length > 4 && <span className="text-muted">And {problems.length - 4} more.</span>}
            </span>
          </div>
        )}
        <div className="flex items-center gap-2">
          <div className="relative flex-1">
            <MagnifyingGlassIcon className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-faint" />
            <Input
              aria-label="Search shortcuts"
              placeholder="Search by command, id or key"
              className="w-full pl-8"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <Tabs label="Show" options={FILTERS} value={filter} onChange={setFilter} />
        </div>
        {shown.length === 0 && (
          <p className="text-muted">
            {filter === 'conflicts' && !q ? 'No two commands share a key.' : `No command matches "${query}".`}
          </p>
        )}
        {GROUPS.map((group) => {
          const commands = shown.filter((c) => c.group === group);
          if (commands.length === 0) return null;
          return (
            <div key={group} className="flex flex-col">
              <h4 className="px-1 pb-1.5 text-[11px] font-medium text-faint">{group}</h4>
              <ul className="rounded-lg border border-border">
                {commands.map((c) => (
                  <CommandRow
                    key={c.id}
                    command={c}
                    changed={changedByUser(entries, c.id)}
                    recording={recording?.id === c.id ? recording : null}
                    onRecord={(replacing) => setRecording({ id: c.id, replacing, chords: [] })}
                    onRecorded={(key) => {
                      setRecording(null);
                      if (key) void save(withKey(entries, c.id, key, recording?.replacing ?? null, c.when));
                    }}
                    onChords={(chords) => setRecording((r) => (r ? { ...r, chords } : r))}
                    onRemove={(key) => void save(withoutKey(entries, c.id, key))}
                    onReset={() => void save(withDefaults(entries, c.id))}
                  />
                ))}
              </ul>
            </div>
          );
        })}
      </Section>
      <ImportFromEditors entries={entries} onSave={save} />
    </div>
  );
}

function CommandRow({
  command,
  changed,
  recording,
  onRecord,
  onRecorded,
  onChords,
  onRemove,
  onReset,
}: {
  command: Command;
  changed: boolean;
  recording: Recording | null;
  onRecord: (replacing: string | null) => void;
  onRecorded: (key: string | null) => void;
  onChords: (chords: string[]) => void;
  onRemove: (key: string) => void;
  onReset: () => void;
}) {
  const conflicts = conflictsOf(command.id);
  const when = allBindings().find((b) => b.command === command.id && b.when)?.when;
  return (
    <li className="group flex min-h-10 items-center gap-3 border-b border-border px-3.5 py-1.5 last:border-b-0">
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex items-center gap-1.5">
          <span className="truncate">{command.label}</span>
          {changed && (
            <span className="shrink-0 rounded-chip bg-accent-soft px-1.5 text-[10.5px] text-accent-text">Changed</span>
          )}
        </span>
        {(conflicts.length > 0 || when) && (
          <span className="truncate text-[11.5px] text-faint">
            {conflicts.length > 0 && (
              <span className="text-warning">
                {conflicts
                  .map((c) => `${shortcutLabel(c.key)} is also ${c.others.map((o) => `“${label(o)}”`).join(', ')}`)
                  .join(' · ')}
              </span>
            )}
            {conflicts.length > 0 && when && ' · '}
            {when && <span className="font-mono">{when}</span>}
          </span>
        )}
      </span>
      {recording ? (
        <Recorder chords={recording.chords} onChords={onChords} onDone={onRecorded} />
      ) : (
        <span className="flex shrink-0 items-center gap-1">
          {command.keys.length === 0 && <span className="text-xs text-faint">None</span>}
          {command.keys.slice(0, 3).map((k) => (
            <span key={k} className="group/key relative flex items-center">
              <button
                type="button"
                onClick={() => onRecord(k)}
                title="Record another key"
                className={`rounded-chip ${conflicts.some((c) => c.key === k) ? 'ring-1 ring-warning' : ''}`}
              >
                <Keys keys={shortcutLabel(k)} />
              </button>
              <button
                type="button"
                aria-label={`Remove ${shortcutLabel(k)}`}
                onClick={() => onRemove(k)}
                className="absolute -top-1.5 -right-1.5 hidden size-3.5 place-items-center rounded-full bg-border-strong text-foreground group-hover/key:grid"
              >
                <XIcon className="size-2.5" />
              </button>
            </span>
          ))}
          <span className="flex w-12 justify-end opacity-0 group-focus-within:opacity-100 group-hover:opacity-100">
            <IconButton label="Add a key" size="sm" onClick={() => onRecord(null)}>
              <PlusIcon className="size-3.5" />
            </IconButton>
            {changed && (
              <IconButton label="Back to the default keys" size="sm" onClick={onReset}>
                <ArrowCounterClockwiseIcon className="size-3.5" />
              </IconButton>
            )}
          </span>
        </span>
      )}
    </li>
  );
}

/**
 * Records a key, before any shortcut sees it: one chord, or two in a row (⌘K ⌘C). Enter keeps it, Escape drops it.
 */
function Recorder({
  chords,
  onChords,
  onDone,
}: {
  chords: string[];
  onChords: (chords: string[]) => void;
  onDone: (key: string | null) => void;
}) {
  useEffect(() => {
    function down(event: KeyboardEvent) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.repeat || ['Meta', 'Control', 'Alt', 'Shift'].includes(event.key)) return;
      const plain = !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
      if (plain && event.key === 'Escape') return onDone(null);
      if (plain && event.key === 'Enter' && chords.length > 0) return onDone(chords.join(' '));
      const chord = pressChords(event)[0];
      if (!chord) return;
      onChords(chords.length === 1 ? [...chords, chord] : [chord]);
    }
    window.addEventListener('keydown', down, true);
    return () => window.removeEventListener('keydown', down, true);
  }, [chords, onChords, onDone]);

  return (
    <span className="flex shrink-0 items-center gap-2">
      <span
        aria-live="polite"
        className="flex h-6 min-w-28 items-center justify-center gap-1 rounded-control px-2 text-xs ring-1 ring-accent"
      >
        {chords.length === 0 ? (
          <span className="text-muted">Press a key…</span>
        ) : (
          chords.map((c) => <Keys key={c} keys={shortcutLabel(c)} />)
        )}
      </span>
      <span className="text-[11px] text-faint">{chords.length > 0 ? 'Enter to keep' : 'Esc to cancel'}</span>
    </span>
  );
}

/** VS Code's, Cursor's or Windsurf's keybindings.json, read into AVA's. */
function ImportFromEditors({ entries, onSave }: { entries: unknown[]; onSave: (next: unknown[]) => Promise<void> }) {
  const [editors, setEditors] = useState<EditorKeybindings[] | null>(null);
  const [report, setReport] = useState<{ name: string; added: number; unmapped: string[]; badKeys: string[] } | null>(
    null,
  );

  useEffect(() => {
    void api.editorKeybindings().then(setEditors, () => setEditors([]));
  }, []);

  async function importFrom(editor: EditorKeybindings) {
    const result = importVsCodeKeybindings(editor.entries);
    const next = mergeKeybindings(entries, result.entries);
    await onSave(next);
    setReport({
      name: editor.name,
      added: next.length - entries.length,
      unmapped: result.unmapped,
      badKeys: result.badKeys,
    });
  }

  return (
    <Section
      title="Import from VS Code"
      detail="Your keybindings.json from VS Code, Cursor or Windsurf, added to AVA's. Commands AVA has are kept, with their when clauses; the others are listed below."
    >
      <Card>
        {!editors && <p className="py-3 text-xs text-muted">Looking for keybindings…</p>}
        {editors?.length === 0 && (
          <p className="py-3 text-xs text-muted">
            No keybindings.json from VS Code, Cursor or Windsurf: those editors keep their defaults, which AVA's already
            follow.
          </p>
        )}
        {editors?.map((editor) => (
          <div
            key={editor.path}
            className="flex min-h-12 items-center gap-3 border-b border-border py-2 last:border-b-0"
          >
            <span className="flex min-w-0 flex-1 flex-col">
              <span>{editor.name}</span>
              <span className="truncate font-mono text-[11.5px] text-faint" title={editor.path}>
                {editor.error ?? `${editor.entries.length} entries · ${editor.path}`}
              </span>
            </span>
            <Button
              disabled={Boolean(editor.error) || editor.entries.length === 0}
              onClick={() => void importFrom(editor)}
            >
              <ArrowSquareInIcon className="size-3.5" />
              Import
            </Button>
          </div>
        ))}
      </Card>
      {report && (
        <div className="flex flex-col gap-2 rounded-lg border border-border px-3.5 py-3 text-xs leading-[17px]">
          <p>
            <span className="font-medium">{report.name}:</span>{' '}
            {report.added === 0
              ? 'nothing new, keybindings.json already had these.'
              : `${report.added} ${report.added === 1 ? 'entry' : 'entries'} added to keybindings.json.`}
          </p>
          {report.unmapped.length > 0 && (
            <div className="flex flex-col gap-1">
              <p className="text-muted">
                {report.unmapped.length} {report.unmapped.length === 1 ? 'command' : 'commands'} AVA has no equivalent
                of, left out:
              </p>
              <p className="flex flex-wrap gap-1">
                {report.unmapped.map((id) => (
                  <code key={id} className="rounded-chip bg-plate-2 px-1.5 py-0.5 font-mono text-[11px] text-muted">
                    {id}
                  </code>
                ))}
              </p>
            </div>
          )}
          {report.badKeys.length > 0 && (
            <p className="text-muted">Keys AVA can't read, left out: {report.badKeys.join(', ')}.</p>
          )}
        </div>
      )}
    </Section>
  );
}
