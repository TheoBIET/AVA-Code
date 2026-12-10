import { Check, FileJson, Loader2, Minus, Plus, Sparkles, X } from 'lucide-react';
import { useEffect, useState } from 'react';

import { type IconBackground, api } from '@/lib/api';
import {
  ACCENTS,
  THEMES,
  type ThemeId,
  resetAppearance,
  shownTheme,
  themesOf,
  useAppearance,
  zoom,
} from '@/lib/appearance';
import { APP_ICONS, type AppIconId, appIconUrl, backgroundIcon, rememberBackgrounds } from '@/lib/appIcon';
import { shortcutLabel } from '@/lib/commands';
import { optimistic } from '@/lib/optimistic';

import { FontPicker } from './FontPicker';
import { Card, Row, Section, Stepper, Toggle } from './SettingsParts';
import { Button, IconButton, Input } from './ui';

// Kept here too: other components import them from this file.
export { Row, Stepper, Toggle } from './SettingsParts';

/** Settings › Appearance: the theme, the app icon, the fonts, the text sizes, the zoom. Applied at once. */
export function AppearanceSettings() {
  const [appearance, set] = useAppearance();
  // The first swatch is the theme's own accent: iris in AVA's themes, the editor theme's otherwise.
  const themeAccent = THEMES.find((t) => t.id === shownTheme(appearance))?.swatch[2] ?? ACCENTS[0].color;

  return (
    <>
      <Section
        title="Theme"
        detail="AVA's own light and dark themes, or the colours of a popular editor theme, code included. System switches with macOS."
      >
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
        <div role="radiogroup" aria-label="Theme" className="grid grid-cols-3 gap-2.5 lg:grid-cols-4 xl:grid-cols-5">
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
        <Card narrow>
          <Row label="Accent" detail="Primary actions, focus and selection. The first is the theme's own.">
            <div role="radiogroup" aria-label="Accent" className="flex items-center gap-2">
              {ACCENTS.map((accent) => {
                const on = appearance.accent === accent.id;
                return (
                  <button
                    key={accent.id || 'theme'}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    aria-label={accent.id ? accent.name : 'The theme’s own'}
                    title={accent.id ? accent.name : 'The theme’s own'}
                    onClick={() => set({ accent: accent.id })}
                    style={{ background: accent.id ? accent.color : themeAccent }}
                    className={`size-6 press rounded-full ring-offset-2 ring-offset-panel ${on ? 'ring-2 ring-foreground/70' : 'hover:ring-2 hover:ring-border-strong'}`}
                  />
                );
              })}
            </div>
          </Row>
          <Row label="Project light" detail="The window takes a soft wash of the current project's colour.">
            <Toggle
              label="Project light"
              on={appearance.projectLight}
              onChange={(projectLight) => set({ projectLight })}
            />
          </Row>
          <Row
            label="Translucency"
            detail="Glass behind the sidebar, menus and the settings. Solid when off, or when macOS reduces transparency."
          >
            <Toggle
              label="Translucency"
              on={appearance.translucency}
              onChange={(translucency) => set({ translucency })}
            />
          </Row>
        </Card>
      </Section>

      <Section title="Text" detail="The font and size of the whole interface.">
        <Card narrow>
          <Row label="Interface font" detail="Hover a font in the list to preview it.">
            <FontPicker kind="ui" value={appearance.uiFont} onChange={(uiFont) => set({ uiFont })} />
          </Row>
          <Row label="Text size" detail="Everything grows or shrinks with it. The default is 13 px.">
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
            detail={`${shortcutLabel('mod+=')} zooms in, ${shortcutLabel('mod+-')} zooms out, ${shortcutLabel('mod+0')} resets to 100%.`}
          >
            <IconButton label="Zoom out" onClick={() => zoom(-1)}>
              <Minus />
            </IconButton>
            <span className="w-14 text-center tabular-nums">{Math.round(appearance.zoom * 100)}%</span>
            <IconButton label="Zoom in" onClick={() => zoom(1)}>
              <Plus />
            </IconButton>
          </Row>
        </Card>
      </Section>

      <Section title="Code font" detail="Used in the Code tab, terminals and wherever code shows.">
        <Card narrow>
          <Row label="Code font">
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
          <Row label="Ligatures" detail="Draws => and != as single symbols, in fonts that have them.">
            <Toggle label="Ligatures" on={appearance.ligatures} onChange={(ligatures) => set({ ligatures })} />
          </Row>
        </Card>
        <p className="max-w-3xl rounded-lg border border-border bg-window px-4 py-3 font-mono text-[length:var(--ava-code-size)] text-muted [font-variant-ligatures:var(--ava-code-ligatures)]">
          {'const done = tasks.filter((t) => t.status !== "todo"); // => 0x1F'}
        </p>
        <Button
          className="self-start"
          onClick={() => resetAppearance(['uiFont', 'codeFont', 'textSize', 'codeSize', 'ligatures', 'zoom'])}
        >
          Reset fonts and sizes
        </Button>
      </Section>

      <Section
        title="App icon"
        detail="The icon in the Dock while AVA is open. Finder and Launchpad keep the usual one."
      >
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
      </Section>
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
          {error ? 'settings.json has an error' : 'All settings live in settings.json'}
        </span>
        <span className={`text-xs ${error ? 'text-danger' : 'text-muted'}`} title={path ?? undefined}>
          {error ?? 'You can edit it by hand. AVA picks up your changes when you save.'}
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
    const description = prompt.trim();
    await optimistic({
      call: () => api.generateIconBackground(description),
      commit: (made) => {
        keep([made, ...list]);
        setPrompt('');
        onSelect(`bg:${made.id}`);
      },
      error: 'Couldn’t make the icon',
    });
    setBusy(false);
  }

  function remove(id: string) {
    const before = list;
    const wasSelected = selected === `bg:${id}`;
    void optimistic({
      apply: () => {
        keep(list.filter((b) => b.id !== id));
        if (wasSelected) onSelect('default');
      },
      call: () => api.deleteIconBackground(id),
      rollback: () => {
        keep(before);
        if (wasSelected) onSelect(`bg:${id}`);
      },
      error: 'Couldn’t delete the icon',
    });
  }

  return (
    <div className="flex max-w-xl flex-col gap-3 border-t border-border pt-4">
      <div className="flex flex-col gap-1">
        <span className="text-[13px] font-medium">Your own background</span>
        <span className="text-[13px] text-muted">
          Describe a background and Codex draws it on your Codex account, with AVA's logo on top. It takes about a
          minute.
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
    </div>
  );
}
