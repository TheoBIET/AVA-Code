import {
  ArrowClockwiseIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowSquareOutIcon,
  BugIcon,
  CopyIcon,
  GlobeIcon,
  LockIcon,
  SelectionIcon,
  TrashIcon,
  XIcon,
} from '@getnothing/icons';
import { openUrl } from '@tauri-apps/plugin-opener';
import { type FormEvent, type MouseEvent, useEffect, useMemo, useRef, useState } from 'react';

import { type PickerEvent, elementLabel, pickerEvents, samePage, syncPicker } from '@/lib/annotations';
import { type Annotation, api } from '@/lib/api';
import { pageScale, useSettingValue } from '@/lib/appearance';
import { coverRects, covered, setBrowserRect, watchCovers } from '@/lib/browserCovers';
import { resolveBrowserUrl, searchEngineId } from '@/lib/browserNav';
import { commandShortcut, useCommand } from '@/lib/commands';
import { latestWins } from '@/lib/latestWins';
import {
  type Bounds,
  browserBounds,
  browserClose,
  browserGo,
  browserOpen,
  browserSnapshot,
  native,
  onBrowserEvent,
} from '@/lib/native';
import { notify } from '@/lib/notify';

import { useOverlay } from './Overlay';
import { sendToTerminal } from './TerminalPane';
import { Button, IconButton, Input } from './ui';

/** An agent running in a terminal tab of the session, that notes on the page can go to. */
export type AgentTarget = {
  tab: string;
  name: string;
  /** The terminal's title, to tell two agents apart. */
  hint?: string;
};

/** The preview (`pnpm dev:web`) has no dev servers: a local address shows a page of the demo store instead. */
const DEMO_PAGE = '/demo/store.html';

function frameSource(url: string): string {
  if (native) return url;
  const local = /^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(url) && !url.startsWith(location.origin);
  return local ? DEMO_PAGE : url;
}

/** The longest wait for the page's picture before the view hides all the same (a placeholder then stands in). */
const SNAPSHOT_WAIT = 250;
/** How long something must stay over the view before it hides: a menu flashed open and shut leaves the page be. */
const COVER_DELAY = 100;

/** Each tab's picture being taken: a second one waits for it rather than start another. */
const snapshots = new Map<string, Promise<string | null>>();

/** The page's picture, decoded before it shows: no blank frame between the view hiding and the picture. */
function pageSnapshot(label: string, width: number): Promise<string | null> {
  const pending = snapshots.get(label);
  if (pending) return pending;
  const take = async () => {
    const timeout = new Promise<null>((resolve) => window.setTimeout(() => resolve(null), SNAPSHOT_WAIT));
    const image = await Promise.race([browserSnapshot(label, width).catch(() => null), timeout]);
    if (!image) return null;
    const img = new Image();
    img.src = image;
    return img.decode().then(
      () => image,
      () => null,
    );
  };
  const promise = take().finally(() => snapshots.delete(label));
  snapshots.set(label, promise);
  return promise;
}

type Placement = { box: Bounds | null; shown: boolean; ready: Promise<unknown> };

/**
 * Each tab's view moved, shown and hidden one call after the other, the latest wanted last (`latestWins`): a hide
 * still asking who has the keyboard never lands after the show that followed it. Hiding resolves to whether the page
 * had the keyboard.
 */
const placers = new Map<string, (placement: Placement) => Promise<boolean | null>>();
function placerOf(label: string) {
  let placer = placers.get(label);
  if (!placer) {
    placer = latestWins(
      ({ box, shown, ready }: Placement) =>
        ready.then(() => browserBounds(label, box ?? { x: 0, y: 0, width: 1, height: 1 }, shown)),
      (a, b) => a.shown === b.shown && JSON.stringify(a.box) === JSON.stringify(b.box),
    );
    placers.set(label, placer);
  }
  return placer;
}

/**
 * What stands in the view's place while something covers it: the page's picture, or its title and address.
 * `null` when the view shows.
 */
type Stand = { image: string | null } | null;

/**
 * A browser tab, as in Orca: a real web view (an iframe cannot show most sites) laid over this pane, following it as the
 * page lays out. Back, forward, reload, the address (or a search), devtools, open in the default browser. Links that ask
 * for a new window open in a new tab.
 */
/** How long a hidden browser tab keeps its page loaded. */
const DISCARD_AFTER = 10 * 60_000;

