import {
  Check,
  FileJson,
  Loader2,
  type LucideIcon,
  Minus,
  Monitor,
  Moon,
  Palette,
  Plus,
  Sparkles,
  Sun,
} from 'lucide-react';
import { useEffect, useState } from 'react';

import { type IconBackground, api } from '@/lib/api';
import {
  ACCENTS,
  type Density,
  THEMES,
  type ThemeId,
  type Translucency,
  resetAppearance,
  shownTheme,
  themesOf,
  useAppearance,
  zoom,
} from '@/lib/appearance';
import { type AppIconChoice, GALLERY_ICONS, rememberBackgrounds } from '@/lib/appIcon';
import { type AvaStyle, DEFAULT_ICON, KITS, avaRecipeOf, choiceKey, pictureChoice, styleOf } from '@/lib/avaIcon';
import { shortcutLabel } from '@/lib/commands';
import { optimistic } from '@/lib/optimistic';
import { isMac, SYSTEM } from '@/lib/platform';

import { AppIconBuilder } from './AppIconBuilder';
import { AvaIconImage, ChoiceImage, IconChoice } from './AppIconImage';
import { AvaBot } from './AvaBot';
import { FontPicker } from './FontPicker';
import { Card, Row, Section, Stepper, Toggle } from './SettingsParts';
import { type TabOption, Tabs } from './Tabs';
import { Button, IconButton, Input } from './ui';

// Kept here too: other components import them from this file.
export { Row, Stepper, Toggle } from './SettingsParts';

/**
 * Settings › Appearance: light, dark or both; the accent, the project's light, the glass and the density; the fonts and
 * sizes; the editor themes; the app icon. Applied at once.
 */
export function AppearanceSettings() {
  const [appearance, set] = useAppearance();
  // The first swatch is the theme's own accent: iris in AVA's themes, the editor theme's otherwise.
  const themeAccent = THEMES.find((t) => t.id === shownTheme(appearance))?.swatch[2] ?? ACCENTS[0].color;

  return (
    <>
      <div className="flex flex-col gap-3.5">
        <div role="radiogroup" aria-label="Theme" data-setting="Theme" className="grid grid-cols-3 gap-3">
          {MODES.map((mode) => (
            <ModeCard
              key={mode.id}
              mode={mode}
              selected={appearance.theme === mode.id}
              onSelect={() => set({ theme: mode.id })}
            />
          ))}
        </div>
        <Card>
          {appearance.theme === 'system' && (
            <>
              <Row label={`When ${SYSTEM} is light`} detail="The theme System shows in the day.">
                <PreferredTheme
                  label={`When ${SYSTEM} is light`}
                  scheme="light"
                  value={appearance.lightTheme}
                  onChange={(lightTheme) => set({ lightTheme })}
                />
              </Row>
              <Row label={`When ${SYSTEM} is dark`} detail="And the one it shows at night.">
                <PreferredTheme
                  label={`When ${SYSTEM} is dark`}
                  scheme="dark"
                  value={appearance.darkTheme}
                  onChange={(darkTheme) => set({ darkTheme })}
                />
              </Row>
            </>
          )}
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
                    style={{
                      background: accent.id ? accent.color : themeAccent,
                      color: accent.id ? accent.color : themeAccent,
                    }}
                    className={`size-5 rounded-full transition-transform duration-[160ms] ease-spring hover:scale-110 ${
                      on
                        ? 'shadow-[0_0_0_2px_var(--color-panel),0_0_0_3.5px_currentColor]'
                        : 'shadow-[inset_0_0_0_1px_rgb(0_0_0/0.1)]'
                    }`}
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
          {isMac && (
            <Row
              label="Translucency"
              detail="Glass behind the sidebar, menus and this sheet. Solid when macOS reduces transparency."
            >
              <Tabs
                label="Translucency"
                value={appearance.translucency}
                options={TRANSLUCENCY}
                onChange={(translucency) => set({ translucency })}
              />
            </Row>
          )}
          <Row label="Density" detail="Compact fits more rows in the explorer and in settings.">
            <Tabs
              label="Density"
              value={appearance.density}
              options={DENSITY}
              onChange={(density) => set({ density })}
            />
          </Row>
        </Card>
        <Card>
          <Row label="Interface font" detail="Hover a font in the list to preview it.">
            <FontPicker kind="ui" value={appearance.uiFont} onChange={(uiFont) => set({ uiFont })} />
          </Row>
          <Row label="Code font" detail="The Code tab, terminals and wherever code shows.">
            <FontPicker kind="code" value={appearance.codeFont} onChange={(codeFont) => set({ codeFont })} />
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
          <Row
            label="Zoom"
            detail={`${shortcutLabel('mod+=')} zooms in, ${shortcutLabel('mod+-')} zooms out, ${shortcutLabel('mod+0')} resets to 100%.`}
          >
            <span className="inline-flex items-center rounded-control shadow-[inset_0_0_0_1px_var(--color-border-strong)]">
              <IconButton label="Zoom out" className="[&_svg]:size-3.5!" onClick={() => zoom(-1)}>
                <Minus />
              </IconButton>
              <span className="min-w-12 text-center tabular-nums">{Math.round(appearance.zoom * 100)}%</span>
              <IconButton label="Zoom in" className="[&_svg]:size-3.5!" onClick={() => zoom(1)}>
                <Plus />
              </IconButton>
            </span>
          </Row>
        </Card>
        <div className="flex items-center gap-3">
          <p className="min-w-0 flex-1 truncate rounded-control bg-plate-2 px-3.5 py-2.5 font-mono text-[length:var(--ava-code-size)] text-muted [font-variant-ligatures:var(--ava-code-ligatures)]">
            {'const done = tasks.filter((t) => t.status !== "todo"); // => 0x1F'}
          </p>
          <Button onClick={() => resetAppearance(['uiFont', 'codeFont', 'textSize', 'codeSize', 'ligatures', 'zoom'])}>
            Reset fonts and sizes
          </Button>
        </div>
      </div>

      <Section
        title="Editor themes"
        detail="The colours of a popular editor theme, code included, in place of AVA's light or dark."
      >
        <div role="radiogroup" aria-label="Editor themes" className="grid grid-cols-3 gap-2.5 lg:grid-cols-4">
          {THEMES.filter((theme) => !MODES.some((mode) => mode.id === theme.id)).map((theme) => (
            <ThemeCard
              key={theme.id}
              name={theme.name}
              swatch={theme.swatch}
              selected={appearance.theme === theme.id}
              onSelect={() => set({ theme: theme.id })}
            />
          ))}
        </div>
      </Section>

      {isMac && (
        <Section
          title="App icon"
          detail="The icon in the Dock while AVA is open. Finder and Launchpad keep the usual one."
        >
          <AppIcons selected={appearance.appIcon} onSelect={(appIcon) => set({ appIcon })} />
        </Section>
      )}
    </>
  );
}

