import React, { useSyncExternalStore } from 'react';
import { Activity, HardDrive, History, Cpu, Loader2 } from 'lucide-react';
import { useI18n } from '../../context/I18nContext';
import {
  formatMegabytes,
  getPerformanceSettings,
  subscribePerformanceSettings,
} from '../../services/performanceSettings';
import {
  useWorkspaceMemoryStats,
  useWorkspaceSaveProgress,
} from './workspaceRuntimeStore';

export const PerformanceStatusBar: React.FC = React.memo(() => {
  const { t } = useI18n();
  const perfSettings = useSyncExternalStore(
    subscribePerformanceSettings,
    getPerformanceSettings,
    getPerformanceSettings,
  );
  const stats = useWorkspaceMemoryStats();
  const saveProgress = useWorkspaceSaveProgress();

  if (!perfSettings.showPerformanceStatusBar && !saveProgress.active) return null;

  const vramUsageRatio = stats.gpuVramBudgetBytes > 0 ? stats.gpuVramBytes / stats.gpuVramBudgetBytes : 0;
  const undoUsageRatio = stats.undoBudgetBytes > 0 ? stats.undoBytes / stats.undoBudgetBytes : 0;
  const storageText =
    stats.storageUsageBytes !== null && stats.storageQuotaBytes !== null
      ? `${formatMegabytes(stats.storageUsageBytes)} / ${formatMegabytes(stats.storageQuotaBytes)}`
      : '—';

  return (
    <div
      role="status"
      data-testid="performance-status-bar"
      aria-label={t.settings.perfStatusBarLabel}
      className="atelier-popover pointer-events-none absolute bottom-2 left-2 z-20 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-full border border-neutral-700/70 bg-neutral-950/85 px-3 py-1 text-[10px] font-mono tabular-nums text-neutral-200 shadow-lg backdrop-blur-md"
    >
      {saveProgress.active && (
        <span className="inline-flex items-center gap-1 text-indigo-300" data-testid="perf-bar-save-progress">
          <Loader2 className="h-3 w-3 animate-spin" />
          <span>{saveProgress.label || `${saveProgress.stage} ${saveProgress.percent}%`}</span>
        </span>
      )}
      {perfSettings.showPerformanceStatusBar && (
        <>
          <span className="inline-flex items-center gap-1" data-testid="perf-bar-vram">
            <Cpu className={`h-3 w-3 ${vramUsageRatio >= 0.85 ? 'text-amber-400' : 'text-indigo-400'}`} />
            <span className="text-neutral-400">{t.settings.perfVramShort}</span>
            <span>
              {formatMegabytes(stats.gpuVramBytes)}
              {stats.gpuVramBudgetBytes > 0 ? ` / ${formatMegabytes(stats.gpuVramBudgetBytes)}` : ''}
            </span>
          </span>
          <span className="inline-flex items-center gap-1" data-testid="perf-bar-undo">
            <History className={`h-3 w-3 ${undoUsageRatio >= 0.85 ? 'text-amber-400' : 'text-emerald-400'}`} />
            <span className="text-neutral-400">{t.settings.perfUndoShort}</span>
            <span>
              {formatMegabytes(stats.undoBytes)} / {formatMegabytes(stats.undoBudgetBytes)}
            </span>
          </span>
          <span className="inline-flex items-center gap-1" data-testid="perf-bar-storage">
            <HardDrive className={`h-3 w-3 ${stats.storageLowSpace ? 'text-rose-400' : 'text-sky-400'}`} />
            <span className="text-neutral-400">{t.settings.perfStorageShort}</span>
            <span>{storageText}</span>
          </span>
          <Activity className="hidden h-3 w-3 text-neutral-500 sm:inline-block" aria-hidden="true" />
        </>
      )}
    </div>
  );
});

PerformanceStatusBar.displayName = 'PerformanceStatusBar';
