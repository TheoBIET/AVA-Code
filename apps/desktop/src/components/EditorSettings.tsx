import { useEffect, useState } from 'react';

import { api } from '@/lib/api';
import { INLINE_BLAME_KEY, useInlineBlame, useSettingValue } from '@/lib/appearance';
import { SIDE_BY_SIDE_KEY } from '@/lib/diffLayout';
import { DEFAULT_OPTIONS, MINIMAP_KEY, STICKY_SCROLL_KEY, WORD_WRAP_KEY, useEditorOptions } from '@/lib/editorOptions';
import { MACHINE, isMac } from '@/lib/platform';

import { Card, FieldSelect, NumberSetting, Row, Section, Stepper, Toggle, ToggleRow, save } from './SettingsParts';
import { SnippetSettings } from './SnippetSettings';
import { type TabOption, Tabs } from './Tabs';
import { Input } from './ui';

const AUTO_SAVE = [
  { id: 'off', label: 'Off' },
  { id: 'afterDelay', label: 'After a short pause' },
  { id: 'onFocusChange', label: 'When AVA loses focus' },
] as const;

const WHITESPACE = [
  { id: 'none', label: 'Never' },
  { id: 'trailing', label: 'At the end of lines' },
  { id: 'all', label: 'Always' },
] as const;

const SORT_ORDERS = [
  { id: 'default', label: 'Folders first' },
  { id: 'mixed', label: 'Folders and files mixed' },
  { id: 'filesFirst', label: 'Files first' },
  { id: 'type', label: 'By file type' },
] as const;

const IMPORTS = [
  { id: 'prompt', label: 'Ask each time' },
  { id: 'always', label: 'Always' },
  { id: 'never', label: 'Never' },
] as const;

/** A choice saved as its id, the first one (the default) taking the setting out. */
function ChoiceSelect<T extends string>({
  label,
  settingKey,
  value,
  options,
}: {
  label: string;
  settingKey: string;
  value: unknown;
  options: readonly { id: T; label: string }[];
}) {
  const current = options.find((o) => o.id === value)?.id ?? options[0]?.id;
  return (
    <FieldSelect
      aria-label={label}
      value={current}
      onChange={(e) => save(settingKey, e.target.value === options[0]?.id ? null : e.target.value)}
    >
      {options.map((o) => (
        <option key={o.id} value={o.id}>
          {o.label}
        </option>
      ))}
    </FieldSelect>
  );
}

/** Rulers as typed: "80, 120". */
function RulersField({ rulers }: { rulers: number[] }) {
  const text = rulers.join(', ');
  const [draft, setDraft] = useState(text);
  useEffect(() => setDraft(text), [text]);
  return (
    <Input
      aria-label="Rulers"
      value={draft}
      placeholder="80, 120"
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        const next = draft
          .split(/[\s,]+/)
          .map(Number)
          .filter((n) => Number.isInteger(n) && n > 0);
        save('editor.rulers', next.length ? next : null);
      }}
      onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
      className="w-32 font-mono text-xs"
    />
  );
}

const EXPLORER_SIDES: TabOption<'left' | 'right'>[] = [
  { id: 'left', label: 'Left' },
  { id: 'right', label: 'Right' },
];

/**
 * Settings › Editor: the Code tab's saving, indentation, display and typing, the explorer, the git marks in the
 * gutter, and the app files open in outside AVA. All VS Code's keys in settings.json.
 */
