/**
 * 展開圖: the object's texture laid flat, to paint on directly. Shows one channel at a time, with the
 * outlines of its pieces. One finger or the pen paints; two fingers, the wheel or the right button move it.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { useI18n } from '../../context/I18nContext';
import { islandOutlines } from '../../engine/reference3d/surfaceRaster';
import { onSurfacePaintChange, surfacePaint3d, type SurfaceChannel, type SurfaceLook } from '../../engine/reference3d/surfacePaint3d';
import { findPaintTarget } from '../../engine/reference3d/surfacePaintBus';
import { PicturePlacer } from './PicturePlacer';
import { lassoPicture, type Point } from './surfaceTools';

interface Props {
  objId: string | null;
  /** Changes when the object is rebuilt, so its layout is read again */
  modelKey: string;
  lasso: boolean;
  /** Set while tapping picks an area instead of painting */
  onPick?: (at: { u: number; v: number }) => void;
  radiusPx: number;
  look: () => SurfaceLook;
  picture: HTMLCanvasElement | null;
  onPictureDone: () => void;
  onPainted: () => void;
  onClose: () => void;
  className: string;
}

const CHANNELS: SurfaceChannel[] = ['color', 'gloss', 'metal', 'rainbow', 'relief', 'glow', 'glass'];
const TILE = 64;

