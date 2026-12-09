import { useSyncExternalStore } from 'react';

import { api, errorMessage } from './api';

/** Settings: the whisper model and the language spoken (`auto` lets whisper guess). */
export const DICTATION_MODEL_KEY = 'dictation.model';
export const DICTATION_LANGUAGE_KEY = 'dictation.language';
/** A terminal listens for this event on its host to type the text. */
export const DICTATION_EVENT = 'ava-dictation';

const RATE = 16_000;

export type DictationState =
  | { phase: 'idle' }
  | { phase: 'listening' | 'transcribing' }
  | { phase: 'error'; error: string };

let state: DictationState = { phase: 'idle' };
const listeners = new Set<() => void>();
function set(next: DictationState) {
  state = next;
  for (const listener of listeners) listener();
}

window.addEventListener('ava-dictation-clear', () => {
  if (state.phase === 'error') set({ phase: 'idle' });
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

type Recording = { stream: MediaStream; context: AudioContext; chunks: Float32Array[]; target: Element | null };
let recording: Recording | null = null;

/** When the shortcut started listening: held past HOLD, letting go of it stops (push to talk). */
let pressedAt: number | null = null;
const HOLD = 450;

/** Starts listening, or stops and types what was said where the focus was. */
export function toggleDictation(byKey = false): void {
  if (recording) {
    pressedAt = null;
    void finish(recording);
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

async function start() {
  const target = document.activeElement;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true } });
    const context = new AudioContext({ sampleRate: RATE });
    const source = context.createMediaStreamSource(stream);
    // ScriptProcessor is deprecated but needs no worklet file; fine for a few seconds of speech.
    const processor = context.createScriptProcessor(4096, 1, 1);
    const chunks: Float32Array[] = [];
    processor.onaudioprocess = (event) => chunks.push(new Float32Array(event.inputBuffer.getChannelData(0)));
    source.connect(processor);
    processor.connect(context.destination);
    recording = { stream, context, chunks, target };
    set({ phase: 'listening' });
  } catch (e) {
    set({ phase: 'error', error: `The microphone is not available: ${errorMessage(e)}` });
  }
}

async function finish(done: Recording) {
  recording = null;
  for (const track of done.stream.getTracks()) track.stop();
  await done.context.close();
  const samples = join(done.chunks);
  if (samples.length < RATE / 4) {
    set({ phase: 'idle' });
    return;
  }
  set({ phase: 'transcribing' });
  try {
    const values = (await api.settingsFile()).values;
    const model = typeof values[DICTATION_MODEL_KEY] === 'string' ? values[DICTATION_MODEL_KEY] : 'base';
    const language = typeof values[DICTATION_LANGUAGE_KEY] === 'string' ? values[DICTATION_LANGUAGE_KEY] : 'auto';
    const text = await api.sttTranscribe(model, language, wavBase64(samples));
    if (text) insert(done.target, text);
    set({ phase: 'idle' });
  } catch (e) {
    set({ phase: 'error', error: errorMessage(e) });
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
