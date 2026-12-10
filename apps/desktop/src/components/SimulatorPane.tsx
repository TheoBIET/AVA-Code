import { ExternalLink, Power, PowerOff, Smartphone } from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react';

import { setSetting, useSettingValue } from '@/lib/appearance';
import {
  DEFAULT_ADDRESS,
  DEFAULT_REFRESH_MS,
  SIMULATOR_ADDRESS_KEY,
  SIMULATOR_DEVICE_KEY,
  SIMULATOR_REFRESH_KEY,
  type SimulatorDevice,
  type SimulatorOverview,
  simulatorAction,
  simulatorOpenApp,
  simulatorOpenUrl,
  simulatorOverview,
  simulatorScreenshot,
} from '@/lib/native';

import { Button, IconButton, Input, Select } from './ui';

/** Where the tab kept its device before it was a setting. */
const OLD_DEVICE_KEY = 'ava.simulator.device';

/** An Android emulator reaches this Mac's localhost as 10.0.2.2; an iOS simulator shares it. */
function addressFor(device: SimulatorDevice, text: string): string {
  const url = /^https?:\/\//.test(text) ? text : `http://${text}`;
  return device.platform === 'android' ? url.replace(/\/\/(localhost|127\.0\.0\.1)/, '//10.0.2.2') : url;
}

/**
 * The Simulator tab: a device of this Mac (iOS simulators, Android emulators), started or stopped here, its screen
 * redrawn from screenshots a few times a second while the tab is on screen, and an address to open in its browser.
 */
