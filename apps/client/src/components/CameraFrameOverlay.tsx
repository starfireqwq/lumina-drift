import React, { useEffect, useRef, useState } from 'react';
import {
  CAMERA_ACTION_SAFE_RATIO,
  CAMERA_MAX_SCALE,
  CAMERA_MIN_SCALE,
  CAMERA_TITLE_SAFE_RATIO,
  CameraFrameMeta,
  CameraMotionSample,
  EvaluatedCameraFrame,
  TransformKeyframe,
  applyAffinePoint,
  evaluateCameraFrame,
  sampleCameraMotionPath,
} from '@atelier/shared';
import { EyeOff } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { upsertTransformKeyframe } from '../engine/AnimationEngine';

import { CameraControlHud } from './workspace/CameraControlHud';
import {
  applyCameraDragDelta, applyTwoFingerCameraGesture, computeCameraOverlayLayout,
  type CameraAxisLock, type CameraControlMode,
} from './workspace/cameraOverlayLogic';

export interface CameraFrameOverlayProps {
  cameraMeta: CameraFrameMeta;
  keyframes: ReadonlyArray<TransformKeyframe> | undefined | null;
  currentFrame: number;
  canvasWidth: number;
  canvasHeight: number;
  /** Interactive handles enabled when camera tool window is open or camera layer is active & editable */
  interactive: boolean;
  /** Real-time "Look Through Camera" preview mode */
  previewActive: boolean;
  /** Screen-space framing rect when `previewActive` is true */
  previewFrameRect?: { x: number; y: number; width: number; height: number } | null;
  canvasToScreen: (cx: number, cy: number) => { x: number; y: number };
  screenToCanvas: (sx: number, sy: number) => { x: number; y: number };
  compactViewport?: boolean;
  onTogglePreview?: () => void;
  onExitPreview?: () => void;
  onSelectFrame?: (frame: number) => void;
  onCommitKeyframes?: (next: TransformKeyframe[]) => void;
}

type DragKind = 'move' | 'scale' | 'rotate';

type Point = { x: number; y: number };

const buildCameraKeyframe = (
  existing: ReadonlyArray<TransformKeyframe> | undefined | null,
  frame: number,
  tr: EvaluatedCameraFrame['transform']
): TransformKeyframe => {
  const prev = existing?.find((k) => Math.round(k.frame) === Math.round(frame));
  return {
    ...prev,
    frame: Math.round(frame),
    x: Math.round(tr.x * 100) / 100,
    y: Math.round(tr.y * 100) / 100,
    scaleX: Math.round(tr.scaleX * 1000) / 1000,
    scaleY: Math.round(tr.scaleY * 1000) / 1000,
    rotation: Math.round(tr.rotation * 10000) / 10000,
    pivotX: tr.pivotX,
    pivotY: tr.pivotY,
    opacity: 1,
    easing: prev?.easing ?? 'easeInOut',
    ...(prev?.bezier ? { bezier: prev.bezier } : {}),
  };
};

/**
 * Local-only SVG overlay for the 2D Camera framing box:
 * - Edit mode: Lumina-styled cyan/indigo framing outline, action/title safe guides, motion path,
 *   clickable keyframe nodes, and direct move/scale/rotate handles when interactive.
 * - Preview mode: dark matte mask outside the upright camera frame + compact exit pill.
 */
