import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './App';
import { OverlayProvider } from './components/Overlay';
import { applyAppearance, watchSettings } from './lib/appearance';

import './styles.css';

// Before the first paint, so the chosen theme shows at once.
applyAppearance();
watchSettings();

const root = document.getElementById('root');
if (!root) throw new Error('missing #root element');

createRoot(root).render(
  <StrictMode>
    <OverlayProvider>
      <App />
    </OverlayProvider>
  </StrictMode>,
);
