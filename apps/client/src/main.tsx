import './utils/enginePolyfills';
import './utils/uuidPolyfill';
import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { ThemePictureEditorHost } from './components/ThemePictureEditor';
import { AuthProvider } from './context/AuthContext';
import { SocketProvider } from './context/SocketContext';
import { I18nProvider } from './context/I18nContext';
import { ErrorBoundary } from './components/ErrorBoundary';
import './index.css';
import { applyTheme, applyUiFontPreset, loadUiFontPreset, loadSurfaceStyle, loadThemeSettings } from './theme/themes';
import { applyMotionMode } from './theme/motion';
import { applyUiScale } from './theme/uiScale';
import { preloadInitialLocale } from './locales';
import { ApiService } from './services/api';
import { OfflineSessionStore } from './services/offlineStore';
import { watchProblems } from './services/diagnostics';
import { webAppStore } from './services/webAppStore';
import { sharedRoomFromLocation, sharedServerFromLocation } from './utils/serverLinks';

watchProblems();

// Before the first paint, so the saved theme, surface style, motion mode, and interface size never flash the defaults
const savedTheme = loadThemeSettings();
const savedSurface = loadSurfaceStyle();
applyTheme(savedTheme.id, savedTheme.custom, savedSurface);
applyUiScale();
applyUiFontPreset(loadUiFontPreset());
applyMotionMode();

// A fixed web portal link (?server=https://...&room=...) points this fixed-origin page at a remote server
// so browser localStorage + accountBridge ECDSA verification can auto-restore login across tunnel URL changes.
const portalServer = sharedServerFromLocation();
if (portalServer) {
  OfflineSessionStore.setSessionMode('collaborative');
  ApiService.setServerUrl(portalServer);
  if (typeof sessionStorage !== 'undefined') {
    sessionStorage.setItem('atelier_portal_entered', '1');
  }
  if (typeof window !== 'undefined' && window.history?.replaceState) {
    try {
      const cleaned = new URL(window.location.href);
      cleaned.searchParams.delete('server');
      window.history.replaceState(null, '', cleaned.toString());
    } catch {
      // ignore history API failures
    }
  }
} else if (sharedRoomFromLocation()) {
  // A direct hosted room link points to this origin, including when this browser last drew offline.
  OfflineSessionStore.setSessionMode('collaborative');
  ApiService.setServerUrl('');
}

async function bootstrap() {
  let initial: Awaited<ReturnType<typeof preloadInitialLocale>>;
  try {
    initial = await preloadInitialLocale();
  } catch (err) {
    console.error('[i18n] Failed to preload detected locale, falling back to en-US:', err);
    initial = await preloadInitialLocale('en-US');
  }

  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <ErrorBoundary>
        <I18nProvider initialLanguage={initial.language} initialTranslations={initial.t}>
          <AuthProvider>
            <SocketProvider>
              <App />
              <ThemePictureEditorHost />
            </SocketProvider>
          </AuthProvider>
        </I18nProvider>
      </ErrorBoundary>
    </React.StrictMode>
  );
}

void bootstrap().then(() => webAppStore.start());
