import { useSyncExternalStore } from 'react';

import { api, errorMessage } from './api';
import { levelOf, splitAtSilence } from './dictationChunks';

/** Settings: the whisper model and the language spoken (`auto` lets whisper guess). */
export const DICTATION_MODEL_KEY = 'dictation.model';
export const DICTATION_LANGUAGE_KEY = 'dictation.language';
/** A terminal listens for this event on its host to type the text. */
export const DICTATION_EVENT = 'ava-dictation';

const RATE = 16_000;

/** What setting dictation up is doing: asked, installing whisper.cpp, downloading the model, done or failed. */
export type DictationSetup =
  | { step: 'ask' }
  | { step: 'installing'; line: string | null }
  | { step: 'downloading'; part: number }
  | { step: 'ready' }
  | { step: 'failed'; error: string };

/** What dictation still needs on this Mac: whisper.cpp, and the chosen model (its id and size) when not downloaded. */
export type DictationMissing = { program: boolean; model: { id: string; sizeMb: number } | null };

export type DictationState =
  | { phase: 'idle' }
  | { phase: 'listening' }
  | { phase: 'transcribing'; piece?: number; pieces?: number }
  | { phase: 'error'; error: string }
  | { phase: 'setup'; setup: DictationSetup; missing: DictationMissing };

let state: DictationState = { phase: 'idle' };
const listeners = new Set<() => void>();
function set(next: DictationState) {
  state = next;
  for (const listener of listeners) listener();
}

window.addEventListener('ava-dictation-clear', () => {
  if (state.phase === 'error' || (state.phase === 'setup' && state.setup.step === 'ready')) set({ phase: 'idle' });
});

export function useDictation(): DictationState {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => state,
  );
}

type Recording = {
  stream: MediaStream;
  context: AudioContext;
  chunks: Float32Array[];
  target: Element | null;
  sampler: number;
};
let recording: Recording | null = null;

/** The microphone's loudness lately, 0 to 1, oldest first: the waveform while listening. */
const LEVELS = 48;
let levels: number[] = [];
/** The recent levels, read on each frame by whatever draws them (no React render per frame). */
export const dictationLevels = (): readonly number[] => levels;

/** When the shortcut started listening: held past HOLD, letting go of it stops (push to talk). */
let pressedAt: number | null = null;
const HOLD = 450;

/** Starts listening, or stops and types what was said where the focus was. */
export function toggleDictation(byKey = false): void {
  if (recording) {
    pressedAt = null;
    void finish(recording);
  } else if (state.phase === 'setup' && state.setup.step !== 'ready') {
    // The set-up pill is up: the shortcut puts it away, unless it is working.
    if (state.setup.step === 'ask' || state.setup.step === 'failed') set({ phase: 'idle' });
  } else if (state.phase !== 'transcribing') {
    pressedAt = byKey ? Date.now() : null;
    void start();
  }
}

// A tap toggles; a long press talks until the keys come up.
window.addEventListener('keyup', (event) => {
  if (pressedAt === null || !recording) return;
  if (!['d', 'D', 'Meta', 'Control', 'Shift'].includes(event.key)) return;
  if (Date.now() - pressedAt >= HOLD) toggleDictation();
  else pressedAt = null;
});

/** The model picked in Settings › Dictation, and the language. */
async function choices(): Promise<{ model: string; language: string }> {
  const values = (await api.settingsFile()).values;
  const model = typeof values[DICTATION_MODEL_KEY] === 'string' ? values[DICTATION_MODEL_KEY] : 'base';
  const language = typeof values[DICTATION_LANGUAGE_KEY] === 'string' ? values[DICTATION_LANGUAGE_KEY] : 'auto';
  return { model, language };
}

/** Whether whisper.cpp and the model were found: asked once, then trusted until a transcription says otherwise. */
let installed = false;

/** What dictation still needs, or null when it can run. */
export async function dictationMissing(): Promise<DictationMissing | null> {
  const [status, { model }] = await Promise.all([api.sttStatus(), choices()]);
  const chosen = status.models.find((m) => m.id === model) ?? status.models[0];
  const missing: DictationMissing = {
    program: !status.program,
    model: chosen && !chosen.downloaded ? { id: chosen.id, sizeMb: chosen.sizeMb } : null,
  };
  return missing.program || missing.model ? missing : null;
}

/** Shows the set-up pill: what is missing, and a Set up button. */
function askSetup(missing: DictationMissing) {
  set({ phase: 'setup', setup: { step: 'ask' }, missing });
}

let settingUp: Promise<boolean> | null = null;

/**
 * Sets dictation up in one go: whisper.cpp from Homebrew (here, not in Terminal), then the chosen model, with their
 * progress in the pill. Resolves to whether it worked. Settings › Dictation runs the same.
 */
