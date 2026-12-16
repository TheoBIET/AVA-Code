import { IconProvider } from '@getnothing/icons';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './App';
import { BotAvaProvider } from './components/ava/BotAva';
import { CompanionWindow } from './components/companion/CompanionWindow';
import { ErrorBoundary } from './components/ErrorBoundary';
import { OverlayProvider } from './components/Overlay';
import { PopoutWindow } from './components/PopoutWindow';
import { WindowControls } from './components/WindowControls';
import { logUiError } from './lib/api';
import { applyAppearance, watchSettings } from './lib/appearance';
import { guardExternalLinks } from './lib/externalLinks';
import { ICON_DEFAULTS } from './lib/icons';
import { dismissLaunch } from './lib/launch';
import { popoutPageLabel } from './lib/popout';

import './styles.css';

// Before the first paint, so the chosen theme shows at once.
applyAppearance();
watchSettings();
// Links off the app open in the system browser, never in the app's page.
guardExternalLinks();
// Errors no render catches (an event handler, a timer, a promise no one awaited) go to AVA's log file too.
window.addEventListener('error', (event) => {
  const where = event.filename ? ` (${event.filename}:${event.lineno}:${event.colno})` : '';
  const error: unknown = event.error;
  const stack = error instanceof Error && error.stack ? `\n${error.stack}` : '';
  logUiError(`Uncaught error: ${event.message}${where}${stack}`);
});
window.addEventListener('unhandledrejection', (event) => {
  logUiError(`Unhandled rejection: ${describe(event.reason as unknown)}`);
});

/** A rejection's reason in words: Tauri rejects with plain objects (a command's error), written out as JSON. */
function describe(reason: unknown): string {
  if (reason instanceof Error) return reason.stack ?? reason.message;
  if (typeof reason !== 'object' || reason === null) return String(reason);
  try {
    return JSON.stringify(reason);
  } catch {
    return Object.prototype.toString.call(reason);
  }
}

const root = document.getElementById('root');
if (!root) throw new Error('missing #root element');

// The desktop companion's transparent window loads the same page: it draws only the companion, on nothing
// (index.html leaves its ground out).
const companion = new URLSearchParams(window.location.search).get('window') === 'companion';
// A pop-out window (a session or a chat on its own) loads the same page too: it draws only that pane.
const popout = popoutPageLabel();
// The launch screen goes once the app has its projects (`App`), or after a while whatever happens.
window.setTimeout(dismissLaunch, 8000);

createRoot(root).render(
  <StrictMode>
    <IconProvider {...ICON_DEFAULTS}>
      <ErrorBoundary label="AVA" root>
        {companion && <CompanionWindow />}
        {popout && (
          <BotAvaProvider>
            <OverlayProvider>
              <PopoutWindow label={popout} />
            </OverlayProvider>
          </BotAvaProvider>
        )}
        {!companion && !popout && (
          <BotAvaProvider>
            <OverlayProvider>
              <App />
            </OverlayProvider>
          </BotAvaProvider>
        )}
      </ErrorBoundary>
      {/* Windows' caption buttons, outside the boundary: a crashed page can still be closed. */}
      {!companion && <WindowControls />}
    </IconProvider>
  </StrictMode>,
);
