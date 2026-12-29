import { ResampleSelect } from './workspace/ResampleSelect';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Undo2,
  Redo2,
  RotateCw,
  Lock,
  Unlock,
  Crosshair,
  FlipHorizontal2,
  FlipVertical2,
  Magnet,
  Frame,
} from 'lucide-react';
import { getDistortModeOptions, type DistortMode } from '../utils/distortModes';
import { useI18n } from '../context/I18nContext';
import { BarSelect, BarToggle, CanvasActionBar } from './workspace/CanvasActionBar';
import { projectTransformBox, getBoxPivotCanvasPoint, previewImageMatrix, rotateTransformFrame, type TransformBox } from '../utils/transformProjection';
import { applyBoxNumber, boxToNumbers, buildSnapLines, flipBox, snapBoxMove, type BoxNumbers, type SnapLine, type SnapRect } from '../utils/transformSnap';

const SNAP_KEY = 'atelier_transform_snap';
const ROTATE_OUTSIDE_KEY = 'atelier_transform_rotate_outside';
const readRotateOutsidePref = () => {
  try { return localStorage.getItem(ROTATE_OUTSIDE_KEY) !== '0'; } catch { return true; }
};
/** How far outside the box a drag rotates (screen px) */
const ROTATE_BAND = 44;
const ROTATE_CURSOR = "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24' fill='none' stroke='white' stroke-width='3' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M21 12a9 9 0 1 1-3-6.7L21 8'/%3E%3Cpath d='M21 3v5h-5'/%3E%3C/svg%3E\") 12 12, alias";
const readSnapPref = () => {
  try { return localStorage.getItem(SNAP_KEY) !== '0'; } catch { return true; }
};

/** One field of the numeric bar: type freely, Enter / blur commits, Esc restores */
const NumField: React.FC<{ label: string; value: number; onCommit: (n: number) => void; suffix?: string; testId: string }> = ({ label, value, onCommit, suffix, testId }) => {
  const [text, setText] = useState<string | null>(null);
  const commit = () => {
    if (text === null) return;
    const n = Number(text);
    setText(null);
    if (Number.isFinite(n) && n !== value) onCommit(n);
  };
  return (
    <label className="flex items-center gap-1 text-[11px] text-neutral-400">
      <span className="font-semibold text-neutral-300">{label}</span>
      <input type="text" inputMode="decimal" aria-label={label} data-testid={testId}
        value={text ?? String(Math.round(value * 10) / 10)}
        onFocus={(e) => { setText(String(Math.round(value * 10) / 10)); e.currentTarget.select(); }}
        onChange={(e) => setText(e.target.value)} onBlur={commit}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') { e.preventDefault(); commit(); (e.currentTarget as HTMLInputElement).blur(); }
          else if (e.key === 'Escape') { e.preventDefault(); setText(null); (e.currentTarget as HTMLInputElement).blur(); }
        }}
        className="atelier-field h-6 w-14 px-1 text-right tabular-nums" />
      {suffix && <span>{suffix}</span>}
    </label>
  );
};

export type { TransformBox } from '../utils/transformProjection';

interface TransformOverlayProps {
  isActive: boolean;
  box: TransformBox;
  /** The box as lifted: needed to turn the frame alone and to place the preview inside a turned frame */
  liftedBox?: TransformBox;
  onChangeBox: (newBox: TransformBox) => void;
  onCommitBoxStep?: (nextBox: TransformBox) => void;
  canUndoStep?: boolean;
  canRedoStep?: boolean;
  onUndoStep?: () => void;
  onRedoStep?: () => void;
  isMultiTouch?: () => boolean;
  onApply: () => void;
  onCancel: () => void;
  onChangeMode: (mode: DistortMode) => void;
  /** Ctrl / ⌘ + drag on a corner: go on in 遠近歪斜 with this corner moving freely */
  onPerspectiveCornerDrag?: (corner: 'nw' | 'ne' | 'se' | 'sw', clientX: number, clientY: number) => void;
  canvasToScreen: (cx: number, cy: number) => { x: number; y: number };
  screenToCanvas: (sx: number, sy: number) => { x: number; y: number };
  viewportZoom: number;
  previewUrl?: string | null;
  /** 智慧對齊: canvas size (edges / centre / thirds) and other visible layers' content frames */
  canvasWidth?: number;
  canvasHeight?: number;
  snapRects?: readonly SnapRect[];
}

