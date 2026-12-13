import DOMPurify from 'dompurify';
import { marked } from 'marked';
import { useEffect, useState } from 'react';

import { canUpdate, check, install, takeWhatsNew, updateOnLaunch, type WhatsNew } from '@/lib/updates';

import { SelectedAppIcon } from './AppIconImage';
import { Button } from './ui';

/** A slow network does not hold the app: past this, it opens and the status bar offers the update later. */
const CHECK_TIMEOUT = 4000;

type Step =
  | { step: 'checking' }
  | { step: 'downloading'; version: string; done: number; total: number | null }
  | { step: 'done' };

/**
 * At launch, as Discord does: a moment on AVA's logo while it looks for a newer version, which it then downloads,
 * installs and restarts into. Off in Settings, About (or `"updates.onLaunch": false` in settings.json). After an update,
 * the new version's notes show once.
 */
export function LaunchUpdate() {
  const [step, setStep] = useState<Step>(() => (canUpdate ? { step: 'checking' } : { step: 'done' }));
  const [whatsNew, setWhatsNew] = useState<WhatsNew | null>(() => takeWhatsNew());

  useEffect(() => {
    if (!canUpdate) return;
    // An object, so the check after the await reads its value then.
    const run = { settled: false };
    const finish = () => {
      run.settled = true;
      setStep({ step: 'done' });
    };
    const late = () => run.settled;
    const timer = window.setTimeout(finish, CHECK_TIMEOUT);
    void (async () => {
      try {
        if (!(await updateOnLaunch())) return finish();
        const update = await check();
        if (late()) return;
        window.clearTimeout(timer);
        if (!update) return finish();
        setStep({ step: 'downloading', version: update.version, done: 0, total: null });
        await install(update, (done, total) => setStep({ step: 'downloading', version: update.version, done, total }));
      } catch {
        // Offline, or the release is not there yet: the app opens as it is.
        window.clearTimeout(timer);
        finish();
      }
    })();
    return () => window.clearTimeout(timer);
  }, []);

  if (step.step !== 'done') {
    const percent =
      step.step === 'downloading' && step.total ? Math.min(100, Math.round((step.done / step.total) * 100)) : null;
    return (
      <div
        className="fixed inset-0 z-50 grid animate-enter place-items-center bg-window"
        data-tauri-drag-region
        data-covers-browser
      >
        <div className="flex w-64 flex-col items-center gap-5" data-tauri-drag-region>
          <SelectedAppIcon className="size-16" />
          <div className="flex w-full flex-col items-center gap-2.5">
            <span className="text-[13px] text-muted">
              {step.step === 'checking' ? 'Checking for updates…' : `Updating to ${step.version}…`}
            </span>
            <div className="h-1 w-full overflow-hidden rounded-full bg-active">
              {percent === null ? (
                <div className="h-full w-1/3 animate-[ava-slide_1.1s_ease-in-out_infinite] rounded-full bg-accent motion-reduce:animate-none" />
              ) : (
                <div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${percent}%` }} />
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (!whatsNew) return null;
  const html = DOMPurify.sanitize(marked.parse(whatsNew.notes || 'Bug fixes and improvements.', { async: false }));
  return (
    <div className="fixed inset-0 z-50 grid animate-enter place-items-center bg-black/40 p-8">
      <div
        role="dialog"
        aria-label={`What’s new in ${whatsNew.version}`}
        className="flex max-h-[80vh] w-full max-w-lg animate-pop flex-col overflow-hidden rounded-xl border border-border-strong bg-panel shadow-[0_16px_48px_rgb(0_0_0/0.3)]"
      >
        <header className="flex items-center gap-3 border-b border-border px-5 py-4">
          <SelectedAppIcon className="size-8" />
          <div className="flex flex-col">
            <h2 className="font-medium">What’s new</h2>
            <span className="text-xs text-muted">AVA Code {whatsNew.version}</span>
          </div>
        </header>
        <div className="readme min-h-0 flex-1 overflow-y-auto px-5 py-4" dangerouslySetInnerHTML={{ __html: html }} />
        <footer className="flex justify-end border-t border-border px-5 py-3">
          <Button variant="primary" onClick={() => setWhatsNew(null)} autoFocus>
            Got it
          </Button>
        </footer>
      </div>
    </div>
  );
}
