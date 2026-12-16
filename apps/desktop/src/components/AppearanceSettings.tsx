import type { MotionChoice } from '@ava/ui/Motion.tsx';
import {
  CheckIcon,
  CircleNotchIcon,
  FileCodeIcon,
  MinusIcon,
  MonitorIcon,
  MoonIcon,
  PaletteIcon,
  PlusIcon,
  SparkleIcon,
  SunIcon,
} from '@getnothing/icons';
import { type ReactNode, useEffect, useState } from 'react';

import { type IconBackground, type InstalledTheme, type VsCodeTheme, api, errorMessage } from '@/lib/api';
import {
  ACCENTS,
  type Density,
  THEMES,
  type ThemeChoice,
  type ThemeId,
  type Translucency,
  loadImportedThemes,
  resetAppearance,
  shownTheme,
  themesOf,
  useAppearance,
  useImportedThemes,
  zoom,
} from '@/lib/appearance';
import { type AppIconChoice, GALLERY_ICONS, rememberBackgrounds } from '@/lib/appIcon';
import { type AvaPreset, DEFAULT_ICON, KIT, avaRecipeOf, choiceKey, pictureChoice } from '@/lib/avaIcon';
import { shortcutLabel } from '@/lib/commands';
import type { IconComponent } from '@/lib/icons';
import { notify } from '@/lib/notify';
import { optimistic } from '@/lib/optimistic';
import { isMac, isWindows, SYSTEM } from '@/lib/platform';
import { schemeOf, themeSwatch } from '@/lib/vscodeTheme';

