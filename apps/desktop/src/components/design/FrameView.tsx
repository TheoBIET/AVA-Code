import { ArrowCounterClockwiseIcon, StarIcon } from '@getnothing/icons';
import { memo, type ReactNode, type RefObject, useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { api } from '@/lib/api';
import { authorColor, type FramePresence } from '@/lib/design/activity';
import { ACCENT_TEXT, type CanvasInk, frameBadge, frameSize, leftMessage, thumbPath } from '@/lib/design/canvasView';
import { type AgentSetup, base64ToBytes, captureFrame, greetOnReady } from '@/lib/design/captures';
import type { FrameStatus } from '@/lib/design/frameStatus';
import { FRAME_SANDBOX } from '@/lib/design/frameUrl';
import { type Camera, rectToScreen } from '@/lib/design/geometry';
import { type Areas, reserved, screenAreas } from '@/lib/design/installed';
import { putMedia, useMediaUrl } from '@/lib/design/media';
import { TaskQueue } from '@/lib/design/mounts';
import { type FrameMessage, frameName } from '@/lib/design/protocol';
import type { Frame, ServerStatus } from '@/lib/design/types';

import { Button } from '../ui';
import { AppScreen } from './AppScreen';
import { measureText, titleFit } from './chrome';
import { FrameCover } from './FrameCover';
import { RenameField } from './RenameField';
import { shoot } from './shots';
import { useFrameBridge } from './useFrameBridge';

/** How long a frame stays loaded once it is no longer wanted live (panning past it does not reload it). */
const IDLE_MS = 1500;
/** How long its last capture may take before the page is let go without one. */
const THUMB_MS = 8000;
/** How long a frame stays without a page or a capture before its page is captured out of sight. */
const FIRST_MS = 2500;
/** How long after its page shows a frame without a capture takes one, for the next time it loads. */
const SEEN_MS = 3000;
/** The longest a page that answered stays covered: one that draws nothing is then shown as it is. */
const COVER_MS = 8000;
/** When a page on its way is said to be, and when it is said to take long. */
const SLOW_MS = { say: 800, long: 6000 };
/** A frame smaller than this on screen shows no notice over it, only its dot. */
const NOTICE_MIN = { width: 180, height: 110 };

/** The captures of frames being let go, one at a time across the app: each takes a page's whole main thread. */
const captures = new TaskQueue(1);
const captureKey = (root: string, frameId: string) => `${root}\n${frameId}`;

/** The pages captured once for a frame never shown live, by frame and address: one that fails is not tried again. */
const firstCaptures = new Set<string>();

/** The frames of `root` whose last capture runs now (the others on their way out have not started theirs). */
export function capturingFrames(root: string): Set<string> {
  const prefix = captureKey(root, '');
  return new Set(
    captures
      .runningKeys()
      .filter((k) => k.startsWith(prefix))
      .map((k) => k.slice(prefix.length)),
  );
}

type Props = {
  frame: Frame;
  projectId: string;
  root: string;
  /** Where its page loads from (`frameSrc`); null while the server does not run. */
  src: string | null;
  /** The origin its frame agent speaks from (`frameOrigin`). */
  origin: string | null;
  /** Whether it holds a live page (the canvas's `planMounts`); otherwise it shows its last capture. */
  mounted: boolean;
  /** Mounted but no longer wanted: it captures its page to its thumbnail, then `onRetired`. */
  retiring: boolean;
  /** The pointer goes to the page instead of the canvas. */
  interact: boolean;
  /** What the frame agent's pointer means: selecting elements, the comment tool, or the page's own (interact). */
  mode: 'select' | 'interact' | 'comment';
  /** The comments' elements its agent tracks (`track`), for their pins. */
  anchors: { id: string; path: string }[];
  /** What its agent says: a page `ready`, and of its elements `hovered`, `selected`, `anchors`, `scroll` and `tree`. */
  onMessage: (frameId: string, message: FrameMessage) => void;
  /** The camera, while its title row and notices are near enough to the screen to be drawn; null otherwise. */
  camera: Camera | null;
  /** The zoom its agent draws its boxes for (only a live page needs it). */
  zoom: number;
  picked: boolean;
  /** Selected on the canvas: its name takes the accent. */
  selected: boolean;
  /** A section's name needs the place of its title row (`sectionChrome`). */
  titleHidden: boolean;
  /** The UI's font family, to measure what its title row has room for. */
  font: string;
  /** Locked, itself or by its section: a press does not select it. */
  locked: boolean;
  /** Its title is being renamed in place. */
  renaming: boolean;
  /** The rename field closed: its text, or null when cancelled. */
  onRename: (frameId: string, value: string | null) => void;
  server: ServerStatus | null;
  /** The canvas's screen-space layer, where the title row and notices are drawn at a constant size. */
  overlay: HTMLElement | null;
  ink: CanvasInk;
  /** An agent's batch touched it a moment ago. */
  touched: FramePresence | null;
  onRestart: () => void;
  /** Escape pressed inside the page (interact mode). */
  onEscape: () => void;
  /** Its page was captured (or could not be) and can go. */
  onRetired: (frameId: string) => void;
};

/**
 * A frame of the canvas: its box (white under a page, the browser's default, whatever the canvas colour) at its viewport
 * size in the world, holding a live iframe of the app's page, covered (`FrameCover`) until the page draws something, or
 * the cover alone, under a transparent shield that takes the pointer unless the canvas is in interact mode. Its title row and notices go to the canvas's screen-space
 * layer, so they read the same at any zoom. A frame being let go is captured to its thumbnail first, through a queue
 * that runs one capture at a time and drops it if the frame is wanted again or goes.
 */
export const FrameView = memo(function FrameView(props: Props) {
  const { frame, projectId, root, src, origin, mounted, retiring, camera, overlay, onRetired } = props;
  const iframe = useRef<HTMLIFrameElement>(null);
  const loaded = mounted ? src : null;
  const { bridge, status } = useFrameBridge(frame.id, iframe, origin, { src: loaded, url: frame.url, root });
  const statusRef = useRef(status);
  statusRef.current = status;
  const thumb = useMediaUrl(projectId, root, thumbPath(frame.id));

  // What its page shows, kept as its thumbnail.
  const keep = useCallback(
    async (signal: AbortSignal) => {
      if (statusRef.current.kind !== 'live') return;
      const shot = await captureFrame(bridge, { kind: 'frame' }, 1, THUMB_MS);
      if (signal.aborted) return;
      const file = await api.designMediaSave(projectId, 'thumbnail', base64ToBytes(shot.png), {
        frame: frame.id,
        root,
      });
      putMedia(projectId, root, file, `data:image/png;base64,${shot.png}`);
    },
    [bridge, projectId, root, frame.id],
  );

  // Covered from the moment it is given an address until its page draws something (the agent's `shown`).
  const page = loaded === null ? null : `${loaded}\n${frame.installed === true}`;
  const [cover, setCover] = useState<{ page: string | null; shown: boolean }>({ page, shown: false });
  if (cover.page !== page) setCover({ page, shown: false });
  const { kind } = status;
  const shown = cover.shown || kind === 'left';
  useEffect(() => bridge.on((m) => m.type === 'shown' && setCover((c) => ({ ...c, shown: true }))), [bridge]);
  useEffect(() => {
    if (kind !== 'live' || page === null || shown) return;
    const timer = window.setTimeout(() => setCover((c) => ({ ...c, shown: true })), COVER_MS);
    return () => window.clearTimeout(timer);
  }, [kind, page, shown]);

  // Its first capture, so it has something to show the next time it loads.
  const unseen = kind === 'live' && page !== null && shown && thumb === null && !retiring;
  useEffect(() => {
    if (!unseen) return;
    const key = `seen\n${captureKey(root, frame.id)}`;
    const timer = window.setTimeout(() => void captures.add(key, keep), SEEN_MS);
    return () => {
      window.clearTimeout(timer);
      captures.cancel(key);
    };
  }, [unseen, root, frame.id, keep]);

  // Let go a little after it is no longer wanted, with a capture of what it showed.
  useEffect(() => {
    if (!retiring) return;
    const key = captureKey(root, frame.id);
    let gone = false;
    const timer = window.setTimeout(() => {
      void captures
        .add(key, keep)
        // Captured or not (it then shows the previous capture, or its name), the page goes.
        .then(() => !gone && onRetired(frame.id));
    }, IDLE_MS);
    return () => {
      gone = true;
      window.clearTimeout(timer);
      captures.cancel(key);
    };
  }, [retiring, keep, root, frame.id, onRetired]);

  // Near the screen with no room for its page and no capture yet: one is taken out of sight, or it would stay blank.
  const { server } = props;
  const latest = useRef({ frame, server });
  latest.current = { frame, server };
  const [failed, setFailed] = useState<string | null>(null);
  const bare = !mounted && camera !== null && thumb === null;
  useEffect(() => {
    const first = `${captureKey(root, frame.id)}\n${src}`;
    if (!bare || !src || firstCaptures.has(first)) return;
    const key = `first\n${first}`;
    const timer = window.setTimeout(() => {
      void captures.add(key, async (signal) => {
        const shot = await shoot({ root, ...latest.current }, { kind: 'frame' }, 1).catch(() => null);
        if (signal.aborted) return;
        firstCaptures.add(first);
        if (!shot) {
          setFailed(src);
          return;
        }
        const file = await api.designMediaSave(projectId, 'thumbnail', base64ToBytes(shot.png), {
          frame: frame.id,
          root,
        });
        putMedia(projectId, root, file, `data:image/png;base64,${shot.png}`);
      });
    }, FIRST_MS);
    return () => {
      window.clearTimeout(timer);
      captures.cancel(key);
    };
  }, [bare, src, projectId, root, frame.id]);

  // The zoom (the agent draws its boxes 1 px wide at any zoom), what the pointer does in the page and the elements the
  // comments' pins follow: told to every page that says `ready` (a reload or a link followed starts a page that knows
  // nothing), then again as they change.
  const { mode, anchors, zoom } = props;
  const setup = useRef<AgentSetup>({ zoom, mode, anchors });
  setup.current = { zoom, mode, anchors };
  useEffect(() => greetOnReady(bridge, () => setup.current), [bridge]);
  useEffect(() => {
    if (statusRef.current.kind === 'live') bridge.send({ type: 'zoom', zoom });
  }, [zoom, bridge]);
  useEffect(() => {
    if (statusRef.current.kind === 'live') bridge.send({ type: 'mode', mode });
  }, [mode, bridge]);
  useEffect(() => {
    if (statusRef.current.kind === 'live') bridge.send({ type: 'track', anchors });
  }, [anchors, bridge]);

  // An installed app's page says whether it goes under the status bar and the home indicator.
  const [fit, setFit] = useState<{ cover: boolean; translucent: boolean } | null>(null);

  // Escape inside the page is meant for the canvas; what it says of its elements goes up.
  const onEscape = useRef(props.onEscape);
  onEscape.current = props.onEscape;
  const onMessage = useRef(props.onMessage);
  onMessage.current = props.onMessage;
  useEffect(
    () =>
      bridge.on((message) => {
        if (message.type === 'key') onEscape.current();
        else if (message.type === 'fit') setFit({ cover: message.cover, translucent: message.translucent });
        else if (
          message.type === 'ready' ||
          message.type === 'hovered' ||
          message.type === 'selected' ||
          message.type === 'anchors' ||
          message.type === 'scroll' ||
          message.type === 'tree'
        ) {
          onMessage.current(frame.id, message);
        }
      }),
    [bridge, frame.id],
  );

  // Where a page that left the app went, when the browser says.
  const [leftHost, setLeftHost] = useState<string | null>(null);
  const left = status.kind === 'left';
  useEffect(() => {
    if (!left) return;
    try {
      setLeftHost(iframe.current?.contentWindow?.location.host || null);
    } catch {
      // Another site's page: its address is not ours to read.
      setLeftHost(null);
    }
  }, [left]);

  const back = () => {
    const el = iframe.current;
    if (el && loaded) el.src = loaded;
  };

  return (
    <>
      <FrameBody
        frame={frame}
        src={loaded}
        iframe={iframe}
        thumb={thumb}
        ink={props.ink}
        shown={shown}
        busy={loaded !== null || server?.state === 'starting' || (src !== null && failed !== src)}
        shield={!props.interact}
        locked={props.locked}
        fit={fit}
      />
      {overlay &&
        camera &&
        createPortal(
          <FrameChrome
            {...props}
            camera={camera}
            status={loaded ? status : null}
            thumbnail={!loaded}
            covered={!shown}
            leftHost={leftHost}
            onBack={back}
          />,
          overlay,
        )}
    </>
  );
});

/** The frame in the world: its box, the page and its cover, and the shield. Kept still while the camera moves. */
const FrameBody = memo(function FrameBody({
  frame,
  src,
  iframe,
  thumb,
  ink,
  shown,
  busy,
  shield,
  locked,
  fit,
}: {
  frame: Frame;
  src: string | null;
  iframe: RefObject<HTMLIFrameElement | null>;
  thumb: string | null | undefined;
  ink: CanvasInk;
  /** Its page draws something: the cover goes. */
  shown: boolean;
  /** Its page is, or can be, on its way. */
  busy: boolean;
  shield: boolean;
  locked: boolean;
  fit: { cover: boolean; translucent: boolean } | null;
}) {
  const installed = frame.installed === true;
  const bare = src !== null && shown;
  const [gone, setGone] = useState(false);
  if (gone && !bare) setGone(false);
  const areas: Areas = installed ? screenAreas(frame.width, frame.height) : { top: 0, bottom: 0 };
  const kept = installed && src ? reserved(areas, fit) : { top: 0, bottom: 0 };
  return (
    <div
      data-frame-id={frame.id}
      className="absolute overflow-hidden"
      style={{
        left: frame.x,
        top: frame.y,
        width: frame.width,
        height: frame.height,
        zIndex: frame.z,
        // The browser's own default under the page, never the canvas's colour; none under the cover, or it would show at
        // its edges.
        background: bare ? '#ffffff' : undefined,
        boxShadow: '0 0 0 1px rgb(0 0 0 / 0.08), 0 2px 12px rgb(0 0 0 / 0.08)',
      }}
    >
      {src && (
        <iframe
          // The name is read as a page starts: shown another way, it starts again.
          key={installed ? 'app' : 'browser'}
          ref={iframe}
          name={frameName(frame.id, installed)}
          src={src}
          title={frame.name}
          sandbox={FRAME_SANDBOX}
          allow="clipboard-read; clipboard-write"
          className="block border-0"
          style={{ width: frame.width, height: frame.height - kept.top - kept.bottom, marginTop: kept.top }}
        />
      )}
      {!gone && (
        <FrameCover frame={frame} thumb={thumb} ink={ink} busy={busy} leaving={bare} onGone={() => setGone(true)} />
      )}
      {installed && <AppScreen areas={areas} kept={kept} width={frame.width} />}
      {/* In move mode the shield takes the pointer: a press selects the frame (unless it is locked), a click an element
          of its page, a drag moves the frame. */}
      {shield && (
        <div
          aria-hidden
          data-select-id={locked ? undefined : frame.id}
          data-shield-id={frame.id}
          className="absolute inset-0"
        />
      )}
    </div>
  );
});

const DOT: Record<FrameStatus['kind'], string> = {
  live: 'bg-success',
  loading: 'bg-faint',
  left: 'bg-warning',
  error: 'bg-danger',
};

const DOT_LABEL: Record<FrameStatus['kind'], string> = {
  live: 'Live',
  loading: 'Loading',
  left: 'Left the app',
  error: 'Error',
};

/** The frame's title row above it and the notice over it, in screen pixels. */
function FrameChrome({
  frame,
  camera,
  picked,
  selected,
  titleHidden,
  font,
  locked,
  renaming,
  onRename,
  ink,
  touched,
  server,
  status,
  thumbnail,
  covered,
  leftHost,
  onBack,
  onRestart,
}: Props & {
  camera: Camera;
  status: FrameStatus | null;
  thumbnail: boolean;
  covered: boolean;
  leftHost: string | null;
  onBack: () => void;
}) {
  const r = rectToScreen(frame, camera);
  const dot = status ? DOT[status.kind] : '';
  const dotLabel = status ? DOT_LABEL[status.kind] : 'Last capture';
  const notice = r.width >= NOTICE_MIN.width && r.height >= NOTICE_MIN.height;
  const badge = frameBadge(frame);
  const size = frameSize(frame);
  // The name first, whole if it can be; the badge and the size only where they fit beside it.
  const fit = titleFit(
    r.width,
    {
      name: measureText(frame.name, `500 11px ${font}`),
      badge: measureText(badge, `400 11px ${font}`),
      size: measureText(size, `400 11px ${font}`),
    },
    picked,
  );
  return (
    <>
      {/* The title row selects and drags its frame; a double-click renames it. */}
      {(renaming || (!titleHidden && fit.name)) && (
        <div
          data-select-id={locked ? undefined : frame.id}
          data-rename-id={locked ? undefined : frame.id}
          title={
            renaming
              ? undefined
              : [frame.name, dotLabel, picked && 'Picked for its section'].filter(Boolean).join(' · ')
          }
          className="pointer-events-auto absolute flex items-center gap-1.5 text-[11px] leading-4 whitespace-nowrap"
          style={{ left: r.x, top: r.y - 22, width: Math.max(r.width, 40), color: ink.muted }}
        >
          <span
            role="img"
            aria-label={dotLabel}
            className={`size-1.5 shrink-0 rounded-full ${dot}`}
            style={status ? undefined : { boxShadow: `inset 0 0 0 1px ${ink.muted}` }}
          />
          {renaming ? (
            <RenameField
              label="Frame name"
              initial={frame.name}
              className="h-[18px] w-0 max-w-60 min-w-28 flex-1 text-[11px] font-medium"
              onDone={(value) => onRename(frame.id, value)}
            />
          ) : (
            <span
              className="min-w-0 truncate font-medium transition-colors duration-100"
              style={{ color: selected ? inkAccent(ink) : ink.text }}
            >
              {frame.name}
            </span>
          )}
          {picked && (
            <span role="img" aria-label="Picked for its section" className="shrink-0">
              <StarIcon variant="fill" className="size-3 text-accent" />
            </span>
          )}
          {fit.badge && !renaming && (
            <span
              className="shrink-0 rounded-chip px-1 leading-[15px]"
              style={{ boxShadow: `inset 0 0 0 1px ${ink.line}`, color: frame.variant ? ink.text : ink.muted }}
            >
              {badge}
            </span>
          )}
          {fit.size && !renaming && <span className="num ml-auto shrink-0 pl-2">{size}</span>}
        </div>
      )}
      {touched && <PresenceOutline rect={r} presence={touched} />}
      {notice && (
        <FrameNotice
          rect={r}
          frame={frame}
          server={server}
          status={status}
          thumbnail={thumbnail}
          covered={covered}
          leftHost={leftHost}
          onBack={onBack}
          onRestart={onRestart}
        />
      )}
    </>
  );
}

/** The accent as text on the canvas's colour: the theme's own on Auto, else its light or dark step (DESIGN.md). */
function inkAccent(ink: CanvasInk): string {
  if (ink.scheme === 'light') return ACCENT_TEXT.light;
  if (ink.scheme === 'dark') return ACCENT_TEXT.dark;
  return 'var(--color-accent-text)';
}

/** An agent's batch touched a frame or a section: its outline in the author's colour for a moment, with the name. */
export function PresenceOutline({
  rect,
  presence,
}: {
  rect: { x: number; y: number; width: number; height: number };
  presence: FramePresence;
}) {
  const color = authorColor(presence.author);
  return (
    <div
      className="absolute rounded-[2px] transition-opacity duration-300"
      style={{
        left: rect.x,
        top: rect.y,
        width: rect.width,
        height: rect.height,
        outline: `2px solid ${color}`,
        outlineOffset: 1,
        opacity: presence.flash ? 1 : 0,
      }}
    >
      <span
        className="absolute right-0 bottom-full mb-1 rounded-[3px] px-1 text-[10px] leading-4 whitespace-nowrap text-on-accent"
        style={{ background: color }}
      >
        {presence.author}
      </span>
    </div>
  );
}

/** A line over the frame's top: a dot, what is going on and what to do about it. */
function NoticeLine({
  rect,
  dot,
  action,
  children,
}: {
  rect: { x: number; y: number; width: number };
  dot: string;
  action?: { label: string; run: () => void };
  children: ReactNode;
}) {
  return (
    <div
      role="status"
      className={`absolute flex h-7 -translate-x-1/2 animate-fade items-center gap-2 rounded-full bg-panel pl-3 text-[12px] whitespace-nowrap text-foreground shadow-[inset_0_0_0_1px_var(--color-border-strong),0_4px_12px_rgb(0_0_0/0.14)] ${action ? 'pr-1' : 'pr-3'}`}
      style={{ left: rect.x + rect.width / 2, top: rect.y + 12, maxWidth: rect.width - 16 }}
    >
      <span className={`size-1.5 shrink-0 rounded-full ${dot}`} />
      <span className="truncate">{children}</span>
      {action && (
        <button
          type="button"
          onClick={action.run}
          className="pointer-events-auto h-5 shrink-0 rounded-full px-2 font-medium text-accent-text hover:bg-hover"
        >
          {action.label}
        </button>
      )}
    </div>
  );
}

/** A page on its way: said once it takes a moment, then why it can take long. */
function LoadingLine({ rect }: { rect: { x: number; y: number; width: number } }) {
  const [step, setStep] = useState(0);
  useEffect(() => {
    const timers = [SLOW_MS.say, SLOW_MS.long].map((ms, i) => window.setTimeout(() => setStep(i + 1), ms));
    return () => timers.forEach((t) => window.clearTimeout(t));
  }, []);
  if (step === 0) return null;
  return (
    <NoticeLine rect={rect} dot="bg-warning">
      {step === 1 ? 'Loading the page…' : 'Still loading: the first time, the server builds the page'}
    </NoticeLine>
  );
}

/** What keeps the frame from showing its page: it loads, it left the app, the server is down or not running. */
function FrameNotice({
  rect,
  frame,
  server,
  status,
  thumbnail,
  covered,
  leftHost,
  onBack,
  onRestart,
}: {
  rect: { x: number; y: number; width: number; height: number };
  frame: Frame;
  server: ServerStatus | null;
  status: FrameStatus | null;
  thumbnail: boolean;
  /** Its page draws nothing yet. */
  covered: boolean;
  leftHost: string | null;
  onBack: () => void;
  onRestart: () => void;
}) {
  // Without its page (the server is not up), a frame only says so in a line: the server bar has the details.
  if (thumbnail) {
    switch (server?.state) {
      case 'starting':
        return (
          <NoticeLine rect={rect} dot="bg-warning">
            Starting the dev server…
          </NoticeLine>
        );
      case 'exited':
        return (
          <NoticeLine rect={rect} dot="bg-danger" action={{ label: 'Restart', run: onRestart }}>
            The dev server stopped
          </NoticeLine>
        );
      case 'stopped':
        return (
          <NoticeLine rect={rect} dot="bg-faint" action={{ label: 'Start', run: onRestart }}>
            The dev server isn’t running
          </NoticeLine>
        );
      default:
        return null;
    }
  }
  if (covered && status?.kind === 'loading') return <LoadingLine rect={rect} />;
  let body: ReactNode = null;
  if (status?.kind === 'left') {
    body = (
      <>
        <p className="font-medium">{leftMessage(leftHost)}</p>
        <Button className="pointer-events-auto mt-2" onClick={onBack}>
          <ArrowCounterClockwiseIcon />
          Back to {frame.url}
        </Button>
      </>
    );
  } else if (status?.kind === 'error') {
    // A frame with an error has its page loaded, so the server runs: a stopped one shows the line above instead.
    body = <p className="font-medium">{status.message}</p>;
  }
  if (!body) return null;
  const width = Math.min(rect.width - 24, 360);
  return (
    <div
      role="status"
      className="absolute flex max-h-[calc(100%-24px)] animate-fade flex-col items-start overflow-hidden rounded-plate bg-panel p-3 text-[13px] text-foreground shadow-[inset_0_0_0_1px_var(--color-border-strong),0_8px_24px_rgb(0_0_0/0.18)]"
      style={{ left: rect.x + (rect.width - width) / 2, top: rect.y + Math.min(48, rect.height / 4), width }}
    >
      {body}
    </div>
  );
}
