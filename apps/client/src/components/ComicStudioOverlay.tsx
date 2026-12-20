import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ToolType } from '@atelier/shared';
import {
  Check,
  Columns,
  Grid,
  GripVertical,
  Maximize2,
  MessageCircle,
  MessageSquare,
  Merge,
  MousePointer2,
  Move,
  Plus,
  RotateCcw,
  Scissors,
  Sparkles,
  Trash2,
  Type,
  X,
  Zap,
} from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { FontPicker } from './FontPicker';
import {
  type BalloonGeometryResult,
  type BalloonShape,
  type ComicBalloonItem,
  DEFAULT_LINE_HEIGHT,
  DEFAULT_TAIL_CURVE,
  DEFAULT_TAIL_WIDTH,
  type TextOrientation,
  buildBalloonGeometry,
  buildBalloonRenderPlan,
  clamp,
  commandsToSvgPath,
  layoutBalloonText,
  normalizeAngleDeg,
  parseColorAlpha,
  renderBalloonTextToCanvas,
  renderBalloonToCanvas,
  resolveBalloonTailParams,
} from '../utils/comicBubbleGeometry';
import { clampFloatingToolbarPosition, type FloatingToolbarPosition } from '../utils/floatingToolbar';
import {
  cutPanel, distanceToPolygon, gutterForCut, mergePanels, PANEL_GUTTER_MAX, pointInConvex, polygonBounds, rectPolygon,
  segmentCrossesPolygon, snapCutAngle, DEFAULT_PANEL_GUTTERS, type PanelGutters, type PanelPoint,
} from '../engine/comicPanelCut';

export type { BalloonShape, TextOrientation, ComicBalloonItem };

export interface ComicPanelItem {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  borderWidth: number;
  borderColor: string;
  /** A cut panel: its corners in canvas px; x / y / width / height are then their box */
  points?: PanelPoint[];
}

const panelPolygon = (p: ComicPanelItem) => p.points ?? rectPolygon(p.x, p.y, p.width, p.height);

/** A cut panel follows its box when moved or resized */
function fitPanelPoints(orig: ComicPanelItem, next: ComicPanelItem): ComicPanelItem {
  if (!orig.points || next === orig) return next;
  const sx = orig.width > 0 ? next.width / orig.width : 1;
  const sy = orig.height > 0 ? next.height / orig.height : 1;
  return { ...next, points: orig.points.map((pt) => ({ x: next.x + (pt.x - orig.x) * sx, y: next.y + (pt.y - orig.y) * sy })) };
}

const GUTTER_KEY = 'atelier_comic_gutters_v1';
function loadGutters(): PanelGutters {
  try {
    const raw = JSON.parse(localStorage.getItem(GUTTER_KEY) || 'null');
    const pick = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(PANEL_GUTTER_MAX, v)) : d);
    return { horizontal: pick(raw?.horizontal, DEFAULT_PANEL_GUTTERS.horizontal), vertical: pick(raw?.vertical, DEFAULT_PANEL_GUTTERS.vertical) };
  } catch {
    return { ...DEFAULT_PANEL_GUTTERS };
  }
}

type PanelMode = 'select' | 'cut' | 'merge';

interface ComicStudioOverlayProps {
  currentTool: ToolType;
  canvasWidth: number;
  canvasHeight: number;
  canvasToScreen: (cx: number, cy: number) => { x: number; y: number };
  getCanvasViewCenter: () => { x: number; y: number };
  viewportZoom: number;
  onBakeToLayer: (renderedCanvas: HTMLCanvasElement) => boolean;
  onClose?: () => void;
}

type DragMode =
  | 'move'
  | 'nw'
  | 'ne'
  | 'se'
  | 'sw'
  | 'n'
  | 's'
  | 'w'
  | 'e'
  | 'tail'
  | 'tailBase'
  | 'tailCurve';

function getCanvasBasis(toScreen: (cx: number, cy: number) => { x: number; y: number }) {
  const o = toScreen(0, 0);
  const ex = toScreen(1, 0);
  const ey = toScreen(0, 1);
  const ux = ex.x - o.x;
  const uy = ex.y - o.y;
  const vx = ey.x - o.x;
  const vy = ey.y - o.y;
  const det = ux * vy - vx * uy;
  return { ux, uy, vx, vy, det };
}

function colorToHex6(color: string | undefined, fallback = '#ffffff'): string {
  if (!color) return fallback;
  const s = color.trim().toLowerCase();
  if (s === 'transparent' || s === 'none') return fallback;
  if (s.startsWith('#')) {
    const hex = s.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      return `#${hex[0]}${hex[0]}${hex[1]}${hex[1]}${hex[2]}${hex[2]}`;
    }
    if (hex.length >= 6) {
      return `#${hex.slice(0, 6)}`;
    }
  }
  const match = s.match(/^rgba?\(\s*([^)]+)\s*\)$/);
  if (match) {
    const inner = match[1].split('/')[0].trim();
    const parts = inner.includes(',') ? inner.split(',').map((p) => p.trim()) : inner.split(/\s+/);
    if (parts.length >= 3) {
      const toHex = (v: string) =>
        clamp(Math.round(parseFloat(v) || 0), 0, 255)
          .toString(16)
          .padStart(2, '0');
      return `#${toHex(parts[0])}${toHex(parts[1])}${toHex(parts[2])}`;
    }
  }
  return fallback;
}

function applyAlphaToColor(color: string, alpha01: number): string {
  const a = clamp(Math.round(alpha01 * 100) / 100, 0, 1);
  if (a <= 0.001) return 'transparent';
  const hex6 = colorToHex6(color, '#ffffff');
  if (a >= 0.999) return hex6.toUpperCase();
  const r = parseInt(hex6.slice(1, 3), 16);
  const g = parseInt(hex6.slice(3, 5), 16);
  const b = parseInt(hex6.slice(5, 7), 16);
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}

let cachedMeasureCtx: CanvasRenderingContext2D | null = null;
function measureBrowserTextWidth(text: string, font: string): number {
  if (typeof document === 'undefined') return text.length * 10;
  if (!cachedMeasureCtx) {
    const c = document.createElement('canvas');
    cachedMeasureCtx = c.getContext('2d');
  }
  if (!cachedMeasureCtx) return text.length * 10;
  cachedMeasureCtx.font = font;
  return cachedMeasureCtx.measureText(text).width;
}

