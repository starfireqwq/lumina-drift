import React, { useEffect, useRef, useState, type RefObject } from 'react';
import { Check, ChevronRight, Pause, Play, RotateCcw, Sparkles } from 'lucide-react';
import { foilMotionAt, setFoilKey, type FoilMotion, type LayerModel } from '@atelier/shared';
import { useI18n } from '../context/I18nContext';
import { FoilCard, quantizeFoilTilt, resolveFoilPreviewSides } from '../engine/foilCard';
import { detectConstrainedDevice } from '../engine/gpuProfile';
import type { LayerManager } from '../engine/LayerManager';
import { useIsCanvasBusyLocked } from '../hooks/useCanvasBusyLock';
import { FoilMotionPanel } from './workspace/FoilMotionPanel';
import { ToolWindow } from './workspace/ToolWindow';
import { usePhoneLayout } from './workspace/dockStore';
import { foilLook, foilOf } from './workspace/useFoilLayer';
import { useFoilMotion } from './workspace/useFoilMotion';

const button = 'flex h-8 items-center justify-center gap-1 rounded-lg border border-neutral-700 bg-neutral-900/70 px-2 text-[11px] text-neutral-200 transition-colors hover:border-neutral-500 disabled:opacity-40';
const clamp = (v: number) => Math.max(-1, Math.min(1, v));

/**
 * 傾斜預覽: the whole picture as a card to tilt by hand; its foil shows the light of that angle, the canvas stays
 * as it is. The turning can be keyed over time and saved as a video or an animated picture.
 */
