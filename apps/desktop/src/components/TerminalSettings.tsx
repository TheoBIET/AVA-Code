import { useAppearance, useSettingValue } from '@/lib/appearance';

import { FontPicker } from './FontPicker';
import { Card, FieldSelect, Row, Section, Stepper, TextSetting, Toggle, save } from './SettingsParts';

const CURSOR_STYLES = [
  { id: 'block', label: 'Block' },
  { id: 'bar', label: 'Bar' },
  { id: 'underline', label: 'Underline' },
] as const;

const BELL_STYLES = [
  { id: 'none', label: 'Nothing' },
  { id: 'visual', label: 'Flash the terminal' },
  { id: 'sound', label: 'Play a sound' },
] as const;

const PASTE_WARNINGS = [
  { id: 'auto', label: 'When the program needs it' },
  { id: 'always', label: 'Always' },
  { id: 'never', label: 'Never' },
] as const;

/**
 * Settings › Terminal: font, cursor, scrollback, copy on select, Option as Meta, the shell, the bell and pasting.
 * Applied at once in open terminals, except the shell (the next tab).
 */
export function TerminalSettings() {
  const [appearance] = useAppearance();
  const fontFamily = useSettingValue('terminal.fontFamily');
  const fontSize = useSettingValue('terminal.fontSize');
  const lineHeight = useSettingValue('terminal.lineHeight');
  const cursorStyle = useSettingValue('terminal.cursorStyle');
  const cursorBlink = useSettingValue('terminal.cursorBlink') !== false;
  const scrollback = useSettingValue('terminal.scrollback');
  const copyOnSelection = useSettingValue('terminal.copyOnSelection') === true;
  const optionIsMeta = useSettingValue('terminal.macOptionIsMeta') !== false;
  const shell = useSettingValue('terminal.shell');
  const bell = useSettingValue('terminal.bellStyle');
  const paste = useSettingValue('terminal.enableMultiLinePasteWarning');
  const shiftEnter = useSettingValue('terminal.shiftEnterNewline') !== false;
  const sensitivity = useSettingValue('terminal.scrollSensitivity');

  const size = typeof fontSize === 'number' && fontSize > 0 ? fontSize : appearance.codeSize;
  const height = typeof lineHeight === 'number' && lineHeight >= 1 ? lineHeight : 1.25;
  const lines = typeof scrollback === 'number' && scrollback > 0 ? scrollback : 10_000;
  const speed = typeof sensitivity === 'number' && sensitivity > 0 ? sensitivity : 3;
  const cursor = CURSOR_STYLES.find((c) => c.id === cursorStyle)?.id ?? 'block';
  const bellStyle = BELL_STYLES.find((b) => b.id === bell)?.id ?? 'none';
  let pasteWarning: (typeof PASTE_WARNINGS)[number]['id'] = 'auto';
  if (paste === 'always') pasteWarning = 'always';
  else if (paste === 'never' || paste === false) pasteWarning = 'never';

  return (
    <>
      <Section title="Text and cursor" detail="Changes apply right away in open terminals.">
        <Card>
          <Row label="Font" detail="Leave empty to use the code font.">
            <FontPicker
              kind="code"
              emptyLabel="Same as the code font"
              value={typeof fontFamily === 'string' ? fontFamily : ''}
              onChange={(name) => save('terminal.fontFamily', name || null)}
            />
          </Row>
          <Row
            label="Font size"
            detail={
              typeof fontSize === 'number' && fontSize > 0
                ? undefined
                : `Uses the code size, ${appearance.codeSize} px.`
            }
          >
            <Stepper
              label="terminal font size"
              value={size}
              min={8}
              max={32}
              step={0.5}
              onChange={(next) => save('terminal.fontSize', next)}
            />
          </Row>
          <Row label="Line height">
            <Stepper
              label="terminal line height"
              value={Math.round(height * 100) / 100}
              min={1}
              max={2}
              step={0.05}
              unit=""
              onChange={(next) => save('terminal.lineHeight', Math.round(next * 100) / 100)}
            />
          </Row>
          <Row label="Cursor shape">
            <FieldSelect
              aria-label="Cursor shape"
              value={cursor}
              onChange={(e) => save('terminal.cursorStyle', e.target.value)}
            >
              {CURSOR_STYLES.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </FieldSelect>
          </Row>
          <Row label="Blinking cursor">
            <Toggle
              label="Blinking cursor"
              on={cursorBlink}
              onChange={(on) => save('terminal.cursorBlink', on ? null : false)}
            />
          </Row>
        </Card>
      </Section>

      <Section title="Shell and scrolling">
        <Card>
          <Row label="Shell" detail="Leave empty for your login shell. Used by the next terminal you open.">
            <TextSetting settingKey="terminal.shell" value={shell} label="Shell" placeholder="/bin/zsh" />
          </Row>
          <Row label="Scrollback" detail="How many lines a terminal keeps to scroll back through.">
            <Stepper
              label="scrollback lines"
              value={lines}
              min={1000}
              max={100_000}
              step={1000}
              unit=""
              onChange={(next) => save('terminal.scrollback', next)}
            />
          </Row>
          <Row label="Scroll speed" detail="Lines per notch of the mouse wheel.">
            <Stepper
              label="scroll speed"
              value={speed}
              min={1}
              max={10}
              step={1}
              unit=""
              onChange={(next) => save('terminal.scrollSensitivity', next === 3 ? null : next)}
            />
          </Row>
        </Card>
      </Section>

      <Section title="Keyboard and clipboard">
        <Card>
          <Row label="Copy on select" detail="Copies text to the clipboard as soon as you select it.">
            <Toggle
              label="Copy on select"
              on={copyOnSelection}
              onChange={(on) => save('terminal.copyOnSelection', on ? true : null)}
            />
          </Row>
          <Row
            label="Use Option as Meta"
            detail="Option+B and Option+F jump between words, as most shells and Emacs expect. Off, Option types special characters."
          >
            <Toggle
              label="Use Option as Meta"
              on={optionIsMeta}
              onChange={(on) => save('terminal.macOptionIsMeta', on ? null : false)}
            />
          </Row>
          <Row label="Shift+Enter adds a new line" detail="Lets you write several lines to an agent before sending.">
            <Toggle
              label="Shift+Enter adds a new line"
              on={shiftEnter}
              onChange={(on) => save('terminal.shiftEnterNewline', on ? null : false)}
            />
          </Row>
          <Row
            label="Warn before pasting several lines"
            detail="Each pasted line can run as a command. Programs that accept a pasted block don't need the warning."
          >
            <FieldSelect
              aria-label="Warn before pasting several lines"
              value={pasteWarning}
              onChange={(e) =>
                save('terminal.enableMultiLinePasteWarning', e.target.value === 'auto' ? null : e.target.value)
              }
            >
              {PASTE_WARNINGS.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.label}
                </option>
              ))}
            </FieldSelect>
          </Row>
          <Row label="Bell" detail="What happens when a program rings the terminal bell.">
            <FieldSelect
              aria-label="Bell"
              value={bellStyle}
              onChange={(e) => save('terminal.bellStyle', e.target.value === 'none' ? null : e.target.value)}
            >
              {BELL_STYLES.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.label}
                </option>
              ))}
            </FieldSelect>
          </Row>
        </Card>
      </Section>
    </>
  );
}