export const CameraFrameOverlay: React.FC<CameraFrameOverlayProps> = ({
  cameraMeta,
  keyframes,
  currentFrame,
  canvasWidth,
  canvasHeight,
  interactive,
  previewActive,
  previewFrameRect,
  canvasToScreen,
  screenToCanvas,
  compactViewport = false,
  onTogglePreview,
  onExitPreview,
  onSelectFrame,
  onCommitKeyframes,
}) => {
  const { t } = useI18n();
  const [liveTransform, setLiveTransform] = useState<EvaluatedCameraFrame['transform'] | null>(null);
  const liveTransformRef = useRef<EvaluatedCameraFrame['transform'] | null>(null);

  const effectiveKeyframes = React.useMemo(() => {
    if (!liveTransform) return keyframes ?? [];
    return upsertTransformKeyframe(keyframes, buildCameraKeyframe(keyframes, currentFrame, liveTransform));
  }, [keyframes, currentFrame, liveTransform]);

  const evaluated = React.useMemo(
    () => evaluateCameraFrame(cameraMeta, effectiveKeyframes, currentFrame, canvasWidth, canvasHeight),
    [cameraMeta, effectiveKeyframes, currentFrame, canvasWidth, canvasHeight]
  );

  const motionSamples: CameraMotionSample[] = React.useMemo(
    () => (previewActive ? [] : sampleCameraMotionPath(cameraMeta, effectiveKeyframes, canvasWidth, canvasHeight)),
    [previewActive, cameraMeta, effectiveKeyframes, canvasWidth, canvasHeight]
  );

  const editable = interactive && !previewActive && !!onCommitKeyframes;
  const [mode, setMode] = useState<CameraControlMode>('all');
  const [axisLock, setAxisLock] = useState<CameraAxisLock>('none');
  const [gesturePad, setGesturePad] = useState(false);
  const [isDragging, setDragging] = useState(false);
  const pointers = useRef(new Map<number, Point>());
  const drag = useRef<{
    kind: DragKind;
    points: Point[];
    transform: EvaluatedCameraFrame['transform'];
    center: Point;
  } | null>(null);

  useEffect(() => {
    pointers.current.clear();
    drag.current = null;
    setDragging(false);
    liveTransformRef.current = null;
    setLiveTransform(null);
  }, [editable, currentFrame]);

  const live = (next: EvaluatedCameraFrame['transform'] | null) => {
    liveTransformRef.current = next;
    setLiveTransform(next);
  };
  const commit = (next: EvaluatedCameraFrame['transform']) => {
    live(null);
    onCommitKeyframes?.(upsertTransformKeyframe(keyframes, buildCameraKeyframe(keyframes, currentFrame, next)));
  };
  const finish = () => {
    if (liveTransformRef.current) commit(liveTransformRef.current);
  };

  // Rebase at each pointer-count change without committing the intermediate pose.
  const rebase = (kind: DragKind) => {
    drag.current = {
      kind, points: Array.from(pointers.current.values()),
      transform: liveTransformRef.current ?? evaluated.transform,
      center: { x: evaluated.centerX, y: evaluated.centerY },
    };
  };
  const startDrag = (kind: DragKind) => (e: React.PointerEvent) => {
    e.stopPropagation();
    if (!editable || e.button !== 0 || pointers.current.size >= (gesturePad ? 2 : 1)) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    rebase(kind);
    setDragging(true);
  };
  const movePointer = (e: React.PointerEvent) => {
    const state = drag.current;
    if (!state || !pointers.current.has(e.pointerId)) return;
    e.stopPropagation();
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const [startP1, startP2] = state.points;
    const base = { startTransform: state.transform, axisLock, minScale: CAMERA_MIN_SCALE, maxScale: CAMERA_MAX_SCALE };
    if (startP2) {
      const [curP1, curP2] = pointers.current.values();
      live(applyTwoFingerCameraGesture({
        ...base, startP1, startP2, curP1, curP2,
        screenToCanvasDelta: (dx, dy) => {
          const a = screenToCanvas(0, 0);
          const b = screenToCanvas(dx, dy);
          return { x: b.x - a.x, y: b.y - a.y };
        },
      }));
    } else {
      const start = screenToCanvas(startP1.x, startP1.y);
      const dx = start.x - state.center.x;
      const dy = start.y - state.center.y;
      live(applyCameraDragDelta(state.kind, {
        ...base, start, cur: screenToCanvas(e.clientX, e.clientY), center: state.center,
        startDist: Math.hypot(dx, dy), startAngle: Math.atan2(dy, dx), shiftKey: e.shiftKey,
      }));
    }
  };
  const endPointer = (e: React.PointerEvent) => {
    if (!pointers.current.delete(e.pointerId)) return;
    e.stopPropagation();
    if (pointers.current.size) return rebase('move');
    drag.current = null;
    setDragging(false);
    finish();
  };

  if (previewActive && previewFrameRect) {
    const { x, y, width, height } = previewFrameRect;
    const outerPath = `M -4000 -4000 H 8000 V 8000 H -4000 Z M ${x} ${y} H ${x + width} V ${y + height} H ${x} Z`;
    return (
      <div
        className="pointer-events-none absolute inset-0 z-[23] select-none overflow-hidden"
        data-testid="camera-preview-overlay"
      >
        <svg className="h-full w-full">
          <path d={outerPath} fill="rgba(7, 9, 14, 0.88)" fillRule="evenodd" />
          <rect
            x={x}
            y={y}
            width={width}
            height={height}
            fill="none"
            stroke="rgba(56, 189, 248, 0.85)"
            strokeWidth={1.5}
          />
          {evaluated.showSafeArea && (
            <rect
              x={x + width * ((1 - CAMERA_ACTION_SAFE_RATIO) / 2)}
              y={y + height * ((1 - CAMERA_ACTION_SAFE_RATIO) / 2)}
              width={width * CAMERA_ACTION_SAFE_RATIO}
              height={height * CAMERA_ACTION_SAFE_RATIO}
              fill="none"
              stroke="rgba(56, 189, 248, 0.28)"
              strokeWidth={1}
              strokeDasharray="5 4"
            />
          )}
        </svg>
        {onExitPreview && (
          <div className="pointer-events-auto absolute left-1/2 top-14 -translate-x-1/2">
            <button
              type="button"
              data-testid="camera-preview-exit"
              onClick={onExitPreview}
              className="flex items-center gap-1.5 rounded-full border border-sky-400/50 bg-neutral-950/85 px-3 py-1 text-xs font-medium text-sky-200 shadow-lg backdrop-blur-md transition hover:border-sky-300 hover:bg-neutral-900"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-sky-400" />
              <span>{t.animation.cameraPreviewOn}</span>
              <EyeOff className="h-3.5 w-3.5 text-sky-300" />
            </button>
          </div>
        )}
      </div>
    );
  }

  const screenCorners = evaluated.corners.map((c) => canvasToScreen(c.x, c.y));
  const layout = computeCameraOverlayLayout({
    screenCorners, isTouchOrCompact: compactViewport, mode, isDragging: isDragging || !!liveTransform,
  });
  const badgeBottom = layout.badgePlacement === 'bottom';
  const badgeAnchor = screenCorners[badgeBottom ? 3 : 0];
  const polygonStr = screenCorners.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const screenCenter = canvasToScreen(evaluated.centerX, evaluated.centerY);

  const buildInsetPolygon = (ratio: number) => {
    const hw = (evaluated.width * ratio) / 2;
    const hh = (evaluated.height * ratio) / 2;
    const cx0 = canvasWidth / 2;
    const cy0 = canvasHeight / 2;
    const pts = [
      applyAffinePoint(evaluated.cameraToCanvas, cx0 - hw, cy0 - hh),
      applyAffinePoint(evaluated.cameraToCanvas, cx0 + hw, cy0 - hh),
      applyAffinePoint(evaluated.cameraToCanvas, cx0 + hw, cy0 + hh),
      applyAffinePoint(evaluated.cameraToCanvas, cx0 - hw, cy0 + hh),
    ].map((p) => canvasToScreen(p.x, p.y));
    return pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  };

  const topMid = {
    x: (screenCorners[0].x + screenCorners[1].x) / 2,
    y: (screenCorners[0].y + screenCorners[1].y) / 2,
  };
  const topNormal = (() => {
    const dx = topMid.x - screenCenter.x;
    const dy = topMid.y - screenCenter.y;
    const len = Math.max(1, Math.hypot(dx, dy));
    return { x: dx / len, y: dy / len };
  })();
  const rotateHandle = {
    x: topMid.x + topNormal.x * layout.rotateDistance,
    y: topMid.y + topNormal.y * layout.rotateDistance,
  };

  const screenPath = motionSamples.map((s) => ({ ...s, ...canvasToScreen(s.x, s.y) }));
  const motionPolyline = screenPath.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');

  return (
    <div
      className="pointer-events-none absolute inset-0 z-[22] select-none overflow-hidden"
      data-testid="camera-frame-overlay"
      onPointerMove={movePointer} onPointerUp={endPointer}
      onPointerCancel={endPointer} onLostPointerCapture={endPointer}
    >
      <svg className="h-full w-full overflow-visible">
        <defs>
          <linearGradient id="lumina-camera-stroke" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#38bdf8" />
            <stop offset="50%" stopColor="#818cf8" />
            <stop offset="100%" stopColor="#22d3ee" />
          </linearGradient>
        </defs>

        {editable && layout.showMoveHandle && (
          <polygon data-testid="camera-frame-drag-body" points={polygonStr}
            fill="rgba(56, 189, 248, 0.06)" className="pointer-events-auto cursor-move touch-none"
            onPointerDown={e => {
              // The frame interior is still drawing space for fingers. Handles and the
              // explicit gesture pad remain available for editing the camera.
              if (e.pointerType !== 'touch' || gesturePad) startDrag('move')(e);
            }} />
        )}
        {/* Camera center motion path */}
        {screenPath.length >= 2 && (
          <>
            <polyline
              points={motionPolyline}
              fill="none"
              stroke="rgba(9, 9, 11, 0.55)"
              strokeWidth={3}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <polyline
              points={motionPolyline}
              fill="none"
              stroke="#38bdf8"
              strokeWidth={1.5}
              strokeDasharray="5 4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            {screenPath
              .filter((p) => p.isKey)
              .map((kp) => {
                const isCur = Math.round(kp.frame) === Math.round(currentFrame);
                const sz = isCur ? 6 : 4.5;
                return (
                  <g
                    key={`cam-k-${kp.frame}`}
                    transform={`translate(${kp.x}, ${kp.y})`}
                    className={layout.pathNodesInteractive && onSelectFrame && !isCur ? 'pointer-events-auto cursor-pointer' : 'pointer-events-none'}
                    onPointerDown={(e) => {
                      if (!layout.pathNodesInteractive || !onSelectFrame || isCur) return;
                      e.stopPropagation();
                      e.preventDefault();
                      onSelectFrame(kp.frame);
                    }}
                  >
                    {layout.pathNodesInteractive && onSelectFrame && !isCur && <circle r={11} fill="transparent" />}
                    <polygon
                      points={`0,${-sz} ${sz},0 0,${sz} ${-sz},0`}
                      fill={isCur ? '#38bdf8' : '#6366f1'}
                      stroke="#ffffff"
                      strokeWidth={1.25}
                    />
                  </g>
                );
              })}
          </>
        )}

        {/* Outer shadow outline + Lumina gradient camera border */}
        <polygon
          points={polygonStr}
          fill="none"
          stroke="rgba(9, 9, 11, 0.65)"
          strokeWidth={4}
          strokeLinejoin="round"
        />
        <polygon
          points={polygonStr}
          fill="none"
          stroke="url(#lumina-camera-stroke)"
          strokeWidth={2}
          strokeLinejoin="round"
          data-testid="camera-frame-polygon"
        />

        {/* Safe area guides (90% action safe, 80% title safe) */}
        {evaluated.showSafeArea && (
          <>
            <polygon
              points={buildInsetPolygon(CAMERA_ACTION_SAFE_RATIO)}
              fill="none"
              stroke="rgba(56, 189, 248, 0.4)"
              strokeWidth={1}
              strokeDasharray="6 4"
            />
            <polygon
              points={buildInsetPolygon(CAMERA_TITLE_SAFE_RATIO)}
              fill="none"
              stroke="rgba(129, 140, 248, 0.3)"
              strokeWidth={1}
              strokeDasharray="3 4"
            />
          </>
        )}

        {/* Center crosshair */}
        <g transform={`translate(${screenCenter.x}, ${screenCenter.y})`}>
          <line x1={-7} y1={0} x2={7} y2={0} stroke="#38bdf8" strokeWidth={1.25} />
          <line x1={0} y1={-7} x2={0} y2={7} stroke="#38bdf8" strokeWidth={1.25} />
        </g>

        {/* Dimension badge */}
        <g transform={`translate(${badgeAnchor.x + 6}, ${badgeAnchor.y + (badgeBottom ? 18 : -8)})`}>
          <text
            fontSize={10}
            fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
            fontWeight={600}
            fill="#bae6fd"
            stroke="rgba(9, 9, 11, 0.85)"
            strokeWidth={3}
            paintOrder="stroke"
          >
            CAM {evaluated.width}×{evaluated.height} ({Math.round(evaluated.scaleX * 100)}%)
          </text>
        </g>

        {/* Interactive handles (only when editable & active) */}
        {editable && (
          <>
            {layout.showMoveHandle && (
              <g
                transform={`translate(${screenCenter.x}, ${screenCenter.y})`}
                className="pointer-events-auto cursor-move touch-none"
                data-testid="camera-handle-move"
                onPointerDown={startDrag('move')}
              >
                <circle r={layout.centerHitRadius} fill="transparent" />
                <circle r={13} fill="rgba(14, 165, 233, 0.16)" stroke="#38bdf8" strokeWidth={1.25} />
                <circle r={3} fill="#e0f2fe" />
              </g>
            )}
            {layout.showRotateHandle && <>
              <line
                x1={topMid.x}
                y1={topMid.y}
                x2={rotateHandle.x}
                y2={rotateHandle.y}
                stroke="#38bdf8"
                strokeWidth={1.5}
              />
              <g
                transform={`translate(${rotateHandle.x}, ${rotateHandle.y})`}
                className="pointer-events-auto cursor-grab touch-none"
                data-testid="camera-handle-rotate"
                onPointerDown={startDrag('rotate')}
              >
                <circle r={layout.rotateHitRadius} fill="transparent" />
                <circle r={5.5} fill="#0f172a" stroke="#38bdf8" strokeWidth={2} />
              </g>
            </>}
            {layout.showScaleHandles && screenCorners.map((pt, idx) => (
              <g
                key={`cam-c-${idx}`}
                transform={`translate(${pt.x}, ${pt.y})`}
                className="pointer-events-auto cursor-nwse-resize touch-none"
                data-testid={`camera-handle-scale-${idx}`}
                onPointerDown={startDrag('scale')}
              >
                <circle r={layout.cornerHitRadius} fill="transparent" />
                <rect
                  x={-5}
                  y={-5}
                  width={10}
                  height={10}
                  rx={2}
                  fill="#0f172a"
                  stroke="#38bdf8"
                  strokeWidth={2}
                />
              </g>
            ))}
          </>
        )}
      </svg>
      {editable && gesturePad && (
        <div data-testid="camera-gesture-pad" onPointerDown={startDrag('move')}
          className="absolute inset-0 z-[21] touch-none pointer-events-auto ring-1 ring-inset ring-sky-400/35" />
      )}
      {editable && (
        <CameraControlHud mode={mode} setMode={setMode} axisLock={axisLock} setAxisLock={setAxisLock}
          gesturePad={gesturePad} togglePad={() => setGesturePad(v => !v)}
          tr={liveTransform ?? evaluated.transform} keyframes={keyframes} currentFrame={currentFrame}
          onSelectFrame={onSelectFrame} onTogglePreview={onTogglePreview}
          live={live} commit={commit} finish={finish} busy={isDragging} />
      )}
    </div>
  );
};
