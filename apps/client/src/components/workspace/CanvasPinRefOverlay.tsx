/**
 * On-Canvas Pin Reference Board Overlay (M7.1)
 *
 * Renders lossless full-resolution pinned reference images freely around the canvas
 * (including outer pasteboard) synchronized with viewport zoom/pan, with:
 * - Guaranteed safe viewport edge clamping (cannot be dragged outside and lost)
 * - One-click Recall All to Viewport button
 * - Per-image opacity, grayscale value check, horizontal flip, 90° rotate, crop, lock, and 1:1 eyedropper
 */

import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  AppWindowMac,
  Contrast,
  Crop,
  Eye,
  EyeOff,
  FlipHorizontal2,
  ImagePlus,
  Layers2,
  LocateFixed,
  Lock,
  Pin,
  Pipette,
  RotateCw,
  Trash2,
  Unlock,
} from 'lucide-react';
import {
  canvasPinRefStore,
  clampPinRefToViewport,
  isPinRefVisibleInViewport,
  pinRefDisplayHeight,
  type CanvasPinRefItem,
  type ViewportTransformLike,
} from '../../engine/canvasPinRefs';
import { encodeLosslessReferenceDataUrl, isLikelyImageFile } from '../../utils/collabLocalStore';
import { useI18n } from '../../context/I18nContext';
import {
  setReferenceDisplayModeState,
  switchReferenceDisplayMode,
  useReferenceDisplayState,
} from '../../services/referenceDisplayMode';
import { popOutPanel } from './DockSystem';

interface CanvasPinRefOverlayProps {
  canvasId: string;
  viewport: ViewportTransformLike;
  containerRef: React.RefObject<HTMLDivElement | null>;
  onPickColor: (hex: string) => void;
  canPopout?: boolean;
  isTouchMode?: boolean;
  onOpenMobileSheet?: () => void;
}

function sampleNaturalPixel(img: HTMLImageElement, clientX: number, clientY: number, flipX: boolean): string | null {
  const rect = img.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0 || img.naturalWidth <= 0 || img.naturalHeight <= 0) return null;
  let rx = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  if (flipX) rx = 1 - rx;
  const ry = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
  const px = Math.min(img.naturalWidth - 1, Math.floor(rx * img.naturalWidth));
  const py = Math.min(img.naturalHeight - 1, Math.floor(ry * img.naturalHeight));
  const c = document.createElement('canvas');
  c.width = 1;
  c.height = 1;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  try {
    ctx.drawImage(img, px, py, 1, 1, 0, 0, 1, 1);
    const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
    if (a === 0) return null;
    return `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase()}`;
  } catch {
    return null;
  }
}

export const EVENT_ADD_PIN_REF = 'lumina:add-canvas-pin-ref';
export const EVENT_RECALL_PIN_REFS = 'lumina:recall-canvas-pin-refs';

export function dispatchAddCanvasPinRef() {
  window.dispatchEvent(new CustomEvent(EVENT_ADD_PIN_REF));
}

export function dispatchRecallCanvasPinRefs() {
  window.dispatchEvent(new CustomEvent(EVENT_RECALL_PIN_REFS));
}

