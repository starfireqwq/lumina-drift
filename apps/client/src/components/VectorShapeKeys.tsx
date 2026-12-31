import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, Diamond, X } from 'lucide-react';
import { captureShape, compatibleShape, putShapeKey, sampleShape, shapeTrack, type VectorShapeKey, type VectorStroke } from '@atelier/shared';
import { useI18n } from '../context/I18nContext';
import { KeyframeCurveEditor } from './KeyframeCurveEditor';

export interface ShapeControls {
  stroke?: VectorStroke;
  keys: VectorShapeKey[];
  supported: boolean;
  update?: (keys: VectorShapeKey[]) => void;
}

export function VectorShapeKeys({ controls, time, seek, playing }: {
  controls: ShapeControls; time: number; seek: (frame: number) => void; playing: boolean;
}) {
  const { t: { vectorShape: t } } = useI18n();
  const { stroke, keys, update, supported } = controls;
  const track = stroke ? shapeTrack(keys, stroke.id) : [];
  const current = track.find(k => k.frame === time);
  const prev = track.filter(k => k.frame < time).at(-1);
  const next = track.find(k => k.frame > time);
  const source = current ?? prev ?? next;
  const target = source && track[track.indexOf(source)+1];
  const compatible = stroke && track.every(k => compatibleShape(stroke, k));
  const hint = !stroke ? t.select : !supported || stroke.holes?.length ? t.unsupported
    : !compatible ? t.mismatch : current ? t.editing : t.first;
  const canAdd = supported && compatible && !stroke?.holes?.length && !current && !!update;
  const [position,setPosition] = useState<{left: number; bottom: number} | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!position) return;
    const close = (e: PointerEvent) => {
      if (!popup.current?.contains(e.target as Node) && !button.current?.contains(e.target as Node)) setPosition(null);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      setPosition(null);
      button.current?.focus({ preventScroll: true });
    };
    const resize = () => setPosition(null);
    document.addEventListener('pointerdown',close,true);
    window.addEventListener('keydown',key,true);
    window.addEventListener('resize',resize);
    return () => {
      document.removeEventListener('pointerdown',close,true);
      window.removeEventListener('keydown',key,true);
      window.removeEventListener('resize',resize);
    };
  },[position]);
  useEffect(() => { if (playing) setPosition(null); },[playing]);
  const btn = 'rounded-md border border-neutral-700 bg-neutral-800 px-2 py-1.5 text-xs text-neutral-100 hover:bg-neutral-700 disabled:opacity-40';
  const jump = (k: VectorShapeKey | undefined) => { if (k) seek(k.frame); };
  return <>
    <button type="button" ref={button} data-testid="shape-keys" disabled={playing} aria-expanded={!!position}
      className={`flex h-8 shrink-0 items-center gap-1 rounded-md px-2 text-xs ${track.length ? 'bg-cyan-950 text-cyan-200' : 'bg-neutral-800 text-neutral-200'}`}
      onClick={() => {
        const r = button.current!.getBoundingClientRect();
        setPosition(position ? null : { left: Math.max(8, Math.min(r.left, window.innerWidth-316)),
          bottom: r.top > 360 ? window.innerHeight-r.top+4 : 8 });
      }}>
      <Diamond size={14} fill={current ? 'currentColor' : 'none'}/>{t.title}{track.length > 0 && ' · '+track.length}
    </button>
    {position && !playing && createPortal(
      <div ref={popup} role="dialog" data-popover-portal="true" aria-label={t.title} style={{ ...position, maxHeight: window.innerHeight-position.bottom-8 }}
        onKeyDown={e => e.stopPropagation()} onPointerDown={e => e.stopPropagation()}
        className="fixed z-[10050] w-[308px] max-w-[95vw] space-y-2 overflow-y-auto rounded-xl border border-neutral-700 bg-neutral-900 p-3 text-xs text-neutral-200 shadow-2xl">
        <div className="flex items-center gap-1">
          <b className="mr-auto text-cyan-200">{t.title}</b>
          <button type="button" title={t.prev} disabled={!prev} className={btn} onClick={() => jump(prev)}><ChevronLeft size={14}/></button>
          <span className="px-1 font-mono">{t.frame} {time+1}</span>
          <button type="button" title={t.next} disabled={!next} className={btn} onClick={() => jump(next)}><ChevronRight size={14}/></button>
          <button type="button" aria-label={t.close} className={btn} onClick={() => setPosition(null)}><X size={14}/></button>
        </div>
        <p className="text-neutral-400">{hint}</p>
        <div className="flex flex-wrap gap-1">
          <button type="button" className={btn} data-testid="shape-key-add" disabled={!canAdd}
            onClick={() => stroke && update?.(captureShape(keys,sampleShape(stroke,keys,time),time))}>＋ {t.add}</button>
          <button type="button" className={btn} disabled={!current || !update} data-testid="shape-key-delete"
            onClick={() => update?.(keys.filter(k => k !== current))}>{t.remove}</button>
        </div>
        {source && <>
          <div className="flex gap-1 overflow-x-auto pb-1">
            {track.map(k => <button type="button" key={k.frame} onClick={() => jump(k)} aria-pressed={k === current}
              className={btn+' shrink-0 aria-pressed:border-cyan-400 aria-pressed:text-cyan-200'}>◆ {k.frame+1}</button>)}
          </div>
          {!current && <div className="flex flex-wrap gap-1">
            <button type="button" className={btn} disabled={!canAdd} onClick={() => update?.(putShapeKey(keys,{...source,frame:time}))}>{source.frame+1} {t.copy}</button>
            <button type="button" className={btn} disabled={!canAdd} onClick={() => update?.(putShapeKey(keys.filter(k => k !== source),{...source,frame:time}))}>{source.frame+1} {t.move}</button>
          </div>}
          <div className="border-t border-neutral-700 pt-2 font-medium">{t.speed} · {source.frame+1} → {target ? target.frame+1 : '…'}</div>
          <KeyframeCurveEditor key={source.strokeId+':'+source.frame} mode="expanded" testIdPrefix="shape-kf"
            disabled={!update || !compatible} easing={source.easing} bezier={source.bezier}
            onChange={({easing,bezier}) => update?.(putShapeKey(keys,{...source,easing,bezier}))}/>
        </>}
      </div>, document.body)}
  </>;
}
