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

// Dev-only YouTube / stems fakes (`?mock-youtube`, `?mock-stems`). `import.meta.env.DEV` is false
// in production builds, so this branch and the mock modules are dropped entirely.
const devParams = import.meta.env.DEV ? new URLSearchParams(location.search) : null;
const mockYouTube = devParams?.get('mock-youtube') ?? null;
const mockStems = devParams?.get('mock-stems') ?? null;
if (import.meta.env.DEV && (mockYouTube !== null || mockStems !== null)) {
  void Promise.all([
    mockYouTube !== null ? import('./screens/youtube/devMock').then((m) => m.installYouTubeMock(mockYouTube)) : null,
    mockStems !== null ? import('./screens/stems/devStemsMock').then((m) => m.installStemsMock(mockStems)) : null,
  ])
    .catch((err: unknown) => console.error('Dev mock failed to load', err))
    .finally(render);
} else {
  render();
}
