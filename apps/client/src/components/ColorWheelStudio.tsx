import React, { useCallback, useEffect, useRef, useState } from 'react';
import { gamutMaxSaturation, gamutSaturationRanges, snapHsvToGamut, useGamutMask } from '../engine/color/gamutMask';
import { GamutMaskControls } from './GamutMaskControls';
import { hueToScreenAngle, screenAngleToHue, useColorWheelLayout } from '../engine/color/colorWheelLayout';
import { grayscaleFilterStyle } from '../engine/color/grayscaleView';

/** Saturation spans NOT allowed for a hue: the gaps between the mask's ranges inside 0..1 */
function gamutGaps(ranges: Array<[number, number]>): Array<[number, number]> {
  const gaps: Array<[number, number]> = [];
  let at = 0;
  for (const [lo, hi] of ranges) {
    if (lo > at + 1e-6) gaps.push([at, lo]);
    at = Math.max(at, hi);
  }
  if (at < 1 - 1e-6) gaps.push([at, 1]);
  return gaps;
}
import { Pipette, Palette } from 'lucide-react';
import { HARMONY_KINDS, type HarmonyKind } from '../engine/color/constantGray';
import { ColorMixingPad } from './ColorMixingPad';
import { DigitalMixingStrip } from './DigitalMixingStrip';
import { ToolWindow } from './workspace/ToolWindow';
import { startColorDrop } from './workspace/ColorDropController';
import { BrushProperties } from '../engine/BrushRenderer';
import { useUiScale } from '../theme/uiScale';
import { useI18n } from '../context/I18nContext';
import { recordUsedColor, useColorHistoryState, colorHistoryStore } from '../services/colorHistoryStore';
import { pickedColor } from './color/grayLock';
import { DEFAULT_COLORS, setColorSlot as setActiveSlot, slotColor, slotPatch, swappedColors, useColorSlot } from './color/activeColorSlot';
import { normalizeHexColor } from '../utils/colorPaletteIO';
import {
  type ColorWheelMode,
  type TriangleVerts,
  hslToRgb,
  rgbToHsl,
  getTriangleVertices,
  hsvToBarycentric,
  barycentricToHsv,
  clampPointToTriangleBarycentric,
  hsvToRgb,
  rgbToHex,
  hexToRgb,
  rgbToHsv,
} from '../utils/colorWheelMath';
import { ownerWindowOf, usePanelWindow } from './workspace/panelPopout';
import { atelierAlert } from './atelierDialogStore';

export {
  type ColorWheelMode,
  type TriangleVerts,
  hslToRgb,
  rgbToHsl,
  getTriangleVertices,
  hsvToBarycentric,
  barycentricToHsv,
  clampPointToTriangleBarycentric,
};

interface ColorWheelStudioProps {
  isOpen: boolean;
  onClose: () => void;
  brushProps: BrushProperties;
  onUpdateBrushProps: (props: Partial<BrushProperties>) => void;
  onActivateCanvasEyedropper?: () => void;
  embedded?: boolean;
  /** Edits one colour only (e.g. the outline colour): no background slot */
  single?: boolean;
}

const CHECKER_BG_STYLE: React.CSSProperties = {
  backgroundImage:
    'linear-gradient(45deg, #9ca3af 25%, transparent 25%), linear-gradient(-45deg, #9ca3af 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #9ca3af 75%), linear-gradient(-45deg, transparent 75%, #9ca3af 75%)',
  backgroundSize: '8px 8px',
  backgroundPosition: '0 0, 0 4px, 4px -4px, -4px 0px',
  backgroundColor: '#ffffff',
};

const WHEEL_MODE_STORAGE_KEY = 'atelier_color_wheel_mode';
const WHEEL_HARMONY_STORAGE_KEY = 'atelier_color_wheel_harmony';

const HARMONY_WHEEL_OFFSETS: Record<HarmonyKind, readonly number[]> = {
  complementary: [0, 180],
  splitComplementary: [0, 150, 210],
  triad: [0, 120, 240],
  analogous: [-30, 0, 30],
  tetrad: [0, 90, 180, 270],
};

function computeWheelHarmonyAnchors(
  hsv: [number, number, number],
  harmony: 'none' | HarmonyKind,
  hueOffset: number,
  center: number,
  innerR: number,
  outerR: number,
): Array<{ hue: number; hex: string; x: number; y: number; isPrimary: boolean }> {
  if (harmony === 'none') return [];
  const midR = (innerR + outerR) / 2;
  const ringThick = outerR - innerR;
  const stagger = Math.max(3, Math.min(5, ringThick * 0.28));
  return HARMONY_WHEEL_OFFSETS[harmony].map((offset, idx) => {
    const hue = ((hsv[0] + offset) % 360 + 360) % 360;
    const isPrimary = offset === 0;
    // Stagger secondary anchors radially so ±30° analogous dots never collide on compact mobile wheels
    const r = isPrimary ? midR : midR + (idx % 2 === 0 ? -stagger : stagger);
    const rad = (hueToScreenAngle(hue, hueOffset) * Math.PI) / 180;
    const [red, green, blue] = hsvToRgb(hue, Math.max(0.25, hsv[1]), Math.max(0.25, hsv[2]));
    return {
      hue,
      hex: rgbToHex(red, green, blue).toUpperCase(),
      x: center + Math.cos(rad) * r,
      y: center + Math.sin(rad) * r,
      isPrimary,
    };
  });
}

