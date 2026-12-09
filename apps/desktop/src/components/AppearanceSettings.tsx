import { Check, FileJson, Loader2, Minus, Plus, Sparkles, X } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';

import { type IconBackground, api, errorMessage } from '@/lib/api';
import {
  THEMES,
  type ThemeId,
  resetAppearance,
  themesOf,
  useAppearance,
  useSettingsFile,
  zoom,
} from '@/lib/appearance';
import { APP_ICONS, type AppIconId, appIconUrl, backgroundIcon, rememberBackgrounds } from '@/lib/appIcon';
import { shortcutLabel } from '@/lib/commands';

import { FontPicker } from './FontPicker';
import { Button, IconButton, Input } from './ui';

/** Settings › Appearance: the theme, the fonts, the text sizes, the zoom. Kept in settings.json, applied at once. */
export function AppearanceSettings() {
  const [appearance, set] = useAppearance();
  const file = useSettingsFile();

  return (
    <>
      <SettingsFileBanner path={file?.path ?? null} error={file?.error ?? null} />

      <section className="flex flex-col gap-3">
        <div className="flex flex-col gap-1">
          <h3 className="text-[15px] font-semibold">Theme</h3>
          <p className="max-w-[65ch] text-muted">
            AVA’s own light and dark, or the colours of a popular editor theme, code included. System follows macOS
            between the light and dark themes you prefer.
          </p>
        </div>
        {appearance.theme === 'system' && (
          <div className="grid grid-cols-2 gap-2.5">
            <PreferredTheme
              label="When macOS is light"
              scheme="light"
              value={appearance.lightTheme}
              onChange={(lightTheme) => set({ lightTheme })}
            />
            <PreferredTheme
              label="When macOS is dark"
              scheme="dark"
              value={appearance.darkTheme}
              onChange={(darkTheme) => set({ darkTheme })}
            />
          </div>
        )}
        <div role="radiogroup" aria-label="Theme" className="grid grid-cols-3 gap-2.5">
          {THEMES.map((theme) => (
            <ThemeCard
              key={theme.id}
              id={theme.id}
              name={theme.name}
              swatch={theme.swatch}
              selected={appearance.theme === theme.id}
              onSelect={() => set({ theme: theme.id })}
            />
          ))}
        </div>
      </section>

      <section className="flex flex-col gap-3">
        <div className="flex flex-col gap-1">
          <h3 className="text-[15px] font-semibold">App icon</h3>
          <p className="max-w-[65ch] text-muted">
            The icon in the Dock while AVA is open. Finder and Launchpad keep the usual one.
          </p>
        </div>
        <div role="radiogroup" aria-label="App icon" className="grid w-fit grid-cols-4 gap-x-6 gap-y-4">
          {APP_ICONS.map((icon) => (
            <IconChoice
              key={icon.id}
              name={icon.name}
              url={appIconUrl(icon)}
              selected={appearance.appIcon === icon.id}
              onSelect={() => set({ appIcon: icon.id })}
            />
          ))}
        </div>
        <GeneratedIcons selected={appearance.appIcon} onSelect={(appIcon) => set({ appIcon })} />
      </section>

      <section className="flex flex-col gap-3">
        <h3 className="text-[15px] font-semibold">Text</h3>
        <div className="flex flex-col">
          <Row label="Interface font" detail="Hover a font in the menu to see it everywhere.">
            <FontPicker kind="ui" value={appearance.uiFont} onChange={(uiFont) => set({ uiFont })} />
          </Row>
          <Row label="Text size" detail="The whole interface grows or shrinks with it. AVA’s own is 13 px.">
            <Stepper
              label="text size"
              value={appearance.textSize}
              min={11}
              max={18}
              step={1}
              onChange={(textSize) => set({ textSize })}
            />
          </Row>
          <Row
            label="Zoom"
            detail={`${shortcutLabel('mod+=')} zooms in, ${shortcutLabel('mod+-')} zooms out, ${shortcutLabel('mod+0')} goes back to 100%.`}
          >
            <IconButton label="Zoom out" onClick={() => zoom(-1)}>
              <Minus />
            </IconButton>
            <span className="w-14 text-center tabular-nums">{Math.round(appearance.zoom * 100)}%</span>
            <IconButton label="Zoom in" onClick={() => zoom(1)}>
              <Plus />
            </IconButton>
          </Row>
        </div>
      </section>

      <section className="flex flex-col gap-3">
        <h3 className="text-[15px] font-semibold">Code</h3>
        <div className="flex flex-col">
          <Row label="Code font" detail="In the Code tab and wherever code shows.">
            <FontPicker kind="code" value={appearance.codeFont} onChange={(codeFont) => set({ codeFont })} />
          </Row>
          <Row label="Code size">
            <Stepper
              label="code size"
              value={appearance.codeSize}
              min={10}
              max={20}
              step={0.5}
              onChange={(codeSize) => set({ codeSize })}
            />
          </Row>
          <Row label="Ligatures" detail="Joins => != and the like into one sign, in fonts that have them.">
            <Toggle label="Ligatures" on={appearance.ligatures} onChange={(ligatures) => set({ ligatures })} />
          </Row>
        </div>
        <p className="font-mono text-[length:var(--ava-code-size)] text-muted [font-variant-ligatures:var(--ava-code-ligatures)]">
          {'const done = tasks.filter((t) => t.status !== "todo"); // => 0x1F'}
        </p>
      </section>

      <Button
        className="self-start"
        onClick={() => resetAppearance(['uiFont', 'codeFont', 'textSize', 'codeSize', 'ligatures', 'zoom'])}
      >
        Reset fonts and sizes
      </Button>
    </>
  );
}