export function SurfaceMapView({ objId, modelKey, lasso, onPick, radiusPx, look, picture, onPictureDone, onPainted, onClose, className }: Props) {
  const { t } = useI18n();
  const mb = t.materialBrush;
  const boxRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [channel, setChannel] = useState<SurfaceChannel>('color');
  /** Zoom (1 = the whole sheet fits) and the sheet's centre, in box pixels from the middle */
  const view = useRef({ zoom: 1, x: 0, y: 0 });
  const sheet = useRef<HTMLCanvasElement | null>(null);
  const frame = useRef(0);
  const shape = useRef<Point[]>([]);
  const cursor = useRef<Point | null>(null);
  const [ready, setReady] = useState(false);

  const outlines = useMemo(() => {
    const target = objId ? findPaintTarget(objId) : null;
    if (!target) return null;
    const lines = islandOutlines(target.geometry);
    const path = new Path2D();
    for (let i = 0; i < lines.length; i += 4) {
      path.moveTo(lines[i], 1 - lines[i + 1]);
      path.lineTo(lines[i + 2], 1 - lines[i + 3]);
    }
    return path;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the layout only changes with the model
  }, [objId, modelKey, ready]);

  const place = () => {
    const box = boxRef.current!;
    const { zoom, x, y } = view.current;
    const size = Math.min(box.clientWidth, box.clientHeight) * 0.94 * zoom;
    return { size, left: box.clientWidth / 2 + x - size / 2, top: box.clientHeight / 2 + y - size / 2 };
  };

  const draw = useCallback(() => {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      const canvas = canvasRef.current, box = boxRef.current;
      if (!canvas || !box) return;
      const dpr = (canvas.ownerDocument.defaultView ?? window).devicePixelRatio || 1;
      const w = Math.round(box.clientWidth * dpr), h = Math.round(box.clientHeight * dpr);
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      const ctx = canvas.getContext('2d')!;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, w, h);
      if (!sheet.current) return;
      const { size, left, top } = place();
      ctx.scale(dpr, dpr);
      ctx.fillStyle = '#3f3f46';
      ctx.fillRect(left, top, size, size);
      ctx.imageSmoothingEnabled = size * dpr < sheet.current.width * 3;
      ctx.drawImage(sheet.current, left, top, size, size);
      if (outlines) {
        ctx.save();
        ctx.translate(left, top);
        ctx.scale(size, size);
        ctx.lineWidth = 2.5 / size;
        ctx.strokeStyle = 'rgba(0,0,0,0.45)';
        ctx.stroke(outlines);
        ctx.lineWidth = 1 / size;
        ctx.strokeStyle = 'rgba(255,255,255,0.8)';
        ctx.stroke(outlines);
        ctx.restore();
      }
      if (shape.current.length > 1) {
        ctx.beginPath();
        shape.current.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
        ctx.setLineDash([5, 4]);
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = '#fcd34d';
        ctx.stroke();
        ctx.setLineDash([]);
      }
      if (cursor.current && !lasso && !onPick) {
        ctx.beginPath();
        ctx.arc(cursor.current.x, cursor.current.y, radiusPx, 0, Math.PI * 2);
        ctx.lineWidth = 1;
        ctx.strokeStyle = 'rgba(255,255,255,0.9)';
        ctx.stroke();
      }
    });
  }, [outlines, lasso, onPick, radiusPx]);

  // Copies the channel from the paint, only the squares that changed
  const refresh = useCallback((all: boolean) => {
    const target = objId ? findPaintTarget(objId) : null;
    if (!target) { sheet.current = null; setReady(false); draw(); return; }
    const { size, albedo, look: surf, relief, glow, glass } = surfacePaint3d.pixels(target);
    const dirty = surfacePaint3d.takeDirty(target.objId);
    if (!sheet.current || sheet.current.width !== size) {
      sheet.current = document.createElement('canvas');
      sheet.current.width = sheet.current.height = size;
      all = true;
    }
    setReady(true);
    const across = size / TILE;
    const ctx = sheet.current.getContext('2d')!;
    const out = new ImageData(TILE, TILE);
    const from = channel === 'color' ? albedo : channel === 'relief' ? relief : channel === 'glow' ? glow : channel === 'glass' ? glass : surf;
    const at = channel === 'gloss' ? 1 : channel === 'metal' ? 2 : 0;
    const tiles = all ? Array.from({ length: across * across }, (_, i) => i) : dirty;
    for (const id of tiles) {
      const x0 = (id % across) * TILE, y0 = Math.floor(id / across) * TILE;
      for (let y = 0; y < TILE; y++) {
        let i = ((y0 + TILE - 1 - y) * size + x0) * 4, o = y * TILE * 4;
        for (let x = 0; x < TILE; x++, i += 4, o += 4) {
          if (!from) {
            out.data[o] = out.data[o + 1] = out.data[o + 2] = 0;
            out.data[o + 3] = 255;
          } else if (channel === 'color' || channel === 'glow') {
            out.data[o] = from[i]; out.data[o + 1] = from[i + 1]; out.data[o + 2] = from[i + 2]; out.data[o + 3] = from[i + 3];
          } else {
            const v = from[i + at];
            out.data[o] = out.data[o + 1] = out.data[o + 2] = v;
            out.data[o + 3] = 255;
          }
        }
      }
      ctx.putImageData(out, x0, size - TILE - y0);
    }
    draw();
  }, [objId, channel, draw]);

  const live = useRef({ refresh, draw, look, lasso, onPick, radiusPx, objId, onPainted });
  live.current = { refresh, draw, look, lasso, onPick, radiusPx, objId, onPainted };
  useEffect(() => { refresh(true); }, [objId, channel, modelKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { draw(); }, [draw]);
  useEffect(() => { view.current = { zoom: 1, x: 0, y: 0 }; }, [objId]);
  useEffect(() => {
    const off = onSurfacePaintChange(() => live.current.refresh(false));
    const canvas = canvasRef.current!;
    const observer = new ResizeObserver(() => live.current.draw());
    observer.observe(boxRef.current!);
    const local = (e: PointerEvent | WheelEvent): Point => {
      const r = canvas.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const zoomAt = (p: Point, factor: number) => {
      const v = view.current, box = boxRef.current!;
      const zoom = Math.max(0.5, Math.min(24, v.zoom * factor)), k = zoom / v.zoom;
      const cx = p.x - box.clientWidth / 2, cy = p.y - box.clientHeight / 2;
      view.current = { zoom, x: cx - (cx - v.x) * k, y: cy - (cy - v.y) * k };
      live.current.draw();
    };
    const fingers = new Map<number, Point>();
    let stroke: { id: number; since: number; objId: string } | null = null;
    let pan: { id: number; at: Point } | null = null;
    let tap: { id: number; at: Point } | null = null;
    const paintAt = (e: PointerEvent) => {
      const { size, left, top } = place(), p = local(e);
      const pressure = e.pointerType === 'pen' ? 0.25 + 0.75 * e.pressure : 1;
      surfacePaint3d.strokeToUv({ u: (p.x - left) / size, v: 1 - (p.y - top) / size }, pressure);
    };
    const drop = () => {
      if (!stroke) return;
      if (shape.current.length === 0) surfacePaint3d.end();
      shape.current = [];
      stroke = null;
    };
    const down = (e: PointerEvent) => {
      e.preventDefault();
      canvas.setPointerCapture(e.pointerId);
      const p = local(e);
      if (e.button > 0) { pan = { id: e.pointerId, at: p }; return; }
      if (e.pointerType !== 'mouse') fingers.set(e.pointerId, p);
      if (fingers.size > 1) {
        tap = null;
        // A second finger means moving the sheet: what the first just drew goes away
        if (stroke && shape.current.length === 0) {
          if (e.timeStamp - stroke.since < 250) surfacePaint3d.cancel();
          drop();
        } else drop();
        live.current.draw();
        return;
      }
      const target = live.current.objId ? findPaintTarget(live.current.objId) : null;
      if (!target) return;
      if (live.current.onPick) { tap = { id: e.pointerId, at: p }; return; }
      stroke = { id: e.pointerId, since: e.timeStamp, objId: target.objId };
      if (live.current.lasso) { shape.current = [p]; return; }
      surfacePaint3d.begin(target, live.current.look(), live.current.radiusPx / place().size);
      paintAt(e);
    };
    const move = (e: PointerEvent) => {
      const p = local(e);
      cursor.current = e.pointerType === 'mouse' || e.pointerType === 'pen' ? p : null;
      if (pan?.id === e.pointerId) {
        view.current = { ...view.current, x: view.current.x + p.x - pan.at.x, y: view.current.y + p.y - pan.at.y };
        pan.at = p;
      } else if (fingers.size > 1 && fingers.has(e.pointerId)) {
        const other = [...fingers].find(([id]) => id !== e.pointerId)![1], was = fingers.get(e.pointerId)!;
        const mid = { x: (p.x + other.x) / 2, y: (p.y + other.y) / 2 };
        view.current = { ...view.current, x: view.current.x + (p.x - was.x) / 2, y: view.current.y + (p.y - was.y) / 2 };
        zoomAt(mid, Math.hypot(p.x - other.x, p.y - other.y) / Math.max(1, Math.hypot(was.x - other.x, was.y - other.y)));
        fingers.set(e.pointerId, p);
      } else if (stroke?.id === e.pointerId) {
        if (shape.current.length > 0) shape.current.push(p);
        else for (const each of e.getCoalescedEvents?.().length ? e.getCoalescedEvents() : [e]) paintAt(each);
      }
      live.current.draw();
    };
    const up = (e: PointerEvent) => {
      fingers.delete(e.pointerId);
      if (pan?.id === e.pointerId) pan = null;
      if (tap?.id === e.pointerId) {
        const { size, left, top } = place(), p = local(e), u = (p.x - left) / size, v = 1 - (p.y - top) / size;
        const still = Math.hypot(p.x - tap.at.x, p.y - tap.at.y) < 10;
        tap = null;
        if (still && e.type === 'pointerup' && u >= 0 && u <= 1 && v >= 0 && v <= 1) live.current.onPick?.({ u, v });
        return;
      }
      if (stroke?.id !== e.pointerId) return;
      const points = shape.current;
      if (points.length > 2 && e.type === 'pointerup') {
        const target = findPaintTarget(stroke.objId), { size, left, top } = place();
        const mask = target && lassoPicture(points.map((p) => ({ x: (p.x - left) / size, y: (p.y - top) / size })), 1);
        if (mask) surfacePaint3d.stampFlat(target, mask, live.current.look(), false);
      }
      drop();
      live.current.onPainted();
      live.current.draw();
    };
    const wheel = (e: WheelEvent) => { e.preventDefault(); zoomAt(local(e), Math.exp(-e.deltaY * 0.0015)); };
    const leave = () => { cursor.current = null; live.current.draw(); };
    const menu = (e: Event) => { e.preventDefault(); e.stopPropagation(); };
    canvas.addEventListener('pointerdown', down);
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('pointercancel', up);
    canvas.addEventListener('pointerleave', leave);
    canvas.addEventListener('wheel', wheel, { passive: false });
    canvas.addEventListener('contextmenu', menu);
    return () => {
      off();
      drop();
      observer.disconnect();
      cancelAnimationFrame(frame.current);
    };
  }, []);

  return (
    <div ref={boxRef} data-testid="r3d-surface-map" className={`overflow-hidden bg-neutral-950 ${className}`}>
      <canvas ref={canvasRef} className="absolute inset-0 h-full w-full cursor-crosshair" style={{ touchAction: 'none' }} />
      {!ready && <p className="absolute inset-x-4 top-1/2 -translate-y-1/2 text-center text-[11px] text-neutral-400">{mb.pickObjectFirst}</p>}
      <div className="absolute left-1.5 right-10 top-1.5 z-10 flex flex-wrap gap-0.5 [@media(pointer:coarse)]:right-12">
        {CHANNELS.map((id) => (
          <button
            key={id}
            type="button"
            data-testid={`r3d-map-${id}`}
            onClick={() => setChannel(id)}
            className={`h-6 rounded border px-1.5 text-[10px] [@media(pointer:coarse)]:h-9 [@media(pointer:coarse)]:px-2 ${channel === id ? 'border-amber-400/70 bg-amber-500/25 text-amber-100' : 'border-neutral-700/80 bg-neutral-950/75 text-neutral-300 hover:text-white'}`}
          >
            {mb.mapChannels[id]}
          </button>
        ))}
      </div>
      <button
        type="button"
        data-testid="r3d-map-close"
        onClick={onClose}
        title={t.common.close}
        aria-label={t.common.close}
        className="absolute right-1.5 top-1.5 z-10 flex h-6 w-6 items-center justify-center rounded border border-neutral-700/80 bg-neutral-950/75 text-neutral-300 hover:text-white [@media(pointer:coarse)]:h-9 [@media(pointer:coarse)]:w-9"
      >
        <X className="h-3.5 w-3.5" />
      </button>
      {picture && ready && (
        <PicturePlacer
          picture={picture}
          onCancel={onPictureDone}
          onPlace={(paint) => {
            const target = objId ? findPaintTarget(objId) : null;
            const { size, left, top } = place();
            if (target) surfacePaint3d.stampFlat(target, paint({ x: left, y: top, w: size, h: size }, 2048), look(), true);
            onPictureDone();
            onPainted();
          }}
        />
      )}
    </div>
  );
}