export const ColorWheelStudio: React.FC<ColorWheelStudioProps> = React.memo(({
  isOpen,
  onClose,
  brushProps,
  onUpdateBrushProps,
  onActivateCanvasEyedropper,
  embedded = false,
  single = false,
}) => {
  const { t } = useI18n();
  const panelWin = usePanelWindow();
  const studio = t.studio;
  const fgColor = slotColor(brushProps, 'fg');
  const bgColor = slotColor(brushProps, 'bg');

  // Which of the two is being picked; the swatch and history panels change the same one
  const selectedSlot = useColorSlot();
  const activeSlot = single ? 'fg' : selectedSlot;
  const [wheelMode, setWheelMode] = useState<ColorWheelMode>(() => {
    try {
      return localStorage.getItem(WHEEL_MODE_STORAGE_KEY) === 'hls-triangle' ? 'hls-triangle' : 'hsv-square';
    } catch {
      return 'hsv-square';
    }
  });
  const isTransparent = !single && Boolean(brushProps.isEraser);
  const currentColor = slotColor(brushProps, activeSlot);

  // HSV state
  const [hsv, setHsv] = useState<[number, number, number]>(() => {
    const [r, g, b] = hexToRgb(currentColor);
    return rgbToHsv(r, g, b);
  });
  const hsvRef = useRef<[number, number, number]>(hsv);
  const slotHueRef = useRef<{ fg: number; bg: number }>({
    fg: rgbToHsv(...hexToRgb(fgColor))[0],
    bg: rgbToHsv(...hexToRgb(bgColor))[0],
  });
  const lastEmittedRef = useRef<{ hex: string; slot: 'fg' | 'bg' } | null>(null);

  const [hexInput, setHexInput] = useState(currentColor);
  const [harmonyMode, setHarmonyMode] = useState<'none' | HarmonyKind>(() => {
    try {
      const saved = localStorage.getItem(WHEEL_HARMONY_STORAGE_KEY);
      if (saved && (HARMONY_KINDS as readonly string[]).includes(saved)) return saved as HarmonyKind;
    } catch {}
    return 'none';
  });
  const [tab, setTab] = useState<'wheel' | 'mixing'>('wheel');
  const { history } = useColorHistoryState();
  const showWheel = single || tab === 'wheel';

  const wheelCanvasRef = useRef<HTMLCanvasElement | null>(null);
  // 色域遮罩 (this viewer's setting): dims what is outside it and, with snap on, pulls wheel picks in
  const gamut = useGamutMask();
  const gamutRef = useRef(gamut);
  gamutRef.current = gamut;
  // 詳細色環設定: where red starts on the ring (screen angle = hue + offset)
  const { hueOffset, grayscale: grayWheel } = useColorWheelLayout();
  const hueOffsetRef = useRef(hueOffset);
  hueOffsetRef.current = hueOffset;
  const isDraggingWheel = useRef(false);
  const isDraggingSquare = useRef(false);

  // Sync HSV when external color slot changes (without resetting hue when touching white/black/gray or re-quantizing our own drag)
  useEffect(() => {
    const normHex = currentColor.toUpperCase();
    setHexInput(normHex);
    if (
      lastEmittedRef.current &&
      lastEmittedRef.current.slot === activeSlot &&
      lastEmittedRef.current.hex === normHex
    ) {
      lastEmittedRef.current = null;
      return;
    }
    lastEmittedRef.current = null;
    const [r, g, b] = hexToRgb(normHex);
    const next = rgbToHsv(r, g, b);
    if (r === g && g === b) {
      next[0] = slotHueRef.current[activeSlot];
    } else {
      slotHueRef.current[activeSlot] = next[0];
    }
    hsvRef.current = next;
    setHsv(next);
  }, [currentColor, activeSlot]);

  // Live color preview during drag (does not pollute history swatches)
  const applyLiveColor = useCallback((hex: string) => {
    const normHex = hex.toUpperCase();
    if (normHex !== currentColor.toUpperCase()) {
      lastEmittedRef.current = { hex: normHex, slot: activeSlot };
    }
    onUpdateBrushProps(slotPatch(activeSlot, hex));
  }, [activeSlot, currentColor, onUpdateBrushProps]);

  // Commit color to brushProps & push to history swatches on pointer release
  const applyColor = useCallback((hex: string) => {
    applyLiveColor(hex);
    // A swatch, the hex field or the eyedropper did not move the wheel: let the sync effect set the
    // wheel and square to this colour (切換色票時色輪停在上一個顏色)
    lastEmittedRef.current = null;
    setHexInput(hex.toUpperCase());
    recordUsedColor(hex);
  }, [applyLiveColor]);

  // Swap FG / BG (Key X)
  /** ColorDrop: drag a color swatch onto the canvas to fill there (a plain click still selects the slot). */
  const colorDropDown = (hex: string) => (e: React.PointerEvent<HTMLElement>) => {
    if (startColorDrop(e.nativeEvent, hex, { source: e.currentTarget })) e.stopPropagation();
  };

  const handleSwapSlots = useCallback(() => {
    const { fg, bg } = slotHueRef.current;
    slotHueRef.current = { fg: bg, bg: fg };
    onUpdateBrushProps(swappedColors({ color: fgColor, secondaryColor: bgColor }));
  }, [fgColor, bgColor, onUpdateBrushProps]);

  // Reset to default Black & White (Key D)
  const handleResetDefaultColors = useCallback(() => {
    onUpdateBrushProps(DEFAULT_COLORS);
  }, [onUpdateBrushProps]);

  const uiScale = useUiScale();

  // Render Wheel & SV square to Canvas (embedded docked mode fits swatches without scrolling)
  const WHEEL_SIZE = embedded ? (single ? 168 : 148) : 220;
  const CENTER = WHEEL_SIZE / 2;
  const OUTER_R = embedded ? 75 : 98;
  const INNER_R = embedded ? 58 : 76;
  const SQUARE_SIZE = embedded ? 72 : 96;

  useEffect(() => {
    const canvas = wheelCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // Retina / High-DPI + UI scale support for crisp color ring across 50–200% UI scale and 4K displays
    const dpr = typeof window !== 'undefined' ? Math.min(ownerWindowOf(canvas).devicePixelRatio || 1, 3) : 2;
    const targetPx = Math.round(WHEEL_SIZE * uiScale * dpr);
    if (canvas.width !== targetPx || canvas.height !== targetPx) {
      canvas.width = targetPx;
      canvas.height = targetPx;
    }
    // Set absolute DPR + UI scale transform to eliminate any recursive scale multiplication bugs
    const drawScale = targetPx / WHEEL_SIZE;
    ctx.setTransform(drawScale, 0, 0, drawScale, 0, 0);
    ctx.clearRect(0, 0, WHEEL_SIZE, WHEEL_SIZE);

    // 1. Draw outer hue ring with high sub-degree resolution, turned by the 色環 start angle
    const offsetRad = (hueOffset * Math.PI) / 180;
    for (let angle = 0; angle < 360; angle += 0.5) {
      const startAngle = ((angle - 0.75) * Math.PI) / 180;
      const endAngle = ((angle + 0.75) * Math.PI) / 180;
      ctx.beginPath();
      ctx.arc(CENTER, CENTER, OUTER_R, startAngle + offsetRad, endAngle + offsetRad);
      ctx.arc(CENTER, CENTER, INNER_R, endAngle + offsetRad, startAngle + offsetRad, true);
      ctx.fillStyle = `hsl(${angle}, 100%, 50%)`;
      ctx.fill();
    }

    // Gamut mask: each hue on the ring darkens by how little saturation the mask leaves it
    if (gamut.enabled) {
      for (let angle = 0; angle < 360; angle += 2) {
        const dim = 0.72 * (1 - gamutMaxSaturation(angle + 1, gamut));
        if (dim < 0.01) continue;
        ctx.beginPath();
        ctx.arc(CENTER, CENTER, OUTER_R + 0.5, ((angle - 0.2) * Math.PI) / 180 + offsetRad, ((angle + 2.2) * Math.PI) / 180 + offsetRad);
        ctx.arc(CENTER, CENTER, INNER_R - 0.5, ((angle + 2.2) * Math.PI) / 180 + offsetRad, ((angle - 0.2) * Math.PI) / 180 + offsetRad, true);
        ctx.fillStyle = `rgba(0,0,0,${dim.toFixed(3)})`;
        ctx.fill();
      }
    }

    // Indicator for current Hue on outer ring
    const curHue = hsv[0];
    const hueRad = (hueToScreenAngle(curHue, hueOffset) * Math.PI) / 180;
    const midR = (OUTER_R + INNER_R) / 2;
    const hx = CENTER + Math.cos(hueRad) * midR;
    const hy = CENTER + Math.sin(hueRad) * midR;

    ctx.beginPath();
    ctx.arc(hx, hy, 6, 0, Math.PI * 2);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#000000';
    ctx.stroke();

    // Order 22: Harmony anchor markers directly on the main hue ring
    const anchors = computeWheelHarmonyAnchors(hsv, harmonyMode, hueOffset, CENTER, INNER_R, OUTER_R);
    if (anchors.length > 0) {
      ctx.save();
      ctx.setLineDash([2, 2]);
      ctx.strokeStyle = 'rgba(255,255,255,0.5)';
      ctx.lineWidth = 1;
      for (const a of anchors) {
        if (a.isPrimary) continue;
        ctx.beginPath();
        ctx.moveTo(hx, hy);
        ctx.lineTo(a.x, a.y);
        ctx.stroke();
      }
      ctx.setLineDash([]);
      const secR = embedded ? 4.5 : 5.5;
      for (const a of anchors) {
        if (a.isPrimary) continue;
        ctx.beginPath();
        ctx.arc(a.x, a.y, secR, 0, Math.PI * 2);
        ctx.fillStyle = a.hex;
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = '#000000';
        ctx.stroke();
        ctx.lineWidth = 1;
        ctx.strokeStyle = '#FFFFFF';
        ctx.stroke();
      }
      ctx.restore();
    }

    // 2. Draw inner SV square or HLS triangle
    if (wheelMode === 'hls-triangle') {
      // The triangle's colour corner points at the hue on the (turned) ring
      const tri = getTriangleVertices(CENTER, CENTER, INNER_R - 4, hueToScreenAngle(curHue, hueOffset));
      const minX = Math.min(tri.c[0], tri.w[0], tri.k[0]);
      const maxX = Math.max(tri.c[0], tri.w[0], tri.k[0]);
      const minY = Math.min(tri.c[1], tri.w[1], tri.k[1]);
      const maxY = Math.max(tri.c[1], tri.w[1], tri.k[1]);
      const bw = maxX - minX + 2;
      const bh = maxY - minY + 2;

      ctx.save();
      ctx.beginPath();
      ctx.moveTo(tri.c[0], tri.c[1]);
      ctx.lineTo(tri.w[0], tri.w[1]);
      ctx.lineTo(tri.k[0], tri.k[1]);
      ctx.closePath();
      ctx.clip();

      // Base black (K = 1)
      ctx.fillStyle = '#000000';
      ctx.fillRect(minX - 1, minY - 1, bw, bh);

      // White ramp from V_W -> edge V_C-V_K
      const mCKx = (tri.c[0] + tri.k[0]) / 2;
      const mCKy = (tri.c[1] + tri.k[1]) / 2;
      const wGrad = ctx.createLinearGradient(tri.w[0], tri.w[1], mCKx, mCKy);
      wGrad.addColorStop(0, 'rgba(255,255,255,1)');
      wGrad.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = wGrad;
      ctx.fillRect(minX - 1, minY - 1, bw, bh);

      // Additive pure-hue ramp from V_C -> edge V_W-V_K (exact barycentric w_C*pure + w_W*white)
      const [pr, pg, pb] = hsvToRgb(curHue, 1, 1);
      const mWKx = (tri.w[0] + tri.k[0]) / 2;
      const mWKy = (tri.w[1] + tri.k[1]) / 2;
      ctx.globalCompositeOperation = 'lighter';
      const cGrad = ctx.createLinearGradient(tri.c[0], tri.c[1], mWKx, mWKy);
      cGrad.addColorStop(0, `rgba(${pr},${pg},${pb},1)`);
      cGrad.addColorStop(1, `rgba(${pr},${pg},${pb},0)`);
      ctx.fillStyle = cGrad;
      ctx.fillRect(minX - 1, minY - 1, bw, bh);
      ctx.restore();

      // Triangle border
      ctx.beginPath();
      ctx.moveTo(tri.c[0], tri.c[1]);
      ctx.lineTo(tri.w[0], tri.w[1]);
      ctx.lineTo(tri.k[0], tri.k[1]);
      ctx.closePath();
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(255,255,255,0.22)';
      ctx.stroke();

      // Gamut mask: saturation is constant along lines from the black corner, so each disallowed
      // span is a wedge from black to the pure-hue / white edge
      if (gamut.enabled) {
        const at = (s: number) => [tri.w[0] + (tri.c[0] - tri.w[0]) * s, tri.w[1] + (tri.c[1] - tri.w[1]) * s];
        ctx.fillStyle = 'rgba(0,0,0,0.62)';
        for (const [lo, hi] of gamutGaps(gamutSaturationRanges(curHue, gamut))) {
          const [ax, ay] = at(lo);
          const [bx, by] = at(hi);
          ctx.beginPath();
          ctx.moveTo(tri.k[0], tri.k[1]);
          ctx.lineTo(ax, ay);
          ctx.lineTo(bx, by);
          ctx.closePath();
          ctx.fill();
        }
      }

      // Cursor dot from barycentric weights
      const [wc, ww, wk] = hsvToBarycentric(hsv[1], hsv[2]);
      const tx = wc * tri.c[0] + ww * tri.w[0] + wk * tri.k[0];
      const ty = wc * tri.c[1] + ww * tri.w[1] + wk * tri.k[1];
      ctx.beginPath();
      ctx.arc(tx, ty, 5, 0, Math.PI * 2);
      ctx.fillStyle = '#FFFFFF';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#000000';
      ctx.stroke();
    } else {
      const sx = CENTER - SQUARE_SIZE / 2;
      const sy = CENTER - SQUARE_SIZE / 2;

      // Base color for Hue
      ctx.fillStyle = `hsl(${curHue}, 100%, 50%)`;
      ctx.fillRect(sx, sy, SQUARE_SIZE, SQUARE_SIZE);

      // White gradient horizontal (Saturation 0 -> 1)
      const whiteGrad = ctx.createLinearGradient(sx, sy, sx + SQUARE_SIZE, sy);
      whiteGrad.addColorStop(0, '#FFFFFF');
      whiteGrad.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = whiteGrad;
      ctx.fillRect(sx, sy, SQUARE_SIZE, SQUARE_SIZE);

      // Black gradient vertical (Value 1 -> 0)
      const blackGrad = ctx.createLinearGradient(sx, sy, sx, sy + SQUARE_SIZE);
      blackGrad.addColorStop(0, 'rgba(0,0,0,0)');
      blackGrad.addColorStop(1, '#000000');
      ctx.fillStyle = blackGrad;
      ctx.fillRect(sx, sy, SQUARE_SIZE, SQUARE_SIZE);

      // Inner SV square border
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(255,255,255,0.2)';
      ctx.strokeRect(sx, sy, SQUARE_SIZE, SQUARE_SIZE);

      // Gamut mask: columns (saturations) this hue may not use are dimmed, the edges marked
      if (gamut.enabled) {
        const ranges = gamutSaturationRanges(curHue, gamut);
        ctx.fillStyle = 'rgba(0,0,0,0.62)';
        for (const [lo, hi] of gamutGaps(ranges)) ctx.fillRect(sx + lo * SQUARE_SIZE, sy, (hi - lo) * SQUARE_SIZE, SQUARE_SIZE);
        ctx.strokeStyle = 'rgba(255,255,255,0.85)';
        ctx.lineWidth = 1;
        for (const [lo, hi] of ranges) {
          for (const edge of [lo, hi]) {
            if (edge <= 1e-6 || edge >= 1 - 1e-6) continue;
            ctx.beginPath();
            ctx.moveTo(sx + edge * SQUARE_SIZE, sy);
            ctx.lineTo(sx + edge * SQUARE_SIZE, sy + SQUARE_SIZE);
            ctx.stroke();
          }
        }
      }

      // Indicator for current S, V in square
      const svX = sx + hsv[1] * SQUARE_SIZE;
      const svY = sy + (1 - hsv[2]) * SQUARE_SIZE;

      ctx.beginPath();
      ctx.arc(svX, svY, 5, 0, Math.PI * 2);
      ctx.fillStyle = '#FFFFFF';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#000000';
      ctx.stroke();
    }
  }, [hsv, wheelMode, isOpen, showWheel, uiScale, WHEEL_SIZE, gamut, hueOffset, harmonyMode, embedded]);

  // Pointer interactions on Canvas with accurate CSS-to-Canvas coordinate projection
  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const rect = e.currentTarget.getBoundingClientRect();
    const scaleX = WHEEL_SIZE / (rect.width || WHEEL_SIZE);
    const scaleY = WHEEL_SIZE / (rect.height || WHEEL_SIZE);
    const x = (e.clientX - rect.left) * scaleX;
    const y = (e.clientY - rect.top) * scaleY;

    const dx = x - CENTER;
    const dy = y - CENTER;
    const dist = Math.hypot(dx, dy);

    // Check if clicked in inner area (SV square or HLS triangle)
    if (wheelMode === 'hls-triangle') {
      if (dist < INNER_R - 2) {
        isDraggingSquare.current = true;
        try { e.currentTarget.setPointerCapture(e.pointerId); } catch {}
        updateSVFromCoords(x, y);
        return;
      }
    } else {
      const sx = CENTER - SQUARE_SIZE / 2;
      const sy = CENTER - SQUARE_SIZE / 2;
      if (x >= sx && x <= sx + SQUARE_SIZE && y >= sy && y <= sy + SQUARE_SIZE) {
        isDraggingSquare.current = true;
        try { e.currentTarget.setPointerCapture(e.pointerId); } catch {}
        updateSVFromCoords(x, y);
        return;
      }
    }

    // Order 22: Check if user tapped a secondary harmony anchor dot to switch foreground color directly
    const anchors = computeWheelHarmonyAnchors(hsvRef.current, harmonyMode, hueOffsetRef.current, CENTER, INNER_R, OUTER_R);
    const hitAnchor = anchors.find((a) => !a.isPrimary && Math.hypot(a.x - x, a.y - y) <= (embedded ? 8 : 9));
    if (hitAnchor) {
      applyColor(hitAnchor.hex);
      return;
    }

    // Check if clicked on Hue ring
    if (dist >= INNER_R - 6 && dist <= OUTER_R + 6) {
      isDraggingWheel.current = true;
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch {}
      updateHueFromCoords(x, y);
      return;
    }
  };

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isDraggingWheel.current && !isDraggingSquare.current) return;
    e.preventDefault();
    e.stopPropagation();
    const rect = e.currentTarget.getBoundingClientRect();
    const scaleX = WHEEL_SIZE / (rect.width || WHEEL_SIZE);
    const scaleY = WHEEL_SIZE / (rect.height || WHEEL_SIZE);
    const x = (e.clientX - rect.left) * scaleX;
    const y = (e.clientY - rect.top) * scaleY;

    if (isDraggingWheel.current) {
      updateHueFromCoords(x, y);
    } else if (isDraggingSquare.current) {
      updateSVFromCoords(x, y);
    }
  };

  const handleCanvasPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (isDraggingWheel.current || isDraggingSquare.current) {
      // Commit and save to recent swatches using latest ref so fast taps don't push the previous color
      const cur = hsvRef.current;
      const [r, g, b] = hsvToRgb(cur[0], cur[1], cur[2]);
      const hex = rgbToHex(r, g, b);
      recordUsedColor(hex);
    }
    isDraggingWheel.current = false;
    isDraggingSquare.current = false;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {}
  };

  const updateHueFromCoords = (x: number, y: number) => {
    const dx = x - CENTER;
    const dy = y - CENTER;
    const angle = Math.round(screenAngleToHue((Math.atan2(dy, dx) * 180) / Math.PI, hueOffsetRef.current)) % 360;

    const cur = hsvRef.current;
    const newHsv = snapHsvToGamut([angle, cur[1], cur[2]], gamutRef.current);
    slotHueRef.current[activeSlot] = newHsv[0];
    hsvRef.current = newHsv;
    setHsv(newHsv);
    const [r, g, b] = hsvToRgb(newHsv[0], newHsv[1], newHsv[2]);
    const hex = rgbToHex(r, g, b);
    setHexInput(hex);
    applyLiveColor(hex);
  };

  const updateSVFromCoords = (x: number, y: number) => {
    const cur = hsvRef.current;
    let newHsv: [number, number, number];
    if (wheelMode === 'hls-triangle') {
      const tri = getTriangleVertices(CENTER, CENTER, INNER_R - 4, hueToScreenAngle(cur[0], hueOffsetRef.current));
      const [wc, ww] = clampPointToTriangleBarycentric(x, y, tri);
      newHsv = barycentricToHsv(cur[0], wc, ww, cur[1]);
    } else {
      const sx = CENTER - SQUARE_SIZE / 2;
      const sy = CENTER - SQUARE_SIZE / 2;
      const clampedX = Math.max(sx, Math.min(sx + SQUARE_SIZE, x));
      const clampedY = Math.max(sy, Math.min(sy + SQUARE_SIZE, y));
      const s = (clampedX - sx) / SQUARE_SIZE;
      const v = 1 - (clampedY - sy) / SQUARE_SIZE;
      newHsv = [cur[0], s, v];
    }
    newHsv = snapHsvToGamut(newHsv, gamutRef.current, { keepHue: true });

    hsvRef.current = newHsv;
    setHsv(newHsv);
    const [r, g, b] = hsvToRgb(newHsv[0], newHsv[1], newHsv[2]);
    const hex = rgbToHex(r, g, b);
    setHexInput(hex);
    applyLiveColor(hex);
  };

  // Eyedropper API
  const handleNativeEyedropper = async () => {
    if ('EyeDropper' in window) {
      try {
        const eyeDropper = new (window as any).EyeDropper();
        const result = await eyeDropper.open();
        if (result && result.sRGBHex) {
          applyColor(pickedColor(result.sRGBHex.toUpperCase(), currentColor));
        }
      } catch {}
    } else if (onActivateCanvasEyedropper) {
      onActivateCanvasEyedropper();
      onClose();
    } else {
      await atelierAlert(studio.eyedropperUnavailable, { targetWindow: panelWin });
    }
  };

  if (!isOpen && !embedded) return null;

  const compactEmbedded = embedded && !single;
  const normalizedCurrentColor = normalizeHexColor(currentColor);
  const innerContent = (
    <div className={`flex w-full flex-col ${compactEmbedded ? 'gap-2' : 'gap-2.5'} text-white`}
      data-grayscale-wheel={grayWheel || undefined} style={{ filter: grayscaleFilterStyle(grayWheel) }}>

        {/* Docked panel: one compact row (swatches, transparent eraser, swap, reset, eyedropper, hex) */}
        {(
          <div className="flex items-center gap-1.5 flex-wrap">
            {single ? (
              <span data-color-drop-source="studio" onPointerDown={colorDropDown(fgColor)} title={t.colorDrop.hint}
                className="h-7 w-7 shrink-0 cursor-grab rounded-md border-2 border-neutral-600" style={{ backgroundColor: fgColor, touchAction: 'none' }} aria-hidden />
            ) : (
              <>
                <div className="relative h-9 w-9 shrink-0">
                  <button
                    type="button"
                    data-color-drop-source="studio-bg"
                    onClick={() => { setActiveSlot('bg'); onUpdateBrushProps({ isEraser: false }); }}
                    onPointerDown={colorDropDown(bgColor)}
                    style={{ backgroundColor: bgColor, touchAction: 'none' }}
                    title={`${studio.backgroundColor} · ${t.colorDrop.hint}`}
                    aria-label={studio.backgroundColor}
                    className={`absolute bottom-0 right-0 h-5 w-5 rounded border-2 ${!isTransparent && activeSlot === 'bg' ? 'z-10 border-indigo-400' : 'border-neutral-600'}`}
                  />
                  <button
                    type="button"
                    data-color-drop-source="studio"
                    onClick={() => { setActiveSlot('fg'); onUpdateBrushProps({ isEraser: false }); }}
                    onPointerDown={colorDropDown(fgColor)}
                    style={{ backgroundColor: fgColor, touchAction: 'none' }}
                    title={`${studio.foregroundColor} · ${t.colorDrop.hint}`}
                    aria-label={studio.foregroundColor}
                    className={`absolute left-0 top-0 h-6 w-6 rounded-md border-2 ${!isTransparent && activeSlot === 'fg' ? 'z-10 border-indigo-400' : 'border-neutral-600'}`}
                  />
                </div>
                <button
                  type="button"
                  onClick={() => onUpdateBrushProps({ isEraser: !isTransparent })}
                  title={t.studio.transparentColor}
                  aria-label={t.studio.transparentColor}
                  aria-pressed={isTransparent}
                  style={CHECKER_BG_STYLE}
                  className={`h-7 w-7 shrink-0 rounded-md border-2 transition cursor-pointer ${
                    isTransparent
                      ? 'border-indigo-400 ring-2 ring-indigo-400/70 scale-105'
                      : 'border-neutral-600 hover:border-neutral-400 opacity-90 hover:opacity-100'
                  }`}
                />
                <button type="button" onClick={handleSwapSlots} title={`${studio.swapColors} (X)`} aria-label={studio.swapColors} className="atelier-icon-btn h-7 w-7 text-xs">⇄</button>
                <button type="button" onClick={handleResetDefaultColors} title={`${studio.resetColors} (D)`} aria-label={studio.resetColors} className="atelier-icon-btn h-7 w-7 text-xs">◩</button>
              </>
            )}
            <button type="button" onClick={handleNativeEyedropper} title={t.tools.eyedropper} aria-label={t.tools.eyedropper} className="atelier-icon-btn h-7 w-7"><Pipette className="h-3.5 w-3.5" /></button>
            <input type="text" value={hexInput} aria-label={t.studio.hexColor}
              onChange={(e) => {
                const val = e.target.value.toUpperCase();
                setHexInput(val);
                if (/^#[0-9A-F]{6}$/i.test(val)) applyColor(val);
              }}
              maxLength={7} className="atelier-field ml-auto h-7 w-[72px] px-1.5 font-mono text-[11px] uppercase" />
          </div>
        )}

        {showWheel ? (
          <div className={`flex items-center justify-center ${compactEmbedded ? 'py-0' : 'py-1'} overflow-hidden w-full`}>
            <canvas
              ref={wheelCanvasRef}
              width={WHEEL_SIZE}
              height={WHEEL_SIZE}
              onPointerDown={handleCanvasPointerDown}
              onPointerMove={handleCanvasPointerMove}
              onPointerUp={handleCanvasPointerUp}
              onPointerCancel={handleCanvasPointerUp}
              style={{
                width: `${(WHEEL_SIZE / 16).toFixed(5)}rem`,
                height: 'auto',
                maxWidth: '100%',
                aspectRatio: '1 / 1',
                touchAction: 'none',
              }}
              className="cursor-crosshair touch-none rounded-full shadow-inner block mx-auto shrink-0 select-none"
            />
          </div>
        ) : (
          <ColorMixingPad currentColor={currentColor} onPickColor={applyColor} compact={compactEmbedded} />
        )}

        {single && (
          <div className="grid grid-cols-8 gap-1.5" data-testid="color-history-list">
            {history.slice(0, 16).map((color) => (
              <button key={color} type="button" onClick={() => applyColor(color)} data-color-swatch={color}
                style={{ backgroundColor: color }} title={color} aria-label={color}
                className={`w-full aspect-square rounded-md border transition hover:scale-105 active:scale-95 ${normalizeHexColor(currentColor) === color ? 'border-indigo-400 ring-1 ring-indigo-400' : 'border-neutral-600'}`} />
            ))}
          </div>
        )}

        {!single && (
          <div role="group" aria-label={studio.colorPalette} className="grid grid-cols-2 gap-1 rounded-lg border border-neutral-800 bg-neutral-900/60 p-0.5">
            {([['wheel', studio.tabWheel], ['mixing', studio.tabMixingPad]] as const).map(([id, label]) => (
              <button key={id} type="button" data-testid={`color-tab-${id}`} aria-pressed={tab === id} onClick={() => setTab(id)}
                className={`min-h-7 rounded-md px-1.5 text-[11px] font-medium ${tab === id ? 'bg-indigo-600 text-white' : 'text-neutral-300 hover:bg-neutral-800'}`}>
                {label}
              </button>
            ))}
          </div>
        )}

        {showWheel && (
          <div className="grid grid-cols-2 gap-1 bg-neutral-900/60 p-0.5 rounded-lg border border-neutral-800/80">
            {([
              { id: 'hsv-square', label: t.studio.wheelHsvSquare },
              { id: 'hls-triangle', label: t.studio.wheelHlsTriangle },
            ] as const).map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => {
                  setWheelMode(m.id);
                  try { localStorage.setItem(WHEEL_MODE_STORAGE_KEY, m.id); } catch {}
                }}
                aria-pressed={wheelMode === m.id}
                className={`py-1 px-1.5 rounded-md text-[10px] font-medium transition cursor-pointer truncate ${
                  wheelMode === m.id
                    ? 'bg-indigo-600 text-white shadow'
                    : 'text-neutral-300 hover:bg-neutral-800'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>
        )}

        {showWheel && !single && (
          <div data-testid="wheel-harmony-controls" className="flex flex-col gap-1 rounded-lg border border-neutral-800/80 bg-neutral-900/60 p-1.5">
            <div className="flex items-center justify-between gap-1.5">
              <span className="text-[10px] text-neutral-400">{t.studio.harmonyWheelLabel}</span>
              <select
                data-testid="wheel-harmony-select"
                aria-label={t.studio.harmonyWheelLabel}
                value={harmonyMode}
                onChange={(e) => {
                  const next = e.target.value as 'none' | HarmonyKind;
                  setHarmonyMode(next);
                  try { localStorage.setItem(WHEEL_HARMONY_STORAGE_KEY, next); } catch {}
                }}
                className="rounded border border-neutral-700 bg-neutral-950 px-1.5 py-0.5 text-[10px] text-neutral-200"
              >
                <option value="none">{t.studio.harmonyNone}</option>
                {HARMONY_KINDS.map((k) => (
                  <option key={k} value={k}>{t.valuePicker.harmonies[k]}</option>
                ))}
              </select>
            </div>
            {harmonyMode !== 'none' && (() => {
              const anchors = computeWheelHarmonyAnchors(hsv, harmonyMode, hueOffset, CENTER, INNER_R, OUTER_R);
              return (
                <div className="flex items-center gap-1">
                  <div className="flex flex-1 gap-1">
                    {anchors.map((a, idx) => (
                      <button
                        key={`${a.hue}-${idx}`}
                        type="button"
                        data-testid={`wheel-harmony-swatch-${idx}`}
                        onClick={() => applyColor(a.hex)}
                        title={a.hex}
                        aria-label={a.hex}
                        style={{ backgroundColor: a.hex }}
                        className={`h-5 flex-1 rounded border transition hover:scale-105 ${a.isPrimary ? 'border-white ring-1 ring-indigo-400' : 'border-neutral-600'}`}
                      />
                    ))}
                  </div>
                  <button
                    type="button"
                    data-testid="wheel-harmony-add-set"
                    onClick={() => {
                      const colors = anchors.map((a) => ({ hex: a.hex }));
                      colorHistoryStore.importPaletteSet(`${t.valuePicker.harmonies[harmonyMode]} ${anchors[0]?.hex ?? ''}`.trim(), colors);
                    }}
                    className="shrink-0 rounded border border-neutral-700 bg-neutral-800 px-1.5 py-0.5 text-[10px] text-neutral-200 hover:bg-neutral-700"
                  >
                    {t.studio.harmonyAddSet}
                  </button>
                </div>
              );
            })()}
          </div>
        )}
        {showWheel && !single && <GamutMaskControls hsv={hsv} />}
        {!single && <DigitalMixingStrip currentColor={currentColor} onPickColor={applyColor} />}

    </div>
  );

  if (embedded) return innerContent;

  return (
    <ToolWindow id="color-studio" title={t.studio.colorWheel} icon={<Palette />} onClose={onClose}
      initial={{ x: -292, y: 96, w: 280, h: 0 }} minW={240}>
      {innerContent}
    </ToolWindow>
  );
});
ColorWheelStudio.displayName = 'ColorWheelStudio';
