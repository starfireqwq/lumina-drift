import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { Check, Download, HardDrive, RefreshCw, Save, Share, SquarePlus, X } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { backupReminder, isBackupDue, type BackupPace } from '../services/backupReminder';
import { OfflineSessionStore } from '../services/offlineStore';
import { webAppStore, type WebAppFiles } from '../services/webAppStore';
import { saferCanvasSize } from '../utils/canvasDeviceLimit';
import { isAppleTouchDevice, isFixedWebApp, isStandalone } from '../utils/webApp';
import { formatLastSeen } from '../utils/presenceFormat';
import { AtelierModal, modalButton } from './AtelierModal';

const HOME_HINT_KEY = 'lumina_home_screen_hint_v1';
const mb = (bytes: number) => `${(bytes / 1048576).toFixed(bytes < 10 * 1048576 ? 1 : 0)} MB`;

const useWebApp = () => useSyncExternalStore(webAppStore.subscribe, webAppStore.get, webAppStore.get);

/** null while the browser has not said yet */
function useKeepsData(): boolean | null {
  const [keeps, setKeeps] = useState<boolean | null>(null);
  useEffect(() => {
    let alive = true;
    void OfflineSessionStore.getStorageQuota().then((quota) => { if (alive) setKeeps(quota?.persisted ?? false); });
    return () => { alive = false; };
  }, []);
  return keeps;
}

function useBackupDue(canvasId: string | null | undefined): boolean {
  const keeps = useKeepsData();
  useSyncExternalStore(backupReminder.subscribe, backupReminder.get, backupReminder.get);
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => tick((n) => n + 1), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return keeps === false && Boolean(canvasId) && OfflineSessionStore.isOfflineCanvas(canvasId)
    && isBackupDue(backupReminder.state(canvasId!), backupReminder.pace, Date.now());
}

/**
 * A notice in the top bar. It takes the place of the member button (`children`), which has nobody to show when
 * painting alone: the bar keeps its width, so the canvas never moves under the pen
 */
export const WebAppChip: React.FC<{
  canvas: { id: string; title: string } | null | undefined;
  /** In a room there is no notice: changing the version would leave it, and the host keeps the file */
  inRoom: boolean;
  compact: boolean;
  onSave: () => void;
  children?: React.ReactNode;
}> = (props) => isFixedWebApp() ? <Chip {...props} /> : <>{props.children}</>;

const Chip: React.FC<React.ComponentProps<typeof WebAppChip>> = ({ canvas, inRoom, compact, onSave, children }) => {
  const { t } = useI18n();
  const w = t.webApp;
  const { updateReady, updating } = useWebApp();
  const due = useBackupDue(canvas?.id);
  const [open, setOpen] = useState<'update' | 'backup' | null>(null);
  const kind = inRoom ? null : due ? 'backup' : updateReady ? 'update' : null;
  const label = kind === 'backup' ? w.backupTitle : w.updateTitle;
  return (
    <>
      {!kind ? children : (
        <button type="button" data-testid={`web-app-chip-${kind}`} onClick={() => setOpen(kind)} title={label} aria-label={label}
          className={`flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-2 text-xs font-semibold transition ${kind === 'backup'
            ? 'border-amber-400/50 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
            : 'border-emerald-400/50 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25'}`}>
          {kind === 'backup' ? <Save className="h-4 w-4" /> : <RefreshCw className="h-4 w-4" />}
          {!compact && <span className="whitespace-nowrap">{label}</span>}
        </button>
      )}
      {open === 'update' && (
        <AtelierModal title={w.updateTitle} icon={<RefreshCw className="h-4 w-4 text-emerald-300" />} onClose={() => setOpen(null)}
          footer={<>
            <button type="button" className={modalButton.secondary} onClick={() => setOpen(null)}>{w.later}</button>
            <button type="button" data-testid="web-app-update-now" className={modalButton.primary} disabled={updating}
              onClick={() => void webAppStore.update().catch(() => setOpen(null))}>{updating ? w.updating : w.updateNow}</button>
          </>}>
          <p className="text-xs leading-relaxed text-neutral-300">{w.updateBody}</p>
        </AtelierModal>
      )}
      {open === 'backup' && canvas && (
        <AtelierModal title={w.backupTitle} icon={<Save className="h-4 w-4 text-amber-300" />} onClose={() => setOpen(null)}
          footer={<>
            <button type="button" data-testid="web-app-backup-later" className={modalButton.secondary}
              onClick={() => { backupReminder.later(canvas.id); setOpen(null); }}>{w.backupLater}</button>
            <button type="button" data-testid="web-app-backup-now" className={modalButton.primary}
              onClick={() => { setOpen(null); onSave(); }}><Save className="h-3.5 w-3.5" />{w.backupNow}</button>
          </>}>
          <p className="text-xs leading-relaxed text-neutral-300">
            {w.backupBody.replace('{title}', canvas.title).replace('{n}', String(backupReminder.state(canvas.id)?.edits ?? 0))}
          </p>
        </AtelierModal>
      )}
    </>
  );
};