const STYLES: TabOption<AvaStyle>[] = [
  { id: 'flat', label: 'Flat' },
  { id: '3d', label: '3D' },
];

/**
 * The app icon, AVA in either style: Flat (the designer's drawing and its kit) or 3D. The style shows its presets and
 * its builder; the gallery's pictures and your own backgrounds get that style's AVA on top.
 */
function AppIcons({ selected, onSelect }: { selected: AppIconChoice; onSelect: (choice: AppIconChoice) => void }) {
  const [style, setStyle] = useState<AvaStyle>(() => styleOf(selected));
  const isSelected = (choice: AppIconChoice) => choiceKey(choice) === choiceKey(selected);
  return (
    <>
      <Tabs label="Style" value={style} options={STYLES} onChange={setStyle} className="self-start" />
      <AvaIcons key={style} style={style} selected={selected} onSelect={onSelect} />
      {/* The gallery's pictures, AVA standing on each. */}
      <div className="flex flex-col gap-3">
        <h3 className="text-[13px] font-medium">Gallery</h3>
        <div
          role="radiogroup"
          aria-label="Gallery app icons"
          className="grid grid-cols-[repeat(auto-fill,72px)] gap-x-6 gap-y-4"
        >
          {GALLERY_ICONS.map((icon) => {
            const choice = pictureChoice(style, icon.id);
            return (
              <IconChoice
                key={icon.id}
                name={icon.name}
                selected={isSelected(choice)}
                onSelect={() => onSelect(choice)}
              >
                <AvaIconImage recipe={avaRecipeOf(choice)} className="size-20" />
              </IconChoice>
            );
          })}
        </div>
      </div>
      <GeneratedIcons style={style} selected={selected} onSelect={onSelect} />
    </>
  );
}

const TRANSLUCENCY: TabOption<Translucency>[] = [
  { id: 'glass', label: 'Glass' },
  { id: 'subtle', label: 'Subtle' },
  { id: 'solid', label: 'Solid' },
];

