/** A picture floating over a view: drag it, pinch it or pull its corner to size and turn it, then put it down */
import { useEffect, useRef, useState } from 'react';
import { Check, RotateCw, X } from 'lucide-react';
import { useI18n } from '../../context/I18nContext';

interface Box { x: number; y: number; w: number; h: number }

interface Props {
  picture: HTMLCanvasElement;
  /** `paint` draws the picture as placed; `area` is the part of the view the result covers, `max` its long side in pixels */
  onPlace: (paint: (area: Box, max: number) => ImageData) => void;
  onCancel: () => void;
}

export function PicturePlacer({ picture, onPlace, onCancel }: Props) {
  const { t } = useI18n();
  const mb = t.materialBrush;
  const ref = useRef<HTMLDivElement>(null);
  const showRef = useRef<HTMLCanvasElement>(null);
  /** Centre, from the middle of the view; width in view pixels; angle in radians */
  const [at, setAt] = useState({ x: 0, y: 0, w: 120, angle: 0 });
  const fingers = useRef(new Map<number, { x: number; y: number }>());
  const corner = useRef<number | null>(null);
  const ratio = picture.height / picture.width;

  useEffect(() => {
    const box = ref.current!;
    setAt({ x: 0, y: 0, angle: 0, w: Math.min(box.clientWidth * 0.5, (box.clientHeight * 0.5) / ratio) });
    const show = showRef.current!;
    show.width = picture.width;
    show.height = picture.height;
    show.getContext('2d')!.drawImage(picture, 0, 0);
  }, [picture, ratio]);

  const local = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    return { x: e.clientX - r.left - r.width / 2, y: e.clientY - r.top - r.height / 2 };
  };
  const down = (e: React.PointerEvent) => {
    e.stopPropagation();
    e.preventDefault();
    ref.current!.setPointerCapture(e.pointerId);
    fingers.current.set(e.pointerId, local(e));
  };
  const move = (e: React.PointerEvent) => {
    const was = fingers.current.get(e.pointerId);
    if (!was) return;
    const p = local(e);
    fingers.current.set(e.pointerId, p);
    const other = [...fingers.current].find(([id]) => id !== e.pointerId)?.[1];
    setAt((a) => {
      // The corner turns round the picture's middle, two fingers round each other
      const hub = corner.current === e.pointerId ? a : other;
      if (!hub) return { ...a, x: a.x + p.x - was.x, y: a.y + p.y - was.y };
      const k = Math.hypot(p.x - hub.x, p.y - hub.y) / Math.max(1, Math.hypot(was.x - hub.x, was.y - hub.y));
      const turn = Math.atan2(p.y - hub.y, p.x - hub.x) - Math.atan2(was.y - hub.y, was.x - hub.x);
      const w = Math.max(12, Math.min(6000, a.w * k)), f = w / a.w, cos = Math.cos(turn), sin = Math.sin(turn);
      const dx = (a.x - hub.x) * f, dy = (a.y - hub.y) * f;
      return { w, angle: a.angle + turn, x: hub.x + dx * cos - dy * sin, y: hub.y + dx * sin + dy * cos };
    });
  };
  const up = (e: React.PointerEvent) => {
    fingers.current.delete(e.pointerId);
    if (corner.current === e.pointerId) corner.current = null;
  };
  const place = () => {
    const box = ref.current!;
    onPlace((area, max) => {
      const k = max / Math.max(area.w, area.h);
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(area.w * k);
      canvas.height = Math.round(area.h * k);
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
      ctx.imageSmoothingQuality = 'high';
      ctx.scale(k, k);
      ctx.translate(box.clientWidth / 2 + at.x - area.x, box.clientHeight / 2 + at.y - area.y);
      ctx.rotate(at.angle);
      ctx.drawImage(picture, -at.w / 2, (-at.w * ratio) / 2, at.w, at.w * ratio);
      return ctx.getImageData(0, 0, canvas.width, canvas.height);
    });
  };

  const btn = 'flex h-7 items-center gap-1 rounded-md border px-2 text-[11px] [@media(pointer:coarse)]:h-9';
  return (
    <div
      ref={ref}
      data-testid="r3d-picture-placer"
      className="absolute inset-0 z-30 cursor-move overflow-hidden"
      style={{ touchAction: 'none' }}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      onWheel={(e) => setAt((a) => ({ ...a, w: Math.max(12, Math.min(6000, a.w * Math.exp(-e.deltaY * 0.001))) }))}
    >
      <div
        className="absolute left-1/2 top-1/2 outline outline-1 outline-amber-300"
        style={{ width: at.w, height: at.w * ratio, transform: `translate(-50%, -50%) translate(${at.x}px, ${at.y}px) rotate(${at.angle}rad)` }}
      >
        <canvas ref={showRef} className="h-full w-full opacity-80" />
        <span
          data-testid="r3d-picture-corner"
          onPointerDown={(e) => { corner.current = e.pointerId; }}
          className="absolute -bottom-3.5 -right-3.5 flex h-7 w-7 cursor-nwse-resize items-center justify-center rounded-full border border-amber-300 bg-neutral-900 text-amber-200"
        >
          <RotateCw className="h-3.5 w-3.5" />
        </span>
      </div>
      <div className="absolute inset-x-1 bottom-1.5 flex flex-wrap items-center justify-center gap-1.5" onPointerDown={(e) => e.stopPropagation()}>
        <span className="rounded bg-neutral-950/80 px-1.5 py-1 text-[10px] text-neutral-300">{mb.placeHint}</span>
        <button type="button" data-testid="r3d-picture-cancel" onClick={onCancel} className={`${btn} border-neutral-700 bg-neutral-900 text-neutral-200`}>
          <X className="h-3.5 w-3.5" />{t.common.cancel}
        </button>
        <button type="button" data-testid="r3d-picture-place" onClick={place} className={`${btn} border-emerald-400/60 bg-emerald-700 text-white`}>
          <Check className="h-3.5 w-3.5" />{mb.placePicture}
        </button>
      </div>
    </div>
  );
}