export function setupDictation(): Promise<boolean> {
  settingUp ??= (async () => {
    let missing: DictationMissing | null = null;
    try {
      missing = await dictationMissing();
      if (!missing) {
        installed = true;
        set({ phase: 'setup', setup: { step: 'ready' }, missing: { program: false, model: null } });
        return true;
      }
      const shown = missing;
      if (shown.program) {
        set({ phase: 'setup', setup: { step: 'installing', line: null }, missing: shown });
        await api.sttSetupWhisper((line) =>
          set({ phase: 'setup', setup: { step: 'installing', line }, missing: shown }),
        );
      }
      const model = shown.model;
      if (model) {
        set({ phase: 'setup', setup: { step: 'downloading', part: 0 }, missing: shown });
        await api.sttDownload(model.id, (done, total) =>
          set({ phase: 'setup', setup: { step: 'downloading', part: total ? done / total : 0 }, missing: shown }),
        );
      }
      installed = true;
      set({ phase: 'setup', setup: { step: 'ready' }, missing: shown });
      return true;
    } catch (e) {
      set({
        phase: 'setup',
        setup: { step: 'failed', error: errorMessage(e) },
        missing: missing ?? { program: true, model: null },
      });
      return false;
    } finally {
      settingUp = null;
    }
  })();
  return settingUp;
}

/** Puts the set-up pill away. */
export function dismissDictationSetup() {
  if (state.phase === 'setup' && state.setup.step !== 'installing' && state.setup.step !== 'downloading')
    set({ phase: 'idle' });
}

async function start() {
  const target = document.activeElement;
  if (!installed) {
    try {
      const missing = await dictationMissing();
      if (missing) {
        askSetup(missing);
        return;
      }
      installed = true;
    } catch {
      // The check failed (no backend answer): try to record anyway; the transcription says what is wrong.
    }
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true } });
    const context = new AudioContext({ sampleRate: RATE });
    const source = context.createMediaStreamSource(stream);
    // ScriptProcessor is deprecated but needs no worklet file; it only collects the samples.
    const processor = context.createScriptProcessor(4096, 1, 1);
    const chunks: Float32Array[] = [];
    processor.onaudioprocess = (event) => chunks.push(new Float32Array(event.inputBuffer.getChannelData(0)));
    source.connect(processor);
    processor.connect(context.destination);
    // The waveform: the loudness of the last few milliseconds, sampled twenty times a second.
    const analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    source.connect(analyser);
    const frame = new Float32Array(analyser.fftSize);
    levels = [];
    const sampler = window.setInterval(() => {
      analyser.getFloatTimeDomainData(frame);
      levels = [...levels.slice(-(LEVELS - 1)), levelOf(frame)];
    }, 50);
    recording = { stream, context, chunks, target, sampler };
    set({ phase: 'listening' });
  } catch (e) {
    set({ phase: 'error', error: `The microphone is not available: ${errorMessage(e)}` });
  }
}

async function finish(done: Recording) {
  recording = null;
  window.clearInterval(done.sampler);
  levels = [];
  for (const track of done.stream.getTracks()) track.stop();
  await done.context.close();
  const samples = join(done.chunks);
  if (samples.length < RATE / 4) {
    set({ phase: 'idle' });
    return;
  }
  // No limit on how long one speaks: a long recording goes to whisper in pieces of five minutes at most.
  const pieces = splitAtSilence(samples, RATE);
  set({ phase: 'transcribing', ...(pieces.length > 1 ? { piece: 1, pieces: pieces.length } : {}) });
  try {
    const { model, language } = await choices();
    const said: string[] = [];
    for (const [i, piece] of pieces.entries()) {
      if (pieces.length > 1) set({ phase: 'transcribing', piece: i + 1, pieces: pieces.length });
      const text = await api.sttTranscribe(model, language, wavBase64(piece));
      if (text) said.push(text);
    }
    const text = said.join(' ');
    if (text) insert(done.target, text);
    set({ phase: 'idle' });
  } catch (e) {
    const message = errorMessage(e);
    // whisper.cpp or the model went missing since: offer to set it up again.
    if (/not installed|speech model first/i.test(message)) {
      installed = false;
      const missing = await dictationMissing().catch(() => null);
      if (missing) {
        askSetup(missing);
        return;
      }
    }
    set({ phase: 'error', error: message });
  }
}

/** Types the text where the focus was: a terminal, an editor, a field. */
function insert(target: Element | null, text: string) {
  if (target instanceof HTMLElement && target.isConnected) {
    const terminal = target.closest('.xterm')?.parentElement;
    if (terminal) {
      terminal.dispatchEvent(new CustomEvent(DICTATION_EVENT, { detail: text }));
      return;
    }
    target.focus();
    // oxlint-disable-next-line typescript/no-deprecated -- the one call that types into inputs, CodeMirror and Tiptap alike
    if (document.execCommand('insertText', false, text)) return;
  }
  void navigator.clipboard.writeText(text);
  set({ phase: 'error', error: 'No text field had the focus: the text is in the clipboard.' });
}

function join(chunks: Float32Array[]): Float32Array {
  const out = new Float32Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

/** 16-bit PCM WAV, mono, at RATE, as base64. */
function wavBase64(samples: Float32Array): string {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const text = (at: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(at + i, s.charCodeAt(i));
  };
  text(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, RATE, true);
  view.setUint32(28, RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  samples.forEach((s, i) => view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, s)) * 0x7fff, true));
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