const DENSITY: TabOption<Density>[] = [
  { id: 'comfortable', label: 'Comfortable' },
  { id: 'compact', label: 'Compact' },
];

type Mode = { id: ThemeId; label: string; icon: LucideIcon; ground: 'light' | 'dark' | 'both' };

/** AVA's own looks, first: following macOS, light, dark. */
const MODES: Mode[] = [
  { id: 'system', label: 'System', icon: Monitor, ground: 'both' },
  { id: 'light', label: 'Light', icon: Sun, ground: 'light' },
  { id: 'dark', label: 'Dark', icon: Moon, ground: 'dark' },
];

/**
 * One of AVA's looks as a small window: its ground lit by the current project, the glass sidebar, a plate. The colours
 * are AVA's own themes' (their swatches), so the card shows them whatever theme is on.
 */
function ModeCard({ mode, selected, onSelect }: { mode: Mode; selected: boolean; onSelect: () => void }) {
  const [darkGround] = THEMES.find((t) => t.id === 'dark')?.swatch ?? [];
  const [lightPlate] = THEMES.find((t) => t.id === 'light')?.swatch ?? [];
  const ink = (dark: boolean) =>
    dark ? 'color-mix(in srgb, white 10%, transparent)' : 'color-mix(in srgb, black 9%, transparent)';
  const light =
    'radial-gradient(160px 90px at 0 0, color-mix(in oklab, var(--ava-project) 30%, transparent), transparent 70%)';
  const grounds = {
    light: `${light}, color-mix(in srgb, ${lightPlate} 94%, black)`,
    dark: `${light}, ${darkGround}`,
    both: `${light}, linear-gradient(115deg, color-mix(in srgb, ${lightPlate} 94%, black) 50%, ${darkGround} 50%)`,
  };
  const dark = mode.ground === 'dark';
  const Icon = mode.icon;
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      onClick={onSelect}
      className={`group flex flex-col items-center gap-2 text-[12.5px] ${selected ? 'font-medium text-foreground' : 'text-muted hover:text-foreground'}`}
    >
      <span
        aria-hidden="true"
        style={{ background: grounds[mode.ground] }}
        className={`flex h-28 w-full gap-1.5 rounded-plate p-[7px] transition-shadow duration-[120ms] ${
          selected
            ? 'shadow-[0_0_0_2px_var(--color-panel),0_0_0_4px_var(--color-accent)]'
            : 'shadow-[inset_0_0_0_1px_var(--color-border-strong)] group-hover:shadow-[inset_0_0_0_1px_var(--color-faint)]'
        }`}
      >
        <span
          className={`w-[30%] rounded-[7px] ${dark ? 'bg-white/10 shadow-[inset_0_0.5px_0_rgb(255_255_255/0.2),0_4px_10px_-4px_rgb(0_0_0/0.5)]' : 'bg-white/60 shadow-[0_4px_10px_-4px_rgb(0_0_0/0.25)]'}`}
        />
        <span className="flex flex-1 flex-col gap-[5px] px-1 py-2">
          <span className="h-2 w-[55%] rounded-full" style={{ background: ink(dark) }} />
          <span
            className="h-[26px] w-[90%] rounded-[5px]"
            style={{ background: dark ? 'color-mix(in srgb, white 6%, transparent)' : lightPlate }}
          />
          <span className="h-1.5 w-full rounded-full" style={{ background: ink(dark) }} />
        </span>
      </span>
      <span className="inline-flex items-center gap-1.5">
        <Icon className="size-3.5" />
        {mode.label}
      </span>
    </button>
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
  name,
  swatch,
  selected,
  onSelect,
}: {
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
      className={`flex flex-col gap-2 rounded-plate border p-1.5 text-left transition-colors duration-[120ms] ${
        selected ? 'border-accent ring-1 ring-accent' : 'border-border hover:border-border-strong'
      }`}
    >
      <span
        aria-hidden="true"
        className="relative flex h-14 overflow-hidden rounded-[7px] border border-black/10"
        style={{ background }}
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

/** The theme `System` shows in one of macOS's schemes: its colours, then its name in a select. */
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
    <span className="flex h-7 items-center gap-2 rounded-control pl-2 shadow-[inset_0_0_0_1px_var(--color-border-strong)]">
      {current && (
        <span aria-hidden="true" className="flex shrink-0 overflow-hidden rounded-chip ring-1 ring-border">
          {current.swatch.map((color) => (
            <span key={color} className="size-3" style={{ background: color }} />
          ))}
        </span>
      )}
      <select
        aria-label={label}
        value={value}
        onChange={(e) => {
          const picked = themes.find((t) => t.id === e.target.value);
          if (picked) onChange(picked.id);
        }}
        className="h-full w-40 min-w-0 bg-transparent pr-2 text-[13px] outline-none"
      >
        {themes.map((t) => (
          <option key={t.id} value={t.id}>
            {t.name}
          </option>
        ))}
      </select>
    </span>
  );
}

