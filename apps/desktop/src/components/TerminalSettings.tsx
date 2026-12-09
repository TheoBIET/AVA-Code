import { api } from '@/lib/api';
import { loadSettings, useAppearance, useSettingValue } from '@/lib/appearance';

import { Row, Stepper, Toggle } from './AppearanceSettings';
import { FontPicker } from './FontPicker';
import { Input, Select } from './ui';

const set = (key: string, value: unknown) => void api.setSetting(key, value).then(loadSettings);

const CURSOR_STYLES = [
  { id: 'block', label: 'Block' },
  { id: 'bar', label: 'Bar' },
  { id: 'underline', label: 'Underline' },
] as const;

const BELL_STYLES = [
  { id: 'none', label: 'None' },
  { id: 'visual', label: 'Visual' },
  { id: 'sound', label: 'Sound' },
] as const;

/**
 * Settings › Terminal: font, cursor, scrollback, copy on select, Option as Meta, the shell and the bell. Applied live
 * in open terminals, except the shell (the next tab).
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

  const size = typeof fontSize === 'number' && fontSize > 0 ? fontSize : appearance.codeSize;
  const height = typeof lineHeight === 'number' && lineHeight >= 1 ? lineHeight : 1.25;
  const lines = typeof scrollback === 'number' && scrollback > 0 ? scrollback : 10_000;
  const cursor = CURSOR_STYLES.find((c) => c.id === cursorStyle)?.id ?? 'block';
  const bellStyle = BELL_STYLES.find((b) => b.id === bell)?.id ?? 'none';

  return (
    <>
      <section className="flex flex-col gap-3">
        <div className="flex flex-col gap-1">
          <h3 className="text-[15px] font-semibold">Appearance</h3>
          <p className="max-w-[65ch] text-muted">
            Applied at once in open terminals. Empty font and size follow the editor’s.
          </p>
        </div>
        <div className="rounded-lg border border-border px-4">
          <Row label="Font" detail="Same as the editor when empty.">
            <FontPicker
              kind="code"
              emptyLabel="Same as the editor"
              value={typeof fontFamily === 'string' ? fontFamily : ''}
              onChange={(name) => set('terminal.fontFamily', name || null)}
            />
          </Row>
          <Row
            label="Font size"
            detail={
              typeof fontSize === 'number' && fontSize > 0
                ? 'Applied live.'
                : `Using the editor’s ${appearance.codeSize} px.`
            }
          >
            <Stepper
              label="terminal font size"
              value={size}
              min={8}
              max={32}
              step={0.5}
              onChange={(next) => set('terminal.fontSize', next)}
            />
          </Row>
          <Row label="Line height" detail="Applied live.">
            <Stepper
              label="terminal line height"
              value={Math.round(height * 100) / 100}
              min={1}
              max={2}
              step={0.05}
              unit=""
              onChange={(next) => set('terminal.lineHeight', Math.round(next * 100) / 100)}
            />
          </Row>
          <Row label="Cursor" detail="Applied live.">
            <Select
              aria-label="Cursor style"
              value={cursor}
              onChange={(e) => set('terminal.cursorStyle', e.target.value)}
              className="h-8 border-border! bg-window px-2.5"
            >
              {CURSOR_STYLES.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </Select>
          </Row>
          <Row label="Blinking cursor" detail="Applied live.">
            <Toggle
              label="Blinking cursor"
              on={cursorBlink}
              onChange={(on) => set('terminal.cursorBlink', on ? null : false)}
            />
          </Row>
        </div>
      </section>

      <section className="flex flex-col gap-3">
        <div className="flex flex-col gap-1">
          <h3 className="text-[15px] font-semibold">Behaviour</h3>
          <p className="max-w-[65ch] text-muted">
            Scrollback and copy on select apply live; the shell is used by the next terminal tab.
          </p>
        </div>
        <div className="rounded-lg border border-border px-4">
          <Row label="Scrollback lines" detail="How many lines stay above the viewport.">
            <Stepper
              label="scrollback lines"
              value={lines}
              min={1000}
              max={100_000}
              step={1000}
              unit=""
              onChange={(next) => set('terminal.scrollback', next)}
            />
          </Row>
          <Row label="Copy on select" detail="Puts the selection on the clipboard as soon as you select it.">
            <Toggle
              label="Copy on select"
              on={copyOnSelection}
              onChange={(on) => set('terminal.copyOnSelection', on ? true : null)}
            />
          </Row>
          <Row
            label="Option as Meta"
            detail="Option sends Meta in the terminal (readline, Emacs, and most shells expect it)."
          >
            <Toggle
              label="Option as Meta"
              on={optionIsMeta}
              onChange={(on) => set('terminal.macOptionIsMeta', on ? null : false)}
            />
          </Row>
          <Row label="Shell" detail="Empty: the login shell ($SHELL). Applied when you open the next terminal.">
            <Input
              key={String(shell ?? '')}
              aria-label="Shell"
              defaultValue={typeof shell === 'string' ? shell : ''}
              placeholder="/bin/zsh"
              spellCheck={false}
              onBlur={(e) => set('terminal.shell', e.target.value.trim() || null)}
              onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
              className="w-56 font-mono text-xs"
            />
          </Row>
          <Row label="Bell" detail="What happens on a terminal bell. Applied live.">
            <Select
              aria-label="Bell"
              value={bellStyle}
              onChange={(e) => set('terminal.bellStyle', e.target.value === 'none' ? null : e.target.value)}
              className="h-8 border-border! bg-window px-2.5"
            >
              {BELL_STYLES.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.label}
                </option>
              ))}
            </Select>
          </Row>
        </div>
      </section>
    </>
  );
}