import { AppIconBuilder } from './AppIconBuilder';
import { AvaIconImage, ChoiceImage, IconChoice } from './AppIconImage';
import { AvaPet } from './ava/AvaPet';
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
  const imported = useImportedThemes();
  // The first swatch is the theme's own accent: iris in AVA's themes, the editor theme's otherwise.
  const shown = shownTheme(appearance);
  const shownImport = imported.find((t) => `vscode:${t.id}` === shown);
  const themeAccent =
    (shownImport ? themeSwatch(shownImport)[2] : THEMES.find((t) => t.id === shown)?.swatch[2]) ?? ACCENTS[0].color;

  return (
    <>
      <Section
        title="Theme"
        detail="Light, dark, or whichever macOS is in. An editor theme replaces AVA's own colours."
      >
        <div role="radiogroup" aria-label="Theme" className="grid grid-cols-3 gap-3">
          {MODES.map((mode) => (
            <ModeCard
              key={mode.id}
              mode={mode}
              selected={appearance.theme === mode.id}
              onSelect={() => set({ theme: mode.id })}
            />
          ))}
        </div>
        {appearance.theme === 'system' && (
          <Card>
            <Row label={`When ${SYSTEM} is light`} detail="The theme System shows in the day.">
              <PreferredTheme
                label={`When ${SYSTEM} is light`}
                scheme="light"
                imported={imported}
                value={appearance.lightTheme}
                onChange={(lightTheme) => set({ lightTheme })}
              />
            </Row>
            <Row label={`When ${SYSTEM} is dark`} detail="And the one it shows at night.">
              <PreferredTheme
                label={`When ${SYSTEM} is dark`}
                scheme="dark"
                imported={imported}
                value={appearance.darkTheme}
                onChange={(darkTheme) => set({ darkTheme })}
              />
            </Row>
          </Card>
        )}
        <div className="@container flex flex-col gap-2.5 pt-1">
          <h4 data-setting="Editor themes" className="text-xs font-medium text-muted">
            Editor themes
          </h4>
          <div
            role="radiogroup"
            aria-label="Editor themes"
            className="grid grid-cols-4 gap-2 @[800px]:grid-cols-9 @md:grid-cols-6"
          >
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
        </div>
        <ImportedThemes
          themes={imported}
          selected={appearance.theme}
          onSelect={(theme) => set({ theme })}
          onRemoved={(id) => {
            // A removed theme on screen gives way to AVA's own.
            const gone = `vscode:${id}`;
            if (appearance.theme === gone) set({ theme: 'system' });
            if (appearance.darkTheme === gone) set({ darkTheme: 'dark' });
            if (appearance.lightTheme === gone) set({ lightTheme: 'light' });
          }}
        />
      </Section>

      <div className="flex flex-col gap-8">
        <Section title="Interface" detail="Accent, the project's light, glass and how tightly rows are packed.">
          <Card>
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
            {(isMac || isWindows) && (
              <Row
                label="Translucency"
                detail={`Glass behind the sidebar, menus and this sheet.${isMac ? ' Solid when macOS reduces transparency.' : ''}`}
              >
                <Tabs
                  label="Translucency"
                  value={appearance.translucency}
                  options={TRANSLUCENCY}
                  onChange={(translucency) => set({ translucency })}
                />
              </Row>
            )}
            <Row
              label="Motion"
              detail={
                isMac
                  ? 'Automatic follows macOS’s Reduce motion. Reduced keeps only colour changes.'
                  : 'Automatic keeps AVA’s animations, whatever Windows’ animation effects say. Reduced keeps only colour changes.'
              }
            >
              <Tabs label="Motion" value={appearance.motion} options={MOTION} onChange={(motion) => set({ motion })} />
            </Row>
            <Row label="Density" detail="Compact fits more rows in the explorer and in settings.">
              <Tabs
                label="Density"
                value={appearance.density}
                options={DENSITY}
                onChange={(density) => set({ density })}
              />
            </Row>
          </Card>
        </Section>

        <Section
          title="Fonts and size"
          detail="The interface and code fonts, how big text is and how far the window zooms."
          action={
            <Button
              onClick={() => resetAppearance(['uiFont', 'codeFont', 'textSize', 'codeSize', 'ligatures', 'zoom'])}
            >
              Reset
            </Button>
          }
        >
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
                  <MinusIcon />
                </IconButton>
                <span className="min-w-12 text-center tabular-nums">{Math.round(appearance.zoom * 100)}%</span>
                <IconButton label="Zoom in" className="[&_svg]:size-3.5!" onClick={() => zoom(1)}>
                  <PlusIcon />
                </IconButton>
              </span>
            </Row>
          </Card>
          <p className="truncate rounded-control bg-plate-2 px-3.5 py-2.5 font-mono text-[length:var(--ava-code-size)] text-muted [font-variant-ligatures:var(--ava-code-ligatures)]">
            {'const done = tasks.filter((t) => t.status !== "todo"); // => 0x1F'}
          </p>
        </Section>
      </div>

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

/** The app icon: the one in use, AVA's presets, then the gallery's pictures and your own backgrounds with AVA on top. */
function AppIcons({ selected, onSelect }: { selected: AppIconChoice; onSelect: (choice: AppIconChoice) => void }) {
  const isSelected = (choice: AppIconChoice) => choiceKey(choice) === choiceKey(selected);
  return (
    <div className="@container flex flex-col gap-7">
      <AvaIcons selected={selected} onSelect={onSelect} />
      {/* The gallery's pictures, AVA standing on each. */}
      <SubSection title="Gallery" detail="Pictures with AVA standing on them.">
        <div role="radiogroup" aria-label="Gallery app icons" className={ICON_GRID}>
          {GALLERY_ICONS.map((icon) => {
            const choice = pictureChoice(icon.id);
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
      </SubSection>
      <GeneratedIcons selected={selected} onSelect={onSelect} />
    </div>
  );
}

/** Icons 8 across: the 48 presets and 24 gallery pictures fill whole rows. */
const ICON_GRID = 'grid grid-cols-4 gap-y-4 @md:grid-cols-8';

/** A titled part of a section: a heading with its line, then what it holds. */
function SubSection({ title, detail, children }: { title: string; detail?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-3 border-t border-border pt-5">
      <div className="flex flex-col gap-0.5" data-setting={title}>
        <h4 className="text-[13px] font-medium">{title}</h4>
        {detail && <p className="max-w-[65ch] text-xs text-muted">{detail}</p>}
      </div>
      {children}
    </div>
  );
}

const TRANSLUCENCY: TabOption<Translucency>[] = [
  { id: 'glass', label: 'Glass' },
  { id: 'subtle', label: 'Subtle' },
  { id: 'solid', label: 'Solid' },
];

/** VS Code's `workbench.reduceMotion`: `on` reduces it. */
const MOTION: TabOption<MotionChoice>[] = [
  { id: 'auto', label: 'Automatic' },
  { id: 'off', label: 'Full' },
  { id: 'on', label: 'Reduced' },
];

const DENSITY: TabOption<Density>[] = [
  { id: 'comfortable', label: 'Comfortable' },
  { id: 'compact', label: 'Compact' },
];

type Mode = { id: ThemeId; label: string; icon: IconComponent; ground: 'light' | 'dark' | 'both' };

/** AVA's own looks, first: following macOS, light, dark. */
const MODES: Mode[] = [
  { id: 'system', label: 'System', icon: MonitorIcon, ground: 'both' },
  { id: 'light', label: 'Light', icon: SunIcon, ground: 'light' },
  { id: 'dark', label: 'Dark', icon: MoonIcon, ground: 'dark' },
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
        className={`flex h-24 w-full gap-1.5 rounded-plate p-[7px] transition-shadow duration-[120ms] ${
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
      data-span=""
      className={`flex items-center gap-3 rounded-plate px-3.5 py-3 ${
        error
          ? 'bg-danger/5 shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--color-danger)_50%,transparent)]'
          : 'bg-plate-2 shadow-[inset_0_0_0_1px_var(--color-border)]'
      }`}
    >
      <FileCodeIcon className={`size-5 shrink-0 ${error ? 'text-danger' : 'text-muted'}`} />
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
      className={`flex flex-col gap-1.5 rounded-control border p-1 text-left transition-colors duration-[120ms] ${
        selected ? 'border-accent ring-1 ring-accent' : 'border-border hover:border-border-strong'
      }`}
    >
      <span
        aria-hidden="true"
        className="relative flex h-9 overflow-hidden rounded-[5px] border border-black/10"
        style={{ background }}
      >
        <span
          className="w-1/4 border-r border-black/10"
          style={{ background: `color-mix(in srgb, ${text} 6%, ${background})` }}
        />
        <span className="flex flex-1 flex-col justify-center gap-1 px-1.5">
          <span className="h-[3px] w-3/4 rounded-full" style={{ background: text, opacity: 0.8 }} />
          <span className="h-[3px] w-1/2 rounded-full" style={{ background: text, opacity: 0.4 }} />
          <span className="h-1 w-4 rounded-full" style={{ background: accent }} />
        </span>
      </span>
      <span className="flex items-center justify-between gap-1 px-0.5 pb-0.5 text-[11.5px]">
        <span className="truncate">{name}</span>
        {selected && <CheckIcon className="size-3 shrink-0 text-accent" />}
      </span>
    </button>
  );
}

/**
 * Themes imported from VS Code: a card each (picked like the others, removed with ×), and Import, which lists the
 * themes VS Code, Cursor and Windsurf have installed, or takes a theme's JSON file.
 */
function ImportedThemes({
  themes,
  selected,
  onSelect,
  onRemoved,
}: {
  themes: VsCodeTheme[];
  selected: ThemeChoice;
  onSelect: (theme: ThemeChoice) => void;
  onRemoved: (id: string) => void;
}) {
  const [picking, setPicking] = useState(false);
  const [installed, setInstalled] = useState<InstalledTheme[] | null>(null);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    if (!picking || installed) return;
    void api.installedThemes().then(setInstalled, () => setInstalled([]));
  }, [picking, installed]);

  async function importFrom(file: string, label: string | null, uiTheme: string | null) {
    setBusy(file);
    try {
      const theme = await api.importTheme(file, label, uiTheme);
      await loadImportedThemes();
      onSelect(`vscode:${theme.id}`);
      notify.success(`${theme.name} imported`, 'It is on now; pick another theme any time.');
    } catch (e) {
      notify.error('Couldn’t import the theme', e);
    } finally {
      setBusy(null);
    }
  }

  async function fromFile() {
    try {
      const file = await api.pickThemeFile();
      if (file) await importFrom(file, null, null);
    } catch (e) {
      notify.error('Couldn’t open the file', errorMessage(e));
    }
  }

  async function remove(theme: VsCodeTheme) {
    try {
      await api.removeTheme(theme.id);
      onRemoved(theme.id);
      await loadImportedThemes();
    } catch (e) {
      notify.error('Couldn’t remove the theme', e);
    }
  }

  const q = query.trim().toLowerCase();
  const shown = (installed ?? []).filter(
    (t) => !q || `${t.label} ${t.extension} ${t.editor}`.toLowerCase().includes(q),
  );

  return (
    <div className="@container flex flex-col gap-2.5 pt-1">
      <div className="flex items-center gap-2">
        <h4 data-setting="Imported themes" className="text-xs font-medium text-muted">
          From VS Code
        </h4>
        <span className="ml-auto flex items-center gap-1.5">
          <Button onClick={() => void fromFile()}>
            <FileCodeIcon className="size-3.5" />
            From a file…
          </Button>
          <Button onClick={() => setPicking((p) => !p)} aria-expanded={picking}>
            <PaletteIcon className="size-3.5" />
            Import a theme
          </Button>
        </span>
      </div>
      {themes.length === 0 && !picking && (
        <p className="text-xs text-muted">
          Any VS Code colour theme: the ones VS Code, Cursor or Windsurf have installed, or a theme's .json file. AVA
          maps its colours to its own and its syntax colours to the editor's.
        </p>
      )}
      {themes.length > 0 && (
        <div
          role="radiogroup"
          aria-label="Imported themes"
          className="grid grid-cols-4 gap-2 @[800px]:grid-cols-9 @md:grid-cols-6"
        >
          {themes.map((theme) => (
            <div key={theme.id} className="group relative flex flex-col">
              <ThemeCard
                name={theme.name}
                swatch={themeSwatch(theme)}
                selected={selected === `vscode:${theme.id}`}
                onSelect={() => onSelect(`vscode:${theme.id}`)}
              />
              <IconButton
                label={`Remove ${theme.name}`}
                size="sm"
                onClick={() => void remove(theme)}
                className="absolute -top-2 -right-2 hidden bg-panel shadow-[inset_0_0_0_1px_var(--color-border-strong)] group-hover:flex"
              >
                <MinusIcon className="size-3" />
              </IconButton>
            </div>
          ))}
        </div>
      )}
      {picking && (
        <Card>
          <div className="flex items-center gap-2 border-b border-border py-2.5">
            <Input
              aria-label="Search installed themes"
              placeholder="Search the themes VS Code, Cursor and Windsurf have"
              className="w-full"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          {!installed && <p className="py-3 text-xs text-muted">Looking for installed themes…</p>}
          {installed && installed.length === 0 && (
            <p className="py-3 text-xs text-muted">
              No VS Code, Cursor or Windsurf themes on this {isMac ? 'Mac' : 'computer'}: import a theme's .json file
              instead.
            </p>
          )}
          <ul className="max-h-72 overflow-auto">
            {shown.map((t) => {
              const imported = themes.find((i) => i.name === t.label);
              return (
                <li
                  key={t.path}
                  className="flex min-h-10 items-center gap-3 border-b border-border py-1.5 last:border-b-0"
                >
                  {t.uiTheme === 'vs' || t.uiTheme === 'hc-light' ? (
                    <SunIcon className="size-3.5 shrink-0 text-faint" title="Light" />
                  ) : (
                    <MoonIcon className="size-3.5 shrink-0 text-faint" title="Dark" />
                  )}
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate">{t.label}</span>
                    <span className="truncate text-xs text-faint">
                      {t.extension} · {t.editor}
                    </span>
                  </span>
                  <Button
                    disabled={busy !== null}
                    onClick={() => void importFrom(t.path, t.label, t.uiTheme)}
                    className="shrink-0"
                  >
                    {busy === t.path && <CircleNotchIcon className="size-3.5 animate-spin" />}
                    {imported ? 'Import again' : 'Import'}
                  </Button>
                </li>
              );
            })}
          </ul>
        </Card>
      )}
    </div>
  );
}

/** The theme `System` shows in one of macOS's schemes: its colours, then its name in a select. */
function PreferredTheme({
  label,
  scheme,
  imported,
  value,
  onChange,
}: {
  label: string;
  scheme: 'light' | 'dark';
  imported: VsCodeTheme[];
  value: ThemeChoice;
  onChange: (theme: ThemeChoice) => void;
}) {
  const themes: { id: ThemeChoice; name: string; swatch: readonly string[] }[] = [
    ...themesOf(scheme),
    ...imported
      .filter((t) => schemeOf(t) === scheme)
      .map((t) => ({ id: `vscode:${t.id}` as const, name: t.name, swatch: themeSwatch(t) })),
  ];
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
 * AVA the character as the app icon: the one in use, big, with Customize to put one together a part at a time, then
 * the presets (the first rows, the rest on demand). A recipe that matches no preset is called Custom.
 */
function AvaIcons({ selected, onSelect }: { selected: AppIconChoice; onSelect: (choice: AppIconChoice) => void }) {
  const [building, setBuilding] = useState(false);
  const kit = KIT;
  const picked = kit.presets.findIndex((p) => p.id === selected);
  const [all, setAll] = useState(picked >= SHOWN);
  const presets = all ? kit.presets : kit.presets.slice(0, SHOWN);
  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-center gap-5 rounded-plate bg-panel p-4 shadow-[inset_0_0_0_1px_var(--color-border)]">
        <AvaIconImage recipe={avaRecipeOf(selected)} className="-m-2 size-28" />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-xs text-muted">In the Dock</span>
          <span className="truncate text-[15px] font-semibold">{iconName(kit.presets, selected)}</span>
          <span className="text-[13px] text-muted">Pick a preset below, or build your own.</span>
        </div>
        <Button onClick={() => setBuilding(true)}>
          <PaletteIcon />
          Customize
        </Button>
      </div>
      {building && (
        <AppIconBuilder kit={kit} current={selected} onApply={onSelect} onClose={() => setBuilding(false)} />
      )}
      <SubSection title="Presets" detail={`${kit.presets.length} ready-made AVAs.`}>
        <div role="radiogroup" aria-label="AVA app icons" className={ICON_GRID}>
          {presets.map((preset) => (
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
        {kit.presets.length > SHOWN && (
          <Button variant="ghost" className="-ml-2 self-start" onClick={() => setAll(!all)}>
            {all ? 'Show fewer' : `Show all ${kit.presets.length}`}
          </Button>
        )}
      </SubSection>
    </div>
  );
}

/** Presets shown before "Show all": two rows. */
const SHOWN = 16;

/** What to call the icon in use. */
function iconName(presets: AvaPreset[], choice: AppIconChoice): string {
  if (typeof choice !== 'string') return 'Custom AVA';
  const preset = presets.find((p) => p.id === choice);
  if (preset) return preset.label;
  if (choice.startsWith('bg:')) return 'Your own background';
  return `AVA on ${GALLERY_ICONS.find((i) => i.id === choice)?.name ?? 'a picture'}`;
}

/** Grounds Codex generates from a description, with AVA over them: only when asked, it takes a minute. */
function GeneratedIcons({
  selected,
  onSelect,
}: {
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
        onSelect(pictureChoice(`bg:${made.id}`));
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
    <SubSection
      title="Your own background"
      detail="Describe a background and Codex draws it on your Codex account, with AVA on top. It takes about a minute."
    >
      {(list.length > 0 || busy) && (
        <div role="radiogroup" aria-label="Generated app icons" className={ICON_GRID}>
          {busy && (
            // Where the new icon will land, AVA thinking while Codex draws.
            <div role="status" className="mx-auto flex w-[72px] flex-col items-center gap-1.5 text-xs text-faint">
              <span className="grid size-16 place-items-center rounded-[15px] bg-plate-2 shadow-[inset_0_0_0_1px_var(--color-border)]">
                <AvaPet size={44} state="thinking" />
              </span>
              Drawing…
            </div>
          )}
          {list.map((b) => {
            const choice = pictureChoice(`bg:${b.id}`);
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
          {busy ? <CircleNotchIcon className="size-4 animate-spin" /> : <SparkleIcon className="size-4" />}
          {busy ? 'Generating…' : 'Generate'}
        </Button>
      </form>
    </SubSection>
  );
}
