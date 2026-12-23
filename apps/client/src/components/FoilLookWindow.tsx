import React, { useEffect, useRef, useState, type RefObject } from 'react';
import { Check, Pause, Play, RotateCcw, Sparkles } from 'lucide-react';
import type { LayerModel } from '@atelier/shared';
import { useI18n } from '../context/I18nContext';
import type { LayerManager } from '../engine/LayerManager';
import { useIsCanvasBusyLocked } from '../hooks/useCanvasBusyLock';
import { ToolWindow } from './workspace/ToolWindow';
import { usePhoneLayout } from './workspace/dockStore';
import { foilLook, foilOf } from './workspace/useFoilLayer';

const button = 'flex h-8 items-center justify-center gap-1 rounded-lg border border-neutral-700 bg-neutral-900/70 px-2 text-[11px] text-neutral-200 transition-colors hover:border-neutral-500 disabled:opacity-40';
/** How far the card leans at the end of a drag, in degrees */
const LEAN = 28;
const clamp = (v: number) => Math.max(-1, Math.min(1, v));

/** 傾斜預覽: the whole picture as a card to tilt by hand; its foil shows the light of that angle, the canvas stays as it is */
export const FoilLookWindow: React.FC<{
  layers: readonly LayerModel[];
  layerManagerRef: RefObject<LayerManager | null>;
  canvasWidth: number;
  canvasHeight: number;
  canKeep: (layer: LayerModel) => boolean;
  onKeep: (x: number, y: number) => Promise<unknown>;
}> = ({ layers, layerManagerRef, canvasWidth, canvasHeight, canKeep, onKeep }) => {
  const { t } = useI18n();
  const c = t.layers.effects;
  const phone = usePhoneLayout();
  const locked = useIsCanvasBusyLocked();
  const picture = useRef<HTMLCanvasElement>(null), card = useRef<HTMLDivElement>(null);
  const lean = useRef({ x: 0, y: 0 }), grab = useRef<{ x: number; y: number; from: { x: number; y: number } } | null>(null);
  const stale = useRef(true);
  const [swinging, setSwinging] = useState(false), [leaning, setLeaning] = useState(false), [ready, setReady] = useState(false);
  const swing = useRef(false);
  swing.current = swinging;
  const foils = layers.filter(foilOf);

  useEffect(() => {
    let live = true, frame = 0, opening = false, checked = 0, view: Awaited<ReturnType<LayerManager['openFoilView']>> = null, shown = '';
    const began = performance.now();
    const open = async (lm: LayerManager) => {
      opening = true;
      const next = await lm.openFoilView(phone ? 720 : 1024).catch(() => null);
      opening = false;
      if (!next) return;
      if (!live) return next.close();
      view?.close();
      view = next;
      stale.current = true;
    };
    const tick = (now: number) => {
      if (!live) return;
      frame = requestAnimationFrame(tick);
      const lm = layerManagerRef.current;
      if (!lm) return;
      if (!opening && now - checked > 400) {
        checked = now;
        if (lm.getVisibleCompositeVersion() !== view?.version) void open(lm);
      }
      if (swing.current && !grab.current) {
        const s = (now - began) / 1000;
        lean.current = { x: Math.sin(s * 1.1) * 0.8, y: Math.sin(s * 0.7 + 1) * 0.5 };
      }
      const { x, y } = lean.current, key = `${x.toFixed(3)}:${y.toFixed(3)}`;
      if (card.current) card.current.style.transform = `perspective(900px) rotateX(${(y * LEAN).toFixed(2)}deg) rotateY(${(x * LEAN).toFixed(2)}deg)`;
      const out = picture.current;
      if (!out || !view || (key === shown && !stale.current)) return;
      const drawn = view.draw(x, y);
      if (!drawn) return;
      shown = key;
      stale.current = false;
      if (out.width !== drawn.width || out.height !== drawn.height) {
        out.width = drawn.width;
        out.height = drawn.height;
      }
      const ctx = out.getContext('2d')!;
      ctx.clearRect(0, 0, out.width, out.height);
      ctx.drawImage(drawn, 0, 0);
      drawn.width = drawn.height = 0;
      setReady(true);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      live = false;
      cancelAnimationFrame(frame);
      view?.close();
    };
  }, [layerManagerRef, phone]);

  const flat = () => {
    lean.current = { x: 0, y: 0 };
    setSwinging(false);
    setLeaning(false);
  };
  const keep = async () => {
    const { x, y } = lean.current;
    setSwinging(false);
    await onKeep(x, y);
    flat();
  };
  const ratio = canvasWidth / Math.max(1, canvasHeight);

  return (
    <ToolWindow
      id="foil_look"
      title={c.foilLook}
      icon={<Sparkles className="h-3.5 w-3.5 text-amber-300" />}
      onClose={() => foilLook.set(false)}
      initial={{ x: -320, y: 76, w: 360, h: 0 }}
      minW={260}
      minH={240}
      bodyClassName="space-y-2 p-3 text-[11px]"
      dataAttributes={{ 'data-testid': 'foil-look' }}
      footer={(
        <div className="flex w-full gap-1.5">
          <button type="button" data-testid="foil-look-swing" aria-pressed={swinging} title={c.foilLookSwing} aria-label={c.foilLookSwing} className={`${button} shrink-0`}
            onClick={() => { setSwinging((on) => !on); setLeaning(true); }}>{swinging ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}</button>
          <button type="button" data-testid="foil-look-flat" disabled={!leaning} title={c.foilLookFlat} aria-label={c.foilLookFlat} className={`${button} shrink-0`} onClick={flat}><RotateCcw className="h-3.5 w-3.5" /></button>
          <button type="button" data-testid="foil-look-keep" disabled={!leaning || locked || !foils.some(canKeep)} title={c.foilLookKeepHint} onClick={() => void keep()}
            className="flex h-8 min-w-0 flex-1 items-center justify-center gap-1 rounded-lg bg-indigo-600 px-2 text-[11px] font-semibold text-white transition-colors hover:bg-indigo-500 disabled:opacity-45">
            <Check className="h-3.5 w-3.5 shrink-0" /><span className="truncate">{c.foilLookKeep}</span></button>
        </div>
      )}
    >
      <div data-testid="foil-look-stage" className="flex touch-none cursor-grab select-none items-center justify-center overflow-hidden rounded-lg bg-neutral-950 p-5 active:cursor-grabbing"
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); grab.current = { x: e.clientX, y: e.clientY, from: lean.current }; setSwinging(false); }}
        onPointerMove={(e) => {
          const from = grab.current;
          if (!from) return;
          const box = e.currentTarget.getBoundingClientRect(), reach = Math.max(80, Math.min(box.width, box.height) / 2);
          lean.current = { x: clamp(from.from.x + (e.clientX - from.x) / reach), y: clamp(from.from.y - (e.clientY - from.y) / reach) };
          setLeaning(true);
        }}
        onPointerUp={() => { grab.current = null; }} onPointerCancel={() => { grab.current = null; }}>
        <div ref={card} className="overflow-hidden rounded shadow-2xl shadow-black" style={{ aspectRatio: String(ratio), width: `min(100%, calc(${phone ? '34dvh' : '52vh'} * ${ratio}))` }}>
          <canvas ref={picture} data-testid="foil-look-picture" className="block h-full w-full" />
        </div>
      </div>
      <p data-testid="foil-look-hint" className={foils.length ? 'text-neutral-400' : 'text-amber-300'}>{foils.length ? (ready ? c.foilLookHint : c.foilLookWait) : c.foilLookNone}</p>
    </ToolWindow>
  );
};
