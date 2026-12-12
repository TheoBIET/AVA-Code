import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import { OverlayProvider } from './components/Overlay';
import { CompanionWindow } from './components/pets/CompanionWindow';
import { logUiError } from './lib/api';
import { applyAppearance, watchSettings } from './lib/appearance';
import { guardExternalLinks } from './lib/externalLinks';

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
  const reason: unknown = event.reason;
  const detail = reason instanceof Error ? (reason.stack ?? reason.message) : String(reason);
  logUiError(`Unhandled rejection: ${detail}`);
});

const root = document.getElementById('root');
if (!root) throw new Error('missing #root element');

// The desktop pet's transparent window loads the same page: it draws only the pet, on nothing.
const companion = new URLSearchParams(window.location.search).get('window') === 'companion';
if (companion) {
  document.documentElement.style.background = 'transparent';
  document.body.style.background = 'transparent';
}

createRoot(root).render(
  <StrictMode>
    <ErrorBoundary label="AVA" root>
      {companion ? (
        <CompanionWindow />
      ) : (
        <OverlayProvider>
          <App />
        </OverlayProvider>
      )}
    </ErrorBoundary>
  </StrictMode>,
);
