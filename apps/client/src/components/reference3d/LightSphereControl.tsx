/**
 * Interactive 3D Light Direction Sphere (drag the lit sphere to move directional light azimuth & elevation).
 * Previews direct light color, ambient fill color, and cel-shading sharpness in real time.
 */
import React, { useEffect, useRef } from 'react';
import type { Scene3DLight } from '../../engine/reference3d/scene3d';
import { clamp01, evaluateCelRamp, hexToRgbNorm } from '../../engine/reference3d/scene3dLighting';

interface Props {
  light: Scene3DLight;
  onStartDrag?: () => void;
  onChangeDirection: (azimuth: number, elevation: number) => void;
  size?: number;
}

const DEG = Math.PI / 180;

export function LightSphereControl({ light, onStartDrag, onChangeDirection, size = 112 }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const draggingRef = useRef<number | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const px = Math.round(size * dpr);
    if (canvas.width !== px || canvas.height !== px) {
      canvas.width = px;
      canvas.height = px;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const img = ctx.createImageData(px, px);
    const data = img.data;
    const az = light.azimuth * DEG;
    const el = light.elevation * DEG;
    const lx = Math.cos(el) * Math.sin(az);
    const ly = Math.sin(el);
    const lz = Math.cos(el) * Math.cos(az);

    const [dr, dg, db] = hexToRgbNorm(light.color);
    const [ar, ag, ab] = hexToRgbNorm(light.ambient.color);
    const [sr, sg, sb] = hexToRgbNorm(light.shadowColor);
    const ambWeight = clamp01(light.ambient.intensity * 0.45);
    const dirWeight = clamp01(light.intensity * 0.85);
    const radius = px * 0.43;
    const cx = px * 0.5;
    const cy = px * 0.5;

    for (let y = 0; y < px; y++) {
      const ny = (cy - y) / radius;
      for (let x = 0; x < px; x++) {
        const nx = (x - cx) / radius;
        const r2 = nx * nx + ny * ny;
        const idx = (y * px + x) * 4;
        if (r2 > 1.0) {
          // Dark studio backdrop box
          data[idx] = 28;
          data[idx + 1] = 28;
          data[idx + 2] = 33;
          data[idx + 3] = 255;
          continue;
        }
        const nz = Math.sqrt(Math.max(0, 1 - r2));
        const ndotl = clamp01(nx * lx + ny * ly + nz * lz);
        let shade = light.receiveLight
          ? evaluateCelRamp(ndotl, light.shading, light.sharpness, light.celThreshold)
          : 0.92;
        if (light.shading === 'smooth' && light.receiveLight) {
          // Slight specular glint so light direction reads clearly
          const hx = lx;
          const hy = ly;
          const hz = lz + 1;
          const hLen = Math.hypot(hx, hy, hz) || 1;
          const spec = Math.pow(clamp01((nx * hx + ny * hy + nz * hz) / hLen), 24) * 0.25;
          shade = clamp01(shade + spec);
        }

        let r: number;
        let g: number;
        let b: number;
        if (!light.receiveLight) {
          r = 0.86; g = 0.86; b = 0.88;
        } else if (light.shading !== 'smooth') {
          const lit = clamp01((shade - 0.18) / 0.82);
          r = sr * (1 - lit) * (0.45 + ambWeight * 0.6) + (dr * dirWeight + ar * ambWeight * 0.45) * lit;
          g = sg * (1 - lit) * (0.45 + ambWeight * 0.6) + (dg * dirWeight + ag * ambWeight * 0.45) * lit;
          b = sb * (1 - lit) * (0.45 + ambWeight * 0.6) + (db * dirWeight + ab * ambWeight * 0.45) * lit;
        } else {
          r = ar * ambWeight + dr * dirWeight * shade;
          g = ag * ambWeight + dg * dirWeight * shade;
          b = ab * ambWeight + db * dirWeight * shade;
        }

        // Anti-aliased outer edge
        const edge = r2 > 0.94 ? clamp01((1 - Math.sqrt(r2)) / 0.032) : 1;
        data[idx] = Math.round((clamp01(r) * 255) * edge + 28 * (1 - edge));
        data[idx + 1] = Math.round((clamp01(g) * 255) * edge + 28 * (1 - edge));
        data[idx + 2] = Math.round((clamp01(b) * 255) * edge + 33 * (1 - edge));
        data[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);

    // Subtle handle dot showing front-projected light position
    const hx = cx + lx * radius * 0.86;
    const hy = cy - ly * radius * 0.86;
    ctx.beginPath();
    ctx.arc(hx, hy, 3.2 * dpr, 0, Math.PI * 2);
    ctx.fillStyle = lz >= 0 ? '#ffffff' : '#94a3b8';
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.85)';
    ctx.lineWidth = 1.4 * dpr;
    ctx.fill();
    ctx.stroke();
  }, [light, size]);

  const updateFromClient = (clientX: number, clientY: number, backSide: boolean) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const r = rect.width * 0.43;
    const nx = ((clientX - rect.left) - rect.width * 0.5) / r;
    const ny = (rect.height * 0.5 - (clientY - rect.top)) / r;
    const len = Math.hypot(nx, ny);
    const clampedX = len > 1 ? nx / len : nx;
    const clampedY = len > 1 ? ny / len : ny;
    const nzMag = Math.sqrt(Math.max(0, 1 - clampedX * clampedX - clampedY * clampedY));
    const nz = backSide ? -nzMag : nzMag;
    const elevation = Math.round(Math.asin(Math.max(-1, Math.min(1, clampedY))) / DEG);
    const azimuth = Math.round(Math.atan2(clampedX, nz) / DEG);
    onChangeDirection(azimuth, Math.max(-89, Math.min(89, elevation)));
  };

  return (
    <canvas
      ref={canvasRef}
      width={size}
      height={size}
      data-testid="reference3d-light-sphere"
      style={{ width: size, height: size }}
      className="cursor-grab rounded-lg border border-neutral-700/80 shadow-inner active:cursor-grabbing"
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        draggingRef.current = e.pointerId;
        onStartDrag?.();
        updateFromClient(e.clientX, e.clientY, e.shiftKey);
      }}
      onPointerMove={(e) => {
        if (draggingRef.current !== e.pointerId) return;
        updateFromClient(e.clientX, e.clientY, e.shiftKey);
      }}
      onPointerUp={(e) => {
        if (draggingRef.current !== e.pointerId) return;
        draggingRef.current = null;
        try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
      }}
      onPointerCancel={(e) => {
        if (draggingRef.current === e.pointerId) draggingRef.current = null;
      }}
    />
  );
}