/** On the home page: a newer version, and how to put the app on an iPhone's or iPad's home screen */
export const WebAppHomeCards: React.FC = () => isFixedWebApp() ? <HomeCards /> : null;

const HomeCards: React.FC = () => {
  const { t } = useI18n();
  const w = t.webApp;
  const { updateReady, updating } = useWebApp();
  const [hint, setHint] = useState(() => isAppleTouchDevice() && !isStandalone() && localStorage.getItem(HOME_HINT_KEY) !== 'seen');
  const card = 'flex items-start gap-3 rounded-2xl border p-3 text-xs';
  return (
    <>
      {updateReady && (
        <section data-testid="web-app-update-card" className={`${card} items-center border-emerald-500/40 bg-emerald-500/10`}>
          <RefreshCw className="h-4 w-4 shrink-0 text-emerald-300" aria-hidden="true" />
          <span className="min-w-0 flex-1 font-semibold text-emerald-100">{w.updateTitle}</span>
          <button type="button" data-testid="web-app-update-home" className={modalButton.primary} disabled={updating}
            onClick={() => void webAppStore.update().catch(() => {})}>{updating ? w.updating : w.updateNow}</button>
        </section>
      )}
      {hint && (
        <section data-testid="web-app-home-hint" className={`${card} border-indigo-500/40 bg-indigo-500/10`}>
          <SquarePlus className="mt-0.5 h-4 w-4 shrink-0 text-indigo-300" aria-hidden="true" />
          <div className="min-w-0 flex-1 space-y-1 leading-relaxed text-neutral-200">
            <p className="font-semibold text-white">{w.homeTitle}</p>
            <p><Share className="mr-1 inline h-3.5 w-3.5 align-[-2px]" aria-hidden="true" />{w.homeBody}</p>
            <p className="text-neutral-400">{w.homeSeparate}</p>
          </div>
          <button type="button" data-testid="web-app-home-hint-close" aria-label={t.common.close}
            onClick={() => { localStorage.setItem(HOME_HINT_KEY, 'seen'); setHint(false); }}
            className="-mr-1 -mt-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-neutral-400 hover:bg-neutral-800 hover:text-white">
            <X className="h-4 w-4" />
          </button>
        </section>
      )}
    </>
  );
};

/** When a canvas was last written to a file, on its card */
export const BackupNote: React.FC<{ canvasId: string }> = ({ canvasId }) => isFixedWebApp() ? <Note canvasId={canvasId} /> : null;

const Note: React.FC<{ canvasId: string }> = ({ canvasId }) => {
  const { t } = useI18n();
  useSyncExternalStore(backupReminder.subscribe, backupReminder.get, backupReminder.get);
  const state = backupReminder.state(canvasId);
  const waiting = !state?.at || state.edits > 0;
  return (
    <span data-testid="backup-note" className={`block text-[11px] ${waiting ? 'text-amber-300' : 'text-neutral-400'}`}>
      {state?.at ? t.webApp.backupAt.replace('{time}', formatLastSeen(state.at, Date.now(), t)) : t.webApp.backupNever}
    </span>
  );
};

/** Under the size fields: too large for a browser on a phone or tablet, with a size that is not */
export const CanvasSizeNote: React.FC<{ width: number; height: number; onUse: (width: number, height: number) => void }> = ({ width, height, onUse }) => {
  const { t } = useI18n();
  const safer = saferCanvasSize(width, height);
  if (!safer) return null;
  return (
    <div data-testid="canvas-size-note" className="space-y-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-2.5 text-[11px] leading-relaxed text-amber-100">
      <p>{t.webApp.bigBody}</p>
      <button type="button" onClick={() => onUse(safer.width, safer.height)}
        className="min-h-8 rounded-lg border border-amber-400/50 px-2.5 py-1 font-semibold transition hover:bg-amber-500/20">
        {t.webApp.bigSmaller.replace('{w}', String(safer.width)).replace('{h}', String(safer.height))}
      </button>
    </div>
  );
};