export const ComicStudioOverlay: React.FC<ComicStudioOverlayProps> = ({
  currentTool,
  canvasWidth,
  canvasHeight,
  canvasToScreen,
  getCanvasViewCenter,
  viewportZoom,
  onBakeToLayer,
  onClose,
}) => {
  const { t } = useI18n();
  const maskIdPrefix = useId().replace(/[^a-zA-Z0-9_-]/g, '_');
  const canvasToScreenRef = useRef(canvasToScreen);
  canvasToScreenRef.current = canvasToScreen;

  const isPanelActive = currentTool === 'comic_panel';
  const isBalloonActive = currentTool === 'comic_balloon';
  // Text is a text layer of its own now (the text tool in CanvasWorkspace), not part of this overlay
  const isTextActive = false;
  const isActive = isPanelActive || isBalloonActive;

  const [toolbarPos, setToolbarPos] = useState<FloatingToolbarPosition | null>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const toolbarGripRef = useRef<HTMLButtonElement>(null);
  const toolbarDragRef = useRef<{ pointerId: number; offsetX: number; offsetY: number } | null>(null);

  useLayoutEffect(() => {
    const overlay = overlayRef.current;
    const toolbar = toolbarRef.current;
    if (!isActive || !overlay || !toolbar) return;

    const reclamp = () => {
      const { width: toolbarW, height: toolbarH } = toolbar.getBoundingClientRect();
      const { width: containerW, height: containerH } = overlay.getBoundingClientRect();
      setToolbarPos((current) => {
        if (!current) return current;
        const next = clampFloatingToolbarPosition(current.x, current.y, toolbarW, toolbarH, containerW, containerH);
        return next.x === current.x && next.y === current.y ? current : next;
      });
    };
    const observer = new ResizeObserver(reclamp);
    observer.observe(overlay, { box: 'border-box' });
    observer.observe(toolbar, { box: 'border-box' });
    reclamp();

    return () => {
      observer.disconnect();
      toolbarDragRef.current = null;
    };
  }, [isActive]);

  const startToolbarDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    const { currentTarget: toolbar, target } = e;
    const overlay = overlayRef.current;
    if (!overlay || toolbarDragRef.current || e.button !== 0 || !e.isPrimary) return;
    if (!(target instanceof Element) || !toolbar.contains(target)) return;
    const grip = toolbarGripRef.current;
    const captureTarget = grip?.contains(target) ? grip : toolbar;
    if (captureTarget === toolbar && target.closest('button, input, select, textarea, label, a, [role="slider"]')) return;

    const bounds = overlay.getBoundingClientRect();
    const rect = toolbar.getBoundingClientRect();
    captureTarget.setPointerCapture(e.pointerId);
    toolbarDragRef.current = {
      pointerId: e.pointerId,
      offsetX: e.clientX - rect.left,
      offsetY: e.clientY - rect.top,
    };
    e.stopPropagation();
    setToolbarPos(clampFloatingToolbarPosition(
      rect.left - bounds.left, rect.top - bounds.top, rect.width, rect.height, bounds.width, bounds.height,
    ));
  };

  const moveToolbarDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = toolbarDragRef.current;
    const overlay = overlayRef.current;
    if (!overlay || drag?.pointerId !== e.pointerId) return;
    const bounds = overlay.getBoundingClientRect();
    const { width, height } = e.currentTarget.getBoundingClientRect();
    e.stopPropagation();
    setToolbarPos(clampFloatingToolbarPosition(
      e.clientX - bounds.left - drag.offsetX,
      e.clientY - bounds.top - drag.offsetY,
      width, height, bounds.width, bounds.height,
    ));
  };

  const endToolbarDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (toolbarDragRef.current?.pointerId !== e.pointerId) return;
    toolbarDragRef.current = null;
    e.stopPropagation();
  };

  // Comic Panels state
  // Starts empty: pick a layout or draw panels (the demo frames used to appear on every canvas)
  const [panels, setPanels] = useState<ComicPanelItem[]>([]);

  const [activePanelId, setActivePanelId] = useState<string | null>(null);
  // 分格切割／合併: drag a line across panels
  const [panelMode, setPanelMode] = useState<PanelMode>('select');
  const [gutters, setGuttersState] = useState<PanelGutters>(loadGutters);
  const [cutLine, setCutLine] = useState<{ a: PanelPoint; b: PanelPoint; pointerId: number } | null>(null);
  const [panelNotice, setPanelNotice] = useState<string | null>(null);
  const setGutters = (next: PanelGutters) => {
    setGuttersState(next);
    try { localStorage.setItem(GUTTER_KEY, JSON.stringify(next)); } catch { /* not kept */ }
  };
  useEffect(() => {
    if (!panelNotice) return;
    const id = window.setTimeout(() => setPanelNotice(null), 2600);
    return () => window.clearTimeout(id);
  }, [panelNotice]);

  // Balloons & Text Items
  const [balloons, setBalloons] = useState<ComicBalloonItem[]>([]);

  const [activeBalloonId, setActiveBalloonId] = useState<string | null>(null);
  const [editingBalloonId, setEditingBalloonId] = useState<string | null>(null);
  const [activeLayout, setActiveLayout] = useState<string>('');

  useEffect(() => {
    if (!isBalloonActive) {
      setEditingBalloonId(null);
    }
  }, [isBalloonActive]);

  // Dragging and Resizing Ref for balloons
  const dragRef = useRef<{
    mode: DragMode;
    balloonId: string;
    startScreen: { x: number; y: number };
    origBalloon: ComicBalloonItem;
    origGeom: BalloonGeometryResult;
    moved: boolean;
  } | null>(null);

  // Dragging and Resizing Ref for panels
  const panelDragRef = useRef<{
    mode: DragMode;
    panelId: string;
    startScreen: { x: number; y: number };
    origPanel: ComicPanelItem;
  } | null>(null);

  // Layout Presets
  const handleApplyLayout = (type: '4koma' | '2h' | '2v' | '3koma' | '6grid' | 'full') => {
    setActiveLayout(type);
    const margin = 80;
    const gutter = 24;
    const totalW = canvasWidth - margin * 2;
    const totalH = canvasHeight - margin * 2;
    const newPanels: ComicPanelItem[] = [];

    if (type === '4koma') {
      const panelH = Math.floor((totalH - gutter * 3) / 4);
      for (let i = 0; i < 4; i++) {
        newPanels.push({
          id: `koma_${i + 1}`,
          x: margin,
          y: margin + i * (panelH + gutter),
          width: totalW,
          height: panelH,
          borderWidth: 4,
          borderColor: '#000000',
        });
      }
    } else if (type === '2h') {
      const panelH = Math.floor((totalH - gutter) / 2);
      newPanels.push(
        { id: '2h_1', x: margin, y: margin, width: totalW, height: panelH, borderWidth: 4, borderColor: '#000000' },
        { id: '2h_2', x: margin, y: margin + panelH + gutter, width: totalW, height: panelH, borderWidth: 4, borderColor: '#000000' }
      );
    } else if (type === '2v') {
      const panelW = Math.floor((totalW - gutter) / 2);
      newPanels.push(
        { id: '2v_1', x: margin, y: margin, width: panelW, height: totalH, borderWidth: 4, borderColor: '#000000' },
        { id: '2v_2', x: margin + panelW + gutter, y: margin, width: panelW, height: totalH, borderWidth: 4, borderColor: '#000000' }
      );
    } else if (type === '3koma') {
      const topH = Math.floor(totalH * 0.45);
      const btmH = totalH - topH - gutter;
      const btmW = Math.floor((totalW - gutter) / 2);
      newPanels.push(
        { id: '3k_1', x: margin, y: margin, width: totalW, height: topH, borderWidth: 4, borderColor: '#000000' },
        { id: '3k_2', x: margin, y: margin + topH + gutter, width: btmW, height: btmH, borderWidth: 4, borderColor: '#000000' },
        { id: '3k_3', x: margin + btmW + gutter, y: margin + topH + gutter, width: btmW, height: btmH, borderWidth: 4, borderColor: '#000000' }
      );
    } else if (type === '6grid') {
      const panelW = Math.floor((totalW - gutter) / 2);
      const panelH = Math.floor((totalH - gutter * 2) / 3);
      for (let r = 0; r < 3; r++) {
        for (let c = 0; c < 2; c++) {
          newPanels.push({
            id: `6g_${r}_${c}`,
            x: margin + c * (panelW + gutter),
            y: margin + r * (panelH + gutter),
            width: panelW,
            height: panelH,
            borderWidth: 4,
            borderColor: '#000000',
          });
        }
      }
    } else if (type === 'full') {
      newPanels.push({
        id: 'full_1',
        x: margin,
        y: margin,
        width: totalW,
        height: totalH,
        borderWidth: 5,
        borderColor: '#000000',
      });
    }

    setPanels(newPanels);
  };

  // Add new Balloon
  const handleAddBalloon = (shape: BalloonShape = 'oval') => {
    const center = getCanvasViewCenter();
    const width = shape === 'spiky' ? 220 : 200;
    const height = shape === 'rect' ? 180 : shape === 'spiky' || shape === 'thought' ? 140 : 110;
    const id = `balloon_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const newB: ComicBalloonItem = {
      id,
      x: Math.max(50, center.x - width / 2),
      y: Math.max(0, center.y - height / 2),
      width,
      height,
      shape,
      cornerRadius: shape === 'rect' ? 12 : 0,
      tailPos: { x: -50, y: Math.round(height / 2 + 45) },
      tailEnabled: true,
      tailBaseAngle: undefined,
      tailWidth: DEFAULT_TAIL_WIDTH,
      tailCurve: DEFAULT_TAIL_CURVE,
      lineHeight: DEFAULT_LINE_HEIGHT,
      shapeSeed: id,
      bgColor: '#FFFFFF',
      borderColor: '#000000',
      borderWidth: 3,
      text: '在這裡輸入對白...',
      fontSize: 18,
      fontColor: '#000000',
      fontFamily: 'sans-serif',
      orientation: 'horizontal',
      strokeColor: '#FFFFFF',
      strokeWidth: 0,
    };
    setBalloons((prev) => [...prev, newB]);
    setActiveBalloonId(newB.id);
    setEditingBalloonId(null);
  };

  // Add pure text item
  const handleAddPureText = () => {
    const center = getCanvasViewCenter();
    const newT: ComicBalloonItem = {
      id: `text_${Date.now()}`,
      x: Math.max(50, center.x - 80),
      y: Math.max(50, center.y - 40),
      width: 180,
      height: 60,
      shape: 'rect',
      tailPos: { x: 0, y: 0 },
      tailEnabled: false,
      bgColor: 'transparent',
      borderColor: 'transparent',
      borderWidth: 0,
      text: '雙擊編輯文字',
      fontSize: 28,
      fontColor: '#FFFFFF',
      fontFamily: 'sans-serif',
      orientation: 'horizontal',
      strokeColor: '#000000',
      strokeWidth: 4,
    };
    setBalloons((prev) => [...prev, newT]);
    setActiveBalloonId(newT.id);
  };

  const handleDeleteActiveBalloon = () => {
    if (!activeBalloonId) return;
    setBalloons((prev) => prev.filter((b) => b.id !== activeBalloonId));
    setEditingBalloonId((cur) => (cur === activeBalloonId ? null : cur));
    setActiveBalloonId(null);
  };

  const updateBalloon = (balloonId: string, patch: Partial<ComicBalloonItem>) => {
    setBalloons((prev) => prev.map((b) => (b.id === balloonId ? { ...b, ...patch } : b)));
  };

  const handleAddPanel = () => {
    const center = getCanvasViewCenter();
    const newP: ComicPanelItem = {
      id: `panel_${Date.now()}`,
      x: Math.max(50, Math.round(center.x - 220)),
      y: Math.max(50, Math.round(center.y - 160)),
      width: 440,
      height: 320,
      borderWidth: 4,
      borderColor: '#000000',
    };
    setPanels((prev) => [...prev, newP]);
    setActivePanelId(newP.id);
  };

  const handleDeleteActivePanel = () => {
    if (!activePanelId) return;
    setPanels((prev) => prev.filter((p) => p.id !== activePanelId));
    setActivePanelId(null);
  };

  const handleUpdateActivePanelBorder = (delta: number) => {
    if (!activePanelId) return;
    setPanels((prev) =>
      prev.map((p) => (p.id === activePanelId ? { ...p, borderWidth: Math.max(1, Math.min(16, p.borderWidth + delta)) } : p))
    );
  };

  // Dragging event listeners on window
  useEffect(() => {
    const handlePointerMove = (e: PointerEvent) => {
      // 1. Panel dragging / resizing
      if (panelDragRef.current) {
        const { mode, panelId, startScreen, origPanel } = panelDragRef.current;
        const dx = (e.clientX - startScreen.x) / viewportZoom;
        const dy = (e.clientY - startScreen.y) / viewportZoom;

        setPanels((prev) =>
          prev.map((p) => (p.id !== panelId ? p : fitPanelPoints(origPanel, ((p: ComicPanelItem): ComicPanelItem => {
            if (p.id !== panelId) return p;
            if (mode === 'move') {
              return {
                ...p,
                x: Math.round(origPanel.x + dx),
                y: Math.round(origPanel.y + dy),
              };
            }
            if (mode === 'se') {
              return {
                ...p,
                width: Math.max(60, Math.round(origPanel.width + dx)),
                height: Math.max(40, Math.round(origPanel.height + dy)),
              };
            }
            if (mode === 'sw') {
              const newW = Math.max(60, Math.round(origPanel.width - dx));
              return {
                ...p,
                x: Math.round(origPanel.x + (origPanel.width - newW)),
                width: newW,
                height: Math.max(40, Math.round(origPanel.height + dy)),
              };
            }
            if (mode === 'ne') {
              const newH = Math.max(40, Math.round(origPanel.height - dy));
              return {
                ...p,
                y: Math.round(origPanel.y + (origPanel.height - newH)),
                width: Math.max(60, Math.round(origPanel.width + dx)),
                height: newH,
              };
            }
            if (mode === 'nw') {
              const newW = Math.max(60, Math.round(origPanel.width - dx));
              const newH = Math.max(40, Math.round(origPanel.height - dy));
              return {
                ...p,
                x: Math.round(origPanel.x + (origPanel.width - newW)),
                y: Math.round(origPanel.y + (origPanel.height - newH)),
                width: newW,
                height: newH,
              };
            }
            if (mode === 'e') {
              return { ...p, width: Math.max(60, Math.round(origPanel.width + dx)) };
            }
            if (mode === 'w') {
              const newW = Math.max(60, Math.round(origPanel.width - dx));
              return { ...p, x: Math.round(origPanel.x + (origPanel.width - newW)), width: newW };
            }
            if (mode === 's') {
              return { ...p, height: Math.max(40, Math.round(origPanel.height + dy)) };
            }
            if (mode === 'n') {
              const newH = Math.max(40, Math.round(origPanel.height - dy));
              return { ...p, y: Math.round(origPanel.y + (origPanel.height - newH)), height: newH };
            }
            return p;
          })(p))))
        );
        return;
      }

      // 2. Balloon dragging / resizing (using canvasToScreen inverse matrix for zoom/pan/rotation/mirror)
      if (!dragRef.current) return;
      const { mode, balloonId, startScreen, origBalloon, origGeom } = dragRef.current;
      const dsx = e.clientX - startScreen.x;
      const dsy = e.clientY - startScreen.y;
      if (Math.hypot(dsx, dsy) > 3) {
        dragRef.current.moved = true;
      }

      const { ux, uy, vx, vy, det } = getCanvasBasis(canvasToScreenRef.current);
      const dx = Math.abs(det) > 1e-8 ? (dsx * vy - dsy * vx) / det : dsx / viewportZoom;
      const dy = Math.abs(det) > 1e-8 ? (ux * dsy - uy * dsx) / det : dsy / viewportZoom;

      setBalloons((prev) =>
        prev.map((b) => {
          if (b.id !== balloonId) return b;
          if (mode === 'move') {
            return {
              ...b,
              x: Math.round(origBalloon.x + dx),
              y: Math.round(origBalloon.y + dy),
            };
          }
          if (mode === 'tail') {
            return {
              ...b,
              tailPos: {
                x: Math.round(origBalloon.tailPos.x + dx),
                y: Math.round(origBalloon.tailPos.y + dy),
              },
            };
          }
          if (mode === 'tailBase') {
            const targetX = origGeom.tailLocal.baseCenter.x + dx;
            const targetY = origGeom.tailLocal.baseCenter.y + dy;
            if (Math.hypot(targetX, targetY) <= 2) return b;
            const rx = Math.max(10, origBalloon.width * 0.5);
            const ry = Math.max(10, origBalloon.height * 0.5);
            const angleDeg = Math.round(
              normalizeAngleDeg((Math.atan2(targetY / ry, targetX / rx) * 180) / Math.PI)
            ) % 360;
            return {
              ...b,
              tailBaseAngle: angleDeg,
            };
          }
          if (mode === 'tailCurve') {
            const baseMid = {
              x: (origGeom.tailLocal.baseLeft.x + origGeom.tailLocal.baseRight.x) * 0.5,
              y: (origGeom.tailLocal.baseLeft.y + origGeom.tailLocal.baseRight.y) * 0.5,
            };
            const tip = origBalloon.tailPos;
            const chordDx = tip.x - baseMid.x;
            const chordDy = tip.y - baseMid.y;
            const L = Math.hypot(chordDx, chordDy);
            if (L < 1e-3) return b;
            const uX = chordDx / L;
            const uY = chordDy / L;
            const nX = -uY;
            const nY = uX;
            const midX = (baseMid.x + tip.x) * 0.5;
            const midY = (baseMid.y + tip.y) * 0.5;
            const maxBend = Math.max(1e-3, origGeom.tailLocal.maxBend);
            const px = origGeom.tailLocal.curveHandle.x + dx;
            const py = origGeom.tailLocal.curveHandle.y + dy;
            const signedDist = (px - midX) * nX + (py - midY) * nY;
            const raw = clamp(signedDist / maxBend, -1, 1);
            const tailCurve = Math.abs(raw) < 0.05 ? 0 : Math.round(raw * 100) / 100;
            return {
              ...b,
              tailCurve,
            };
          }
          if (mode === 'se') {
            return {
              ...b,
              width: Math.max(60, Math.round(origBalloon.width + dx)),
              height: Math.max(40, Math.round(origBalloon.height + dy)),
            };
          }
          if (mode === 'sw') {
            const newW = Math.max(60, Math.round(origBalloon.width - dx));
            return {
              ...b,
              x: Math.round(origBalloon.x + (origBalloon.width - newW)),
              width: newW,
              height: Math.max(40, Math.round(origBalloon.height + dy)),
            };
          }
          if (mode === 'ne') {
            const newH = Math.max(40, Math.round(origBalloon.height - dy));
            return {
              ...b,
              y: Math.round(origBalloon.y + (origBalloon.height - newH)),
              width: Math.max(60, Math.round(origBalloon.width + dx)),
              height: newH,
            };
          }
          if (mode === 'nw') {
            const newW = Math.max(60, Math.round(origBalloon.width - dx));
            const newH = Math.max(40, Math.round(origBalloon.height - dy));
            return {
              ...b,
              x: Math.round(origBalloon.x + (origBalloon.width - newW)),
              y: Math.round(origBalloon.y + (origBalloon.height - newH)),
              width: newW,
              height: newH,
            };
          }
          return b;
        })
      );
    };

    const handlePointerUp = () => {
      if (dragRef.current?.moved) {
        lastDragMovedAtRef.current = Date.now();
      }
      dragRef.current = null;
      panelDragRef.current = null;
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
    };
  }, [viewportZoom]);

  const lastDragMovedAtRef = useRef(0);

  const startPanelDrag = (
    mode: DragMode,
    panel: ComicPanelItem,
    e: React.PointerEvent
  ) => {
    e.stopPropagation();
    setActivePanelId(panel.id);
    panelDragRef.current = {
      mode,
      panelId: panel.id,
      startScreen: { x: e.clientX, y: e.clientY },
      origPanel: { ...panel },
    };
  };

  /** Pointer → canvas px (the overlay shares the canvas view's screen space) */
  const pointerToCanvas = (e: React.PointerEvent): PanelPoint | null => {
    const box = overlayRef.current?.getBoundingClientRect();
    if (!box) return null;
    const { ux, uy, vx, vy, det } = getCanvasBasis(canvasToScreen);
    if (Math.abs(det) < 1e-8) return null;
    const o = canvasToScreen(0, 0);
    const sx = e.clientX - box.left - o.x;
    const sy = e.clientY - box.top - o.y;
    return { x: (sx * vy - sy * vx) / det, y: (ux * sy - uy * sx) / det };
  };

  const startCutLine = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const at = pointerToCanvas(e);
    if (!at) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    setCutLine({ a: at, b: at, pointerId: e.pointerId });
  };
  const moveCutLine = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!cutLine || cutLine.pointerId !== e.pointerId) return;
    const at = pointerToCanvas(e);
    if (at) setCutLine({ ...cutLine, b: e.shiftKey ? snapCutAngle(cutLine.a, at) : at });
  };
  const endCutLine = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!cutLine || cutLine.pointerId !== e.pointerId) return;
    const { a, b } = cutLine;
    setCutLine(null);
    if (Math.hypot(b.x - a.x, b.y - a.y) * viewportZoom < 6) return;
    if (panelMode === 'cut') applyPanelCut(a, b);
    else if (panelMode === 'merge') applyPanelMerge(a, b);
  };

  const applyPanelCut = (a: PanelPoint, b: PanelPoint) => {
    const gutter = gutterForCut(a, b, gutters);
    const stamp = Date.now().toString(36);
    let cut = 0;
    const next: ComicPanelItem[] = [];
    for (const p of panels) {
      const poly = panelPolygon(p);
      const pieces = segmentCrossesPolygon(poly, a, b) ? cutPanel(poly, a, b, gutter) : null;
      if (!pieces) { next.push(p); continue; }
      cut++;
      pieces.forEach((points, i) => {
        const box = polygonBounds(points);
        next.push({ ...p, id: `${p.id}_${stamp}${i}`, points, x: box.x, y: box.y, width: box.width, height: box.height });
      });
    }
    if (!cut) { setPanelNotice(t.comic.panelCutMissed); return; }
    setPanels(next);
    setActivePanelId(null);
    setActiveLayout('');
  };

  const applyPanelMerge = (a: PanelPoint, b: PanelPoint) => {
    // the first two panels along the drag
    const hit: ComicPanelItem[] = [];
    const steps = Math.max(16, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 4));
    for (let i = 0; i <= steps && hit.length < 2; i++) {
      const pt = { x: a.x + ((b.x - a.x) * i) / steps, y: a.y + ((b.y - a.y) * i) / steps };
      const p = panels.find((q) => pointInConvex(panelPolygon(q), pt));
      if (p && !hit.includes(p)) hit.push(p);
    }
    if (hit.length < 2) { setPanelNotice(t.comic.panelMergeFailed); return; }
    const [pa, pb] = hit.map(panelPolygon);
    const gap = Math.min(...pa.map((pt) => distanceToPolygon(pb, pt)), ...pb.map((pt) => distanceToPolygon(pa, pt)));
    const merged = mergePanels(pa, pb, Math.min(PANEL_GUTTER_MAX, Math.max(gutters.horizontal, gutters.vertical, gap) + 2));
    if (!merged) { setPanelNotice(t.comic.panelMergeFailed); return; }
    const box = polygonBounds(merged);
    const isRect = merged.length === 4 && merged.every((pt) => (Math.abs(pt.x - box.x) < 1e-6 || Math.abs(pt.x - box.x - box.width) < 1e-6)
      && (Math.abs(pt.y - box.y) < 1e-6 || Math.abs(pt.y - box.y - box.height) < 1e-6));
    const joined: ComicPanelItem = { ...hit[0], x: box.x, y: box.y, width: box.width, height: box.height, points: isRect ? undefined : merged };
    setPanels(panels.filter((p) => p !== hit[1]).map((p) => (p === hit[0] ? joined : p)));
    setActivePanelId(joined.id);
    setActiveLayout('');
  };

  const startDrag = (
    mode: DragMode,
    balloon: ComicBalloonItem,
    e: React.PointerEvent
  ) => {
    e.stopPropagation();
    setActiveBalloonId(balloon.id);
    if (editingBalloonId && editingBalloonId !== balloon.id) {
      setEditingBalloonId(null);
    }
    dragRef.current = {
      mode,
      balloonId: balloon.id,
      startScreen: { x: e.clientX, y: e.clientY },
      origBalloon: { ...balloon, tailPos: { ...balloon.tailPos } },
      origGeom: buildBalloonGeometry(balloon),
      moved: false,
    };
  };

  // Bake all comic layout & balloons onto current layer
  const handleBakeAll = () => {
    setEditingBalloonId(null);
    const bakeCanvas = document.createElement('canvas');
    bakeCanvas.width = canvasWidth;
    bakeCanvas.height = canvasHeight;
    const ctx = bakeCanvas.getContext('2d');
    if (!ctx) return;

    // Only what this tool shows: the text / balloon tools used to stamp the (demo) panel frames too
    // 1. Draw comic panels
    if (isPanelActive) {
      for (const p of panels) {
        ctx.strokeStyle = p.borderColor;
        ctx.lineWidth = p.borderWidth;
        if (p.points) {
          ctx.lineJoin = 'miter';
          ctx.beginPath();
          p.points.forEach((pt, i) => (i ? ctx.lineTo(pt.x, pt.y) : ctx.moveTo(pt.x, pt.y)));
          ctx.closePath();
          ctx.stroke();
        } else {
          ctx.strokeRect(p.x, p.y, p.width, p.height);
        }
      }
    }

    // 2. Draw balloons & texts via shared dual-layer / seamless transparency geometry engine
    const measureText = (text: string, font: string) => {
      ctx.save();
      ctx.font = font;
      const width = ctx.measureText(text).width;
      ctx.restore();
      return width;
    };

    for (const b of isPanelActive ? [] : balloons) {
      renderBalloonToCanvas(ctx, b);
      renderBalloonTextToCanvas(ctx, b, measureText);
    }

    if (onBakeToLayer(bakeCanvas)) onClose?.();
  };

  if (!isActive) return null;

  const currentBalloon = balloons.find((b) => b.id === activeBalloonId);

  return (
    <div ref={overlayRef} className="absolute inset-0 pointer-events-none z-30 select-none overflow-hidden">
      {/* 1. Comic Panels Overlay (what is shown is what gets baked) */}
      {isPanelActive && panels.map((p, idx) => {
        if (p.points) {
          const isSelectedPoly = activePanelId === p.id;
          const pts = p.points.map((pt) => canvasToScreen(pt.x, pt.y));
          return (
            <svg key={p.id} data-panel-id={p.id} className="absolute inset-0 h-full w-full overflow-visible pointer-events-none">
              <polygon
                points={pts.map((pt) => `${pt.x},${pt.y}`).join(' ')}
                fill="transparent"
                stroke={isSelectedPoly ? '#6366F1' : p.borderColor}
                strokeWidth={Math.max(1, p.borderWidth * viewportZoom)}
                strokeLinejoin="miter"
                style={{ pointerEvents: panelMode === 'select' ? 'all' : 'none', cursor: 'move' }}
                onPointerDown={(e) => startPanelDrag('move', p, e)}
              />
            </svg>
          );
        }
        const screenPos = canvasToScreen(p.x, p.y);
        const screenW = p.width * viewportZoom;
        const screenH = p.height * viewportZoom;
        const isSelected = isPanelActive && activePanelId === p.id;

        return (
          <div
            key={p.id}
            onPointerDown={(e) => isPanelActive && startPanelDrag('move', p, e)}
            style={{
              transform: `translate(${screenPos.x}px, ${screenPos.y}px)`,
              width: `${screenW}px`,
              height: `${screenH}px`,
              borderWidth: `${Math.max(1, p.borderWidth * viewportZoom)}px`,
              borderColor: isSelected ? '#6366F1' : p.borderColor,
            }}
            className={`absolute border-solid pointer-events-auto transition-shadow ${
              isPanelActive ? 'cursor-move' : ''
            } ${
              isSelected ? 'ring-2 ring-indigo-500/80 shadow-lg shadow-indigo-500/20' : 'shadow-sm'
            }`}
          >
            {/* Selection badge & move indicator */}
            {isSelected && (
              <div className="absolute top-2 left-2 bg-indigo-600/90 text-white text-[10px] font-bold px-1.5 py-0.5 rounded shadow pointer-events-none flex items-center gap-1 backdrop-blur-sm">
                <Move className="w-2.5 h-2.5" />
                <span>分鏡 #{idx + 1} ({Math.round(p.width)}x{Math.round(p.height)})</span>
              </div>
            )}

            {/* 8 Resize Handles (when panel is selected in panel tool mode) */}
            {isSelected && (
              <>
                {/* Corners */}
                <div
                  onPointerDown={(e) => startPanelDrag('nw', p, e)}
                  className="absolute -top-2 -left-2 w-4 h-4 bg-white border-2 border-indigo-600 rounded-sm cursor-nwse-resize shadow-md hover:scale-125 transition-transform z-10"
                  title="調整左上角"
                />
                <div
                  onPointerDown={(e) => startPanelDrag('ne', p, e)}
                  className="absolute -top-2 -right-2 w-4 h-4 bg-white border-2 border-indigo-600 rounded-sm cursor-nesw-resize shadow-md hover:scale-125 transition-transform z-10"
                  title="調整右上角"
                />
                <div
                  onPointerDown={(e) => startPanelDrag('se', p, e)}
                  className="absolute -bottom-2 -right-2 w-4 h-4 bg-white border-2 border-indigo-600 rounded-sm cursor-nwse-resize shadow-md hover:scale-125 transition-transform z-10"
                  title="調整右下角"
                />
                <div
                  onPointerDown={(e) => startPanelDrag('sw', p, e)}
                  className="absolute -bottom-2 -left-2 w-4 h-4 bg-white border-2 border-indigo-600 rounded-sm cursor-nesw-resize shadow-md hover:scale-125 transition-transform z-10"
                  title="調整左下角"
                />

                {/* Edges */}
                <div
                  onPointerDown={(e) => startPanelDrag('n', p, e)}
                  className="absolute -top-1.5 left-1/2 -translate-x-1/2 w-5 h-3 bg-white border-2 border-indigo-600 rounded-sm cursor-ns-resize shadow-md hover:scale-125 transition-transform z-10"
                  title="調整頂邊"
                />
                <div
                  onPointerDown={(e) => startPanelDrag('s', p, e)}
                  className="absolute -bottom-1.5 left-1/2 -translate-x-1/2 w-5 h-3 bg-white border-2 border-indigo-600 rounded-sm cursor-ns-resize shadow-md hover:scale-125 transition-transform z-10"
                  title="調整底邊"
                />
                <div
                  onPointerDown={(e) => startPanelDrag('w', p, e)}
                  className="absolute top-1/2 -left-1.5 -translate-y-1/2 w-3 h-5 bg-white border-2 border-indigo-600 rounded-sm cursor-ew-resize shadow-md hover:scale-125 transition-transform z-10"
                  title="調整左邊"
                />
                <div
                  onPointerDown={(e) => startPanelDrag('e', p, e)}
                  className="absolute top-1/2 -right-1.5 -translate-y-1/2 w-3 h-5 bg-white border-2 border-indigo-600 rounded-sm cursor-ew-resize shadow-md hover:scale-125 transition-transform z-10"
                  title="調整右邊"
                />
              </>
            )}
          </div>
        );
      })}

      {/* 1b. 分格切割／合併: a drag anywhere draws the line */}
      {isPanelActive && panelMode !== 'select' && (
        <div
          data-testid="comic-panel-cut-surface"
          className="absolute inset-0 pointer-events-auto cursor-crosshair touch-none"
          onPointerDown={startCutLine}
          onPointerMove={moveCutLine}
          onPointerUp={endCutLine}
          onPointerCancel={() => setCutLine(null)}
        >
          {cutLine && (() => {
            const a = canvasToScreen(cutLine.a.x, cutLine.a.y);
            const b = canvasToScreen(cutLine.b.x, cutLine.b.y);
            const color = panelMode === 'cut' ? '#F43F5E' : '#10B981';
            return (
              <svg className="absolute inset-0 h-full w-full overflow-visible pointer-events-none">
                <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="#000" strokeOpacity={0.5} strokeWidth={4} />
                <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={color} strokeWidth={2} strokeDasharray="8 5" />
              </svg>
            );
          })()}
        </div>
      )}
      {isPanelActive && panelNotice && (
        <div role="status" className="absolute left-1/2 top-16 -translate-x-1/2 rounded-full border border-amber-500/40 bg-neutral-900/90 px-3 py-1 text-[11px] text-amber-200 shadow pointer-events-none">
          {panelNotice}
        </div>
      )}

      {/* 2. Comic Balloons & Vector Text Overlay (WYSIWYG SVG matching bake pipeline) */}
      {!isPanelActive &&
        (() => {
          const basis = getCanvasBasis(canvasToScreen);
          const hasValidBasis = Math.abs(basis.det) > 1e-8;
          const mA = hasValidBasis ? basis.ux : viewportZoom;
          const mB = hasValidBasis ? basis.uy : 0;
          const mC = hasValidBasis ? basis.vx : 0;
          const mD = hasValidBasis ? basis.vy : viewportZoom;

          return balloons.map((b) => {
            const screenPos = canvasToScreen(b.x, b.y);
            const isSelected = activeBalloonId === b.id;
            const isEditing = editingBalloonId === b.id;
            const plan = buildBalloonRenderPlan(b);
            const geom = plan.geometry;
            const textLayout = layoutBalloonText(b, measureBrowserTextWidth);
            const safeBox = geom.safeTextBounds;
            const maskId = `comic_balloon_mask_${maskIdPrefix}_${b.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
            const maskPad = 24;
            const maskX = geom.bounds.x - maskPad;
            const maskY = geom.bounds.y - maskPad;
            const maskW = geom.bounds.width + maskPad * 2;
            const maskH = geom.bounds.height + maskPad * 2;

            const nwPt = canvasToScreen(b.x, b.y);
            const nePt = canvasToScreen(b.x + b.width, b.y);
            const sePt = canvasToScreen(b.x + b.width, b.y + b.height);
            const swPt = canvasToScreen(b.x, b.y + b.height);
            const tailTipPt = canvasToScreen(geom.tailTip.x, geom.tailTip.y);
            const tailBasePt = canvasToScreen(geom.tailBaseCenter.x, geom.tailBaseCenter.y);
            const tailCurvePt = canvasToScreen(geom.tailCurveHandle.x, geom.tailCurveHandle.y);
            const showCurveHandle = b.tailEnabled && !geom.tailSuppressed && geom.tailLocal.chordLength >= 28;

            return (
              <React.Fragment key={b.id}>
                {/* Pure WYSIWYG Balloon Body + Tail + Text (zero selection overrides) */}
                <div
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    setActiveBalloonId(b.id);
                    setEditingBalloonId(b.id);
                  }}
                  style={{
                    transform: `translate(${screenPos.x}px, ${screenPos.y}px) matrix(${mA}, ${mB}, ${mC}, ${mD}, 0, 0)`,
                    transformOrigin: '0 0',
                    width: `${b.width}px`,
                    height: `${b.height}px`,
                  }}
                  className="absolute top-0 left-0 pointer-events-none"
                >
                  <svg
                    className="absolute inset-0 h-full w-full overflow-visible pointer-events-none"
                    viewBox={`${b.x} ${b.y} ${b.width} ${b.height}`}
                  >
                    {plan.mode === 'isolated-alpha' && plan.hasBorder && (
                      <defs>
                        <mask
                          id={maskId}
                          maskUnits="userSpaceOnUse"
                          x={maskX}
                          y={maskY}
                          width={maskW}
                          height={maskH}
                        >
                          <rect x={maskX} y={maskY} width={maskW} height={maskH} fill="white" />
                          {plan.punchOuts.map((cmds, idx) => (
                            <path key={idx} d={commandsToSvgPath(cmds)} fill="black" />
                          ))}
                        </mask>
                      </defs>
                    )}

                    {plan.mode === 'opaque-dual-layer' ? (
                      <>
                        {plan.hasBorder && (
                          <g
                            pointerEvents="visiblePainted"
                            className="cursor-move"
                            onPointerDown={(e) => startDrag('move', b, e)}
                          >
                            {plan.strokes.map((s, idx) => (
                              <path
                                key={idx}
                                d={commandsToSvgPath(s.commands)}
                                fill="none"
                                stroke={s.strokeStyle}
                                strokeWidth={s.lineWidth}
                                strokeLinejoin="round"
                                strokeLinecap="round"
                                strokeMiterlimit={2.5}
                              />
                            ))}
                          </g>
                        )}
                        {plan.hasFill && (
                          <g
                            pointerEvents="visiblePainted"
                            className="cursor-move"
                            onPointerDown={(e) => startDrag('move', b, e)}
                          >
                            {plan.fills.map((f, idx) => (
                              <path
                                key={idx}
                                d={commandsToSvgPath(f.commands)}
                                fill={f.fillStyle}
                                stroke="none"
                              />
                            ))}
                          </g>
                        )}
                      </>
                    ) : (
                      <>
                        {!plan.hasFill && (
                          <g
                            pointerEvents="visibleFill"
                            className="cursor-move"
                            onPointerDown={(e) => startDrag('move', b, e)}
                          >
                            {plan.shapes.map((cmds, idx) => (
                              <path
                                key={idx}
                                d={commandsToSvgPath(cmds)}
                                fill="transparent"
                                stroke="none"
                              />
                            ))}
                          </g>
                        )}
                        {plan.hasFill && (
                          <g
                            opacity={plan.bgAlpha}
                            pointerEvents="visiblePainted"
                            className="cursor-move"
                            onPointerDown={(e) => startDrag('move', b, e)}
                          >
                            {plan.fills.map((f, idx) => (
                              <path
                                key={idx}
                                d={commandsToSvgPath(f.commands)}
                                fill={f.fillStyle}
                                stroke="none"
                              />
                            ))}
                          </g>
                        )}
                        {plan.hasBorder && (
                          <g
                            opacity={plan.borderAlpha}
                            mask={`url(#${maskId})`}
                            pointerEvents="visiblePainted"
                            className="cursor-move"
                            onPointerDown={(e) => startDrag('move', b, e)}
                          >
                            {plan.strokes.map((s, idx) => (
                              <path
                                key={idx}
                                d={commandsToSvgPath(s.commands)}
                                fill="none"
                                stroke={s.strokeStyle}
                                strokeWidth={s.lineWidth}
                                strokeLinejoin="round"
                                strokeLinecap="round"
                                strokeMiterlimit={2.5}
                              />
                            ))}
                          </g>
                        )}
                      </>
                    )}

                    {/* WYSIWYG Text Layer (hidden only while inline textarea is active) */}
                    {!isEditing && b.text && (
                      <g
                        pointerEvents="visiblePainted"
                        className="cursor-move select-none"
                        onPointerDown={(e) => startDrag('move', b, e)}
                      >
                        {textLayout.items.map((item, idx) =>
                          item.text ? (
                            <text
                              key={idx}
                              x={item.x}
                              y={item.y}
                              transform={
                                item.rotationDeg !== 0
                                  ? `rotate(${item.rotationDeg} ${item.x} ${item.y})`
                                  : undefined
                              }
                              textAnchor="middle"
                              dominantBaseline="central"
                              fontFamily={b.fontFamily}
                              fontSize={b.fontSize}
                              fontWeight="bold"
                              fill={b.fontColor}
                              paintOrder="stroke"
                              stroke={b.strokeWidth > 0 ? b.strokeColor : 'none'}
                              strokeWidth={b.strokeWidth > 0 ? b.strokeWidth * 2 : 0}
                              strokeLinejoin="round"
                            >
                              {item.text}
                            </text>
                          ) : null
                        )}
                      </g>
                    )}
                  </svg>

                  {/* Click-to-edit safe text trigger when selected (strictly inside safeBox so perimeter tailBase stays unobstructed) */}
                  {isSelected && !isEditing && (
                    <div
                      onPointerDown={(e) => startDrag('move', b, e)}
                      onClick={(e) => {
                        if (Date.now() - lastDragMovedAtRef.current > 200) {
                          e.stopPropagation();
                          setEditingBalloonId(b.id);
                        }
                      }}
                      style={{
                        left: `${safeBox.x - b.x}px`,
                        top: `${safeBox.y - b.y}px`,
                        width: `${safeBox.width}px`,
                        height: `${safeBox.height}px`,
                      }}
                      className="absolute pointer-events-auto cursor-text"
                    />
                  )}

                  {/* Inline Multiline Editor inside safeBox */}
                  {isEditing && (
                    <textarea
                      autoFocus
                      value={b.text}
                      onPointerDown={(e) => e.stopPropagation()}
                      onChange={(e) => updateBalloon(b.id, { text: e.target.value })}
                      onBlur={(event) => {
                        if (!event.relatedTarget?.closest('[data-font-picker]')) {
                          setEditingBalloonId((cur) => (cur === b.id ? null : cur));
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') {
                          e.stopPropagation();
                          setEditingBalloonId(null);
                        }
                      }}
                      style={{
                        left: `${safeBox.x - b.x}px`,
                        top: `${safeBox.y - b.y}px`,
                        width: `${safeBox.width}px`,
                        height: `${safeBox.height}px`,
                        fontSize: `${b.fontSize}px`,
                        lineHeight: b.lineHeight ?? DEFAULT_LINE_HEIGHT,
                        color: b.fontColor,
                        fontFamily: b.fontFamily,
                        writingMode: b.orientation === 'vertical' ? 'vertical-rl' : 'horizontal-tb',
                      }}
                      className="absolute pointer-events-auto bg-transparent border border-indigo-400/50 rounded outline-none text-center font-bold resize-none overflow-hidden p-0.5 select-text"
                    />
                  )}
                </div>

                {/* Independent Selection Overlay & Screen-space Handles (only when selected) */}
                {isSelected && (
                  <>
                    <svg className="absolute inset-0 h-full w-full overflow-visible pointer-events-none z-10">
                      <polygon
                        points={`${nwPt.x},${nwPt.y} ${nePt.x},${nePt.y} ${sePt.x},${sePt.y} ${swPt.x},${swPt.y}`}
                        fill="none"
                        stroke="#6366F1"
                        strokeOpacity={0.85}
                        strokeWidth={1.5}
                        strokeDasharray="4 3"
                      />
                      {b.tailEnabled && (
                        <polyline
                          points={
                            showCurveHandle
                              ? `${tailBasePt.x},${tailBasePt.y} ${tailCurvePt.x},${tailCurvePt.y} ${tailTipPt.x},${tailTipPt.y}`
                              : `${tailBasePt.x},${tailBasePt.y} ${tailTipPt.x},${tailTipPt.y}`
                          }
                          fill="none"
                          stroke="#38BDF8"
                          strokeOpacity={0.7}
                          strokeWidth={1.25}
                          strokeDasharray="3 3"
                        />
                      )}
                    </svg>

                    {/* 4 Corner Resize Handles (edges kept free for tailBase sliding) */}
                    {[
                      { mode: 'nw' as const, pt: nwPt, cursor: 'cursor-nwse-resize' },
                      { mode: 'ne' as const, pt: nePt, cursor: 'cursor-nesw-resize' },
                      { mode: 'se' as const, pt: sePt, cursor: 'cursor-nwse-resize' },
                      { mode: 'sw' as const, pt: swPt, cursor: 'cursor-nesw-resize' },
                    ].map((h) => (
                      <div
                        key={h.mode}
                        onPointerDown={(e) => startDrag(h.mode, b, e)}
                        style={{
                          left: `${h.pt.x}px`,
                          top: `${h.pt.y}px`,
                          transform: 'translate(-50%, -50%)',
                        }}
                        className={`absolute z-20 w-3 h-3 bg-white border border-indigo-600 rounded-sm shadow pointer-events-auto ${h.cursor}`}
                      />
                    ))}

                    {/* 3 Tail Handles: tip (amber), base (emerald diamond), curve midpoint (sky) */}
                    {b.tailEnabled && (
                      <>
                        {showCurveHandle && (
                          <div
                            onPointerDown={(e) => startDrag('tailCurve', b, e)}
                            onDoubleClick={(e) => {
                              e.stopPropagation();
                              updateBalloon(b.id, { tailCurve: 0 });
                            }}
                            style={{
                              left: `${tailCurvePt.x}px`,
                              top: `${tailCurvePt.y}px`,
                              transform: 'translate(-50%, -50%)',
                            }}
                            className="absolute z-20 w-3 h-3 rounded-full bg-sky-400 border-2 border-white shadow-md cursor-grab active:cursor-grabbing hover:scale-125 transition-transform pointer-events-auto"
                            title={t.comic.tailDirect}
                          />
                        )}
                        <div
                          onPointerDown={(e) => startDrag('tailBase', b, e)}
                          style={{
                            left: `${tailBasePt.x}px`,
                            top: `${tailBasePt.y}px`,
                            transform: 'translate(-50%, -50%) rotate(45deg)',
                          }}
                          className="absolute z-[25] w-3.5 h-3.5 rounded-[2px] bg-emerald-400 border-2 border-white shadow-md cursor-grab active:cursor-grabbing hover:scale-125 transition-transform pointer-events-auto"
                          title={t.comic.balloonTail}
                        />
                        <div
                          onPointerDown={(e) => startDrag('tail', b, e)}
                          style={{
                            left: `${tailTipPt.x}px`,
                            top: `${tailTipPt.y}px`,
                            transform: 'translate(-50%, -50%)',
                          }}
                          className="absolute z-30 w-3.5 h-3.5 rounded-full bg-amber-400 border-2 border-white shadow-md cursor-grab active:cursor-grabbing hover:scale-125 transition-transform pointer-events-auto"
                          title={t.comic.tailDirect}
                        />
                      </>
                    )}
                  </>
                )}
              </React.Fragment>
            );
          });
        })()}

      {/* Floating Comic / Balloon Tool Options Bar */}
      <div
        ref={toolbarRef}
        data-testid="comic-floating-toolbar"
        onPointerDown={startToolbarDrag}
        onPointerMove={moveToolbarDrag}
        onPointerUp={endToolbarDrag}
        onPointerCancel={endToolbarDrag}
        onLostPointerCapture={endToolbarDrag}
        style={toolbarPos ? { left: toolbarPos.x, top: toolbarPos.y } : undefined}
        className={`absolute z-40 pointer-events-auto atelier-popover p-1.5 flex w-max max-w-[calc(100%-16px)] flex-wrap items-center gap-1.5 overflow-y-auto overflow-x-hidden text-xs text-neutral-200 ${
          toolbarPos
            ? 'max-h-[calc(100%-24px)]'
            : 'left-1/2 top-[min(3.5rem,25%)] -translate-x-1/2 max-h-[min(calc(100%-24px),calc(100%-min(3.5rem,25%)-8px))]'
        }`}
      >
        <button
          ref={toolbarGripRef}
          type="button"
          data-testid="comic-floating-toolbar-drag-handle"
          aria-label={t.comic.toolbarDrag}
          title={t.comic.toolbarDrag}
          onDoubleClick={() => setToolbarPos(null)}
          onClick={(e) => { if (e.detail === 0) setToolbarPos(null); }}
          className="shrink-0 touch-none cursor-grab active:cursor-grabbing rounded-lg p-1 text-neutral-400 hover:bg-neutral-800 hover:text-white focus-visible:outline focus-visible:outline-indigo-400"
        >
          <GripVertical aria-hidden="true" className="h-3.5 w-3.5" />
        </button>
        {isPanelActive && (
          <>
            <span className="font-bold text-indigo-400 flex items-center gap-1 min-w-0 max-w-full px-1">
              <Columns className="w-3.5 h-3.5 shrink-0" />
              <span>{t.comic.panelSplit}：</span>
            </span>
            {[
              { id: '4koma', label: '4-Koma' },
              { id: '2h', label: '2-H' },
              { id: '2v', label: '2-V' },
              { id: '3koma', label: '3-Koma' },
              { id: '6grid', label: '6-Grid' },
              { id: 'full', label: 'Full' },
            ].map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => handleApplyLayout(p.id as any)}
                className={`px-2.5 py-1 rounded-xl font-medium transition shrink-0 ${
                  activeLayout === p.id
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'bg-neutral-800 hover:bg-neutral-700 text-neutral-300'
                }`}
              >
                {p.label}
              </button>
            ))}

            <div className="h-4 w-px bg-neutral-700 mx-1 shrink-0" />

            <button
              type="button"
              onClick={handleAddPanel}
              className="px-2.5 py-1 rounded-xl bg-neutral-800 hover:bg-neutral-700 text-indigo-300 hover:text-white font-medium transition flex items-center gap-1 shrink-0 border border-indigo-500/30"
              title={t.common.add}
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{t.common.add}</span>
            </button>

            <div className="h-4 w-px bg-neutral-700 mx-1 shrink-0" />
            <div role="radiogroup" aria-label={t.comic.panelMode} className="flex items-center gap-0.5 rounded-xl bg-neutral-900/80 p-0.5 border border-neutral-700 shrink-0">
              {([
                ['select', t.comic.panelModeSelect, MousePointer2, t.comic.panelModeSelect],
                ['cut', t.comic.panelModeCut, Scissors, t.comic.panelCutHint],
                ['merge', t.comic.panelModeMerge, Merge, t.comic.panelMergeHint],
              ] as const).map(([id, label, Icon, hint]) => (
                <button key={id} type="button" role="radio" aria-checked={panelMode === id} title={hint}
                  data-testid={`comic-panel-mode-${id}`}
                  onClick={() => { setPanelMode(id); setCutLine(null); }}
                  className={`flex items-center gap-1 rounded-lg px-2 py-0.5 transition ${panelMode === id ? 'bg-indigo-600 text-white' : 'text-neutral-300 hover:bg-neutral-800'}`}>
                  <Icon className="w-3.5 h-3.5" /><span>{label}</span>
                </button>
              ))}
            </div>
            {panelMode === 'cut' && (
              <div className="flex items-center gap-1.5 bg-neutral-900/80 px-2 py-0.5 rounded-xl border border-neutral-700 shrink-0" title={t.comic.panelCutHint}>
                {([
                  ['horizontal', t.comic.panelGutterH],
                  ['vertical', t.comic.panelGutterV],
                ] as const).map(([key, label]) => (
                  <label key={key} className="flex items-center gap-1 text-[11px] text-neutral-400">
                    <span>{label}</span>
                    <input type="number" min={0} max={PANEL_GUTTER_MAX} step={1} value={gutters[key]}
                      data-testid={`comic-gutter-${key}`}
                      onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v)) setGutters({ ...gutters, [key]: Math.max(0, Math.min(PANEL_GUTTER_MAX, v)) }); }}
                      className="atelier-field !h-5 w-12 px-1 font-mono text-[11px] tabular-nums" />
                    <span>px</span>
                  </label>
                ))}
              </div>
            )}

            {activePanelId && (
              <>
                <div className="flex flex-wrap items-center gap-1 bg-neutral-900/80 px-2 py-0.5 rounded-xl border border-neutral-700 min-w-0 max-w-full">
                  <span className="text-[11px] text-neutral-400">{t.comic.panelBorderWidth}:</span>
                  <button
                    type="button"
                    onClick={() => handleUpdateActivePanelBorder(-1)}
                    className="px-1 text-neutral-300 hover:text-white"
                  >
                    -
                  </button>
                  <span className="text-white font-mono px-1">
                    {panels.find((p) => p.id === activePanelId)?.borderWidth || 4}px
                  </span>
                  <button
                    type="button"
                    onClick={() => handleUpdateActivePanelBorder(1)}
                    className="px-1 text-neutral-300 hover:text-white"
                  >
                    +
                  </button>
                </div>

                <button
                  type="button"
                  onClick={handleDeleteActivePanel}
                  className="px-2 py-1 rounded-xl bg-rose-950/60 hover:bg-rose-900 border border-rose-700/50 text-rose-300 hover:text-white transition flex items-center gap-1 shrink-0"
                  title={t.common.delete}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>{t.common.delete}</span>
                </button>
              </>
            )}
          </>
        )}

        {(isBalloonActive || isTextActive) && (
          <>
            <span className="font-bold text-yellow-400 flex items-center gap-1 min-w-0 max-w-full px-1">
              {isBalloonActive ? <MessageCircle className="w-3.5 h-3.5" /> : <Type className="w-3.5 h-3.5" />}
              <span>{isBalloonActive ? t.comic.speechBalloon : t.tools.text}：</span>
            </span>
            {isBalloonActive && (
              <div className="flex flex-wrap items-center gap-1 min-w-0 max-w-full">
                <button
                  type="button"
                  onClick={() => handleAddBalloon('oval')}
                  title={t.comic.balloonOval}
                  className="px-2 py-1 rounded-xl bg-neutral-800 hover:bg-neutral-700 text-white transition flex items-center gap-1 whitespace-nowrap shrink-0"
                >
                  <MessageCircle className="w-3.5 h-3.5" />
                  <span>+ {t.comic.balloonOval.split(' (')[0]}</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleAddBalloon('rect')}
                  title={t.comic.balloonRounded}
                  className="px-2 py-1 rounded-xl bg-neutral-800 hover:bg-neutral-700 text-white transition flex items-center gap-1 whitespace-nowrap shrink-0"
                >
                  <MessageSquare className="w-3.5 h-3.5" />
                  <span>+ {t.comic.balloonRounded.split(' (')[0]}</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleAddBalloon('spiky')}
                  title={t.comic.balloonSpiky}
                  className="px-2 py-1 rounded-xl bg-neutral-800 hover:bg-neutral-700 text-white transition flex items-center gap-1 whitespace-nowrap shrink-0"
                >
                  <Zap className="w-3.5 h-3.5" />
                  <span>+ {t.comic.balloonSpiky.split(' (')[0]}</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleAddBalloon('thought')}
                  title={t.comic.balloonThought}
                  className="px-2 py-1 rounded-xl bg-neutral-800 hover:bg-neutral-700 text-white transition flex items-center gap-1 whitespace-nowrap shrink-0"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>+ {t.comic.balloonThought.split(' (')[0]}</span>
                </button>
              </div>
            )}
            {isTextActive && (
              <button
                type="button"
                onClick={handleAddPureText}
                className="px-2 py-1 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold transition flex items-center gap-1 shrink-0"
              >
                <Plus className="w-3 h-3" />
                <span>{t.common.add}</span>
              </button>
            )}

            {/* Selected Balloon Properties (Shape, Tail, Border/Fill, Text) */}
            {currentBalloon && (() => {
              const tailParams = resolveBalloonTailParams(currentBalloon);
              const bgAlpha = parseColorAlpha(currentBalloon.bgColor);
              const isTransparentBg = bgAlpha <= 0.001;
              return (
                <div className="flex flex-wrap items-center gap-1.5 pl-1.5 border-l border-neutral-700 min-w-0 max-w-full">
                  {/* Shape Switcher */}
                  <label className="flex flex-wrap items-center gap-1 min-w-0 max-w-full" title={t.comic.balloonType}>
                    <span className="text-[11px] text-neutral-400">{t.comic.balloonType}:</span>
                    <select
                      value={currentBalloon.shape}
                      onChange={(e) =>
                        updateBalloon(currentBalloon.id, { shape: e.target.value as BalloonShape })
                      }
                      className="min-w-0 max-w-full bg-neutral-900 border border-neutral-700 rounded-lg px-1.5 py-0.5 text-xs text-white"
                    >
                      <option value="oval">{t.comic.balloonOval}</option>
                      <option value="rect">{t.comic.balloonRounded}</option>
                      <option value="spiky">{t.comic.balloonSpiky}</option>
                      <option value="thought">{t.comic.balloonThought}</option>
                    </select>
                  </label>

                  {currentBalloon.shape === 'rect' && (
                    <label className="flex flex-wrap items-center gap-1 min-w-0 max-w-full">
                      <span className="text-[11px] text-neutral-400">{t.toolOptions.shapeCornerRadius}:</span>
                      <input
                        type="range"
                        min={0}
                        max={Math.floor(Math.min(currentBalloon.width, currentBalloon.height) / 2)}
                        value={Math.min(
                          currentBalloon.cornerRadius ?? 0,
                          Math.floor(Math.min(currentBalloon.width, currentBalloon.height) / 2)
                        )}
                        onChange={(e) =>
                          updateBalloon(currentBalloon.id, { cornerRadius: Number(e.target.value) })
                        }
                        className="w-16"
                      />
                    </label>
                  )}

                  {/* Tail Toggle + Free Base Angle / Width / Curve */}
                  <button
                    type="button"
                    onClick={() =>
                      updateBalloon(currentBalloon.id, { tailEnabled: !currentBalloon.tailEnabled })
                    }
                    title={t.comic.balloonTail}
                    className={`px-2 py-0.5 rounded-lg border text-[11px] transition shrink-0 ${
                      currentBalloon.tailEnabled
                        ? 'bg-amber-500/20 border-amber-400/60 text-amber-200'
                        : 'bg-neutral-900 border-neutral-700 text-neutral-400'
                    }`}
                  >
                    {currentBalloon.tailEnabled ? t.comic.balloonTail : t.comic.tailNone}
                  </button>

                  {currentBalloon.tailEnabled && (
                    <div className="flex flex-wrap items-center gap-1.5 bg-neutral-900/70 px-1.5 py-0.5 rounded-lg border border-neutral-700/80 min-w-0 max-w-full">
                      {/* Base Angle */}
                      <label className="flex items-center gap-1" title={t.comic.tailDirect}>
                        <span className="text-[11px] text-emerald-300">⌖</span>
                        <input
                          type="range"
                          min={0}
                          max={360}
                          step={1}
                          value={Math.round(tailParams.tailBaseAngle)}
                          onChange={(e) =>
                            updateBalloon(currentBalloon.id, {
                              tailBaseAngle: Number(e.target.value) % 360,
                            })
                          }
                          className="w-16"
                        />
                        <span className="text-[11px] font-mono w-9 text-right">
                          {Math.round(tailParams.tailBaseAngle)}°
                        </span>
                      </label>
                      {!tailParams.isAutoBaseAngle && (
                        <button
                          type="button"
                          onClick={() =>
                            updateBalloon(currentBalloon.id, { tailBaseAngle: undefined })
                          }
                          title={t.common.reset}
                          className="p-0.5 rounded text-neutral-400 hover:text-white hover:bg-neutral-800"
                        >
                          <RotateCcw className="w-3 h-3" />
                        </button>
                      )}

                      {/* Tail Width */}
                      <label className="flex items-center gap-1" title={t.comic.tailSize}>
                        <span className="text-[11px] text-neutral-400">{t.comic.tailSize}:</span>
                        <input
                          type="range"
                          min={8}
                          max={80}
                          step={1}
                          value={Math.round(tailParams.tailWidth)}
                          onChange={(e) =>
                            updateBalloon(currentBalloon.id, { tailWidth: Number(e.target.value) })
                          }
                          className="w-14"
                        />
                        <span className="text-[11px] font-mono w-8 text-right">
                          {Math.round(tailParams.tailWidth)}
                        </span>
                      </label>

                      {/* Tail Curve */}
                      <label className="flex items-center gap-1" title={t.comic.tailDirect}>
                        <span className="text-[11px] text-sky-300">⌒</span>
                        <input
                          type="range"
                          min={-100}
                          max={100}
                          step={1}
                          value={Math.round(tailParams.tailCurve * 100)}
                          onChange={(e) => {
                            const raw = Number(e.target.value) / 100;
                            updateBalloon(currentBalloon.id, {
                              tailCurve: Math.abs(raw) < 0.05 ? 0 : raw,
                            });
                          }}
                          className="w-14"
                        />
                        <span className="text-[11px] font-mono w-10 text-right">
                          {Math.round(tailParams.tailCurve * 100)}%
                        </span>
                      </label>
                      {tailParams.tailCurve !== 0 && (
                        <button
                          type="button"
                          onClick={() => updateBalloon(currentBalloon.id, { tailCurve: 0 })}
                          title={t.common.reset}
                          className="p-0.5 rounded text-neutral-400 hover:text-white hover:bg-neutral-800"
                        >
                          <RotateCcw className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  )}

                  {/* Border & Fill Colors */}
                  <div className="flex flex-wrap items-center gap-1.5 bg-neutral-900/70 px-1.5 py-0.5 rounded-lg border border-neutral-700/80 min-w-0 max-w-full">
                    <label className="flex items-center gap-1" title={t.comic.borderWidth}>
                      <span className="text-[11px] text-neutral-400">{t.comic.borderWidth}:</span>
                      <input
                        type="range"
                        min={0}
                        max={16}
                        step={0.5}
                        value={currentBalloon.borderWidth}
                        onChange={(e) =>
                          updateBalloon(currentBalloon.id, { borderWidth: Number(e.target.value) })
                        }
                        className="w-14"
                      />
                      <span className="text-[11px] font-mono w-7 text-right">
                        {currentBalloon.borderWidth}
                      </span>
                    </label>
                    <input
                      type="color"
                      value={colorToHex6(currentBalloon.borderColor, '#000000')}
                      onChange={(e) =>
                        updateBalloon(currentBalloon.id, { borderColor: e.target.value })
                      }
                      title={t.comic.borderColor}
                      className="w-5 h-5 rounded border border-neutral-600 bg-transparent cursor-pointer p-0"
                    />
                    <span className="text-[11px] text-neutral-400">{t.comic.fillColor}:</span>
                    <input
                      type="color"
                      value={colorToHex6(currentBalloon.bgColor, '#ffffff')}
                      onChange={(e) => {
                        const alpha = bgAlpha <= 0.001 ? 1 : bgAlpha;
                        updateBalloon(currentBalloon.id, {
                          bgColor: applyAlphaToColor(e.target.value, alpha),
                        });
                      }}
                      title={t.comic.fillColor}
                      className="w-5 h-5 rounded border border-neutral-600 bg-transparent cursor-pointer p-0"
                    />
                    <input
                      type="range"
                      min={0}
                      max={100}
                      step={5}
                      value={Math.round(bgAlpha * 100)}
                      onChange={(e) =>
                        updateBalloon(currentBalloon.id, {
                          bgColor: applyAlphaToColor(
                            currentBalloon.bgColor,
                            Number(e.target.value) / 100
                          ),
                        })
                      }
                      title={`${t.comic.fillColor} ${Math.round(bgAlpha * 100)}%`}
                      className="w-12"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        updateBalloon(currentBalloon.id, {
                          bgColor: isTransparentBg ? '#FFFFFF' : 'transparent',
                        })
                      }
                      title={t.comic.fillColor}
                      className={`px-1.5 py-0.5 rounded text-[10px] border transition ${
                        isTransparentBg
                          ? 'bg-indigo-600/30 border-indigo-400 text-indigo-200'
                          : 'bg-neutral-800 border-neutral-700 text-neutral-400 hover:text-white'
                      }`}
                    >
                      {Math.round(bgAlpha * 100)}%
                    </button>
                  </div>

                  {/* Text Direction, Font Size, Line Height, Family & Color */}
                  <div className="flex flex-wrap items-center gap-1.5 min-w-0 max-w-full">
                    <button
                      type="button"
                      onClick={() =>
                        updateBalloon(currentBalloon.id, {
                          orientation:
                            currentBalloon.orientation === 'vertical' ? 'horizontal' : 'vertical',
                        })
                      }
                      title={
                        currentBalloon.orientation === 'vertical'
                          ? t.comic.verticalText
                          : t.comic.horizontalText
                      }
                      className={`px-2 py-0.5 rounded-lg border text-[11px] transition shrink-0 ${
                        currentBalloon.orientation === 'vertical'
                          ? 'bg-indigo-600/30 border-indigo-400 text-indigo-200'
                          : 'bg-neutral-900 border-neutral-700 text-neutral-300'
                      }`}
                    >
                      {currentBalloon.orientation === 'vertical'
                        ? t.comic.verticalText.split(' (')[0]
                        : t.comic.horizontalText.split(' (')[0]}
                    </button>
                    <span className="text-[11px] text-neutral-400">{t.comic.fontSize}:</span>
                    <input
                      type="number"
                      min="10"
                      max="120"
                      value={currentBalloon.fontSize}
                      onChange={(e) => {
                        const sz = Math.max(10, Math.min(120, parseInt(e.target.value, 10) || 16));
                        updateBalloon(currentBalloon.id, { fontSize: sz });
                      }}
                      className="w-12 bg-neutral-900 border border-neutral-700 rounded-lg px-1 py-0.5 text-center text-xs text-white"
                    />
                    <span className="text-[11px] text-neutral-400">{t.comic.lineHeight}:</span>
                    <input
                      type="number"
                      min="0.8"
                      max="2.5"
                      step="0.05"
                      value={currentBalloon.lineHeight ?? DEFAULT_LINE_HEIGHT}
                      onChange={(e) => {
                        const lh = clamp(parseFloat(e.target.value) || DEFAULT_LINE_HEIGHT, 0.8, 2.5);
                        updateBalloon(currentBalloon.id, { lineHeight: lh });
                      }}
                      className="w-14 bg-neutral-900 border border-neutral-700 rounded-lg px-1 py-0.5 text-center text-xs text-white"
                    />
                    <FontPicker
                      value={currentBalloon.fontFamily}
                      onChange={(fontFamily) => updateBalloon(currentBalloon.id, { fontFamily })}
                      ariaLabel={t.comic.fontFamily}
                      compact
                      showGenericFamilies
                    />
                    <input
                      type="color"
                      value={colorToHex6(currentBalloon.fontColor, '#000000')}
                      onChange={(e) =>
                        updateBalloon(currentBalloon.id, { fontColor: e.target.value })
                      }
                      className="w-5 h-5 rounded border border-neutral-600 bg-transparent cursor-pointer p-0"
                    />
                    <button
                      type="button"
                      onClick={handleDeleteActiveBalloon}
                      className="p-1 rounded-lg text-rose-400 hover:bg-rose-950/40 transition"
                      title={t.common.delete}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })()}
          </>
        )}

        <div className="h-4 w-px bg-neutral-700 mx-0.5 shrink-0" />

        {/* Bake to Layer Button */}
        <button
          type="button"
          onClick={handleBakeAll}
          className="atelier-btn atelier-btn--primary shrink-0"
        >
          <Check className="w-3.5 h-3.5" />
          <span>{t.comic.screentoneBake}</span>
        </button>

        {/* Close Button */}
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-neutral-400 hover:text-white hover:bg-neutral-800 rounded-lg transition shrink-0"
            aria-label={t.common.close}
            title={t.common.close}
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>
    </div>
  );
};
