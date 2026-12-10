import { openUrl } from '@tauri-apps/plugin-opener';
import { ArrowLeft, ArrowRight, Bug, ExternalLink, Globe, Lock, RotateCw, X } from 'lucide-react';
import { type FormEvent, useEffect, useRef, useState } from 'react';

import { pageScale, useSettingValue } from '@/lib/appearance';
import { resolveBrowserUrl, searchEngineId } from '@/lib/browserNav';
import { type Bounds, browserBounds, browserClose, browserGo, browserOpen, native, onBrowserEvent } from '@/lib/native';

import { IconButton } from './ui';

/** Menus, dialogs and the palette open over the page: the native view hides meanwhile, or it would cover them. */
const COVERS = '[role="dialog"], [role="menu"], [role="alertdialog"], [data-covers-browser]';

/**
 * A browser tab, as in Orca: a real web view (an iframe cannot show most sites) laid over this pane, following it as the
 * page lays out. Back, forward, reload, the address (or a search), devtools, open in the default browser. Links that ask
 * for a new window open in a new tab.
 */
export function BrowserPane({
  label,
  url,
  visible,
  onDescribe,
  onNewTab,
  bare = false,
  radius,
}: {
  label: string;
  url: string;
  visible: boolean;
  /** The page alone, without the address bar: an app shown in a tab of its own. */
  bare?: boolean;
  /** Rounds the page's corners, in pixels: a page on a plate. */
  radius?: number;
  onDescribe: (info: { title?: string; url?: string }) => void;
  onNewTab: (url: string) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [address, setAddress] = useState(url);
  const [editing, setEditing] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const engine = searchEngineId(useSettingValue('browser.searchEngine'));
  const opened = useRef<Promise<unknown> | null>(null);
  const describe = useRef(onDescribe);
  describe.current = onDescribe;
  const newTab = useRef(onNewTab);
  newTab.current = onNewTab;

  useEffect(() => {
    if (!editing) setAddress(url);
  }, [url, editing]);

  // The page's events: where it is, its title, links for a new tab.
  useEffect(() => {
    const stop = onBrowserEvent((event) => {
      if (event.label !== label) return;
      if (event.kind === 'url') {
        setLoading(event.loading);
        describe.current({ url: event.url });
      } else if (event.kind === 'title') {
        describe.current({ title: event.title });
      } else {
        newTab.current(event.url);
      }
    });
    return () => void stop.then((f) => f());
  }, [label]);

  // Closing the tab closes the view.
  // After a view still opening has opened, or it would be left behind with no tab.
  useEffect(() => () => void (opened.current ?? Promise.resolve()).then(() => browserClose(label)), [label]);

  // Keeps the view over the pane: opened the first time it shows, then moved, resized, hidden.
  useEffect(() => {
    if (!native) return;
    let last = '';
    const bounds = (): Bounds | null => {
      const rect = host.current?.getBoundingClientRect();
      if (!rect || rect.width < 2 || rect.height < 2) return null;
      const scale = pageScale();
      return { x: rect.left * scale, y: rect.top * scale, width: rect.width * scale, height: rect.height * scale };
    };
    const sync = () => {
      const box = bounds();
      const shown = visible && box !== null && document.querySelector(COVERS) === null;
      if (shown && !opened.current) {
        opened.current = browserOpen(label, url, box, radius === undefined ? undefined : radius * pageScale()).catch(
          (e: unknown) => setError(String(e)),
        );
        last = JSON.stringify([box, shown]);
        return;
      }
      if (!opened.current) return;
      const key = JSON.stringify([box, shown]);
      if (key === last) return;
      last = key;
      void opened.current.then(() => browserBounds(label, box ?? { x: 0, y: 0, width: 1, height: 1 }, shown));
    };
    sync();
    // A hidden pane has nothing to follow: it was hidden above, and showing it runs this effect again.
    const timer = visible ? window.setInterval(sync, 150) : null;
    window.addEventListener('resize', sync);
    return () => {
      if (timer !== null) window.clearInterval(timer);
      window.removeEventListener('resize', sync);
      if (opened.current)
        void opened.current.then(() => browserBounds(label, { x: 0, y: 0, width: 1, height: 1 }, false));
    };
    // The first address only: later ones navigate.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [label, visible]);

  function go(event: FormEvent) {
    event.preventDefault();
    setEditing(false);
    setError(null);
    const target = resolveBrowserUrl(address, engine);
    setAddress(target);
    if (!native) {
      describe.current({ url: target, title: target });
      return;
    }
    void browserGo(label, 'navigate', target).catch((e: unknown) => setError(String(e)));
  }

  const secure = url.startsWith('https://');
  const local = /^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url);

  return (
    <div className={`min-h-0 flex-1 flex-col ${visible ? 'flex' : 'hidden'}`}>
      <form
        onSubmit={go}
        className={`h-9 shrink-0 items-center gap-1 border-b border-border px-2 ${bare ? 'hidden' : 'flex'}`}
      >
        <IconButton label="Back" onClick={() => void browserGo(label, 'back')} disabled={!native}>
          <ArrowLeft className="size-4" />
        </IconButton>
        <IconButton label="Forward" onClick={() => void browserGo(label, 'forward')} disabled={!native}>
          <ArrowRight className="size-4" />
        </IconButton>
        <IconButton
          label={loading ? 'Stop' : 'Reload'}
          onClick={() => void browserGo(label, loading ? 'stop' : 'reload')}
          disabled={!native}
        >
          {loading ? <X className="size-4" /> : <RotateCw className="size-4" />}
        </IconButton>
        <label className="mx-1 flex h-7 min-w-0 flex-1 items-center gap-2 rounded-md bg-hover px-2.5 focus-within:ring-1 focus-within:ring-accent">
          {secure ? (
            <Lock className="size-3.5 shrink-0 text-faint" />
          ) : (
            <Globe className="size-3.5 shrink-0 text-faint" />
          )}
          <input
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            onFocus={(e) => {
              setEditing(true);
              e.target.select();
            }}
            onBlur={() => setEditing(false)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setAddress(url);
                e.currentTarget.blur();
              }
            }}
            spellCheck={false}
            aria-label="Address"
            placeholder="Search or enter an address"
            className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-faint"
          />
          {local && <span className="shrink-0 text-[11px] text-faint">Served by AVA</span>}
        </label>
        <IconButton label="Developer tools" onClick={() => void browserGo(label, 'devtools')} disabled={!native}>
          <Bug className="size-4" />
        </IconButton>
        <IconButton label="Open in your browser" onClick={() => void openUrl(url)}>
          <ExternalLink className="size-4" />
        </IconButton>
      </form>
      {error && <p className="px-4 py-2 text-danger">{error}</p>}
      <div
        ref={host}
        className={`relative min-h-0 flex-1 overflow-hidden ${bare ? '' : 'bg-white'}`}
        style={radius === undefined ? undefined : { borderRadius: radius }}
      >
        {!native && <iframe title={label} src={url} className="size-full border-0" />}
      </div>
    </div>
  );
}
