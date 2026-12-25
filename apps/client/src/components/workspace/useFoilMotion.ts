import { useEffect, useMemo, useRef, useState } from 'react';
import { DEFAULT_FOIL_MOTION, type FoilMotion, type LayerModel } from '@atelier/shared';
import { foilMotionHome, foilMotionOf } from './useFoilLayer';

/** Changes that follow each other quickly (a slider, a curve handle) are written once */
const SETTLE_MS = 180;

/**
 * The motion of the tilt preview as the window works on it: what the user just did shows at once and is
 * written to the foil layer a moment later. Without a foil of the user's own it lives in the window only.
 */
export function useFoilMotion(layers: readonly LayerModel[], canManage: (layer: LayerModel) => boolean, onMotion: (motion: FoilMotion) => void) {
  const held = foilMotionOf(layers, canManage), home = foilMotionHome(layers, canManage);
  const stored = JSON.stringify(held?.motion ?? null);
  const kept = useMemo(() => JSON.parse(stored) as FoilMotion | null, [stored]);
  const [draft, setDraft] = useState<FoilMotion | null>(null);
  const timer = useRef(0), waiting = useRef<FoilMotion | null>(null), write = useRef(onMotion);
  write.current = onMotion;
  const saved = Boolean(home), savedRef = useRef(saved);
  savedRef.current = saved;

  const flush = () => {
    clearTimeout(timer.current);
    const next = waiting.current;
    waiting.current = null;
    if (!next || !savedRef.current) return;
    write.current(next);
    // Written and come back: `stored` changes and the draft goes. Refused: the stored one shows again
    timer.current = window.setTimeout(() => setDraft(null), 2000);
  };
  const flushRef = useRef(flush);
  flushRef.current = flush;
  useEffect(() => { if (!waiting.current && savedRef.current) setDraft(null); }, [stored]);
  useEffect(() => () => { flushRef.current(); clearTimeout(timer.current); }, []);

  const motion = draft ?? kept ?? DEFAULT_FOIL_MOTION, latest = useRef(motion);
  latest.current = motion;
  const change = (edit: (motion: FoilMotion) => FoilMotion, settle = false) => {
    const next = edit(latest.current);
    if (next === latest.current) return;
    latest.current = waiting.current = next;
    setDraft(next);
    clearTimeout(timer.current);
    if (settle) timer.current = window.setTimeout(() => flushRef.current(), SETTLE_MS);
    else flushRef.current();
  };
  return { motion, latest, change, saved, others: held && !held.mine ? held.layer : null };
}
