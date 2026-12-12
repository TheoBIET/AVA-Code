import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './App';
import { BotAvaProvider } from './components/ava/BotAva';
import { CompanionWindow } from './components/companion/CompanionWindow';
import { OverlayProvider } from './components/Overlay';
import { applyAppearance, watchSettings } from './lib/appearance';
import { guardExternalLinks } from './lib/externalLinks';
import { dismissLaunch } from './lib/launch';

import './styles.css';

// Before the first paint, so the chosen theme shows at once.
applyAppearance();
watchSettings();
// Links off the app open in the system browser, never in the app's page.
guardExternalLinks();

const root = document.getElementById('root');
if (!root) throw new Error('missing #root element');

// The desktop companion's transparent window loads the same page: it draws only the companion, on nothing
// (index.html leaves its ground out).
const companion = new URLSearchParams(window.location.search).get('window') === 'companion';
// The launch screen goes once the app has its projects (`App`), or after a while whatever happens.
window.setTimeout(dismissLaunch, 8000);

createRoot(root).render(
  <StrictMode>
    {companion ? (
      <CompanionWindow />
    ) : (
      <BotAvaProvider>
        <OverlayProvider>
          <App />
        </OverlayProvider>
      </BotAvaProvider>
    )}
  </StrictMode>,
);
