import '@fontsource/orbitron/600.css';
import '@fontsource/orbitron/800.css';
import '@fontsource/orbitron/900.css';
import '@fontsource/exo-2/400.css';
import '@fontsource/exo-2/600.css';
import '@fontsource/exo-2/800.css';
import './styles/index.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { installAudioUnlock } from './audio/sfx';
import { captureInstallPrompt } from './ui/installPrompt';

// Register before anything else so Chromium's one-shot install event isn't missed.
captureInstallPrompt();
installAudioUnlock();

// Pointer vs keyboard hints ("Tap to start" vs "Press start").
const root = document.documentElement;
window.addEventListener('pointerdown', (e) => root.setAttribute('data-input', e.pointerType === 'mouse' ? 'mouse' : 'touch'), true);
window.addEventListener('keydown', () => root.setAttribute('data-input', 'keys'), true);
if (matchMedia('(pointer: coarse)').matches) root.setAttribute('data-input', 'touch');

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => undefined);
  });
}

function render() {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

// Dev-only YouTube fakes (`?mock-youtube`). `import.meta.env.DEV` is false in
// production builds, so this branch and the mock module are dropped entirely.
const mockYouTube = import.meta.env.DEV ? new URLSearchParams(location.search).get('mock-youtube') : null;
if (import.meta.env.DEV && mockYouTube !== null) {
  void import('./screens/youtube/devMock')
    .then((m) => m.installYouTubeMock(mockYouTube))
    .catch((err: unknown) => console.error('YouTube mock failed to load', err))
    .finally(render);
} else {
  render();
}
