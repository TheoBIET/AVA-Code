import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { api } from '@/lib/api';
import {
  type CaptureHostDeps,
  type CaptureOutcome,
  type Offscreen,
  type OffscreenSpec,
  oneAtATime,
  serveCapture,
} from '@/lib/design/captureHost';
import type { Bridge } from '@/lib/design/captures';
import { onCaptureRequest } from '@/lib/design/events';
import { FRAME_SANDBOX } from '@/lib/design/frameUrl';
import { frameName } from '@/lib/design/protocol';
import type { CaptureRequest } from '@/lib/design/types';

import { liveFrame, useFrameBridge, whenLive } from './useFrameBridge';

type Job = OffscreenSpec & { key: string; ready: (bridge: Bridge) => void; fail: (reason: string) => void };

/** A frame's page loaded out of sight for a capture: it says it is ready (or that it left the app) once its agent does. */
function OffscreenFrame({ job }: { job: Job }) {
  const iframe = useRef<HTMLIFrameElement>(null);
  const { bridge, status } = useFrameBridge(job.frameId, iframe, job.origin, { src: job.src, url: job.url });
  useEffect(() => {
    if (status.kind === 'live') job.ready(bridge);
    else if (status.kind === 'left') job.fail('The frame’s page left the app.');
  }, [status.kind, bridge, job]);
  return (
    <iframe
      ref={iframe}
      name={frameName(job.frameId, job.installed)}
      src={job.src}
      sandbox={FRAME_SANDBOX}
      title=""
      aria-hidden
      tabIndex={-1}
      className="border-0"
      style={{
        position: 'fixed',
        left: 0,
        top: 0,
        width: job.width,
        height: job.height,
        opacity: 0,
        pointerEvents: 'none',
        zIndex: -1,
      }}
    />
  );
}

/** How the host loads a page offscreen, once it is mounted. */
let mountOffscreen: ((spec: OffscreenSpec) => Offscreen) | null = null;

/**
 * What a capture needs (`serveCapture`): the frames live on the canvas, those still loading there, and the host's
 * offscreen frames for the others.
 */
export function captureDeps(): CaptureHostDeps {
  return {
    live: liveFrame,
    loading: whenLive,
    mount: (spec) => {
      if (mountOffscreen) return mountOffscreen(spec);
      return { ready: Promise.reject(new Error('The frame’s page isn’t live.')), dispose: () => {} };
    },
  };
}

/** The captures of the app, agents' and the user's, one at a time: each loads or works a page (the 6-page cap holds). */
const serially = oneAtATime();

/** Takes a capture after those already asked for (`serveCapture`). */
export function queueCapture(request: CaptureRequest): Promise<CaptureOutcome> {
  return serially(() => serveCapture(request, captureDeps()));
}

/**
 * Answers the captures agents ask for (`ava://design-capture`, `designCaptureDone`), one at a time, whether or not the
 * Design view is open: in the frame live on the canvas, else in its page loaded offscreen at the frame's viewport size
 * (`serveCapture`). Mounted once, in the app's shell.
 */
export function FrameCaptureHost() {
  const [jobs, setJobs] = useState<Job[]>([]);

  useEffect(() => {
    const mount = (spec: OffscreenSpec): Offscreen => {
      const key = crypto.randomUUID();
      let ready!: (bridge: Bridge) => void;
      let fail!: (reason: string) => void;
      const promise = new Promise<Bridge>((resolve, reject) => {
        ready = resolve;
        fail = (reason) => reject(new Error(reason));
      });
      setJobs((list) => [...list, { ...spec, key, ready, fail }]);
      return { ready: promise, dispose: () => setJobs((list) => list.filter((j) => j.key !== key)) };
    };
    mountOffscreen = mount;
    const off = onCaptureRequest((request) => {
      void queueCapture(request).then(async (outcome) => {
        const ok = 'png' in outcome ? outcome : null;
        await api
          .designCaptureDone(
            request.requestId,
            ok?.png ?? null,
            'error' in outcome ? outcome.error : null,
            ok?.width ?? null,
            ok?.height ?? null,
          )
          .catch(() => {});
      });
    });
    return () => {
      off();
      if (mountOffscreen === mount) mountOffscreen = null;
    };
  }, []);

  if (jobs.length === 0) return null;
  return createPortal(
    jobs.map((job) => <OffscreenFrame key={job.key} job={job} />),
    document.body,
  );
}