/** Where the settings live, as Zed and VS Code show it: a file you can edit by hand. */
export function SettingsFileBanner({ path, error }: { path: string | null; error: string | null }) {
  return (
    <div
      className={`flex items-center gap-3 rounded-lg border px-3.5 py-3 ${
        error ? 'border-danger/50 bg-danger/5' : 'border-border bg-window'
      }`}
    >
      <FileJson className={`size-5 shrink-0 ${error ? 'text-danger' : 'text-muted'}`} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="font-medium">
          {error ? 'settings.json has a mistake' : 'Every setting is in settings.json'}
        </span>
        <span className={`truncate text-xs ${error ? 'text-danger' : 'text-muted'}`} title={path ?? undefined}>
          {error ?? 'Edit it by hand: AVA follows the changes as you save.'}
        </span>
      </div>
      <div className="flex shrink-0 gap-1.5">
        <Button onClick={() => void api.openKeybindingsFile()} title="Change keyboard shortcuts">
          Open keybindings.json
        </Button>
        <Button onClick={() => void api.openSettingsFile()}>Open settings.json</Button>
      </div>
    </div>
  );
}

/** A theme as a miniature window: its sidebar, a line of text, its accent. */
function ThemeCard({
  id,
  name,
  swatch,
  selected,
  onSelect,
}: {
  id: ThemeId;
  name: string;
  swatch: readonly [string, string, string];
  selected: boolean;
  onSelect: () => void;
}) {
  const [background, text, accent] = swatch;
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      onClick={onSelect}
      className={`flex flex-col gap-2 rounded-lg border p-1.5 text-left transition-colors duration-150 ${
        selected ? 'border-accent ring-1 ring-accent' : 'border-border hover:border-border-strong'
      }`}
    >
      <span
        aria-hidden="true"
        className="relative flex h-14 overflow-hidden rounded-md border border-black/10"
        style={{ background: id === 'system' ? `linear-gradient(135deg, ${background} 50%, #ffffff 50%)` : background }}
      >
        <span
          className="w-1/4 border-r border-black/10"
          style={{ background: `color-mix(in srgb, ${text} 6%, ${background})` }}
        />
        <span className="flex flex-1 flex-col justify-center gap-1.5 px-2">
          <span className="h-1 w-3/4 rounded-full" style={{ background: text, opacity: 0.8 }} />
          <span className="h-1 w-1/2 rounded-full" style={{ background: text, opacity: 0.4 }} />
          <span className="h-1.5 w-6 rounded-full" style={{ background: accent }} />
        </span>
      </span>
      <span className="flex items-center justify-between gap-1 px-0.5 pb-0.5 text-xs">
        <span className="truncate">{name}</span>
        {selected && <Check className="size-3.5 shrink-0 text-accent" />}
      </span>
    </button>
  );
}

export function Stepper({
  label,
  value,
  min,
  max,
  step,
  onChange,
  unit = 'px',
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
  unit?: string;
}) {
  return (
    <>
      <IconButton
        label={`Smaller ${label}`}
        disabled={value <= min}
        onClick={() => onChange(Math.max(min, value - step))}
      >
        <Minus />
      </IconButton>
      <span className="w-14 text-center tabular-nums">
        {value}
        {unit ? ` ${unit}` : ''}
      </span>
      <IconButton
        label={`Larger ${label}`}
        disabled={value >= max}
        onClick={() => onChange(Math.min(max, value + step))}
      >
        <Plus />
      </IconButton>
    </>
  );
}

export function Toggle({ label, on, onChange }: { label: string; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-label={label}
      aria-checked={on}
      onClick={() => onChange(!on)}
      className={`relative h-5 w-9 rounded-full transition-colors duration-150 ${on ? 'bg-accent' : 'bg-border-strong'}`}
    >
      <span
        className={`absolute top-0.5 left-0.5 size-4 rounded-full bg-white shadow-sm transition-transform duration-150 ${
          on ? 'translate-x-4' : ''
        }`}
      />
    </button>
  );
}

export function Row({ label, detail, children }: { label: string; detail?: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-6 border-b border-border py-3.5 last:border-b-0">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="font-medium">{label}</span>
        {detail && <span className="text-xs text-muted">{detail}</span>}
      </div>
      <div className="flex shrink-0 items-center gap-2">{children}</div>
    </div>
  );
}

