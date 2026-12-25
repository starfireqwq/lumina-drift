import React, { useEffect, useState } from 'react';
import { Download, ExternalLink, Sparkles, X } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { isFixedWebApp } from '../utils/webApp';
import {
  getSkippedUpdateVersion,
  getUpdateDesktopBridge,
  setSkippedUpdateVersion,
  startPeriodicUpdateChecks,
  subscribeUpdateCheck,
  type UpdateCheckResult,
  type UpdatePlatformTarget,
} from '../services/updateChecker';

const NOTIFIED_VERSION_KEY = 'lumina_update_notified_version_v1';
const requestedNotificationVersions = new Set<string>();

function notifyInBackground(result: UpdateCheckResult, latestVersion: string, title: string): void {
  // The desktop main process shows it only while the window is in the background (minimized / unfocused)
  if (!result.release) return;
  const desktop = getUpdateDesktopBridge();
  if (!desktop?.showUpdateNotification || requestedNotificationVersions.has(latestVersion)) return;
  try {
    if (window.localStorage.getItem(NOTIFIED_VERSION_KEY) === latestVersion) return;
  } catch {
    // The in-memory set still deduplicates notifications when storage is unavailable.
  }

  requestedNotificationVersions.add(latestVersion);
  void desktop.showUpdateNotification({
    title,
    body: `v${result.currentVersion} → v${latestVersion}`,
    releaseUrl: result.release.releaseUrl,
  }).then((shown) => {
    // Not shown (window in front): a later check while the app is in the background may still notify
    if (!shown) requestedNotificationVersions.delete(latestVersion);
    else window.localStorage.setItem(NOTIFIED_VERSION_KEY, latestVersion);
  }).catch(() => {
    requestedNotificationVersions.delete(latestVersion);
    // The banner remains available if the system notification or storage fails.
  });
}

function platformBadgeLabel(platform: UpdatePlatformTarget, labels: {
  platformWin: string;
  platformMacArm: string;
  platformMacIntel: string;
  platformLinux: string;
  platformAndroid: string;
  platformWeb: string;
}): string {
  switch (platform) {
    case 'windows-setup':
    case 'windows-portable':
      return labels.platformWin;
    case 'macos-arm64':
      return labels.platformMacArm;
    case 'macos-x64':
      return labels.platformMacIntel;
    case 'linux-appimage':
    case 'linux-deb':
      return labels.platformLinux;
    case 'android-apk':
      return labels.platformAndroid;
    case 'web-zip':
      return labels.platformWeb;
  }
}

/** The web app at its fixed address updates itself (WebAppNotes) */
export const UpdateNoticeBanner: React.FC = () => isFixedWebApp() ? null : <ReleaseBanner />;

const ReleaseBanner: React.FC = () => {
  const { t, language } = useI18n();
  const up = t.updateNotice;
  const [result, setResult] = useState<UpdateCheckResult | null>(null);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => (
    subscribeUpdateCheck((res) => {
      if (res.status === 'update-available' && res.latestVersion) {
        const skipped = getSkippedUpdateVersion();
        if (skipped !== res.latestVersion) {
          setResult(res);
          setDismissed(false);
          notifyInBackground(res, res.latestVersion, up.newVersionTitle);
        }
      }
    })
  ), [up.newVersionTitle]);

  useEffect(startPeriodicUpdateChecks, []);

  if (dismissed || !result || result.status !== 'update-available' || !result.release || !result.latestVersion) {
    return null;
  }

  const downloadHref = result.recommendedAsset?.downloadUrl ?? result.release.releaseUrl;
  const notes = result.release.localized?.[language];
  const highlights = notes?.highlights ?? result.release.highlights;
  const platformLabel = platformBadgeLabel(result.platform, up);

  const handleSkipVersion = () => {
    setSkippedUpdateVersion(result.latestVersion);
    setDismissed(true);
  };

  return (
    <aside
      data-testid="update-notice-banner"
      role="status"
      aria-live="polite"
      className="fixed bottom-4 right-4 z-50 w-80 max-w-[calc(100vw-2rem)] rounded-2xl border border-indigo-400/35 bg-neutral-950/95 p-3.5 text-neutral-100 shadow-2xl backdrop-blur-xl"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-indigo-500/20 text-indigo-300 border border-indigo-400/30">
            <Sparkles className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <div className="truncate text-xs font-bold text-white">{up.newVersionTitle}</div>
            <div className="font-mono text-[11px] text-indigo-300">
              v{result.currentVersion} → v{result.latestVersion}
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setDismissed(true)}
          aria-label={up.remindLater}
          className="rounded-md p-1 text-neutral-400 hover:bg-white/10 hover:text-white"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {highlights.length > 0 && (
        <ul className="mt-2.5 space-y-1 border-t border-white/10 pt-2 text-[11px] text-neutral-300">
          {highlights.map((line, i) => (
            <li key={i} className="flex items-start gap-1.5 leading-snug">
              <span className="mt-1 h-1 w-1 shrink-0 rounded-full bg-indigo-400" />
              <span className="line-clamp-2">{line}</span>
            </li>
          ))}
        </ul>
      )}

      <div className="mt-3 flex flex-col gap-1.5">
        <a
          href={downloadHref}
          target="_blank"
          rel="noopener noreferrer"
          className="flex items-center justify-center gap-1.5 rounded-xl bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-indigo-500"
        >
          <Download className="h-3.5 w-3.5" />
          <span className="truncate">
            {up.downloadForPlatform.replace('{platform}', platformLabel)}
          </span>
          <ExternalLink className="h-3 w-3 shrink-0 opacity-80" />
        </a>

        <div className="flex items-center justify-between gap-2 text-[11px]">
          <a
            href={notes?.url ?? result.release.releaseUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-neutral-400 hover:text-indigo-300 underline-offset-2 hover:underline"
          >
            {up.viewReleaseNotes}
          </a>
          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="update-skip-version-btn"
              onClick={handleSkipVersion}
              className="text-neutral-400 hover:text-neutral-200"
            >
              {up.skipThisVersion}
            </button>
            <button
              type="button"
              onClick={() => setDismissed(true)}
              className="text-neutral-400 hover:text-neutral-200"
            >
              {up.remindLater}
            </button>
          </div>
        </div>
      </div>
    </aside>
  );
};