/**
 * AVA the character as the app icon: a style's presets, and Customize to put one together a part at a time. A recipe
 * of this style that matches no preset shows first, as Custom.
 */
function AvaIcons({
  style,
  selected,
  onSelect,
}: {
  style: AvaStyle;
  selected: AppIconChoice;
  onSelect: (choice: AppIconChoice) => void;
}) {
  const [building, setBuilding] = useState(false);
  const kit = KITS[style];
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-3">
        <h3 className="flex-1 text-[13px] font-medium">AVA</h3>
        {!building && (
          <Button onClick={() => setBuilding(true)}>
            <Palette />
            Customize
          </Button>
        )}
      </div>
      {building && (
        <AppIconBuilder kit={kit} current={selected} onApply={onSelect} onClose={() => setBuilding(false)} />
      )}
      <div
        role="radiogroup"
        aria-label="AVA app icons"
        className="grid grid-cols-[repeat(auto-fill,72px)] gap-x-6 gap-y-4"
      >
        {typeof selected !== 'string' && styleOf(selected) === style && (
          <IconChoice name="Custom" selected onSelect={() => setBuilding(true)}>
            <AvaIconImage recipe={selected} className="size-20" />
          </IconChoice>
        )}
        {kit.presets.map((preset) => (
          <IconChoice
            key={preset.id}
            name={preset.label}
            selected={selected === preset.id}
            onSelect={() => onSelect(preset.id)}
          >
            <ChoiceImage choice={preset.id} className="size-20" />
          </IconChoice>
        ))}
      </div>
    </div>
  );
}

/** Grounds Codex generates from a description, with AVA over them: only when asked, it takes a minute. */
function GeneratedIcons({
  style,
  selected,
  onSelect,
}: {
  style: AvaStyle;
  selected: AppIconChoice;
  onSelect: (choice: AppIconChoice) => void;
}) {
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
        onSelect(pictureChoice(style, `bg:${made.id}`));
      },
      error: 'Couldn’t make the icon',
    });
    setBusy(false);
  }

  function remove(id: string) {
    const before = list;
    // On a deleted ground, the icon goes back to the default.
    const wasSelected = avaRecipeOf(selected).background === `bg:${id}`;
    void optimistic({
      apply: () => {
        keep(list.filter((b) => b.id !== id));
        if (wasSelected) onSelect(DEFAULT_ICON);
      },
      call: () => api.deleteIconBackground(id),
      rollback: () => {
        keep(before);
        if (wasSelected) onSelect(selected);
      },
      error: 'Couldn’t delete the icon',
    });
  }

  return (
    <div className="flex w-full flex-col gap-3 border-t border-border pt-4">
      <div className="flex flex-col gap-1">
        <span className="text-[13px] font-medium">Your own background</span>
        <span className="text-[13px] text-muted">
          Describe a background and Codex draws it on your Codex account, with AVA on top. It takes about a minute.
        </span>
      </div>
      {(list.length > 0 || busy) && (
        <div
          role="radiogroup"
          aria-label="Generated app icons"
          className="grid grid-cols-[repeat(auto-fill,72px)] gap-x-6 gap-y-4"
        >
          {busy && (
            // Where the new icon will land, AVA thinking while Codex draws.
            <div role="status" className="flex w-[72px] flex-col items-center gap-1.5 text-xs text-faint">
              <span className="grid size-16 place-items-center rounded-[15px] bg-plate-2 shadow-[inset_0_0_0_1px_var(--color-border)]">
                <AvaBot animation="thinking" size={44} />
              </span>
              Drawing…
            </div>
          )}
          {list.map((b) => {
            const choice = pictureChoice(style, `bg:${b.id}`);
            return (
              <IconChoice
                key={b.id}
                name={b.prompt || 'Generated'}
                selected={choiceKey(choice) === choiceKey(selected)}
                onSelect={() => onSelect(choice)}
                onRemove={() => void remove(b.id)}
              >
                <AvaIconImage recipe={avaRecipeOf(choice)} className="size-20" />
              </IconChoice>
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
