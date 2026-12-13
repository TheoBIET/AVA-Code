import { MicrophoneIcon } from '@getnothing/icons';
import { useEffect } from 'react';

import { useDictation } from '@/lib/dictation';
import { keyLabel, MACHINE } from '@/lib/platform';

/** A pill at the bottom while dictating: listening, then transcribing; an error shows a moment. */
export function DictationIndicator() {
  const dictation = useDictation();
  useEffect(() => {
    if (dictation.phase !== 'error') return undefined;
    const timer = window.setTimeout(() => window.dispatchEvent(new Event('ava-dictation-clear')), 5000);
    return () => window.clearTimeout(timer);
  }, [dictation]);
  if (dictation.phase === 'idle') return null;
  return (
    <div
      role="status"
      data-covers-browser
      className="pointer-events-none fixed bottom-10 left-1/2 z-50 flex -translate-x-1/2 animate-pop items-center gap-2 rounded-full border border-border-strong bg-panel px-3.5 py-2 text-[13px] text-foreground shadow-[0_8px_24px_rgb(0_0_0/0.25)]"
    >
      {dictation.phase === 'listening' && (
        <>
          <span className="relative flex size-2">
            <span className="absolute inset-0 animate-ping rounded-full bg-danger/60" />
            <span className="relative size-2 rounded-full bg-danger" />
          </span>
          Listening… <kbd className="text-faint">{keyLabel('⌘⇧D')}</kbd> to stop
        </>
      )}
      {dictation.phase === 'transcribing' && (
        <>
          <MicrophoneIcon className="size-3.5 animate-pulse text-accent" aria-hidden />
          Transcribing on this {MACHINE}…
        </>
      )}
      {dictation.phase === 'error' && <span className="text-warning">{dictation.error}</span>}
    </div>
  );
}
