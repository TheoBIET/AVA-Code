import { ArrowSquareOutIcon, ArrowsClockwiseIcon } from '@getnothing/icons';
import { useEffect, useState } from 'react';

import { useSettingValue } from '@/lib/appearance';
import {
  DEFAULT_ADDRESS,
  DEFAULT_REFRESH_MS,
  SIMULATOR_ADDRESS_KEY,
  SIMULATOR_DEVICE_KEY,
  SIMULATOR_REFRESH_KEY,
  type SimulatorDevice,
  type SimulatorOverview,
  simulatorOpenApp,
  simulatorOverview,
} from '@/lib/native';
import { notify } from '@/lib/notify';
import { MACHINE } from '@/lib/platform';

import { Card, FieldSelect, Row, Section, TextSetting, save } from './SettingsParts';
import { Button } from './ui';

const REFRESH = [
  { ms: 150, label: 'Smooth (uses more CPU)' },
  { ms: 300, label: 'Balanced' },
  { ms: 1000, label: 'Light (once a second)' },
] as const;

/** A tool found on this Mac: its folder in mono, or that it is missing. */
function Found({ path }: { path: string | null | undefined }) {
  if (path === undefined) return <span className="text-[13px] text-muted">Looking…</span>;
  if (path === null) return <span className="text-[13px] text-warning">Not found</span>;
  return (
    <span className="max-w-72 truncate font-mono text-xs text-muted" title={path}>
      {path}
    </span>
  );
}

/**
 * Settings › Simulator: the tools the Simulator tab uses (Xcode for iOS, the Android SDK for emulators), the device it
 * opens on, the address it offers and how often it reads the device's screen.
 */
export function SimulatorSettings() {
  const [overview, setOverview] = useState<SimulatorOverview | null>(null);
  const [checking, setChecking] = useState(true);
  const device = useSettingValue(SIMULATOR_DEVICE_KEY);
  const address = useSettingValue(SIMULATOR_ADDRESS_KEY);
  const refresh = useSettingValue(SIMULATOR_REFRESH_KEY);
  const check = () => {
    setChecking(true);
    void simulatorOverview()
      .then(setOverview, () => setOverview(null))
      .finally(() => setChecking(false));
  };
  useEffect(check, []);

  const devices = overview?.devices ?? [];
  // What to install, from the backend, when a tool is missing.
  const missing = (word: string) => overview?.missing.find((m) => m.includes(word));
  const option = (d: SimulatorDevice) => (
    <option key={d.id} value={d.id}>
      {d.name} · {d.runtime}
    </option>
  );
  const ios = devices.filter((d) => d.platform === 'ios');
  const android = devices.filter((d) => d.platform === 'android');
  const chosen = typeof device === 'string' ? device : '';
  const ms = typeof refresh === 'number' ? refresh : DEFAULT_REFRESH_MS;

  return (
    <>
      <Section
        title={`Tools on this ${MACHINE}`}
        detail="The Simulator tab shows iPhone and iPad simulators from Xcode, and Android emulators from the Android SDK."
        action={
          <Button onClick={check} disabled={checking}>
            <ArrowsClockwiseIcon className={`size-3.5 ${checking ? 'animate-spin' : ''}`} />
            Check again
          </Button>
        }
      >
        <Card>
          <Row
            label="Xcode"
            detail={missing('Xcode') ?? 'For iOS simulators. Pick which Xcode to use with xcode-select.'}
          >
            <Found path={overview ? overview.xcode : undefined} />
          </Row>
          <Row
            label="Android SDK"
            detail={
              missing('Android') ??
              'For Android emulators. AVA looks in ANDROID_HOME, then ~/Library/Android/sdk, then your PATH.'
            }
          >
            <Found path={overview ? overview.androidSdk : undefined} />
          </Row>
          <Row label="Simulator app" detail="Apple's own window for the iOS simulators, with more controls.">
            <Button
              onClick={() => void simulatorOpenApp().catch((e: unknown) => notify.error('Couldn’t open Simulator', e))}
              disabled={!overview?.xcode}
            >
              <ArrowSquareOutIcon className="size-3.5" />
              Open Simulator
            </Button>
          </Row>
        </Card>
      </Section>

      <Section title="Simulator tab">
        <Card>
          <Row label="Device" detail="The device the tab shows. Picking another one in the tab changes it here too.">
            <FieldSelect
              aria-label="Device"
              value={chosen}
              onChange={(e) => save(SIMULATOR_DEVICE_KEY, e.target.value || null)}
            >
              <option value="">The first running device</option>
              {chosen && !devices.some((d) => d.id === chosen) && <option value={chosen}>{chosen}</option>}
              {ios.length > 0 && <optgroup label="iOS">{ios.map(option)}</optgroup>}
              {android.length > 0 && <optgroup label="Android">{android.map(option)}</optgroup>}
            </FieldSelect>
          </Row>
          <Row
            label="Address to open"
            detail={`Filled in the tab's address bar. Android emulators reach your ${MACHINE}'s localhost as 10.0.2.2, AVA swaps it for you.`}
          >
            <TextSetting
              settingKey={SIMULATOR_ADDRESS_KEY}
              value={address}
              label="Address to open"
              placeholder={DEFAULT_ADDRESS}
            />
          </Row>
          <Row label="Screen refresh" detail="How often the tab reads the device's screen while it is visible.">
            <FieldSelect
              aria-label="Screen refresh"
              value={String(REFRESH.find((r) => r.ms === ms)?.ms ?? DEFAULT_REFRESH_MS)}
              onChange={(e) => {
                const next = Number(e.target.value);
                save(SIMULATOR_REFRESH_KEY, next === DEFAULT_REFRESH_MS ? null : next);
              }}
            >
              {REFRESH.map((r) => (
                <option key={r.ms} value={r.ms}>
                  {r.label}
                </option>
              ))}
            </FieldSelect>
          </Row>
        </Card>
      </Section>
    </>
  );
}
