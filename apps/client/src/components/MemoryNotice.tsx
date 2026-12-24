import React, { useEffect, useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { MemoryAlarm, memoryLevel, sampleMemory, type MemoryLevel } from '../services/memoryWatch';
import {
  LUMINA_MEMORY_PRESSURE_EVENT,
  dispatchMemoryPressure,
  formatMegabytes,
  getMemoryTelemetrySnapshot,
  publishMemoryTelemetry,
  type MemoryPressureEventDetail,
} from '../services/performanceSettings';

const CHECK_EVERY = 5000;

/** Says that memory is running out while there is still time to save, and what can be done about it */
export const MemoryNotice: React.FC<{ onSave: () => void }> = ({ onSave }) => {
  const { t } = useI18n();
  const s = t.settings;
  const [notice, setNotice] = useState<{ level: Exclude<MemoryLevel, 'ok'>; free: number | null } | null>(null);

  useEffect(() => {
    const alarm = new MemoryAlarm();
    let stopped = false;
    const tell = (level: MemoryLevel, free: number | null) => {
      const say = alarm.next(level, performance.now());
      if (!say || stopped) return;
      // Caches come back by themselves when needed; undo steps do not, so those wait for the painter
      dispatchMemoryPressure({ trimHistory: false, source: 'memory-watch' });
      // With plenty left on the computer it is this window's own limit that is near
      setNotice({ level: say, free: free !== null && free < 2 * 1024 ** 3 ? free : null });
    };
    const check = async () => {
      if (document.hidden) return;
      const known = getMemoryTelemetrySnapshot();
      const sample = await sampleMemory(known.gpuVramBytes + known.undoBytes + known.cacheBytes);
      if (stopped) return;
      publishMemoryTelemetry({ processBytes: sample.processBytes, systemFreeBytes: sample.systemFreeBytes });
      tell(memoryLevel(sample), sample.systemFreeBytes);
    };
    // The phone says so itself, and older undo steps are let go right then
    const onSystemPressure = (event: Event) => {
      const detail = (event as CustomEvent<MemoryPressureEventDetail>).detail;
      if (detail?.source?.startsWith('android') && detail.level === 'critical' && !document.hidden) tell('critical', null);
    };
    void check();
    const timer = window.setInterval(() => void check(), CHECK_EVERY);
    window.addEventListener(LUMINA_MEMORY_PRESSURE_EVENT, onSystemPressure);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      window.removeEventListener(LUMINA_MEMORY_PRESSURE_EVENT, onSystemPressure);
    };
  }, []);

  if (!notice) return null;
  const button = 'min-h-9 rounded-lg border px-3 py-1.5 text-xs font-medium transition';
  return (
    <div
      role="alert"
      data-testid="memory-notice"
      className={`atelier-popover fixed left-1/2 top-24 z-[82] w-[min(26rem,calc(100vw-1.5rem))] -translate-x-1/2 rounded-xl border bg-neutral-900/95 p-3 text-xs text-neutral-200 shadow-2xl ${notice.level === 'critical' ? 'border-rose-500/70' : 'border-amber-500/70'}`}
    >
      <div className="flex items-start gap-2">
        <AlertTriangle className={`mt-0.5 h-4 w-4 shrink-0 ${notice.level === 'critical' ? 'text-rose-400' : 'text-amber-400'}`} aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p className="font-bold text-white">
            {notice.level === 'critical' ? s.memoryCriticalTitle : s.memoryLowTitle}
            {notice.free !== null && <span className="ml-1.5 font-normal text-neutral-400">{s.memoryFree.replace('{size}', formatMegabytes(notice.free))}</span>}
          </p>
          <p className="mt-1 leading-relaxed text-neutral-300">{s.memoryAdvice}</p>
        </div>
        <button type="button" onClick={() => setNotice(null)} aria-label={t.common.close} className="-mr-1 -mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-neutral-400 hover:bg-neutral-800 hover:text-white">
          <X className="h-4 w-4" />
        </button>
      </div>
      <div className="mt-2.5 flex flex-wrap justify-end gap-2">
        <button
          type="button"
          data-testid="memory-notice-trim"
          onClick={() => { dispatchMemoryPressure({ level: 'moderate', ratio: 0.5, source: 'memory-notice' }); setNotice(null); }}
          className={`${button} border-neutral-600 bg-neutral-800 text-neutral-100 hover:border-neutral-400`}
        >
          {s.memoryTrimUndo}
        </button>
        <button
          type="button"
          data-testid="memory-notice-save"
          onClick={() => { onSave(); setNotice(null); }}
          className={`${button} border-indigo-400/60 bg-indigo-600 text-white hover:bg-indigo-500`}
        >
          {s.memorySaveNow}
        </button>
      </div>
    </div>
  );
};
