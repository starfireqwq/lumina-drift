import React, { useEffect, useMemo, useState } from 'react';
import { History, Loader2, RotateCcw } from 'lucide-react';
import { AtelierModal, modalButton } from './AtelierModal';
import { useI18n } from '../context/I18nContext';
import { getAutoSaveSettings } from '../services/autosaveSettings';

export interface AutoSaveVersionRow {
  fileName: string;
  stem: string;
  at: number;
  size: number;
  legacy: boolean;
}

interface Props {
  onClose: () => void;
  /** Opens the backup's bytes as a project (same path as opening a .lumina file) */
  onRestore: (data: Uint8Array, fileName: string) => void | Promise<void>;
}

/** Event any panel can send to open the restore window (App owns it, so it is never nested) */
export const OPEN_AUTOSAVE_RESTORE_EVENT = 'atelier:open-autosave-restore';

/** Backups grouped by picture (`<title>_<id>`), newest picture first, newest backup first inside */
export function groupAutoSaveVersions(rows: readonly AutoSaveVersionRow[]): Array<{ stem: string; title: string; versions: AutoSaveVersionRow[] }> {
  const groups = new Map<string, AutoSaveVersionRow[]>();
  for (const r of rows) {
    const list = groups.get(r.stem) ?? [];
    list.push(r);
    groups.set(r.stem, list);
  }
  return [...groups.entries()]
    .map(([stem, versions]) => ({
      stem,
      // `<title>_<id>`: the id is the last underscore part
      title: stem.includes('_') ? stem.slice(0, stem.lastIndexOf('_')) : stem,
      versions: [...versions].sort((a, b) => b.at - a.at),
    }))
    .sort((a, b) => (b.versions[0]?.at ?? 0) - (a.versions[0]?.at ?? 0));
}

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** P1「還原自動備份版本」: the newest five backups of each picture, one click opens one */
export const AutoSaveRestoreModal: React.FC<Props> = ({ onClose, onRestore }) => {
  const { t, language } = useI18n();
  const desktop = typeof window !== 'undefined' ? (window as any).atelierDesktop?.autosave : undefined;
  const [rows, setRows] = useState<AutoSaveVersionRow[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    if (!desktop?.listVersions) {
      setRows([]);
      return;
    }
    let alive = true;
    void desktop.listVersions({ directory: getAutoSaveSettings().directory || undefined }).then((res: { ok: boolean; versions: AutoSaveVersionRow[]; error?: string }) => {
      if (!alive) return;
      if (!res?.ok) setError(res?.error ?? 'error');
      setRows(res?.versions ?? []);
    }).catch((e: unknown) => {
      if (!alive) return;
      setError(e instanceof Error ? e.message : String(e));
      setRows([]);
    });
    return () => { alive = false; };
  }, [desktop]);

  const groups = useMemo(() => groupAutoSaveVersions(rows ?? []), [rows]);
  const fmt = useMemo(() => new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'medium' }), [language]);

  const restore = async (row: AutoSaveVersionRow) => {
    if (!desktop?.readVersion || busy) return;
    setBusy(row.fileName);
    try {
      const res = await desktop.readVersion({ directory: getAutoSaveSettings().directory || undefined, fileName: row.fileName });
      if (!res?.ok || !res.data) throw new Error(res?.error ?? 'read failed');
      onClose();
      await onRestore(res.data instanceof Uint8Array ? res.data : new Uint8Array(res.data), row.fileName);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <AtelierModal
      title={t.studioPlus.restoreTitle}
      subtitle={t.studioPlus.restoreSubtitle}
      icon={<History className="h-4 w-4" />}
      onClose={onClose}
      width="md"
      footer={<button type="button" className={modalButton.secondary} onClick={onClose}>{t.common.close}</button>}
    >
      <div className="space-y-3" data-testid="autosave-restore-modal">
        {rows === null && (
          <div className="flex items-center gap-2 text-xs text-neutral-400"><Loader2 className="h-4 w-4 animate-spin" />{t.studioPlus.restoreLoading}</div>
        )}
        {!desktop?.listVersions && <p className="text-xs text-neutral-400">{t.studioPlus.restoreDesktopOnly}</p>}
        {rows !== null && desktop?.listVersions && groups.length === 0 && (
          <p className="text-xs text-neutral-400" data-testid="autosave-restore-empty">{t.studioPlus.restoreEmpty}</p>
        )}
        {error && <p className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-200">{error}</p>}
        {groups.map((g) => (
          <section key={g.stem} className="space-y-1.5" data-testid="autosave-restore-group">
            <h3 className="truncate text-xs font-bold text-neutral-200" title={g.stem}>{g.title}</h3>
            <ul className="space-y-1">
              {g.versions.map((v, i) => (
                <li key={v.fileName} className="flex items-center gap-2 rounded-lg border border-neutral-800 bg-neutral-900/60 px-3 py-2">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs text-neutral-200">
                      {Number.isFinite(v.at) ? fmt.format(new Date(v.at)) : v.fileName}
                      {i === 0 && <span className="ml-2 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-bold text-emerald-300">{t.studioPlus.restoreLatest}</span>}
                    </div>
                    <div className="truncate text-[10px] text-neutral-500" title={v.fileName}>{formatSize(v.size)} · {v.fileName}</div>
                  </div>
                  <button type="button" data-testid="autosave-restore-btn" disabled={busy !== null} onClick={() => void restore(v)}
                    className="inline-flex shrink-0 items-center gap-1 rounded-md border border-neutral-700 px-2.5 py-1 text-[11px] text-neutral-200 hover:bg-neutral-800 disabled:opacity-50">
                    {busy === v.fileName ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RotateCcw className="h-3.5 w-3.5" />}
                    {t.studioPlus.restoreOpen}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </AtelierModal>
  );
};