export const CanvasPinRefOverlay: React.FC<CanvasPinRefOverlayProps> = ({
  canvasId,
  viewport,
  containerRef,
  onPickColor,
  canPopout = true,
  isTouchMode = false,
  onOpenMobileSheet,
}) => {
  const { t } = useI18n();
  const m7 = t.m7;
  const svLabels = t.subView;
  const snap = useSyncExternalStore(canvasPinRefStore.subscribe, canvasPinRefStore.getSnapshot, canvasPinRefStore.getSnapshot);
  const refDisplay = useReferenceDisplayState();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [eyedropperId, setEyedropperId] = useState<string | null>(null);
  const [cropOpenId, setCropOpenId] = useState<string | null>(null);
  const [pickedHex, setPickedHex] = useState<string | null>(null);
  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;

  useEffect(() => {
    if (canvasId) void canvasPinRefStore.loadForCanvas(canvasId);
  }, [canvasId]);

  useEffect(() => {
    const onAdd = () => fileInputRef.current?.click();
    const onRecall = () => {
      const box = containerRef.current?.getBoundingClientRect();
      canvasPinRefStore.recallAllToViewport(viewportRef.current, box?.width ?? 1000, box?.height ?? 700);
    };
    window.addEventListener(EVENT_ADD_PIN_REF, onAdd);
    window.addEventListener(EVENT_RECALL_PIN_REFS, onRecall);
    return () => {
      window.removeEventListener(EVENT_ADD_PIN_REF, onAdd);
      window.removeEventListener(EVENT_RECALL_PIN_REFS, onRecall);
    };
  }, [containerRef]);

  const handleImportFiles = async (files: FileList | File[] | null) => {
    const list = files ? Array.from(files) : [];
    if (!list.length || !canvasId) return;
    const box = containerRef.current?.getBoundingClientRect();
    const viewW = box?.width ?? 960;
    const viewH = box?.height ?? 640;
    const vp = viewportRef.current;
    const zoom = Math.max(0.05, vp.zoom || 1);

    for (let i = 0; i < list.length; i++) {
      const file = list[i];
      if (!isLikelyImageFile(file)) continue;
      try {
        // Lossless full-resolution import: never downscales or recompresses!
        const encoded = await encodeLosslessReferenceDataUrl(file);
        const desiredScreenW = Math.min(260, Math.max(150, viewW * 0.28));
        const worldWidth = Math.max(180, Math.min(3600, Math.round(desiredScreenW / zoom)));
        const worldHeight = worldWidth * (encoded.height / Math.max(1, encoded.width));
        const screenX = 36 + (i * 28) % Math.max(80, viewW - 320);
        const screenY = 56 + (i * 28) % Math.max(80, viewH - 280);
        const rawX = (screenX - vp.x) / zoom;
        const rawY = (screenY - vp.y) / zoom;
        const safe = clampPinRefToViewport(rawX, rawY, worldWidth, worldHeight, vp, viewW, viewH, 64);
        canvasPinRefStore.addItem(canvasId, {
          title: file.name.replace(/\.[^.]+$/, '') || m7.pinRefDefaultTitle,
          dataUrl: encoded.dataUrl,
          naturalWidth: encoded.width,
          naturalHeight: encoded.height,
          x: safe.x,
          y: safe.y,
          width: worldWidth,
        });
        setReferenceDisplayModeState('canvas');
      } catch {
        // Ignore invalid files
      }
    }
  };

  const startDrag = (e: React.PointerEvent, item: CanvasPinRefItem) => {
    if (item.locked || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    canvasPinRefStore.select(item.id);
    const startClientX = e.clientX;
    const startClientY = e.clientY;
    const origX = item.x;
    const origY = item.y;
    const hWorld = pinRefDisplayHeight(item);

    const onMove = (ev: PointerEvent) => {
      const vp = viewportRef.current;
      const zoom = Math.max(0.05, vp.zoom || 1);
      const box = containerRef.current?.getBoundingClientRect();
      const viewW = box?.width ?? window.innerWidth;
      const viewH = box?.height ?? window.innerHeight;
      const rawX = origX + (ev.clientX - startClientX) / zoom;
      const rawY = origY + (ev.clientY - startClientY) / zoom;
      const safe = clampPinRefToViewport(rawX, rawY, item.width, hWorld, vp, viewW, viewH, 64);
      canvasPinRefStore.updateItem(item.id, { x: safe.x, y: safe.y });
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      void canvasPinRefStore.flush();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const startResize = (e: React.PointerEvent, item: CanvasPinRefItem) => {
    if (item.locked || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const startClientX = e.clientX;
    const origW = item.width;
    const onMove = (ev: PointerEvent) => {
      const zoom = Math.max(0.05, viewportRef.current.zoom || 1);
      const nextW = Math.max(64, Math.min(4096, origW + (ev.clientX - startClientX) / zoom));
      canvasPinRefStore.updateItem(item.id, { width: nextW });
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      void canvasPinRefStore.flush();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const box = containerRef.current?.getBoundingClientRect();
  const viewW = box?.width ?? 1000;
  const viewH = box?.height ?? 700;
  const anyOffscreen = snap.items.some((it) => !isPinRefVisibleInViewport(it, viewport, viewW, viewH, 48));

  return (
    <div
      data-testid="canvas-pin-ref-overlay"
      className="pointer-events-none absolute inset-0 z-[18] overflow-hidden"
    >
      <input
        ref={fileInputRef}
        data-testid="canvas-pin-ref-input"
        type="file"
        accept="image/*"
        multiple
        hidden
        onChange={(e) => {
          void handleImportFiles(e.currentTarget.files);
          e.currentTarget.value = '';
        }}
      />

      {/* Compact floating control pill when pinned references are active on canvas */}
      {snap.items.length > 0 && (snap.visible || refDisplay.mode === 'canvas') && (
        <div
          data-testid="canvas-pin-ref-toolbar"
          onPointerDown={(e) => e.stopPropagation()}
          className="pointer-events-auto absolute right-3 top-3 z-30 flex items-center gap-1 rounded-full border border-white/15 px-2 py-1 text-[11px] text-neutral-100 shadow-lg backdrop-blur-md"
          style={{ backgroundColor: 'rgba(18, 19, 28, 0.88)' }}
        >
          <button
            type="button"
            data-testid="pin-ref-add-btn"
            title={m7.pinRefAdd}
            onClick={() => fileInputRef.current?.click()}
            className="flex items-center gap-1 rounded-full px-2 py-0.5 hover:bg-white/10"
          >
            <ImagePlus className="h-3.5 w-3.5 text-indigo-300" />
            <span>{m7.pinRefShort} ({snap.items.length})</span>
          </button>
          <button
            type="button"
            data-testid="pin-ref-toggle-vis"
            title={snap.visible ? m7.pinRefHideAll : m7.pinRefShowAll}
            onClick={() => canvasPinRefStore.toggleVisible()}
            className="rounded-full p-1 hover:bg-white/10"
          >
            {snap.visible ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5 text-neutral-400" />}
          </button>
          <button
            type="button"
            data-testid="pin-ref-recall-btn"
            title={m7.pinRefRecallAll}
            onClick={() => canvasPinRefStore.recallAllToViewport(viewport, viewW, viewH)}
            className={`flex items-center gap-1 rounded-full px-2 py-0.5 transition-colors ${
              anyOffscreen
                ? 'bg-amber-500/30 text-amber-100 ring-1 ring-amber-400/70'
                : 'hover:bg-white/10 text-neutral-200'
            }`}
          >
            <LocateFixed className="h-3.5 w-3.5" />
            <span>{m7.pinRefRecallShort}</span>
          </button>
          <span className="mx-0.5 h-3.5 w-px bg-white/15" aria-hidden="true" />
          <div className="flex items-center gap-0.5 rounded-full bg-black/30 p-0.5" data-testid="pin-ref-mode-switch">
            <button
              type="button"
              data-testid="pin-ref-mode-canvas"
              aria-pressed={snap.visible && refDisplay.mode === 'canvas'}
              title={svLabels.modeCanvasHint}
              onClick={() => setReferenceDisplayModeState('canvas')}
              className={`rounded-full p-1 transition-colors ${
                snap.visible && refDisplay.mode === 'canvas'
                  ? 'bg-indigo-600 text-white'
                  : 'text-neutral-300 hover:bg-white/10'
              }`}
            >
              <Pin className="h-3 w-3" />
            </button>
            <button
              type="button"
              data-testid="pin-ref-mode-floating"
              aria-pressed={refDisplay.mode === 'floating'}
              title={svLabels.openFloating}
              onClick={() => {
                void switchReferenceDisplayMode('floating', {
                  canvasId,
                  viewport: viewportRef.current,
                  viewW,
                  viewH,
                  canPopout,
                  isTouchOrPhone: isTouchMode,
                  onOpenMobileSheet,
                });
              }}
              className="rounded-full p-1 text-neutral-300 transition-colors hover:bg-white/10"
            >
              <Layers2 className="h-3 w-3" />
            </button>
            <button
              type="button"
              data-testid="pin-ref-mode-popout"
              aria-pressed={refDisplay.mode === 'popout'}
              title={!canPopout || isTouchMode ? svLabels.popoutUnsupported : svLabels.openPopout}
              onClick={() => {
                void switchReferenceDisplayMode('popout', {
                  canvasId,
                  viewport: viewportRef.current,
                  viewW,
                  viewH,
                  canPopout,
                  isTouchOrPhone: isTouchMode,
                  onOpenMobileSheet,
                  openPopout: () => popOutPanel('subView', null),
                  notSupportedMessage: svLabels.popoutUnsupported,
                  blockedMessage: t.layoutPlus.popoutBlocked,
                });
              }}
              className={`rounded-full p-1 transition-colors ${
                !canPopout || isTouchMode
                  ? 'text-neutral-500 hover:bg-white/5'
                  : 'text-neutral-300 hover:bg-white/10'
              }`}
            >
              <AppWindowMac className="h-3 w-3" />
            </button>
          </div>
        </div>
      )}

      {pickedHex && (
        <div
          className="pointer-events-none absolute right-3 top-12 z-30 flex items-center gap-1.5 rounded-full border border-white/15 px-2.5 py-1 text-[11px] font-mono text-white shadow-lg"
          style={{ backgroundColor: 'rgba(18, 19, 28, 0.92)' }}
        >
          <span className="h-3 w-3 rounded-full border border-white/40" style={{ backgroundColor: pickedHex }} />
          <span>{pickedHex}</span>
        </div>
      )}

      {/* Pinned reference cards mapped to canvas world coordinates */}
      {snap.visible && snap.items.map((item) => {
        const zoom = Math.max(0.05, viewport.zoom || 1);
        const hWorld = pinRefDisplayHeight(item);
        const sx = item.x * zoom + viewport.x;
        const sy = item.y * zoom + viewport.y;
        const sw = Math.max(48, item.width * zoom);
        const sh = Math.max(36, hWorld * zoom);
        const selected = snap.selectedId === item.id;
        const isDropper = eyedropperId === item.id;
        const cropInset = `inset(${Math.round(item.crop.top * 100)}% ${Math.round(item.crop.right * 100)}% ${Math.round(item.crop.bottom * 100)}% ${Math.round(item.crop.left * 100)}%)`;

        return (
          <div
            key={item.id}
            data-testid={`canvas-pin-ref-card-${item.id}`}
            data-pin-ref-card="true"
            onPointerDown={(e) => {
              e.stopPropagation();
              canvasPinRefStore.select(item.id);
            }}
            style={{
              left: `${sx}px`,
              top: `${sy}px`,
              width: `${sw}px`,
              zIndex: 10 + item.zIndex,
              transform: item.rotation ? `rotate(${item.rotation}deg)` : undefined,
              transformOrigin: 'center center',
            }}
            className={`pointer-events-auto absolute select-none rounded-lg border shadow-2xl transition-shadow ${
              selected ? 'border-indigo-400 ring-2 ring-indigo-500/40' : 'border-white/20 hover:border-white/40'
            }`}
          >
            {/* Draggable top bar (always fits cleanly without overflowing narrow cards) */}
            <div
              data-testid={`pin-ref-drag-handle-${item.id}`}
              onPointerDown={(e) => startDrag(e, item)}
              className={`flex items-center justify-between gap-1 rounded-t-lg px-2 py-0.5 text-[10px] text-neutral-100 ${
                item.locked ? 'cursor-default' : 'cursor-grab active:cursor-grabbing'
              }`}
              style={{ backgroundColor: 'rgba(16, 17, 25, 0.9)' }}
            >
              <span className="truncate font-medium" title={`${item.title} (${item.naturalWidth}×${item.naturalHeight})`}>
                {item.title}
              </span>
              <span className="shrink-0 font-mono text-[9px] text-neutral-400">
                {item.naturalWidth}×{item.naturalHeight}
              </span>
            </div>

            {/* Floating action pill above selected card (never clipped or overflowing) */}
            {selected && (
              <div
                onPointerDown={(e) => e.stopPropagation()}
                className="absolute bottom-full left-0 mb-1 flex items-center gap-0.5 rounded-lg border border-white/15 px-1.5 py-1 shadow-xl backdrop-blur-md"
                style={{ backgroundColor: 'rgba(16, 17, 25, 0.94)' }}
              >
                <button
                  type="button"
                  data-testid={`pin-ref-eyedropper-${item.id}`}
                  title={m7.pinRefEyedropper}
                  onClick={() => setEyedropperId((cur) => (cur === item.id ? null : item.id))}
                  className={`rounded p-1 ${isDropper ? 'bg-indigo-600 text-white' : 'text-neutral-200 hover:bg-white/10'}`}
                >
                  <Pipette className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  data-testid={`pin-ref-gray-${item.id}`}
                  title={m7.pinRefGrayscale}
                  onClick={() => canvasPinRefStore.updateItem(item.id, { grayscale: !item.grayscale })}
                  className={`rounded p-1 ${item.grayscale ? 'bg-indigo-600 text-white' : 'text-neutral-200 hover:bg-white/10'}`}
                >
                  <Contrast className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  data-testid={`pin-ref-flip-${item.id}`}
                  title={m7.pinRefFlipH}
                  onClick={() => canvasPinRefStore.updateItem(item.id, { flipX: !item.flipX })}
                  className={`rounded p-1 ${item.flipX ? 'bg-indigo-600 text-white' : 'text-neutral-200 hover:bg-white/10'}`}
                >
                  <FlipHorizontal2 className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  title={m7.pinRefRotate90}
                  onClick={() => canvasPinRefStore.updateItem(item.id, { rotation: ((item.rotation + 90 + 180) % 360) - 180 })}
                  className="rounded p-1 text-neutral-200 hover:bg-white/10"
                >
                  <RotateCw className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  title={m7.pinRefCrop}
                  onClick={() => setCropOpenId((cur) => (cur === item.id ? null : item.id))}
                  className={`rounded p-1 ${cropOpenId === item.id ? 'bg-indigo-600 text-white' : 'text-neutral-200 hover:bg-white/10'}`}
                >
                  <Crop className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  data-testid={`pin-ref-lock-${item.id}`}
                  title={item.locked ? m7.pinRefUnlock : m7.pinRefLock}
                  onClick={() => canvasPinRefStore.updateItem(item.id, { locked: !item.locked })}
                  className={`rounded p-1 ${item.locked ? 'bg-amber-600/80 text-white' : 'text-neutral-200 hover:bg-white/10'}`}
                >
                  {item.locked ? <Lock className="h-3 w-3" /> : <Unlock className="h-3 w-3" />}
                </button>
                <button
                  type="button"
                  data-testid={`pin-ref-to-floating-${item.id}`}
                  title={svLabels.openFloating}
                  onClick={() => {
                    void switchReferenceDisplayMode('floating', {
                      canvasId,
                      viewport: viewportRef.current,
                      viewW,
                      viewH,
                      canPopout,
                      isTouchOrPhone: isTouchMode,
                      onOpenMobileSheet,
                      preferredPinRefId: item.id,
                    });
                  }}
                  className="rounded p-1 text-neutral-200 hover:bg-white/10"
                >
                  <Layers2 className="h-3 w-3" />
                </button>
                {canPopout && !isTouchMode && (
                  <button
                    type="button"
                    data-testid={`pin-ref-to-popout-${item.id}`}
                    title={svLabels.openPopout}
                    onClick={() => {
                      void switchReferenceDisplayMode('popout', {
                        canvasId,
                        viewport: viewportRef.current,
                        viewW,
                        viewH,
                        canPopout,
                        isTouchOrPhone: isTouchMode,
                        openPopout: () => popOutPanel('subView', null),
                        notSupportedMessage: svLabels.popoutUnsupported,
                        blockedMessage: t.layoutPlus.popoutBlocked,
                        preferredPinRefId: item.id,
                      });
                    }}
                    className="rounded p-1 text-neutral-200 hover:bg-white/10"
                  >
                    <AppWindowMac className="h-3 w-3" />
                  </button>
                )}
                <button
                  type="button"
                  data-testid={`pin-ref-delete-${item.id}`}
                  title={t.common.delete}
                  onClick={() => canvasPinRefStore.removeItem(item.id)}
                  className="rounded p-1 text-neutral-400 hover:bg-rose-600/80 hover:text-white"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
            )}

            {/* Lossless original-resolution image surface */}
            <div
              className="relative overflow-hidden rounded-b-lg bg-neutral-950/40"
              style={{ height: `${sh}px`, opacity: item.opacity }}
            >
              <img
                src={item.dataUrl}
                alt={item.title}
                draggable={false}
                onClick={(e) => {
                  if (!isDropper) return;
                  e.stopPropagation();
                  const hex = sampleNaturalPixel(e.currentTarget, e.clientX, e.clientY, item.flipX);
                  if (hex) {
                    onPickColor(hex);
                    setPickedHex(hex);
                    window.setTimeout(() => setPickedHex(null), 1800);
                  }
                }}
                style={{
                  transform: item.flipX ? 'scaleX(-1)' : undefined,
                  filter: item.grayscale ? 'grayscale(100%)' : undefined,
                  clipPath: cropInset,
                }}
                className={`block h-full w-full object-contain ${isDropper ? 'cursor-crosshair' : 'cursor-default'}`}
              />
            </div>

            {/* Floating opacity + optional crop footer below selected card */}
            {selected && (
              <div
                onPointerDown={(e) => e.stopPropagation()}
                className="absolute left-0 top-full mt-1 min-w-[232px] space-y-1 rounded-lg border border-white/15 px-2.5 py-1.5 text-[10px] text-neutral-200 shadow-xl backdrop-blur-md"
                style={{ backgroundColor: 'rgba(16, 17, 25, 0.94)' }}
              >
                <label className="flex items-center gap-1.5">
                  <span className="shrink-0">{t.toolOptions.opacity}</span>
                  <input
                    type="range"
                    min={10}
                    max={100}
                    value={Math.round(item.opacity * 100)}
                    onChange={(e) => canvasPinRefStore.updateItem(item.id, { opacity: Number(e.target.value) / 100 })}
                    className="h-1 min-w-0 flex-1 accent-indigo-500"
                  />
                  <span className="w-8 shrink-0 text-right font-mono tabular-nums">{Math.round(item.opacity * 100)}%</span>
                </label>
                {cropOpenId === item.id && (
                  <div className="grid grid-cols-2 gap-1 pt-0.5">
                    {(['top', 'bottom', 'left', 'right'] as const).map((edge) => (
                      <label key={edge} className="flex items-center gap-1">
                        <span className="w-6 uppercase text-neutral-400">{edge[0]}</span>
                        <input
                          type="range"
                          min={0}
                          max={45}
                          value={Math.round(item.crop[edge] * 100)}
                          onChange={(e) => canvasPinRefStore.updateItem(item.id, {
                            crop: { ...item.crop, [edge]: Number(e.target.value) / 100 },
                          })}
                          className="h-1 flex-1 accent-indigo-500"
                        />
                      </label>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Corner resize grip */}
            {!item.locked && (
              <div
                data-testid={`pin-ref-resize-${item.id}`}
                onPointerDown={(e) => startResize(e, item)}
                className="absolute bottom-0 right-0 h-3.5 w-3.5 cursor-nwse-resize rounded-br-lg bg-indigo-400/70 hover:bg-indigo-300"
              />
            )}
          </div>
        );
      })}
    </div>
  );
};