export function EditorSettings() {
  const options = useEditorOptions();
  const autoSave = useSettingValue('files.autoSave');
  const autoSaveDelay = useSettingValue('files.autoSaveDelay');
  const formatOnSave = useSettingValue('editor.formatOnSave') === true;
  const trim = useSettingValue('files.trimTrailingWhitespace') === true;
  const finalNewline = useSettingValue('files.insertFinalNewline') === true;
  const sortOrder = useSettingValue('explorer.sortOrder');
  const explorerSide = useSettingValue('explorer.side') === 'left' ? 'left' : 'right';
  const autoReveal = useSettingValue('explorer.autoReveal') !== false;
  const icons = useSettingValue('icons.theme');
  const imports = useSettingValue('js/ts.updateImportsOnFileMove.enabled');
  const gutter = useSettingValue('scm.diffDecorations') !== 'none';
  const blame = useInlineBlame();
  const sideBySide = useSettingValue(SIDE_BY_SIDE_KEY) !== false;
  const [editor, setEditor] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    void api.preferredEditor().then(setEditor, () => setEditor(null));
  }, []);
  const flag = (key: string, on: boolean, fallback: boolean) => save(key, on === fallback ? null : on);

  return (
    <>
      <Section title="Saving">
        <Card>
          <Row label="Auto save" detail="Saves files for you, so you never lose an edit.">
            <ChoiceSelect label="Auto save" settingKey="files.autoSave" value={autoSave} options={AUTO_SAVE} />
          </Row>
          {autoSave === 'afterDelay' && (
            <Row label="Auto save delay" detail="How long to wait after your last keystroke.">
              <NumberSetting
                settingKey="files.autoSaveDelay"
                value={typeof autoSaveDelay === 'number' ? autoSaveDelay : 1000}
                label="Auto save delay"
                min={100}
                unit="ms"
              />
            </Row>
          )}
          <ToggleRow
            label="Format on save"
            detail="Runs the project's own formatter (Prettier, oxfmt, Biome, rustfmt, Ruff…) each time you save."
            on={formatOnSave}
            onChange={(on) => save('editor.formatOnSave', on || null)}
          />
          <ToggleRow
            label="Trim trailing spaces"
            detail="Removes spaces at the end of lines when you save."
            on={trim}
            onChange={(on) => save('files.trimTrailingWhitespace', on || null)}
          />
          <ToggleRow
            label="End files with a new line"
            detail="Adds a final empty line when you save, if it's missing."
            on={finalNewline}
            onChange={(on) => save('files.insertFinalNewline', on || null)}
          />
        </Card>
      </Section>

      <Section title="Indentation" detail="A project's .editorconfig wins over these.">
        <Card>
          <Row label="Tab size" detail="How many columns a tab or an indent level takes.">
            <Stepper
              label="tab size"
              value={options.tabSize}
              min={1}
              max={8}
              step={1}
              unit=""
              onChange={(next) => save('editor.tabSize', next === DEFAULT_OPTIONS.tabSize ? null : next)}
            />
          </Row>
          <ToggleRow
            label="Indent with spaces"
            detail="Off, the Tab key inserts a tab character."
            on={options.insertSpaces}
            onChange={(on) => flag('editor.insertSpaces', on, true)}
          />
          <ToggleRow
            label="Detect indentation"
            detail="Follows the indentation the file already uses."
            on={options.detectIndentation}
            onChange={(on) => flag('editor.detectIndentation', on, true)}
          />
        </Card>
      </Section>

      <Section title="Display">
        <Card>
          <ToggleRow
            label="Word wrap"
            detail="Wraps long lines to the width of the editor."
            on={options.wordWrap}
            onChange={(on) => save(WORD_WRAP_KEY, on ? 'on' : null)}
          />
          <ToggleRow
            label="Line numbers"
            on={options.lineNumbers}
            onChange={(on) => save('editor.lineNumbers', on ? null : 'off')}
          />
          <ToggleRow
            label="Indent guides"
            detail="Faint vertical lines at each indent level."
            on={options.indentGuides}
            onChange={(on) => flag('editor.guides.indentation', on, true)}
          />
          <ToggleRow
            label="Sticky scroll"
            detail="Keeps the function, class or block you are in at the top as you scroll. Click a line to go to it."
            on={options.stickyScroll}
            onChange={(on) => flag(STICKY_SCROLL_KEY, on, DEFAULT_OPTIONS.stickyScroll)}
          />
          <ToggleRow
            label="Minimap"
            detail="The file in small at the right of the editor, up to 10,000 lines."
            on={options.minimap}
            onChange={(on) => flag(MINIMAP_KEY, on, DEFAULT_OPTIONS.minimap)}
          />
          <Row label="Show spaces and tabs" detail="Draws a dot for each space and an arrow for each tab.">
            <ChoiceSelect
              label="Show spaces and tabs"
              settingKey="editor.renderWhitespace"
              value={options.whitespace}
              options={WHITESPACE}
            />
          </Row>
          <Row label="Rulers" detail="Vertical lines at these columns, to keep lines short.">
            <RulersField rulers={options.rulers} />
          </Row>
          <Row label="Block cursor" detail="Off, the cursor is a thin line.">
            <Toggle
              label="Block cursor"
              on={options.cursorStyle === 'block'}
              onChange={(on) => save('editor.cursorStyle', on ? 'block' : null)}
            />
          </Row>
          <ToggleRow
            label="Blinking cursor"
            on={options.cursorBlinking}
            onChange={(on) => save('editor.cursorBlinking', on ? null : 'solid')}
          />
        </Card>
      </Section>

      <Section title="Typing">
        <Card>
          <ToggleRow
            label="Close brackets and quotes"
            detail="Typing ( [ { or a quote adds the closing one."
            on={options.autoClose}
            onChange={(on) => save('editor.autoClosingBrackets', on ? null : 'never')}
          />
          <ToggleRow
            label="Suggestions as you type"
            detail="Words and symbols from the language server, in a list under the cursor. AI suggestions are in AI completion."
            on={options.suggest}
            onChange={(on) => flag('editor.quickSuggestions', on, true)}
          />
          <ToggleRow
            label="Emmet abbreviations"
            detail="ul>li*3 or m10, then Tab: in HTML, CSS, SCSS, Less, JSX, Vue, Svelte and PHP."
            on={options.emmet}
            onChange={(on) => flag('emmet.enabled', on, true)}
          />
        </Card>
      </Section>

      <SnippetSettings />

      <Section title="File explorer">
        <Card>
          <Row label="Explorer side" detail="Where the files stand, the same on every tab.">
            <Tabs
              label="Explorer side"
              value={explorerSide}
              options={EXPLORER_SIDES}
              onChange={(side) => save('explorer.side', side === 'right' ? null : side)}
            />
          </Row>
          <ToggleRow
            label="Reveal the open file"
            detail="Opens its folders in the explorer and scrolls to it."
            on={autoReveal}
            onChange={(on) => save('explorer.autoReveal', on ? null : false)}
          />
          <Row label="Sort order">
            <ChoiceSelect label="Sort order" settingKey="explorer.sortOrder" value={sortOrder} options={SORT_ORDERS} />
          </Row>
          <Row label="File icons" detail="Material Icon Theme, or simple monochrome icons.">
            <ChoiceSelect
              label="File icons"
              settingKey="icons.theme"
              value={icons}
              options={[
                { id: 'material', label: 'Colourful' },
                { id: 'minimal', label: 'Minimal' },
              ]}
            />
          </Row>
          <Row label="Update imports when moving files" detail="For JavaScript and TypeScript files.">
            <ChoiceSelect
              label="Update imports when moving files"
              settingKey="js/ts.updateImportsOnFileMove.enabled"
              value={imports}
              options={IMPORTS}
            />
          </Row>
        </Card>
      </Section>

      <Section title="Git in the editor">
        <Card>
          <ToggleRow
            label="Change markers"
            detail="Coloured bars in the gutter for added, changed and deleted lines."
            on={gutter}
            onChange={(on) => save('scm.diffDecorations', on ? null : 'none')}
          />
          <ToggleRow
            label="Inline blame"
            detail="Who last changed the line under the cursor, and when, at the end of the line."
            on={blame}
            onChange={(on) => save(INLINE_BLAME_KEY, on)}
          />
          <ToggleRow
            label="Diffs side by side"
            detail="The old text on the left, the new one on the right. Inline when the pane is too narrow."
            on={sideBySide}
            onChange={(on) => save(SIDE_BY_SIDE_KEY, on ? null : false)}
          />
        </Card>
      </Section>

      <Section
        title="Open in another editor"
        detail={`Open in editor uses the first one found on this ${MACHINE}: Cursor, VS Code, Zed, Sublime Text, then IntelliJ IDEA.`}
      >
        <Card>
          <Row label="Editor">
            <span className="text-muted">
              {editor === undefined ? 'Looking…' : (editor ?? `${isMac ? "macOS's" : "The system's"} default app`)}
            </span>
          </Row>
        </Card>
      </Section>
    </>
  );
}