/** The theme `System` shows in one of macOS's schemes. */
function PreferredTheme({
  label,
  scheme,
  value,
  onChange,
}: {
  label: string;
  scheme: 'light' | 'dark';
  value: ThemeId;
  onChange: (theme: ThemeId) => void;
}) {
  const themes = themesOf(scheme);
  const current = themes.find((t) => t.id === value);
  return (
    <label className="flex flex-col gap-1.5 rounded-lg border border-border px-3 py-2.5">
      <span className="text-xs text-muted">{label}</span>
      <span className="flex items-center gap-2">
        {current && (
          <span className="flex shrink-0 overflow-hidden rounded ring-1 ring-border">
            {current.swatch.map((color) => (
              <span key={color} className="size-3.5" style={{ background: color }} />
            ))}
          </span>
        )}
        <select
          value={value}
          onChange={(e) => {
            const picked = themes.find((t) => t.id === e.target.value);
            if (picked) onChange(picked.id);
          }}
          className="min-w-0 flex-1 bg-transparent text-[13px] outline-none"
        >
          {themes.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
      </span>
    </label>
  );
}

/** One icon to pick: its picture, its name, a tick when chosen; `onRemove` adds a cross on hover. */
function IconChoice({
  name,
  url,
  selected,
  onSelect,
  onRemove,
}: {
  name: string;
  url: string;
  selected: boolean;
  onSelect: () => void;
  onRemove?: () => void;
}) {
  return (
    <div className="group relative w-[72px]">
      <button
        type="button"
        role="radio"
        aria-checked={selected}
        title={onRemove ? name : undefined}
        onClick={onSelect}
        className="flex w-full flex-col items-center gap-1.5 rounded-lg text-xs"
      >
        <span
          className={`relative flex size-16 items-center justify-center rounded-[15px] ring-offset-2 ring-offset-panel transition-[box-shadow,transform] duration-150 group-active:scale-95 ${
            selected ? 'ring-2 ring-accent' : 'group-hover:ring-1 group-hover:ring-border-strong'
          }`}
        >
          <img src={url} alt="" draggable={false} className="size-20 max-w-none" />
          {selected && (
            <span className="absolute -right-1 -bottom-1 flex size-5 items-center justify-center rounded-full bg-accent text-on-accent ring-2 ring-panel">
              <Check className="size-3" strokeWidth={3} />
            </span>
          )}
        </span>
        <span
          className={`w-full truncate text-center ${selected ? 'text-foreground' : 'text-muted group-hover:text-foreground'}`}
        >
          {name}
        </span>
      </button>
      {onRemove && (
        <button
          type="button"
          aria-label={`Delete ${name}`}
          onClick={onRemove}
          className="absolute -top-1.5 right-0.5 hidden size-5 items-center justify-center rounded-full border border-border bg-panel text-muted group-hover:flex hover:text-foreground focus-visible:flex"
        >
          <X className="size-3" />
        </button>
      )}
    </div>
  );
}

/** Grounds Codex generates from a description, with AVA's mark over them: only when asked, it takes a minute. */
function GeneratedIcons({ selected, onSelect }: { selected: AppIconId; onSelect: (id: AppIconId) => void }) {
  const [list, setList] = useState<IconBackground[]>([]);
  const [prompt, setPrompt] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const keep = (next: IconBackground[]) => {
    rememberBackgrounds(next);
    setList(next);
  };
  useEffect(() => {
    void api.iconBackgrounds().then(keep, () => {});
  }, []);

  async function generate() {
    if (!prompt.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const made = await api.generateIconBackground(prompt.trim());
      keep([made, ...list]);
      setPrompt('');
      onSelect(`bg:${made.id}`);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    await api.deleteIconBackground(id).catch(() => {});
    keep(list.filter((b) => b.id !== id));
    if (selected === `bg:${id}`) onSelect('default');
  }

  return (
    <div className="flex max-w-xl flex-col gap-3 border-t border-border pt-4">
      <div className="flex flex-col gap-1">
        <span className="text-[13px] font-medium">Your own background</span>
        <span className="text-[13px] text-muted">
          Describe one and Codex draws it with its image generation, on your Codex account; AVA’s mark goes on top.
          About a minute.
        </span>
      </div>
      {list.length > 0 && (
        <div role="radiogroup" aria-label="Generated app icons" className="grid w-fit grid-cols-4 gap-x-6 gap-y-4">
          {list.map((b) => {
            const icon = backgroundIcon(b.id, b.url);
            return (
              <IconChoice
                key={b.id}
                name={b.prompt || 'Generated'}
                url={appIconUrl(icon)}
                selected={selected === icon.id}
                onSelect={() => onSelect(`bg:${b.id}`)}
                onRemove={() => void remove(b.id)}
              />
            );
          })}
        </div>
      )}
      <form
        className="flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void generate();
        }}
      >
        <Input
          aria-label="Describe a background"
          value={prompt}
          disabled={busy}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="A soft aurora of indigo and teal light"
          className="flex-1"
        />
        <Button type="submit" disabled={busy || !prompt.trim()}>
          {busy ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />}
          {busy ? 'Generating…' : 'Generate'}
        </Button>
      </form>
      {error && <p className="text-[13px] text-warning">{error}</p>}
    </div>
  );
}
