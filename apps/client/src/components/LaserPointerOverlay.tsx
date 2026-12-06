import React, { useEffect, useRef } from 'react';
import {
  LASER_MAX_POINTS_PER_PACKET,
  laserTrailAlpha,
  mergeLaserPacket,
  pruneLaserTrails,
  type LaserPointerPacket,
  type LaserTrail,
} from '@atelier/shared';
import type { CanvasViewport } from '../engine/Viewport';
import { useI18n } from '../context/I18nContext';

interface Props {
  /** Laser mode: pointer presses draw a trail instead of reaching the canvas tools */
  active: boolean;
  canvasId: string;
  viewport: CanvasViewport | null;
  selfId: string;
  color: string;
  send: (packet: LaserPointerPacket) => void;
  subscribe: (cb: (packet: LaserPointerPacket) => void) => () => void;
  onExit: () => void;
}

const SEND_EVERY_MS = 40;

/** Draws the fading trails; returns false once nothing is left to draw */
export function drawLaserTrails(
  ctx: CanvasRenderingContext2D,
  trails: Map<string, LaserTrail>,
  now: number,
  toScreen: (x: number, y: number) => { x: number; y: number },
): boolean {
  pruneLaserTrails(trails, now);
  for (const trail of trails.values()) {
    const pts = trail.points;
    for (let i = 0; i < pts.length; i++) {
      const alpha = laserTrailAlpha(now - pts[i].at);
      if (alpha <= 0) continue;
      const b = toScreen(pts[i].x, pts[i].y);
      const a = i > 0 ? toScreen(pts[i - 1].x, pts[i - 1].y) : b;
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = trail.color;
      ctx.shadowColor = trail.color;
      ctx.shadowBlur = 14;
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x + (a === b ? 0.01 : 0), b.y);
      ctx.stroke();
      ctx.shadowBlur = 0;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2;
      ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;
  return trails.size > 0;
}

/**
 * M2 laser pointer: a glowing trail every painter in the room sees fade over 2.5 s.
 * Nothing touches layers, history or files.
 */
export const LaserPointerOverlay: React.FC<Props> = ({ active, canvasId, viewport, selfId, color, send, subscribe, onExit }) => {
  const { t } = useI18n();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const trailsRef = useRef(new Map<string, LaserTrail>());
  const frameRef = useRef(0);
  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;
  const strokeRef = useRef<{ id: string; pending: { x: number; y: number }[]; lastSent: number } | null>(null);
  const sendRef = useRef(send);
  sendRef.current = send;

  const kick = () => {
    if (frameRef.current) return;
    const tick = () => {
      frameRef.current = 0;
      const canvas = canvasRef.current;
      const vp = viewportRef.current;
      if (!canvas || !vp) return;
      const dpr = window.devicePixelRatio || 1;
      const w = Math.round(canvas.clientWidth * dpr);
      const h = Math.round(canvas.clientHeight * dpr);
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, w, h);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      if (drawLaserTrails(ctx, trailsRef.current, performance.now(), (x, y) => vp.canvasToScreen(x, y))) {
        frameRef.current = requestAnimationFrame(tick);
      }
    };
    frameRef.current = requestAnimationFrame(tick);
  };

  const subscribeRef = useRef(subscribe);
  subscribeRef.current = subscribe;
  useEffect(() => subscribeRef.current((packet) => {
    if (packet.canvasId !== canvasId || packet.userId === selfId) return;
    mergeLaserPacket(trailsRef.current, packet, performance.now());
    kick();
  }), [canvasId, selfId]);

  useEffect(() => () => cancelAnimationFrame(frameRef.current), []);

  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onExit(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, onExit]);

  const flush = (done: boolean) => {
    const stroke = strokeRef.current;
    if (!stroke) return;
    while (stroke.pending.length > 0 || done) {
      const points = stroke.pending.splice(0, LASER_MAX_POINTS_PER_PACKET);
      const last = done && stroke.pending.length === 0;
      sendRef.current({ canvasId, strokeId: stroke.id, points, color, ...(last ? { done: true } : {}) });
      if (last) break;
    }
    stroke.lastSent = performance.now();
  };

  const addPoint = (e: React.PointerEvent) => {
    const stroke = strokeRef.current;
    const vp = viewportRef.current;
    if (!stroke || !vp) return;
    const p = vp.screenToCanvas(e.clientX, e.clientY);
    const point = { x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10 };
    stroke.pending.push(point);
    mergeLaserPacket(trailsRef.current, { canvasId, strokeId: stroke.id, points: [point], color, userId: selfId }, performance.now());
    kick();
    if (stroke.pending.length >= LASER_MAX_POINTS_PER_PACKET || performance.now() - stroke.lastSent >= SEND_EVERY_MS) flush(false);
  };

  const end = (e: React.PointerEvent) => {
    if (!strokeRef.current) return;
    addPoint(e);
    flush(true);
    strokeRef.current = null;
  };

  return (
    <>
      <canvas
        ref={canvasRef}
        data-testid="laser-pointer-overlay"
        data-active={active ? 'true' : 'false'}
        className={`absolute inset-0 z-20 h-full w-full ${active ? 'cursor-crosshair touch-none' : 'pointer-events-none'}`}
        onPointerDown={active ? (e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          e.stopPropagation();
          e.currentTarget.setPointerCapture?.(e.pointerId);
          strokeRef.current = { id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`, pending: [], lastSent: performance.now() };
          addPoint(e);
        } : undefined}
        onPointerMove={active ? (e) => { if (strokeRef.current) addPoint(e); } : undefined}
        onPointerUp={active ? end : undefined}
        onPointerCancel={active ? end : undefined}
      />
      {active && (
        <div className="pointer-events-none absolute left-1/2 top-3 z-30 -translate-x-1/2 rounded-full border border-rose-400/60 bg-neutral-900/90 px-3 py-1 text-[11px] text-rose-100 shadow-lg" data-testid="laser-pointer-hint">
          {t.roomPlus.laserHint}
        </div>
      )}
    </>
  );
};