export function BrowserPane({
  label,
  url,
  visible,
  onDescribe,
  onNewTab,
  bare = false,
  radius,
  agents,
  focused = true,
}: {
  label: string;
  url: string;
  visible: boolean;
  /**
   * The agents of the session, for notes on the page's elements (Select in the toolbar); none hides Select. Notes go
   * to the one agent, or the one picked when there are several.
   */
  agents?: AgentTarget[];
  /** The tab's group has the focus: the shortcut to select elements is for this tab. */
  focused?: boolean;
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
  const [title, setTitle] = useState('');
  // While a menu, a dialog or a toast that AVA draws is over the view, the view hides and this shows in its place.
  const [stand, setStand] = useState<Stand>(null);
  const engine = searchEngineId(useSettingValue('browser.searchEngine'));
  const opened = useRef<Promise<unknown> | null>(null);
  const describe = useRef(onDescribe);
  describe.current = onDescribe;
  const newTab = useRef(onNewTab);
  newTab.current = onNewTab;
  // Notes on the page's elements: picked in the page while selecting, listed beside it until sent.
  const [selecting, setSelecting] = useState(false);
  const [notes, setNotes] = useState<Annotation[]>([]);
  // Each finished load: the picker is put back into the new document.
  const [loads, setLoads] = useState(0);
  const markers = useMemo(
    () =>
      notes
        .map((note, i) => ({ n: i + 1, selector: note.selector, url: note.url }))
        .filter((m) => samePage(m.url, url))
        .map(({ n, selector }) => ({ n, selector })),
    [notes, url],
  );
  const markersKey = JSON.stringify(markers);
  const markersRef = useRef(markers);
  markersRef.current = markers;
  const urlRef = useRef(url);
  urlRef.current = url;
  const picking = agents !== undefined;
  const pickerShown = useRef(false);

  useEffect(() => {
    if (!editing) setAddress(url);
  }, [url, editing]);

  // The page's events: where it is, its title, links for a new tab.
  useEffect(() => {
    const stop = onBrowserEvent((event) => {
      if (event.label !== label) return;
      if (event.kind === 'url') {
        setLoading(event.loading);
        if (!event.loading) setLoads((n) => n + 1);
        describe.current({ url: event.url });
      } else if (event.kind === 'title') {
        setTitle(event.title);
        describe.current({ title: event.title });
      } else {
        newTab.current(event.url);
      }
    });
    return () => void stop.then((f) => f());
  }, [label]);

  // Closing the tab closes the view.
  // After a view still opening has opened, or it would be left behind with no tab.
  useEffect(
    () => () =>
      void (opened.current ?? Promise.resolve()).then(() => {
        placers.delete(label);
        return browserClose(label);
      }),
    [label],
  );

  // Out of sight for a while (another tab, another project), the page's view closes: each one is a web content process
  // of 50 to 300 MB. Showing the pane again opens it afresh at the address it was on.
  useEffect(() => {
    if (!native || visible) return undefined;
    const timer = window.setTimeout(() => {
      const open = opened.current;
      if (!open) return;
      opened.current = null;
      void open.then(() => {
        placers.delete(label);
        return browserClose(label);
      });
    }, DISCARD_AFTER);
    return () => window.clearTimeout(timer);
  }, [label, visible]);

  // Keeps the view over the pane: opened the first time it shows, then moved, resized, hidden. While something AVA
  // draws covers it (a menu, a dialog, the palette, a toast: `lib/browserCovers.ts`), the view hides, its picture
  // standing in its place; it comes back, with the keyboard if it had it, when that closes. Only what overlaps the
  // view hides it: a menu elsewhere in the window leaves the page alone.
  useEffect(() => {
    if (!native) return;
    const want = placerOf(label);
    // Each cover gets a number: a picture arriving after its cover has gone is dropped.
    let cover = 0;
    let coveredNow = false;
    let hadKeyboard = false;
    // Since when something has been over the view, and the check once it has stayed long enough.
    let overSince: number | null = null;
    let settle: number | undefined;
    const rect = () => {
      const r = host.current?.getBoundingClientRect();
      return r && r.width >= 2 && r.height >= 2 ? { left: r.left, top: r.top, width: r.width, height: r.height } : null;
    };
    const scaled = (r: { left: number; top: number; width: number; height: number }): Bounds => {
      const scale = pageScale();
      return { x: r.left * scale, y: r.top * scale, width: r.width * scale, height: r.height * scale };
    };
    /** Moves, shows or hides the view; hiding resolves to whether the page had the keyboard. */
    const place = (box: Bounds | null, shown: boolean): Promise<boolean> =>
      opened.current ? want({ box, shown, ready: opened.current }).then((had) => had === true) : Promise.resolve(false);
    /** The cover has gone: the view comes back, then the keyboard if the page had it and nothing took it since. */
    const uncover = (box: Bounds | null) => {
      cover += 1;
      coveredNow = false;
      const refocus = hadKeyboard;
      hadKeyboard = false;
      void place(box, box !== null).then(() => {
        const free = document.activeElement === null || document.activeElement === document.body;
        if (refocus && box && free) void browserGo(label, 'focus').catch(() => undefined);
      });
      // The picture stays under the view a moment, so nothing blank shows while the view comes back.
      window.setTimeout(() => {
        if (!coveredNow) setStand(null);
      }, 120);
    };
    const sync = () => {
      const r = visible ? rect() : null;
      setBrowserRect(label, r);
      const box = r && scaled(r);
      const over = r !== null && covered(r, coverRects(host.current));
      if (!over) {
        overSince = null;
        window.clearTimeout(settle);
      } else if (overSince === null) {
        overSince = performance.now();
        settle = window.setTimeout(sync, COVER_DELAY);
      }
      const settled = overSince !== null && performance.now() - overSince >= COVER_DELAY;
      if (!r || !box) {
        if (coveredNow) uncover(null);
        else void place(null, false);
        setStand(null);
        return;
      }
      if (!opened.current) {
        if (over) return;
        opened.current = browserOpen(label, url, box, radius === undefined ? undefined : radius * pageScale()).catch(
          (e: unknown) => setError(String(e)),
        );
        void want({ box, shown: true, ready: Promise.resolve() });
        return;
      }
      if (settled && !coveredNow) {
        coveredNow = true;
        cover += 1;
        const mine = cover;
        void pageSnapshot(label, r.width * pageScale()).then((image) => {
          if (mine !== cover) return;
          setStand({ image });
          // Hidden once the picture is in place: the next frame has painted it.
          requestAnimationFrame(() => {
            if (mine !== cover) return;
            void place(box, false).then((had) => {
              if (mine === cover) hadKeyboard = had;
            });
          });
        });
        return;
      }
      if (!over && coveredNow) {
        uncover(box);
        return;
      }
      // Covered and waiting for the picture, or hidden behind it: nothing moves until it uncovers. Over it for less
      // than COVER_DELAY: the view stays as it is.
      if (coveredNow || over) return;
      void place(box, true);
    };
    sync();
    // A hidden pane has nothing to follow: it was hidden above, and showing it runs this effect again.
    const timer = visible ? window.setInterval(sync, 150) : null;
    // What floats coming and going, at once rather than at the next tick.
    const stopWatching = visible ? watchCovers(sync) : null;
    window.addEventListener('resize', sync);
    return () => {
      if (timer !== null) window.clearInterval(timer);
      window.clearTimeout(settle);
      stopWatching?.();
      window.removeEventListener('resize', sync);
      setBrowserRect(label, null);
      cover += 1;
      setStand(null);
      void place(null, false);
    };
    // The first address only: later ones navigate.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [label, visible]);

  // The picker follows the toolbar's toggle and the notes: markers on the elements annotated on this page.
  useEffect(() => {
    if (!picking || loading || (!selecting && markers.length === 0 && !pickerShown.current)) return;
    void syncPicker(label, selecting, markersRef.current).then((ok) => {
      if (ok) pickerShown.current = markersRef.current.length > 0 || selecting;
    });
  }, [picking, label, selecting, markersKey, loading, loads, markers.length]);

  // While selecting, the notes saved in the page come over; Esc there stops selecting.
  useEffect(() => {
    if (!selecting) return;
    const take = (events: PickerEvent[]) => {
      for (const event of events) {
        if (event.kind === 'exit') setSelecting(false);
        // The preview's demo page stands in for the address typed: that address is the page's.
        else
          setNotes((list) => [
            ...list,
            { ...event.annotation, url: native ? event.annotation.url : urlRef.current, id: crypto.randomUUID() },
          ]);
      }
    };
    let busy = false;
    const timer = window.setInterval(() => {
      if (busy) return;
      busy = true;
      void pickerEvents(label)
        .then(async (events) => {
          // A new document (a link followed): the picker goes back in.
          if (events === null) await syncPicker(label, true, markersRef.current);
          else take(events);
        })
        .finally(() => {
          busy = false;
        });
    }, 300);
    return () => {
      window.clearInterval(timer);
      // A note saved just before selecting stopped still comes over.
      void pickerEvents(label).then((events) => events && take(events.filter((e) => e.kind === 'add')));
    };
  }, [label, selecting]);

  useCommand('selectElements', () => {
    if (visible && focused && picking) setSelecting((on) => !on);
  });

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
          <ArrowLeftIcon className="size-4" />
        </IconButton>
        <IconButton label="Forward" onClick={() => void browserGo(label, 'forward')} disabled={!native}>
          <ArrowRightIcon className="size-4" />
        </IconButton>
        <IconButton
          label={loading ? 'Stop' : 'Reload'}
          onClick={() => void browserGo(label, loading ? 'stop' : 'reload')}
          disabled={!native}
        >
          {loading ? <XIcon className="size-4" /> : <ArrowClockwiseIcon className="size-4" />}
        </IconButton>
        <label className="mx-1 flex h-7 min-w-0 flex-1 items-center gap-2 rounded-md bg-hover px-2.5 focus-within:ring-1 focus-within:ring-accent">
          {secure ? (
            <LockIcon className="size-3.5 shrink-0 text-faint" />
          ) : (
            <GlobeIcon className="size-3.5 shrink-0 text-faint" />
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
        {picking && (
          <IconButton
            label={`Select elements to annotate (${commandShortcut('selectElements') ?? ''})`}
            aria-pressed={selecting}
            onClick={() => setSelecting((on) => !on)}
            className={selecting ? 'bg-accent-soft text-accent-text hover:bg-accent-soft hover:text-accent-text' : ''}
          >
            <SelectionIcon className="size-4" />
          </IconButton>
        )}
        <IconButton label="Developer tools" onClick={() => void browserGo(label, 'devtools')} disabled={!native}>
          <BugIcon className="size-4" />
        </IconButton>
        <IconButton label="Open in your browser" onClick={() => void openUrl(url)}>
          <ArrowSquareOutIcon className="size-4" />
        </IconButton>
      </form>
      {error && <p className="px-4 py-2 text-danger">{error}</p>}
      <div className="flex min-h-0 flex-1">
        <div
          ref={host}
          className={`relative min-h-0 min-w-0 flex-1 overflow-hidden ${bare ? '' : 'bg-white'}`}
          style={radius === undefined ? undefined : { borderRadius: radius }}
        >
          {stand && <CoverStand image={stand.image} title={title} url={url} />}
          {!native && (
            <iframe
              title={label}
              data-browser={label}
              src={frameSource(url)}
              onLoad={() => setLoads((n) => n + 1)}
              className="size-full border-0"
            />
          )}
        </div>
        {picking && (selecting || notes.length > 0) && (
          <NotesPanel
            notes={notes}
            selecting={selecting}
            agents={agents}
            onChange={setNotes}
            onSent={() => {
              setNotes([]);
              setSelecting(false);
            }}
          />
        )}
      </div>
    </div>
  );
}

/**
 * The page while something AVA draws is over it: its picture, taken just before the native view hid; or, when the
 * system gave none, a quiet plate with its title and address.
 */
function CoverStand({ image, title, url }: { image: string | null; title: string; url: string }) {
  if (image)
    return (
      <img src={image} alt="" className="pointer-events-none absolute inset-0 size-full object-cover object-left-top" />
    );
  return (
    <div className="pointer-events-none absolute inset-0 grid place-items-center bg-plate-2">
      <div className="flex max-w-[80%] flex-col items-center gap-1.5 text-center">
        <GlobeIcon className="size-5 text-faint" />
        {title && <span className="max-w-full truncate text-[13px] font-medium text-foreground">{title}</span>}
        <span className="max-w-full truncate font-mono text-[12px] text-faint">{url}</span>
      </div>
    </div>
  );
}

/** The notes on the page's elements, numbered as their markers: edited, removed, then sent to an agent as one message. */
function NotesPanel({
  notes,
  selecting,
  agents,
  onChange,
  onSent,
}: {
  notes: Annotation[];
  selecting: boolean;
  agents: AgentTarget[];
  onChange: (notes: Annotation[]) => void;
  onSent: () => void;
}) {
  const { openMenu } = useOverlay();
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState('');

  async function send(agent: AgentTarget) {
    try {
      const text = await api.annotationsMessage(notes);
      if (!sendToTerminal(agent.tab, text)) throw new Error(`${agent.name} has no terminal open.`);
      notify.success(`Sent to ${agent.name}`, notes.length === 1 ? '1 note' : `${notes.length} notes`);
      onSent();
    } catch (e) {
      notify.error('Could not send the notes', e);
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(await api.annotationsMessage(notes));
      notify.success('Notes copied', 'Paste them where you like.');
    } catch (e) {
      notify.error('Could not copy the notes', e);
    }
  }

  function pick(event: MouseEvent) {
    const [only] = agents;
    if (agents.length === 1 && only) void send(only);
    else
      openMenu(
        event,
        agents.map((agent) => ({ label: agent.name, hint: agent.hint, onSelect: () => void send(agent) })),
      );
  }

  function save(id: string) {
    const note = draft.trim();
    if (note) onChange(notes.map((n) => (n.id === id ? { ...n, note } : n)));
    setEditing(null);
  }

  const [only] = agents;
  return (
    <aside aria-label="Notes on the page" className="flex w-72 shrink-0 flex-col border-l border-border bg-panel">
      <header className="flex h-9 shrink-0 items-center gap-2 border-b border-border pr-1.5 pl-3">
        <span className="text-[13px] font-medium">Notes</span>
        {notes.length > 0 && <span className="text-[12px] text-faint tabular-nums">{notes.length}</span>}
        <span className="flex-1" />
        {notes.length > 0 && (
          <IconButton label="Remove all notes" size="sm" onClick={() => onChange([])}>
            <TrashIcon className="size-3.5" />
          </IconButton>
        )}
      </header>
      <ol className="min-h-0 flex-1 overflow-y-auto py-1">
        {notes.length === 0 && (
          <li className="px-3 py-3 text-[12px] leading-relaxed text-muted">
            {selecting
              ? 'Click an element in the page, type what should change, then Enter. Esc stops selecting.'
              : 'Turn on Select in the toolbar to annotate the page.'}
          </li>
        )}
        {notes.map((note, i) => (
          <li key={note.id} className="group/note flex gap-2.5 px-3 py-2 hover:bg-hover">
            <span className="mt-px grid size-5 shrink-0 place-items-center rounded-full bg-accent text-[11px] font-semibold text-on-accent tabular-nums">
              {i + 1}
            </span>
            <div className="min-w-0 flex-1">
              {editing === note.id ? (
                <Input
                  // oxlint-disable-next-line jsx-a11y/no-autofocus -- opened by a click to edit the note
                  autoFocus
                  aria-label={`Note ${i + 1}`}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onBlur={() => save(note.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') save(note.id);
                    if (e.key === 'Escape') setEditing(null);
                  }}
                  className="h-7 w-full"
                />
              ) : (
                <button
                  type="button"
                  title="Edit the note"
                  onClick={() => {
                    setDraft(note.note);
                    setEditing(note.id);
                  }}
                  className="block w-full text-left text-[13px] leading-snug break-words text-foreground"
                >
                  {note.note}
                </button>
              )}
              <p className="mt-0.5 truncate text-[12px] text-faint" title={note.selector}>
                {elementLabel(note)}
              </p>
              {note.source && (
                <p className="truncate font-mono text-[11px] text-faint" title={note.source}>
                  {note.source.split('/').pop()}
                </p>
              )}
            </div>
            <IconButton
              label={`Remove note ${i + 1}`}
              size="sm"
              onClick={() => onChange(notes.filter((n) => n.id !== note.id))}
              className="opacity-0 group-hover/note:opacity-100 focus-visible:opacity-100"
            >
              <XIcon className="size-3.5" />
            </IconButton>
          </li>
        ))}
      </ol>
      <footer className="flex shrink-0 items-center gap-1.5 border-t border-border p-2">
        <Button
          variant="primary"
          className="min-w-0 flex-1 justify-center"
          disabled={notes.length === 0 || agents.length === 0}
          title={agents.length === 0 ? 'No agent runs in this session: copy the notes instead' : undefined}
          onClick={pick}
        >
          <span className="truncate">{agents.length === 1 && only ? `Send to ${only.name}` : 'Send to agent…'}</span>
        </Button>
        <IconButton label="Copy the notes as Markdown" disabled={notes.length === 0} onClick={() => void copy()}>
          <CopyIcon className="size-4" />
        </IconButton>
      </footer>
    </aside>
  );
}