export const FoilLookWindow: React.FC<{
  layers: readonly LayerModel[];
  layerManagerRef: RefObject<LayerManager | null>;
  canvasWidth: number;
  canvasHeight: number;
  title: string;
  canKeep: (layer: LayerModel) => boolean;
  /** Whose motion it is: the host of a direct room may change every layer, but keeps to their own here */
  isMine: (layer: LayerModel) => boolean;
  onKeep: (x: number, y: number) => Promise<unknown>;
  onMotion: (motion: FoilMotion) => void;
}> = ({ layers, layerManagerRef, canvasWidth, canvasHeight, title, canKeep, isMine, onKeep, onMotion }) => {
  const { t } = useI18n();
  const c = t.layers.effects, words = t.layers.foilMotion;
  const phone = usePhoneLayout();
  const [affine, setAffine] = useState(false);
  const locked = useIsCanvasBusyLocked();
  const picture = useRef<HTMLCanvasElement>(null), head = useRef<HTMLDivElement>(null), clock = useRef<HTMLSpanElement>(null);
  const lean = useRef({ x: 0, y: 0 }), grab = useRef<{ x: number; y: number; from: { x: number; y: number }; moved: boolean } | null>(null);
  const [playing, setPlaying] = useState(false), [leaning, setLeaning] = useState(false), [ready, setReady] = useState(false);
  const work = useFoilMotion(layers, isMine, onMotion), { motion } = work;
  const [open, setOpen] = useState(motion.keys.length > 0);
  const frame = useRef(0), [selected, setSelected] = useState<number | null>(null);
  const foils = layers.filter(foilOf), keyed = open && motion.keys.length > 0;
  const live = useRef({ playing, keyed, open, began: 0 });
  Object.assign(live.current, { playing, keyed, open });

  /** Another moment of the motion; the card takes the angle it has there */
  const seek = (at: number) => {
    setPlaying(false);
    frame.current = Math.max(0, Math.min(work.latest.current.length, at));
    if (work.latest.current.keys.length) {
      lean.current = foilMotionAt(work.latest.current, frame.current);
      setLeaning(true);
    }
  };
  // Undo, another painter or a setting changed the motion: the card stands where that motion has it
  useEffect(() => {
    if (!live.current.keyed || grab.current) return;
    frame.current = Math.min(frame.current, motion.length);
    lean.current = foilMotionAt(motion, frame.current);
    setSelected((at) => (at !== null && motion.keys.some((key) => key.frame === at) ? at : null));
  }, [motion]);

  useEffect(() => {
    type View = NonNullable<Awaited<ReturnType<LayerManager['openFoilView']>>>;
    const sides = resolveFoilPreviewSides(detectConstrainedDevice(), phone);
    const views = new Map<number, View>();
    const opening = new Set<number>();
    const retryAfter = new Map<number, number>();
    const began = performance.now();
    let on = true, waiting = 0, checked = -Infinity, lastMove = began;
    let owner: LayerManager | null = null, version = '', shown = '', previous = '';
    let shownOn: HTMLCanvasElement | null = null, card: FoilCard | null = null;
    const clearViews = () => {
      for (const view of views.values()) view.close();
      views.clear();
      retryAfter.clear();
      shown = '';
    };
    const openView = async (lm: LayerManager, side: number) => {
      opening.add(side);
      const expected = version;
      const wanted = () => on && owner === lm && expected === version &&
        (side === sides.interactive || (!grab.current && !live.current.playing && performance.now() - lastMove >= 180));
      const next = await lm.openFoilView(side, wanted, { reuse: true }).catch(() => null);
      opening.delete(side);
      if (!next) {
        if (wanted()) retryAfter.set(side, performance.now() + 400);
        return;
      }
      if (!wanted() || next.version !== expected) return next.close();
      views.set(side, next);
    };
    const lost = () => { if (on) setAffine(true); };
    const disposeCard = () => {
      shownOn?.removeEventListener('webglcontextlost', lost);
      card?.close();
      card = null;
      shownOn = null;
    };
    const tick = (now: number) => {
      if (!on) return;
      waiting = requestAnimationFrame(tick);
      const lm = layerManagerRef.current, { latest } = work, m = latest.current;
      if (!lm) return;
      if (lm !== owner || now - checked > 400) {
        checked = now;
        const current = lm.getVisibleCompositeVersion();
        if (owner !== lm || version !== current) {
          clearViews();
          owner = lm;
          version = current;
        }
      }
      if (live.current.playing && !grab.current) {
        if (live.current.keyed) {
          frame.current = Math.floor(((now - live.current.began) / 1000) * m.fps) % m.length;
          lean.current = foilMotionAt(m, frame.current);
        } else {
          const s = (now - began) / 1000;
          lean.current = { x: Math.sin(s * 1.1) * 0.8, y: Math.sin(s * 0.7 + 1) * 0.5 };
        }
      }
      if (head.current) head.current.style.left = `${(frame.current / m.length) * 100}%`;
      if (clock.current) clock.current.textContent = `${(frame.current / m.fps).toFixed(2)} / ${(m.length / m.fps).toFixed(2)}`;
      const moving = !!grab.current || live.current.playing;
      const exact = quantizeFoilTilt(lean.current.x, lean.current.y, false);
      if (moving || previous !== exact.key) lastMove = now;
      previous = exact.key;
      const interactive = moving || now - lastMove < 180;
      const side = interactive ? sides.interactive : sides.settled;
      if (!views.has(side) && !opening.has(side) && now >= (retryAfter.get(side) ?? 0) &&
          (interactive || !opening.has(sides.interactive))) void openView(lm, side);
      const view = views.get(side) ?? (!interactive ? views.get(sides.interactive) : undefined);
      const out = picture.current;
      if (!out || !view) return;
      const low = view === views.get(sides.interactive);
      const pose = low ? quantizeFoilTilt(lean.current.x, lean.current.y, true) : exact;
      const shineOnly = live.current.open && m.shineOnly, background = live.current.open ? m.background : '#101014';
      const key = `${low}:${pose.key}:${shineOnly}:${background}`;
      if (key === shown && out === shownOn) return;
      const drawn = view.draw(pose.x, pose.y);
      if (!drawn) {
        clearViews();
        checked = -Infinity;
        return;
      }
      if (shownOn !== out || !card) {
        disposeCard();
        shownOn = out;
        card = new FoilCard(out, affine);
        if (!affine) out.addEventListener('webglcontextlost', lost);
      }
      if (!card.drawLive(drawn, { ...pose, shineOnly, background }, out)) {
        lost();
        return;
      }
      shown = key;
      setReady(true);
    };
    waiting = requestAnimationFrame(tick);
    return () => {
      on = false;
      cancelAnimationFrame(waiting);
      clearViews();
      disposeCard();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `latest` is one ref for the life of the window
  }, [layerManagerRef, phone, affine]);

  const flat = () => {
    lean.current = { x: 0, y: 0 };
    setPlaying(false);
    setLeaning(false);
  };
  const play = () => {
    live.current.began = performance.now() - (frame.current % motion.length) * (1000 / motion.fps);
    setPlaying((on) => !on);
    setLeaning(true);
  };
  const keep = async () => {
    const { x, y } = lean.current;
    setPlaying(false);
    await onKeep(x, y);
    flat();
  };
  const letGo = () => {
    const held = grab.current;
    grab.current = null;
    // Turning the card on a key changes that key
    if (held?.moved && open && motion.keys.some((key) => key.frame === frame.current)) work.change((m) => setFoilKey(m, frame.current, lean.current));
  };
  const wide = open && !phone && window.innerWidth >= 900;
  const ratio = canvasWidth / Math.max(1, canvasHeight), tall = phone ? (open ? '22dvh' : '34dvh') : !open ? '52vh' : wide ? '44vh' : '28vh';

  const stage = (
    <>
      <div data-testid="foil-look-stage" className={`flex touch-none cursor-grab select-none items-center justify-center overflow-hidden rounded-lg active:cursor-grabbing ${open && !motion.background ? 'bg-[repeating-conic-gradient(#3f3f46_0_25%,#27272a_0_50%)] bg-[length:16px_16px]' : ''}`}
        style={open && !motion.background ? undefined : { backgroundColor: open ? motion.background! : '#101014' }}
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); grab.current = { x: e.clientX, y: e.clientY, from: lean.current, moved: false }; setPlaying(false); }}
        onPointerMove={(e) => {
          const from = grab.current;
          if (!from) return;
          const box = e.currentTarget.getBoundingClientRect(), reach = Math.max(80, Math.min(box.width, box.height) / 2);
          lean.current = { x: clamp(from.from.x + (e.clientX - from.x) / reach), y: clamp(from.from.y - (e.clientY - from.y) / reach) };
          from.moved = true;
          setLeaning(true);
        }}
        onPointerUp={letGo} onPointerCancel={() => { grab.current = null; }}>
        <canvas key={`${phone}:${affine}`} ref={picture} data-testid="foil-look-picture" className="block" style={{ aspectRatio: String(ratio), width: `min(100%, calc(${tall} * ${ratio}))` }} />
      </div>
      <p data-testid="foil-look-hint" className={foils.length ? 'text-neutral-400' : 'text-amber-300'}>{foils.length ? (ready ? (open ? words.hint : c.foilLookHint) : c.foilLookWait) : c.foilLookNone}</p>
    </>
  );
  const toggle = (
      <button type="button" data-testid="foil-motion-toggle" aria-expanded={open} onClick={() => { setOpen((on) => !on); setPlaying(false); }}
        className="flex min-h-8 w-full items-center gap-1 rounded-lg border border-neutral-800 bg-neutral-900/60 px-2 text-left text-[11px] font-medium text-neutral-100 hover:border-neutral-600">
        <ChevronRight className={`h-3.5 w-3.5 shrink-0 text-amber-300 transition-transform ${open ? 'rotate-90' : ''}`} /><span className="truncate">{words.open}</span></button>
  );

  return (
    <ToolWindow
      key={wide ? 'wide' : 'card'}
      id={wide ? 'foil_motion' : 'foil_look'}
      title={c.foilLook}
      icon={<Sparkles className="h-3.5 w-3.5 text-amber-300" />}
      onClose={() => foilLook.set(false)}
      initial={{ x: -320, y: 76, w: wide ? 640 : 360, h: 0 }}
      minW={wide ? 560 : 260}
      minH={240}
      bodyClassName="space-y-2 p-3 text-[11px]"
      dataAttributes={{ 'data-testid': 'foil-look' }}
      footer={(
        <div className="flex w-full gap-1.5">
          <button type="button" data-testid="foil-look-swing" aria-pressed={playing} title={keyed ? words.play : c.foilLookSwing} aria-label={keyed ? words.play : c.foilLookSwing} className={`${button} shrink-0`}
            onClick={play}>{playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}</button>
          <button type="button" data-testid="foil-look-flat" disabled={!leaning} title={c.foilLookFlat} aria-label={c.foilLookFlat} className={`${button} shrink-0`} onClick={flat}><RotateCcw className="h-3.5 w-3.5" /></button>
          <button type="button" data-testid="foil-look-keep" disabled={!leaning || locked || !foils.some(canKeep)} title={c.foilLookKeepHint} onClick={() => void keep()}
            className="flex h-8 min-w-0 flex-1 items-center justify-center gap-1 rounded-lg bg-indigo-600 px-2 text-[11px] font-semibold text-white transition-colors hover:bg-indigo-500 disabled:opacity-45">
            <Check className="h-3.5 w-3.5 shrink-0" /><span className="truncate">{c.foilLookKeep}</span></button>
        </div>
      )}
    >
      {!open ? <>{stage}{toggle}</> : (
        <FoilMotionPanel work={work} foils={foils} selected={selected} onSelect={setSelected} headRef={head} clockRef={clock} pose={() => lean.current} frame={() => frame.current} onSeek={seek}
          layerManagerRef={layerManagerRef} canvasWidth={canvasWidth} canvasHeight={canvasHeight} title={title} locked={locked} onStop={() => setPlaying(false)} wide={wide}>{stage}{toggle}</FoilMotionPanel>
      )}
    </ToolWindow>
  );
};
