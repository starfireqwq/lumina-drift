import React, { useEffect, useState } from 'react';
import { Lock } from 'lucide-react';
import { RulerManager } from '../engine/RulerManager';
import { useI18n } from '../context/I18nContext';

const unlock = () => RulerManager.getInstance().updatePerspective({ vpLocked: false });

/** Why the lens controls do nothing: the vanishing points are locked. With the way out */
export const VpLockedNote: React.FC<{ className?: string }> = ({ className = '' }) => {
  const { t } = useI18n();
  return (
    <div role="status" data-testid="vp-locked-note" className={`flex items-center gap-2 rounded-md border border-amber-500/50 bg-amber-950/60 px-2 py-1 text-[11px] text-amber-100 ${className}`}>
      <Lock className="h-3.5 w-3.5 shrink-0 text-amber-400" />
      <span className="min-w-0 flex-1">{t.rulers.vpLockedNote}</span>
      <button type="button" data-testid="vp-unlock" onClick={unlock} className="shrink-0 rounded border border-amber-400/60 px-2 py-0.5 font-medium hover:bg-amber-500/20 [@media(pointer:coarse)]:py-1.5">
        {t.rulers.vpUnlock}
      </button>
    </div>
  );
};

/** Says so on the canvas for a moment when a drag or a tool meets the lock */
export const VpLockedToast: React.FC = () => {
  const [at, setAt] = useState(0);
  useEffect(() => {
    const mgr = RulerManager.getInstance();
    const show = () => setAt(Date.now());
    mgr.onLocked = show;
    const off = mgr.subscribe((s) => { if (!s.perspective.vpLocked) setAt(0); });
    return () => { if (mgr.onLocked === show) mgr.onLocked = null; off(); };
  }, []);
  useEffect(() => {
    if (!at) return;
    const timer = setTimeout(() => setAt(0), 4000);
    return () => clearTimeout(timer);
  }, [at]);
  return at ? <VpLockedNote className="fixed left-1/2 top-24 z-[80] w-max max-w-[calc(100vw-24px)] -translate-x-1/2 !rounded-xl !bg-amber-950/95 !px-3 !py-2 shadow-2xl" /> : null;
};
