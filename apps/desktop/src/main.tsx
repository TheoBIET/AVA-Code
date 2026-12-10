import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './App';
import { OverlayProvider } from './components/Overlay';
import { CompanionWindow } from './components/pets/CompanionWindow';
import { applyAppearance, watchSettings } from './lib/appearance';
import { guardExternalLinks } from './lib/externalLinks';

import './styles.css';

// Before the first paint, so the chosen theme shows at once.
applyAppearance();
watchSettings();
// Links off the app open in the system browser, never in the app's page.
guardExternalLinks();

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
    {companion ? (
      <CompanionWindow />
    ) : (
      <OverlayProvider>
        <App />
      </OverlayProvider>
    )}
  </StrictMode>,
);