export function SimulatorPane({ visible }: { visible: boolean }) {
  const [overview, setOverview] = useState<SimulatorOverview | null>(null);
  const saved = useSettingValue(SIMULATOR_DEVICE_KEY);
  const chosen = typeof saved === 'string' ? saved : localStorage.getItem(OLD_DEVICE_KEY);
  const savedAddress = useSettingValue(SIMULATOR_ADDRESS_KEY);
  const refresh = useSettingValue(SIMULATOR_REFRESH_KEY);
  const frameMs = typeof refresh === 'number' && refresh >= 100 ? refresh : DEFAULT_REFRESH_MS;
  const [screen, setScreen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [address, setAddress] = useState(() =>
    typeof savedAddress === 'string' && savedAddress.trim() ? savedAddress : DEFAULT_ADDRESS,
  );
  // An emulator takes a while to come up after its command returns: shown as booting until the list says so.
  const [starting, setStarting] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setOverview(await simulatorOverview());
    } catch (e) {
      setError(String(e));
    }
  }, []);

  useEffect(() => {
    if (!visible) return;
    void load();
    const timer = window.setInterval(() => void load(), starting ? 2000 : 5000);
    return () => window.clearInterval(timer);
  }, [visible, load, starting]);

  const devices = overview?.devices ?? [];
  const device: SimulatorDevice | undefined =
    devices.find((d) => d.id === chosen) ?? devices.find((d) => d.state === 'booted') ?? devices[0];
  const booted = device?.state === 'booted';
  const deviceKey = device?.id;
  const stillStarting = starting !== null && starting === deviceKey && !booted;

  // Started: the list has caught up.
  useEffect(() => {
    if (starting && booted && deviceKey === starting) setStarting(null);
  }, [starting, booted, deviceKey]);

  // The live view: the next frame is asked for once the last has come, so a slow device never piles requests up.
  const current = useRef(device);
  current.current = device;
  useEffect(() => {
    if (!visible || !booted || !current.current) return;
    let stopped = false;
    let timer = 0;
    const tick = async () => {
      const target = current.current;
      if (!target) return;
      try {
        const next = await simulatorScreenshot(target);
        if (stopped) return;
        setScreen(next);
        setError(null);
      } catch (e) {
        if (!stopped) setError(String(e));
      }
      if (!stopped) timer = window.setTimeout(() => void tick(), frameMs);
    };
    void tick();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [visible, booted, deviceKey, frameMs]);

  function choose(id: string) {
    setScreen(null);
    setError(null);
    localStorage.removeItem(OLD_DEVICE_KEY);
    void setSetting(SIMULATOR_DEVICE_KEY, id);
  }

  async function act(action: 'boot' | 'shutdown') {
    if (!device) return;
    setBusy(true);
    setError(null);
    try {
      await simulatorAction(device, action);
      if (action === 'boot') setStarting(device.id);
      else setScreen(null);
      await load();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function open(event: FormEvent) {
    event.preventDefault();
    if (!device || !booted || !address.trim()) return;
    setError(null);
    try {
      await simulatorOpenUrl(device, addressFor(device, address.trim()));
    } catch (e) {
      setError(String(e));
    }
  }

  if (!overview) return <p className="p-6 text-[13px] text-muted">Looking for simulators…</p>;

  if (devices.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
        <Smartphone className="size-6 text-muted" />
        <p className="text-[13px] font-medium">No simulator to show</p>
        {overview.missing.length > 0 ? (
          overview.missing.map((m) => (
            <p key={m} className="max-w-md text-[13px] text-muted">
              {m}
            </p>
          ))
        ) : (
          <p className="max-w-md text-[13px] text-muted">
            Create a device in Xcode (Window, Devices and Simulators) or in Android Studio's Device Manager.
          </p>
        )}
      </div>
    );
  }

  let status = `${device?.name} is not running.`;
  if (booted) status = 'Waiting for the screen…';
  else if (stillStarting) status = `${device?.name} is starting…`;

  const ios = devices.filter((d) => d.platform === 'ios');
  const android = devices.filter((d) => d.platform === 'android');
  const option = (d: SimulatorDevice) => (
    <option key={d.id} value={d.id}>
      {d.name} · {d.runtime}
      {d.state === 'booted' ? ' (running)' : ''}
    </option>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border px-3">
        <Select
          value={device?.id ?? ''}
          onChange={(e) => choose(e.target.value)}
          aria-label="Device"
          className="max-w-56"
        >
          {ios.length > 0 && <optgroup label="iOS">{ios.map(option)}</optgroup>}
          {android.length > 0 && <optgroup label="Android">{android.map(option)}</optgroup>}
        </Select>
        {booted ? (
          <IconButton label="Shut down" disabled={busy} onClick={() => void act('shutdown')}>
            <PowerOff />
          </IconButton>
        ) : (
          <IconButton label="Boot" disabled={busy || stillStarting} onClick={() => void act('boot')}>
            <Power />
          </IconButton>
        )}
        <form onSubmit={(e) => void open(e)} className="flex min-w-0 flex-1 items-center gap-2">
          <Input
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            disabled={!booted}
            placeholder="localhost:3000"
            aria-label="Address to open in the device"
            className="h-7 max-w-md flex-1"
          />
          <Button type="submit" disabled={!booted || !address.trim()}>
            Open
          </Button>
        </form>
        {device?.platform === 'ios' && (
          <IconButton
            label="Open Simulator.app"
            onClick={() => void simulatorOpenApp().catch((e) => setError(String(e)))}
          >
            <ExternalLink />
          </IconButton>
        )}
      </div>

      <div className="bg-sidebar flex min-h-0 flex-1 items-center justify-center overflow-hidden p-6">
        {booted && screen ? (
          <img
            src={screen}
            alt={`${device.name} screen`}
            draggable={false}
            className={`max-h-full max-w-full border-4 border-border-strong bg-panel object-contain ${device.form === 'tablet' ? 'rounded-2xl' : 'rounded-[2rem]'}`}
          />
        ) : (
          <div className="flex flex-col items-center gap-2 text-center">
            <Smartphone className="size-6 text-muted" />
            <p className="text-[13px] text-muted">{status}</p>
            {!booted && !stillStarting && (
              <Button disabled={busy} onClick={() => void act('boot')}>
                <Power />
                Boot
              </Button>
            )}
          </div>
        )}
      </div>
      {error && (
        <p className="shrink-0 truncate border-t border-border px-3 py-1.5 text-[12px] text-danger" title={error}>
          {error}
        </p>
      )}
    </div>
  );
}