export const WebAppSettings: React.FC<{ version: string }> = ({ version }) => {
  const { t } = useI18n();
  const w = t.webApp;
  const { offlineReady, updateReady, updating } = useWebApp();
  const [check, setCheck] = useState<'busy' | 'latest' | 'found' | 'failed' | null>(null);
  const keeps = useKeepsData();
  const [files, setFiles] = useState<WebAppFiles | null>(null);
  const [usage, setUsage] = useState<number | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const [pace, setPace] = useState<BackupPace>(backupReminder.pace);
  const look = async () => {
    setFiles(await webAppStore.files());
    setUsage((await OfflineSessionStore.getStorageQuota())?.usage ?? null);
  };
  useEffect(() => { void look(); }, [offlineReady]);

  const download = async () => {
    setFailed(false);
    setProgress(0);
    const ok = await webAppStore.downloadAll((done, total) => setProgress(total ? Math.min(100, Math.floor((done / total) * 100)) : 100));
    setProgress(null);
    setFailed(!ok);
    await look();
  };
  const paces: Array<[BackupPace, string]> = [['often', w.paceOften], ['normal', w.paceNormal], ['rare', w.paceRare], ['off', w.paceOff]];
  return (
    <div className="space-y-3 rounded-xl border border-neutral-800 bg-neutral-900/60 p-3 text-xs text-neutral-300">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span>{t.updateNotice.currentVersion.replace('{version}', `v${version}`)}</span>
        {!updateReady && (
          <button type="button" data-testid="settings-check-update-btn" disabled={check === 'busy'}
            onClick={() => { setCheck('busy'); void webAppStore.check().then(setCheck); }}
            className="inline-flex min-h-8 items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 font-semibold text-white transition hover:bg-indigo-500 disabled:opacity-60">
            <RefreshCw className="h-3.5 w-3.5" />{check === 'busy' ? t.updateNotice.checking : t.updateNotice.checkNow}
          </button>
        )}
      </div>
      {updateReady ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span role="status" className="text-emerald-300">{w.updateTitle}</span>
          <button type="button" data-testid="web-app-update-settings" className={modalButton.primary} disabled={updating}
            onClick={() => void webAppStore.update().catch(() => {})}>{updating ? w.updating : w.updateNow}</button>
        </div>
      ) : check && check !== 'busy' && (
        <p role="status" className={check === 'failed' ? 'text-rose-300' : 'text-emerald-300'}>
          {check === 'failed' ? t.updateNotice.checkFailed : check === 'found' ? w.fetching : t.updateNotice.upToDate}
        </p>
      )}
      <p data-testid="web-app-offline-state" className="flex items-center gap-1.5 text-neutral-200">
        {offlineReady ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <HardDrive className="h-3.5 w-3.5 text-neutral-400" />}
        {offlineReady ? w.offlineReady : w.offlineNotYet}
      </p>
      {files && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span>{w.filesSize.replace('{have}', mb(files.bytes - files.missingBytes)).replace('{all}', mb(files.bytes))}</span>
          {files.missingBytes > 0 ? (
            <button type="button" data-testid="web-app-download-all" disabled={progress !== null} onClick={() => void download()}
              className="inline-flex min-h-8 items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 font-semibold text-white transition hover:bg-indigo-500 disabled:opacity-60">
              <Download className="h-3.5 w-3.5" />
              {progress === null ? w.downloadAll.replace('{size}', mb(files.missingBytes)) : w.downloading.replace('{percent}', String(progress))}
            </button>
          ) : <span className="flex items-center gap-1 text-emerald-300"><Check className="h-3.5 w-3.5" />{w.downloaded}</span>}
        </div>
      )}
      {failed && <p role="alert" className="text-rose-300">{w.downloadFailed}</p>}
      {usage !== null && <p className="text-neutral-400">{w.spaceUsed.replace('{size}', mb(usage))}</p>}
      <div className="space-y-1.5 border-t border-neutral-800 pt-3">
        <p className="font-semibold text-neutral-200">{w.pace}</p>
        <div role="group" aria-label={w.pace} className="flex flex-wrap gap-1.5">
          {paces.map(([id, label]) => (
            <button key={id} type="button" aria-pressed={pace === id} onClick={() => { backupReminder.pace = id; setPace(id); }}
              className={`min-h-8 rounded-lg border px-2.5 py-1 transition ${pace === id ? 'border-indigo-400 bg-indigo-600 text-white' : 'border-neutral-700 text-neutral-300 hover:bg-neutral-800'}`}>
              {label}
            </button>
          ))}
        </div>
        {keeps !== null && <p className={keeps ? 'text-emerald-300' : 'text-amber-300'}>{keeps ? w.keeps : w.keepsNot}</p>}
      </div>
    </div>
  );
};
