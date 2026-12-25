import React, { useState, useRef } from 'react';
import { CanvasSticker } from '@atelier/shared';
import {
  FlipHorizontal,
  Lock,
  Maximize2,
  Move,
  Palette,
  Unlock,
  X,
} from 'lucide-react';
import { useI18n } from '../context/I18nContext';

interface CanvasStickersOverlayProps {
  stickers: CanvasSticker[];
  readOnly?: boolean;
  zoom: number;
  pan: { x: number; y: number };
  onUpdateSticker: (stickerId: string, updates: Partial<CanvasSticker>) => void;
  onRemoveSticker: (stickerId: string) => void;
}

export const CanvasStickersOverlay: React.FC<CanvasStickersOverlayProps> = ({
  stickers,
  readOnly = false,
  zoom,
  pan,
  onUpdateSticker,
  onRemoveSticker,
}) => {
  const { t } = useI18n();
  const [activeStickerId, setActiveStickerId] = useState<string | null>(null);

  const dragRef = useRef<{
    stickerId: string;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);

  const resizeRef = useRef<{
    stickerId: string;
    startX: number;
    startY: number;
    origW: number;
    origH: number;
  } | null>(null);

  if (stickers.length === 0) return null;

  const handlePointerDownDrag = (e: React.PointerEvent, s: CanvasSticker) => {
    if (s.isLocked) return;
    e.stopPropagation();
    setActiveStickerId(s.id);

    dragRef.current = {
      stickerId: s.id,
      startX: e.clientX,
      startY: e.clientY,
      origX: s.x,
      origY: s.y,
    };

    const handlePointerMove = (ev: PointerEvent) => {
      if (!dragRef.current) return;
      const dx = (ev.clientX - dragRef.current.startX) / (s.isPinnedToScreen ? 1 : zoom);
      const dy = (ev.clientY - dragRef.current.startY) / (s.isPinnedToScreen ? 1 : zoom);

      onUpdateSticker(dragRef.current.stickerId, {
        x: Math.round(dragRef.current.origX + dx),
        y: Math.round(dragRef.current.origY + dy),
      });
    };

    const handlePointerUp = () => {
      dragRef.current = null;
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
  };

  const handlePointerDownResize = (e: React.PointerEvent, s: CanvasSticker) => {
    if (s.isLocked) return;
    e.stopPropagation();

    resizeRef.current = {
      stickerId: s.id,
      startX: e.clientX,
      startY: e.clientY,
      origW: s.width,
      origH: s.height,
    };

    const handlePointerMove = (ev: PointerEvent) => {
      if (!resizeRef.current) return;
      const dx = (ev.clientX - resizeRef.current.startX) / (s.isPinnedToScreen ? 1 : zoom);
      const dy = (ev.clientY - resizeRef.current.startY) / (s.isPinnedToScreen ? 1 : zoom);

      const newW = Math.max(64, Math.round(resizeRef.current.origW + dx));
      const newH = Math.max(64, Math.round(resizeRef.current.origH + dy));

      onUpdateSticker(resizeRef.current.stickerId, {
        width: newW,
        height: newH,
      });
    };

    const handlePointerUp = () => {
      resizeRef.current = null;
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
  };

  return (
    <div className="absolute inset-0 pointer-events-none z-20 overflow-hidden">
      {stickers.map((s) => {
        const screenX = s.isPinnedToScreen ? s.x : s.x * zoom + pan.x;
        const screenY = s.isPinnedToScreen ? s.y : s.y * zoom + pan.y;
        const screenW = s.isPinnedToScreen ? s.width : s.width * zoom;
        const screenH = s.isPinnedToScreen ? s.height : s.height * zoom;
        const isSelected = activeStickerId === s.id;

        return (
          <div
            key={s.id}
            data-canvas-sticker-id={s.id}
            onClick={() => setActiveStickerId(s.id)}
            style={{
              transform: `translate(${screenX}px, ${screenY}px)`,
              width: `${screenW}px`,
              height: `${screenH}px`,
              opacity: s.opacity ?? 0.9,
            }}
            className={`absolute pointer-events-auto rounded-lg select-none group transition-shadow ${
              isSelected ? 'ring-2 ring-indigo-500 shadow-2xl' : 'hover:ring-1 hover:ring-indigo-400/50'
            }`}
          >
            <div
              onPointerDown={(e) => {
                if (!readOnly) handlePointerDownDrag(e, s);
              }}
              className={`h-6 px-1.5 rounded-t-lg bg-neutral-900/90 backdrop-blur-md flex items-center justify-between text-[10px] text-neutral-300 ${
                readOnly ? 'cursor-default' : 'cursor-move'
              } border-b border-neutral-800 transition ${
                isSelected || !s.isLocked ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
              }`}
            >
              <div className="flex items-center gap-1 truncate max-w-[120px]">
                <Move className="w-2.5 h-2.5 text-neutral-400" />
                <span className="truncate">{s.title || t.collab.stickerDefaultTitle}</span>
              </div>

              {!readOnly && (
                <div className="flex items-center gap-1" onPointerDown={(e) => e.stopPropagation()}>
                  <button
                    type="button"
                    onClick={() => onUpdateSticker(s.id, { isFlippedH: !s.isFlippedH })}
                    title={t.collab.stickerFlipH}
                    aria-label={t.collab.stickerFlipH}
                    className="p-0.5 hover:text-white rounded"
                  >
                    <FlipHorizontal className="w-3 h-3" />
                  </button>

                  <button
                    type="button"
                    onClick={() => onUpdateSticker(s.id, { isGrayscale: !s.isGrayscale })}
                    title={t.collab.stickerGrayscale}
                    aria-label={t.collab.stickerGrayscale}
                    className={`p-0.5 rounded ${s.isGrayscale ? 'text-indigo-400' : 'hover:text-white'}`}
                  >
                    <Palette className="w-3 h-3" />
                  </button>

                  <button
                    type="button"
                    onClick={() => onUpdateSticker(s.id, { isLocked: !s.isLocked })}
                    title={s.isLocked ? t.collab.stickerUnlock : t.collab.stickerLock}
                    aria-label={s.isLocked ? t.collab.stickerUnlock : t.collab.stickerLock}
                    className={`p-0.5 rounded ${s.isLocked ? 'text-amber-400' : 'hover:text-white'}`}
                  >
                    {s.isLocked ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
                  </button>

                  <button
                    type="button"
                    onClick={() => onRemoveSticker(s.id)}
                    title={t.collab.stickerRemove}
                    aria-label={t.collab.stickerRemove}
                    className="p-0.5 hover:text-rose-400 rounded"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              )}
            </div>

            <div className="w-full h-[calc(100%-24px)] overflow-hidden rounded-b-lg relative bg-neutral-900/40">
              <img
                src={s.imageUrl}
                alt={s.title}
                draggable={false}
                style={{
                  transform: s.isFlippedH ? 'scaleX(-1)' : 'none',
                  filter: s.isGrayscale ? 'grayscale(100%)' : 'none',
                }}
                className="w-full h-full object-contain pointer-events-none"
              />

              {!readOnly && (
                <div
                  className="absolute bottom-0 inset-x-0 h-4 bg-black/60 backdrop-blur-sm opacity-0 group-hover:opacity-100 flex items-center px-1.5 transition text-[9px] gap-1 text-white"
                  onPointerDown={(e) => e.stopPropagation()}
                >
                  <span className="shrink-0">{t.collab.stickerOpacity}</span>
                  <input
                    type="range"
                    min="0.1"
                    max="1.0"
                    step="0.05"
                    value={s.opacity ?? 0.9}
                    onChange={(e) => onUpdateSticker(s.id, { opacity: parseFloat(e.target.value) })}
                    className="w-16 h-1 accent-indigo-500 cursor-pointer"
                  />
                </div>
              )}

              {!readOnly && !s.isLocked && (
                <div
                  onPointerDown={(e) => handlePointerDownResize(e, s)}
                  className="absolute bottom-0 right-0 w-4 h-4 cursor-se-resize flex items-center justify-center text-neutral-400 hover:text-white bg-black/50 rounded-tl"
                >
                  <Maximize2 className="w-2.5 h-2.5" />
                </div>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
};