type HandleType =
  | 'move'
  | 'rotate'
  | 'pivot'
  | 'nw'
  | 'n'
  | 'ne'
  | 'e'
  | 'se'
  | 's'
  | 'sw'
  | 'w';

export const TransformOverlay: React.FC<TransformOverlayProps> = ({
  isActive,
  box,
  liftedBox,
  onChangeBox,
  onCommitBoxStep, canUndoStep, canRedoStep, onUndoStep, onRedoStep, isMultiTouch,
  onApply,
  onCancel,
  onChangeMode,
  onPerspectiveCornerDrag,
  canvasToScreen,
  screenToCanvas,
  viewportZoom,
  previewUrl,
  canvasWidth,
  canvasHeight,
  snapRects,
}) => {
  const { t } = useI18n();
  const tp = t.transformPlus;
  const [snapOn, setSnapOn] = useState(readSnapPref);
  const [guides, setGuides] = useState<SnapLine[]>([]);
  const snapLines = useMemo(
    () => (canvasWidth && canvasHeight ? buildSnapLines(canvasWidth, canvasHeight, snapRects ?? []) : null),
    [canvasWidth, canvasHeight, snapRects],
  );
  const [rotateOutside, setRotateOutside] = useState(readRotateOutsidePref);
  /** Touch-friendly switch for Alt: the rotate knob turns the frame only */
  const [frameOnly, setFrameOnly] = useState(false);
  const toggleRotateOutside = () => {
    const next = !rotateOutside;
    setRotateOutside(next);
    try { localStorage.setItem(ROTATE_OUTSIDE_KEY, next ? '1' : '0'); } catch { /* private mode */ }
  };
  const toggleSnap = () => {
    const next = !snapOn;
    setSnapOn(next);
    try { localStorage.setItem(SNAP_KEY, next ? '1' : '0'); } catch { /* private mode */ }
  };
  // Mobile touch toggle for Shift (Keep Aspect Ratio) and Alt (Center scale)
  const [maintainAspect, setMaintainAspect] = useState(false);
  const [centerScale, setCenterScale] = useState(false);

  const dragLatestBoxRef = useRef<TransformBox | null>(null);
  const dragActionRef = useRef<{
    pointerId: number;
    handle: HandleType;
    startPointer: { x: number; y: number };
    startBox: TransformBox;
  } | null>(null);

  // Keyboard shortcut Enter (Apply) & Escape (Cancel)
  useEffect(() => {
    if (!isActive) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCancel();
      } else if (e.key === 'Enter' && !(e.target as HTMLElement)?.closest('input, select, textarea, button')) {
        e.preventDefault();
        onApply();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isActive, onApply, onCancel]);

  if (!isActive) return null;

  const { matrix, ...screenBounds } = projectTransformBox(box, viewportZoom, canvasToScreen);

  const handlePointerDown = (handle: HandleType, e: React.PointerEvent) => {
    e.stopPropagation();
    e.preventDefault();
    if (dragActionRef.current || (e.pointerType === 'touch' && isMultiTouch?.())) return;
    dragLatestBoxRef.current = null;
    if ((e.ctrlKey || e.metaKey) && onPerspectiveCornerDrag && (handle === 'nw' || handle === 'ne' || handle === 'se' || handle === 'sw')) {
      onPerspectiveCornerDrag(handle, e.clientX, e.clientY);
      return;
    }
    // A failed capture (pointer already released) must not cancel the drag itself
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // keep dragging without capture
    }

    dragActionRef.current = {
      pointerId: e.pointerId,
      handle,
      startPointer: { x: e.clientX, y: e.clientY },
      startBox: { ...box },
    };
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (dragActionRef.current?.pointerId !== e.pointerId) return;
    if (e.pointerType === 'touch' && isMultiTouch?.()) return;
    const previewDrag = (next: TransformBox) => {
      dragLatestBoxRef.current = next;
      onChangeBox(next);
    };
    e.stopPropagation();

    const { handle, startPointer, startBox } = dragActionRef.current;
    const isShift = e.shiftKey || maintainAspect;
    const isAlt = e.altKey || centerScale;

    // Convert pointer displacement to canvas delta
    const curCanvas = screenToCanvas(e.clientX, e.clientY);
    const startCanvas = screenToCanvas(startPointer.x, startPointer.y);
    const dx = curCanvas.x - startCanvas.x;
    const dy = curCanvas.y - startCanvas.y;

    if (handle === 'move') {
      const moved = { ...startBox, x: startBox.x + dx, y: startBox.y + dy };
      // Ctrl / ⌘ held = move freely this once
      if (snapOn && snapLines && !(e.ctrlKey || e.metaKey)) {
        const snapped = snapBoxMove(moved, snapLines, 6 / Math.max(0.01, viewportZoom));
        setGuides(snapped.guides);
        previewDrag(snapped.box);
      } else {
        if (guides.length) setGuides([]);
        previewDrag(moved);
      }
      return;
    }

    if (handle === 'pivot') {
      const cos = Math.cos(startBox.rotation);
      const sin = Math.sin(startBox.rotation);
      const localDx = dx * cos + dy * sin;
      const localDy = -dx * sin + dy * cos;
      previewDrag({
        ...startBox,
        pivotX: (startBox.pivotX ?? 0.5) + localDx / (startBox.width || 1),
        pivotY: (startBox.pivotY ?? 0.5) + localDy / (startBox.height || 1),
      });
      return;
    }

    if (handle === 'rotate') {
      const piv = getBoxPivotCanvasPoint(startBox);
      const initialAngle = Math.atan2(startCanvas.y - piv.y, startCanvas.x - piv.x);
      const currentAngle = Math.atan2(curCanvas.y - piv.y, curCanvas.x - piv.x);
      let newRot = startBox.rotation + (currentAngle - initialAngle);

      // Snap to 15 degrees if Shift is held
      if (isShift) {
        const snap = Math.PI / 12;
        newRot = Math.round(newRot / snap) * snap;
      }

      // Alt (or the frame-only switch): turn the frame, not the picture; later scaling slants along it
      if ((e.altKey || frameOnly) && liftedBox) {
        previewDrag(rotateTransformFrame(liftedBox, startBox, newRot - startBox.rotation));
        return;
      }

      // Rotate box center rigidly around fixed canvas pivot point
      const ox = ((startBox.pivotX ?? 0.5) - 0.5) * startBox.width;
      const oy = ((startBox.pivotY ?? 0.5) - 0.5) * startBox.height;
      const newCos = Math.cos(newRot);
      const newSin = Math.sin(newRot);
      const newCenterX = piv.x - (ox * newCos - oy * newSin);
      const newCenterY = piv.y - (ox * newSin + oy * newCos);

      previewDrag({
        ...startBox,
        x: newCenterX - startBox.width / 2,
        y: newCenterY - startBox.height / 2,
        rotation: newRot,
      });
      return;
    }

    // Resize in the box's own axes, then rotate the displaced center back into canvas space.
    const cos = Math.cos(startBox.rotation);
    const sin = Math.sin(startBox.rotation);
    const localX = dx * cos + dy * sin;
    const localY = -dx * sin + dy * cos;
    let newX = startBox.x;
    let newY = startBox.y;
    let newW = startBox.width;
    let newH = startBox.height;

    const initialRatio = startBox.width / (startBox.height || 1);

    // X adjustments
    if (handle.includes('e')) {
      newW = startBox.width + localX;
      if (isAlt) {
        newW = startBox.width + localX * 2;
        newX = startBox.x - localX;
      }
    } else if (handle.includes('w')) {
      newW = startBox.width - localX;
      newX = startBox.x + localX;
      if (isAlt) {
        newW = startBox.width - localX * 2;
      }
    }

    // Y adjustments
    if (handle.includes('s')) {
      newH = startBox.height + localY;
      if (isAlt) {
        newH = startBox.height + localY * 2;
        newY = startBox.y - localY;
      }
    } else if (handle.includes('n')) {
      newH = startBox.height - localY;
      newY = startBox.y + localY;
      if (isAlt) {
        newH = startBox.height - localY * 2;
      }
    }

    // Maintain aspect ratio if Shift is held
    if (isShift) {
      if (handle === 'e' || handle === 'w') {
        const targetH = Math.abs(newW / initialRatio) * Math.sign(startBox.height);
        newY = startBox.y + (startBox.height - targetH) / 2;
        newH = targetH;
      } else if (handle === 'n' || handle === 's') {
        const targetW = Math.abs(newH * initialRatio) * Math.sign(startBox.width);
        newX = startBox.x + (startBox.width - targetW) / 2;
        newW = targetW;
      } else {
        // Corner handles
        const scaleVal = Math.max(Math.abs(newW / startBox.width), Math.abs(newH / startBox.height));
        newW = Math.abs(startBox.width) * scaleVal * Math.sign(newW);
        newH = Math.abs(startBox.height) * scaleVal * Math.sign(newH);
        if (handle.includes('w')) newX = startBox.x + startBox.width - newW;
        if (handle.includes('n')) newY = startBox.y + startBox.height - newH;
      }
    }

    // Min dimensions
    if (Math.abs(newW) >= 1 && Math.abs(newH) >= 1) {
      const centerDeltaX = isAlt ? 0 : newX - startBox.x + (newW - startBox.width) / 2;
      const centerDeltaY = isAlt ? 0 : newY - startBox.y + (newH - startBox.height) / 2;
      previewDrag({
        ...startBox,
        x: startBox.x + (startBox.width - newW) / 2 + centerDeltaX * cos - centerDeltaY * sin,
        y: startBox.y + (startBox.height - newH) / 2 + centerDeltaX * sin + centerDeltaY * cos,
        width: newW,
        height: newH,
      });
    }
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    const drag = dragActionRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const latest = dragLatestBoxRef.current;
    dragLatestBoxRef.current = null;
    dragActionRef.current = null;
    if (latest) {
      if (e.type === 'pointercancel') onChangeBox(drag.startBox);
      else if (e.pointerType !== 'touch' || !isMultiTouch?.()) onCommitBoxStep?.(latest);
    }
    if (guides.length) setGuides([]);
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {}
  };

  const handles: Array<{ type: HandleType; style: React.CSSProperties; cursor: string }> = [
    { type: 'nw', style: { top: -6, left: -6 }, cursor: 'nwse-resize' },
    { type: 'n', style: { top: -6, left: '50%', transform: 'translateX(-50%)' }, cursor: 'ns-resize' },
    { type: 'ne', style: { top: -6, right: -6 }, cursor: 'nesw-resize' },
    { type: 'e', style: { top: '50%', right: -6, transform: 'translateY(-50%)' }, cursor: 'ew-resize' },
    { type: 'se', style: { bottom: -6, right: -6 }, cursor: 'nwse-resize' },
    { type: 's', style: { bottom: -6, left: '50%', transform: 'translateX(-50%)' }, cursor: 'ns-resize' },
    { type: 'sw', style: { bottom: -6, left: -6 }, cursor: 'nesw-resize' },
    { type: 'w', style: { top: '50%', left: -6, transform: 'translateY(-50%)' }, cursor: 'ew-resize' },
  ];

  const commitBox = (next: TransformBox) => {
    onChangeBox(next);
    onCommitBoxStep?.(next);
  };
  const numbers = boxToNumbers(box);
  const setNumber = (field: keyof BoxNumbers, value: number) => commitBox(applyBoxNumber(box, field, value, maintainAspect));
  const guideEnds = (g: SnapLine) => {
    const w = canvasWidth ?? 0;
    const h = canvasHeight ?? 0;
    const pad = Math.max(w, h);
    return g.axis === 'x'
      ? [canvasToScreen(g.value, -pad), canvasToScreen(g.value, h + pad)]
      : [canvasToScreen(-pad, g.value), canvasToScreen(w + pad, g.value)];
  };

  return (
    <div className="absolute inset-0 pointer-events-none select-none z-30 overflow-hidden">
      {/* 智慧對齊線 (magenta) while a move sits on a canvas / thirds / layer line */}
      {guides.length > 0 && (
        <svg data-transform-guides className="pointer-events-none absolute inset-0 h-full w-full overflow-visible" aria-hidden="true">
          {guides.map((g) => {
            const [a, b] = guideEnds(g);
            return <line key={`${g.axis}${g.value}`} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="#ff2bd6" strokeWidth={1}
              strokeDasharray={g.kind === 'third' ? '6 4' : undefined} />;
          })}
        </svg>
      )}
      {/* Transform Box Container */}
      <div
        style={{
          position: 'absolute',
          ...screenBounds,
          transformOrigin: 'center center',
          transform: `matrix(${matrix.join(', ')}, 0, 0)`,
        }}
        className="pointer-events-auto touch-none cursor-move overflow-visible"
        onPointerDown={(e) => handlePointerDown('move', e)}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
      >
        <svg
          data-testid="transform-box-outline"
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
        >
          <rect
            x="0" y="0" width="100%" height="100%" fill="none"
            stroke="rgba(255,255,255,0.65)" strokeWidth="1"
            vectorEffect="non-scaling-stroke"
          />
          <rect
            x="0" y="0" width="100%" height="100%" fill="none"
            stroke="#818cf8" strokeWidth="1" strokeDasharray="4 3"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
        {/* Real-time Visual Preview of Transformed Pixels */}
        {previewUrl && (box.basis && liftedBox ? (
          // A turned frame: the picture sits slanted inside it
          <img
            src={previewUrl}
            alt="transform-preview"
            className="absolute left-0 top-0 max-w-none pointer-events-none select-none"
            style={{ width: liftedBox.width, height: liftedBox.height, transformOrigin: '0 0', transform: previewImageMatrix(liftedBox, box, viewportZoom) }}
          />
        ) : (
          <img
            src={previewUrl}
            alt="transform-preview"
            className="w-full h-full object-fill pointer-events-none select-none"
          />
        ))}
        {/* Dragging just outside the box rotates it (no need to grab the rotation knob) */}
        {rotateOutside && ([
          { top: -ROTATE_BAND, left: -ROTATE_BAND, right: -ROTATE_BAND, height: ROTATE_BAND },
          { bottom: -ROTATE_BAND, left: -ROTATE_BAND, right: -ROTATE_BAND, height: ROTATE_BAND },
          { top: 0, bottom: 0, left: -ROTATE_BAND, width: ROTATE_BAND },
          { top: 0, bottom: 0, right: -ROTATE_BAND, width: ROTATE_BAND },
        ] as React.CSSProperties[]).map((style, i) => (
          <div key={i} data-transform-rotate-band aria-hidden="true" className="absolute"
            style={{ ...style, cursor: ROTATE_CURSOR }}
            onPointerDown={(e) => handlePointerDown('rotate', e)} />
        ))}
        {/* Rotation Handle (Stems out from top) */}
        <div className="pointer-events-none absolute -top-6 left-1/2 -translate-x-1/2 w-px h-6 bg-indigo-400/90" />
        <div
          className="absolute -top-7 left-1/2 -translate-x-1/2 w-4 h-4 rounded-full bg-indigo-500 border-2 border-white shadow-md flex items-center justify-center cursor-grab active:cursor-grabbing hover:scale-125 transition-transform z-20"
          data-testid="transform-rotate-knob"
          onPointerDown={(e) => handlePointerDown('rotate', e)}
          title={tp.rotateKnobTitle}
        >
          <RotateCw className="w-2.5 h-2.5 text-white pointer-events-none" />
        </div>

        {/* 8 Resizing Handles */}
        {handles.map((h) => (
          <div
            key={h.type}
            style={{ ...h.style, cursor: h.cursor }}
            onPointerDown={(e) => handlePointerDown(h.type, e)}
            className="absolute w-3.5 h-3.5 rounded bg-white border-2 border-indigo-600 shadow hover:scale-125 transition-transform"
          />
        ))}

        {/* Draggable Joint Pivot / Anchor Point */}
        <div
          role="button"
          tabIndex={-1}
          title="關節軸心 / 旋轉支點（拖曳調整支點，雙擊重設回中心）"
          style={{
            left: `${(box.pivotX ?? 0.5) * 100}%`,
            top: `${(box.pivotY ?? 0.5) * 100}%`,
          }}
          onPointerDown={(e) => handlePointerDown('pivot', e)}
          onDoubleClick={(e) => {
            e.stopPropagation();
            commitBox({ ...box, pivotX: 0.5, pivotY: 0.5 });
          }}
          className="absolute -translate-x-1/2 -translate-y-1/2 w-5 h-5 rounded-full flex items-center justify-center cursor-grab active:cursor-grabbing z-20 group"
        >
          <span className="w-3.5 h-3.5 rounded-full border-2 border-amber-400 bg-neutral-900/80 shadow flex items-center justify-center group-hover:scale-125 transition-transform">
            <span className="w-1 h-1 rounded-full bg-amber-300" />
          </span>
        </div>
      </div>

      <CanvasActionBar onApply={onApply} onCancel={onCancel}>
        <BarSelect label={t.puppetWarp.mode} value="transform"
          options={getDistortModeOptions(t)}
          onChange={(m) => { if (m !== 'transform') onChangeMode(m); }} />
        <ResampleSelect tool="transform" />
        <BarToggle on={maintainAspect} onClick={() => setMaintainAspect(!maintainAspect)} keyHint="Shift"
          icon={maintainAspect ? <Lock /> : <Unlock />} label={tp.aspect} title={tp.aspectTitle} />
        <BarToggle on={centerScale} onClick={() => setCenterScale(!centerScale)} keyHint="Alt"
          icon={<Crosshair />} label={tp.center} title={tp.centerTitle} />
        <BarToggle on={snapOn} onClick={toggleSnap} icon={<Magnet />} label={tp.snap} title={tp.snapTitle} />
        <BarToggle on={rotateOutside} onClick={toggleRotateOutside} icon={<RotateCw />} label={tp.rotateOutside} title={tp.rotateOutsideTitle} />
        {liftedBox && (
          <BarToggle on={frameOnly} onClick={() => setFrameOnly(v => !v)} icon={<Frame />} label={tp.rotateFrameOnly} title={tp.rotateFrameOnlyTitle} />
        )}
      </CanvasActionBar>

      {/* 精準數值列: X / Y / W / H (W·H follow each other with 等比), angle, flips */}
      <div data-transform-numeric role="group" aria-label={tp.numeric} onPointerDown={(e) => e.stopPropagation()}
        className="atelier-popover atelier-menu-in pointer-events-auto absolute bottom-3 left-1/2 flex w-max max-w-[96%] -translate-x-1/2 flex-wrap items-center justify-center gap-x-2 gap-y-1 px-2 py-1.5 text-xs">
        <NumField label="X" testId="transform-num-x" value={numbers.x} onCommit={(n) => setNumber('x', n)} />
        <NumField label="Y" testId="transform-num-y" value={numbers.y} onCommit={(n) => setNumber('y', n)} />
        <NumField label="W" testId="transform-num-w" value={numbers.w} onCommit={(n) => setNumber('w', n)} />
        <button type="button" aria-pressed={maintainAspect} onClick={() => setMaintainAspect(!maintainAspect)}
          title={tp.aspectTitle} aria-label={tp.aspectTitle} className="atelier-icon-btn h-6 w-6">
          {maintainAspect ? <Lock className="h-3.5 w-3.5" /> : <Unlock className="h-3.5 w-3.5" />}
        </button>
        <NumField label="H" testId="transform-num-h" value={numbers.h} onCommit={(n) => setNumber('h', n)} />
        <NumField label={tp.angle} testId="transform-num-angle" value={numbers.angle} suffix="°" onCommit={(n) => setNumber('angle', n)} />
        <div className="h-5 w-px bg-neutral-700" />
        <button type="button" data-testid="transform-flip-h" onClick={() => commitBox(flipBox(box, 'h'))} title={tp.flipH} aria-label={tp.flipH} className="atelier-icon-btn h-6 w-6"><FlipHorizontal2 className="h-3.5 w-3.5" /></button>
        <button type="button" data-testid="transform-flip-v" onClick={() => commitBox(flipBox(box, 'v'))} title={tp.flipV} aria-label={tp.flipV} className="atelier-icon-btn h-6 w-6"><FlipVertical2 className="h-3.5 w-3.5" /></button>
        {onUndoStep && (
          <button type="button" data-testid="transform-step-undo" disabled={!canUndoStep}
            title={t.navbar.undo} aria-label={t.navbar.undo} className="atelier-icon-btn h-6 w-6 disabled:opacity-40"
            onClick={(e) => { e.stopPropagation(); onUndoStep(); }}><Undo2 className="h-3.5 w-3.5" /></button>
        )}
        {onRedoStep && (
          <button type="button" data-testid="transform-step-redo" disabled={!canRedoStep}
            title={t.navbar.redo} aria-label={t.navbar.redo} className="atelier-icon-btn h-6 w-6 disabled:opacity-40"
            onClick={(e) => { e.stopPropagation(); onRedoStep(); }}><Redo2 className="h-3.5 w-3.5" /></button>
        )}
      </div>
    </div>
  );
};
