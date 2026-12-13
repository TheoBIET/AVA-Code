import { MicrophoneIcon, XIcon } from '@getnothing/icons';
import { useEffect, useRef } from 'react';

import {
  type DictationMissing,
  type DictationSetup,
  dictationLevels,
  dismissDictationSetup,
  setupDictation,
  useDictation,
} from '@/lib/dictation';
import { keyLabel, MACHINE } from '@/lib/platform';

import { Button, IconButton } from './ui';

const PILL =
  'fixed bottom-10 left-1/2 z-50 flex -translate-x-1/2 animate-pop items-center gap-2 rounded-full border border-border-strong bg-panel px-3.5 py-2 text-[13px] text-foreground shadow-[0_8px_24px_rgb(0_0_0/0.25)]';

/**
 * A pill at the bottom while dictating: listening (with the microphone's waveform), then transcribing; an error shows
 * a moment. When whisper.cpp or the model is missing, it offers to set them up in one click, and shows how it goes.
 */
export function DictationIndicator() {
  const dictation = useDictation();
  const settled = dictation.phase === 'error' || (dictation.phase === 'setup' && dictation.setup.step === 'ready');
  useEffect(() => {
    if (!settled) return undefined;
    const timer = window.setTimeout(() => window.dispatchEvent(new Event('ava-dictation-clear')), 5000);
    return () => window.clearTimeout(timer);
  }, [settled, dictation]);
  if (dictation.phase === 'idle') return null;
  if (dictation.phase === 'setup') return <SetupPill setup={dictation.setup} missing={dictation.missing} />;
  return (
    <div role="status" data-covers-browser className={`pointer-events-none ${PILL}`}>
      {dictation.phase === 'listening' && (
        <>
          <span className="relative flex size-2">
            <span className="absolute inset-0 animate-ping rounded-full bg-danger/60" />
            <span className="relative size-2 rounded-full bg-danger" />
          </span>
          <Waveform />
          Listening… <kbd className="text-faint">{keyLabel('⌘⇧D')}</kbd> to stop
        </>
      )}
      {dictation.phase === 'transcribing' && (
        <>
          <MicrophoneIcon className="size-3.5 animate-pulse text-accent" aria-hidden />
          {dictation.pieces
            ? `Transcribing on this ${MACHINE}, part ${dictation.piece ?? 1} of ${dictation.pieces}…`
            : `Transcribing on this ${MACHINE}…`}
        </>
      )}
      {dictation.phase === 'error' && <span className="text-warning">{dictation.error}</span>}
    </div>
  );
}

/** What is missing, in words: "whisper.cpp and the base model (148 MB)". */
export function missingWords(missing: DictationMissing): string {
  const model = missing.model ? `the ${missing.model.id} model (${missing.model.sizeMb} MB)` : null;
  return [missing.program ? 'whisper.cpp' : null, model].filter(Boolean).join(' and ');
}

function SetupPill({ setup, missing }: { setup: DictationSetup; missing: DictationMissing }) {
  const busy = setup.step === 'installing' || setup.step === 'downloading';
  return (
    <div
      role="status"
      aria-live="polite"
      data-covers-browser
      className={`max-w-[min(560px,90vw)] ${PILL} py-1.5 pr-1.5`}
    >
      <MicrophoneIcon
        className={`size-3.5 shrink-0 ${busy ? 'animate-pulse text-accent' : 'text-muted'}`}
        aria-hidden
      />
      {setup.step === 'ask' && <span className="min-w-0 truncate">Dictation needs {missingWords(missing)}.</span>}
      {setup.step === 'installing' && (
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="shrink-0">Installing whisper.cpp…</span>
          {setup.line && <span className="truncate font-mono text-[11.5px] text-faint">{setup.line}</span>}
        </span>
      )}
      {setup.step === 'downloading' && (
        <span className="flex items-center gap-2">
          Downloading the model…
          <span className="h-1 w-20 overflow-hidden rounded-full bg-hover">
            <span
              className="block h-full bg-accent transition-[width]"
              style={{ width: `${Math.round(setup.part * 100)}%` }}
            />
          </span>
          <span className="num text-muted">{Math.round(setup.part * 100)} %</span>
        </span>
      )}
      {setup.step === 'ready' && (
        <span>
          <span className="text-success">Ready.</span> Press <kbd className="text-faint">{keyLabel('⌘⇧D')}</kbd> to
          dictate.
        </span>
      )}
      {setup.step === 'failed' && <span className="min-w-0 truncate text-warning">{setup.error}</span>}
      {(setup.step === 'ask' || setup.step === 'failed') && (
        <Button className="ml-1 shrink-0" onClick={() => void setupDictation()}>
          {setup.step === 'ask' ? 'Set up' : 'Retry'}
        </Button>
      )}
      {!busy && (
        <IconButton label="Dismiss" size="sm" className="shrink-0" onClick={dismissDictationSetup}>
          <XIcon className="size-3.5!" />
        </IconButton>
      )}
    </div>
  );
}

const WIDTH = 120;
const HEIGHT = 20;
const BAR = 2;
const GAP = 1;

/**
 * The microphone's loudness as bars, newest on the right, drawn each frame from `dictationLevels`. Under reduced
 * motion, one quiet meter that follows the level a few times a second.
 */
function Waveform() {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const element = canvas.current;
    const context = element?.getContext('2d');
    if (!element || !context) return undefined;
    const ratio = window.devicePixelRatio || 1;
    element.width = WIDTH * ratio;
    element.height = HEIGHT * ratio;
    context.scale(ratio, ratio);
    const style = getComputedStyle(element);
    const ink = style.getPropertyValue('--color-danger').trim() || 'currentColor';
    const track = style.getPropertyValue('--color-border-strong').trim() || 'transparent';
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let frame = 0;
    let timer = 0;
    const draw = () => {
      const levels = dictationLevels();
      context.clearRect(0, 0, WIDTH, HEIGHT);
      if (still) {
        const level = levels.at(-1) ?? 0;
        context.fillStyle = track;
        context.fillRect(0, HEIGHT / 2 - 1.5, WIDTH, 3);
        context.fillStyle = ink;
        context.fillRect(0, HEIGHT / 2 - 1.5, Math.max(3, level * WIDTH), 3);
        return;
      }
      const count = Math.floor(WIDTH / (BAR + GAP));
      for (let i = 0; i < count; i++) {
        const level = levels[levels.length - count + i] ?? 0;
        const height = Math.max(2, level * HEIGHT);
        context.fillStyle = level > 0.02 ? ink : track;
        context.fillRect(i * (BAR + GAP), (HEIGHT - height) / 2, BAR, height);
      }
      frame = requestAnimationFrame(draw);
    };
    if (still) timer = window.setInterval(draw, 250);
    draw();
    return () => {
      cancelAnimationFrame(frame);
      window.clearInterval(timer);
    };
  }, []);
  return <canvas ref={canvas} aria-hidden className="h-5 w-[120px] shrink-0" />;
}
