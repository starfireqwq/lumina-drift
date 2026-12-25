import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Brush,
  Camera,
  Eraser,
  Grid,
  Pause,
  Play,
  Repeat,
  RotateCcw,
  Square,
  Trash2,
  Undo2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  type StoryboardCut,
  type StoryboardDocument,
  computeStoryboardTiming,
  findCutAtFrame,
  formatSecondsPlusFrames,
} from '@atelier/shared';
import { useI18n } from '../context/I18nContext';

const SKETCH_COLORS = ['#111827', '#EF4444', '#2563EB', '#16A34A', '#9333EA'];
const SKETCH_W = 480;
const SKETCH_H = 270;

export interface StoryboardMiniSketchModalProps {
  cut: StoryboardCut;
  onSave: (dataUrl: string) => void;
  onCaptureCanvas?: () => Promise<string | null>;
  onClose: () => void;
}

export const StoryboardMiniSketchModal: React.FC<StoryboardMiniSketchModalProps> = ({
  cut,
  onSave,
  onCaptureCanvas,
  onClose,
}) => {
  const { t } = useI18n();
  const s = t.storyboard.sketchPad;
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [tool, setTool] = useState<'pen' | 'eraser'>('pen');
  const [color, setColor] = useState('#111827');
  const [brushSize, setBrushSize] = useState(4);
  const [showGrid, setShowGrid] = useState(true);
  const historyRef = useRef<ImageData[]>([]);
  const [canUndo, setCanUndo] = useState(false);
  const drawingRef = useRef<{ active: boolean; lastX: number; lastY: number }>({
    active: false,
    lastX: 0,
    lastY: 0,
  });

  const pushSnapshot = useCallback(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d', { willReadFrequently: true });
    if (!canvas || !ctx) return;
    historyRef.current.push(ctx.getImageData(0, 0, canvas.width, canvas.height));
    if (historyRef.current.length > 25) historyRef.current.shift();
    setCanUndo(historyRef.current.length > 1);
  }, []);

  const drawImageToCanvas = useCallback(
    (dataUrl: string) => {
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext('2d');
      if (!canvas || !ctx) return;
      const img = new Image();
      img.onload = () => {
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        const scale = Math.min(canvas.width / img.naturalWidth, canvas.height / img.naturalHeight);
        const w = img.naturalWidth * scale;
        const h = img.naturalHeight * scale;
        ctx.drawImage(img, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
        pushSnapshot();
      };
      img.src = dataUrl;
    },
    [pushSnapshot],
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d', { willReadFrequently: true });
    if (!canvas || !ctx) return;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    historyRef.current = [];
    if (cut.thumbnailDataUrl) {
      drawImageToCanvas(cut.thumbnailDataUrl);
    } else {
      pushSnapshot();
    }
  }, [cut.id, cut.thumbnailDataUrl, drawImageToCanvas, pushSnapshot]);

  const toCanvasPoint = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / Math.max(1, rect.width)) * canvas.width,
      y: ((e.clientY - rect.top) / Math.max(1, rect.height)) * canvas.height,
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const pt = toCanvasPoint(e);
    drawingRef.current = { active: true, lastX: pt.x, lastY: pt.y };
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = tool === 'eraser' ? '#FFFFFF' : color;
    ctx.lineWidth = tool === 'eraser' ? brushSize * 2.2 : brushSize;
    ctx.beginPath();
    ctx.moveTo(pt.x, pt.y);
    ctx.lineTo(pt.x + 0.1, pt.y + 0.1);
    ctx.stroke();
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current.active) return;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const pt = toCanvasPoint(e);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = tool === 'eraser' ? '#FFFFFF' : color;
    ctx.lineWidth = tool === 'eraser' ? brushSize * 2.2 : brushSize;
    ctx.beginPath();
    ctx.moveTo(drawingRef.current.lastX, drawingRef.current.lastY);
    ctx.lineTo(pt.x, pt.y);
    ctx.stroke();
    drawingRef.current.lastX = pt.x;
    drawingRef.current.lastY = pt.y;
  };

  const handlePointerUp = () => {
    if (!drawingRef.current.active) return;
    drawingRef.current.active = false;
    pushSnapshot();
  };

  const handleUndo = () => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx || historyRef.current.length <= 1) return;
    historyRef.current.pop();
    const prev = historyRef.current[historyRef.current.length - 1];
    if (prev) ctx.putImageData(prev, 0, 0);
    setCanUndo(historyRef.current.length > 1);
  };

  const handleClear = () => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    pushSnapshot();
  };

  const handleImportCanvas = async () => {
    if (!onCaptureCanvas) return;
    const url = await onCaptureCanvas();
    if (url) drawImageToCanvas(url);
  };

  const handleSave = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    onSave(canvas.toDataURL('image/png'));
    onClose();
  };

  return (
    <div
      data-testid="storyboard-sketch-modal"
      className="fixed inset-0 z-[95] flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="atelier-modal flex w-full max-w-[600px] flex-col overflow-hidden rounded-xl border border-neutral-800 bg-neutral-950 shadow-2xl">
        <div className="flex items-center justify-between border-b border-neutral-800 px-4 py-2.5">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <Brush className="h-4 w-4 text-indigo-400" />
            <span>
              {s.title} · {cut.cutNumber}
            </span>
          </div>
          <button type="button" onClick={onClose} className="atelier-icon-btn h-7 w-7" aria-label={s.cancel}>
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 border-b border-neutral-800 bg-neutral-900/60 px-3 py-2 text-xs">
          <button
            type="button"
            data-testid="storyboard-sketch-pen"
            onClick={() => setTool('pen')}
            className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 ${tool === 'pen' ? 'bg-indigo-600 text-white' : 'bg-neutral-800 text-neutral-300 hover:bg-neutral-700'}`}
          >
            <Brush className="h-3.5 w-3.5" /> {s.pen}
          </button>
          <button
            type="button"
            data-testid="storyboard-sketch-eraser"
            onClick={() => setTool('eraser')}
            className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 ${tool === 'eraser' ? 'bg-indigo-600 text-white' : 'bg-neutral-800 text-neutral-300 hover:bg-neutral-700'}`}
          >
            <Eraser className="h-3.5 w-3.5" /> {s.eraser}
          </button>
          <div className="flex items-center gap-1 px-1">
            {SKETCH_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => {
                  setColor(c);
                  setTool('pen');
                }}
                className={`h-5 w-5 rounded-full border-2 ${color === c && tool === 'pen' ? 'border-white scale-110' : 'border-neutral-700'}`}
                style={{ backgroundColor: c }}
                aria-label={c}
              />
            ))}
          </div>
          <label className="flex items-center gap-1.5 text-neutral-300">
            <span>{s.size}</span>
            <input
              type="range"
              min={1}
              max={18}
              value={brushSize}
              onChange={(e) => setBrushSize(Number(e.target.value))}
              className="w-16 accent-indigo-500"
            />
          </label>
          <button
            type="button"
            onClick={() => setShowGrid((v) => !v)}
            className={`inline-flex items-center gap-1 rounded-md px-2 py-1 ${showGrid ? 'bg-neutral-700 text-white' : 'bg-neutral-800 text-neutral-400'}`}
          >
            <Grid className="h-3.5 w-3.5" /> {s.grid}
          </button>
          <div className="ml-auto flex items-center gap-1.5">
            {onCaptureCanvas && (
              <button
                type="button"
                onClick={() => void handleImportCanvas()}
                className="inline-flex items-center gap-1 rounded-md bg-neutral-800 px-2 py-1 text-neutral-200 hover:bg-neutral-700"
              >
                <Camera className="h-3.5 w-3.5" /> {s.importCanvas}
              </button>
            )}
            <button
              type="button"
              onClick={handleUndo}
              disabled={!canUndo}
              className="inline-flex items-center gap-1 rounded-md bg-neutral-800 px-2 py-1 text-neutral-200 hover:bg-neutral-700 disabled:opacity-40"
            >
              <Undo2 className="h-3.5 w-3.5" /> {s.undo}
            </button>
            <button
              type="button"
              onClick={handleClear}
              className="inline-flex items-center gap-1 rounded-md bg-neutral-800 px-2 py-1 text-neutral-200 hover:bg-neutral-700"
            >
              <Trash2 className="h-3.5 w-3.5" /> {s.clear}
            </button>
          </div>
        </div>

        <div className="flex items-center justify-center bg-neutral-900 p-4">
          <div className="relative overflow-hidden rounded-lg border border-neutral-700 bg-white shadow-inner">
            <canvas
              ref={canvasRef}
              data-testid="storyboard-sketch-canvas"
              width={SKETCH_W}
              height={SKETCH_H}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              className="block max-w-full cursor-crosshair touch-none"
              style={{ width: SKETCH_W, height: SKETCH_H }}
            />
            {showGrid && (
              <div className="pointer-events-none absolute inset-0">
                <div className="absolute inset-y-0 left-1/3 w-px bg-sky-500/25" />
                <div className="absolute inset-y-0 left-2/3 w-px bg-sky-500/25" />
                <div className="absolute inset-x-0 top-1/3 h-px bg-sky-500/25" />
                <div className="absolute inset-x-0 top-2/3 h-px bg-sky-500/25" />
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-neutral-800 px-4 py-2.5">
          <button type="button" onClick={onClose} className="atelier-btn !h-8 text-xs">
            {s.cancel}
          </button>
          <button
            type="button"
            data-testid="storyboard-sketch-save"
            onClick={handleSave}
            className="atelier-btn atelier-btn-primary !h-8 text-xs"
          >
            {s.saveSketch}
          </button>
        </div>
      </div>
    </div>
  );
};

export interface StoryboardAnimaticModalProps {
  doc: StoryboardDocument;
  onStartAudio?: (startFrame: number, fps: number, endFrame: number, loop?: boolean) => void;
  onStopAudio?: () => void;
  hasAudioTracks?: boolean;
  onClose: () => void;
}

export const StoryboardAnimaticModal: React.FC<StoryboardAnimaticModalProps> = ({
  doc,
  onStartAudio,
  onStopAudio,
  hasAudioTracks = false,
  onClose,
}) => {
  const { t } = useI18n();
  const a = t.storyboard.animatic;
  const timing = useMemo(() => computeStoryboardTiming(doc.cuts, doc.fps), [doc.cuts, doc.fps]);
  const [frame, setFrame] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [loop, setLoop] = useState(true);
  const [syncAudio, setSyncAudio] = useState(true);
  const frameRef = useRef(0);
  frameRef.current = frame;

  const currentEntry = useMemo(
    () => findCutAtFrame(doc.cuts, frame, timing.fps),
    [doc.cuts, frame, timing.fps],
  );

  const stopPlayback = useCallback(() => {
    setPlaying(false);
    onStopAudio?.();
  }, [onStopAudio]);

  useEffect(() => {
    return () => {
      onStopAudio?.();
    };
  }, [onStopAudio]);

  useEffect(() => {
    if (!playing || timing.totalFrames <= 0) return;
    let rafId = 0;
    const startWall = performance.now();
    const startFrame = frameRef.current >= timing.totalFrames - 1 ? 0 : frameRef.current;
    const lastFrame = Math.max(0, timing.totalFrames - 1);
    let lastCycle = 0;
    if (startFrame !== frameRef.current) setFrame(startFrame);
    if (syncAudio && hasAudioTracks) {
      onStartAudio?.(startFrame, timing.fps, lastFrame, false);
    }

    const tick = (now: number) => {
      const elapsedFrames = Math.floor(((now - startWall) / 1000) * timing.fps);
      const rawNext = startFrame + elapsedFrames;
      if (rawNext >= timing.totalFrames) {
        if (loop) {
          const cycle = Math.floor(rawNext / timing.totalFrames);
          const wrapped = rawNext % timing.totalFrames;
          if (cycle !== lastCycle) {
            lastCycle = cycle;
            if (syncAudio && hasAudioTracks) {
              onStartAudio?.(wrapped, timing.fps, lastFrame, false);
            }
          }
          setFrame(wrapped);
          rafId = requestAnimationFrame(tick);
        } else {
          setFrame(lastFrame);
          setPlaying(false);
          onStopAudio?.();
        }
        return;
      }
      setFrame(rawNext);
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(rafId);
      onStopAudio?.();
    };
  }, [playing, timing.totalFrames, timing.fps, loop, syncAudio, hasAudioTracks, onStartAudio, onStopAudio]);

  const togglePlay = () => {
    if (timing.totalFrames <= 0) return;
    if (playing) {
      stopPlayback();
    } else {
      if (frame >= timing.totalFrames - 1) setFrame(0);
      setPlaying(true);
    }
  };

  const currentCut = currentEntry?.cut ?? null;
  const counterText = a.frameCounter
    .replace('{frame}', String(Math.min(timing.totalFrames, frame + 1)))
    .replace('{total}', String(timing.totalFrames))
    .replace('{time}', formatSecondsPlusFrames(frame, timing.fps));

  return (
    <div
      data-testid="storyboard-animatic-modal"
      className="fixed inset-0 z-[95] flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          stopPlayback();
          onClose();
        }
      }}
    >
      <div className="atelier-modal flex w-full max-w-[760px] flex-col overflow-hidden rounded-xl border border-neutral-800 bg-neutral-950 shadow-2xl">
        <div className="flex items-center justify-between border-b border-neutral-800 px-4 py-2.5">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <Play className="h-4 w-4 text-emerald-400" />
            <span>{a.title}</span>
            <span className="rounded bg-neutral-800 px-1.5 py-0.5 text-[11px] font-mono text-neutral-300">
              {timing.fps} fps
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              stopPlayback();
              onClose();
            }}
            className="atelier-icon-btn h-7 w-7"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {timing.entries.length === 0 ? (
          <div className="p-12 text-center text-sm text-neutral-400">{a.noCuts}</div>
        ) : (
          <div className="flex flex-col gap-3 p-4">
            <div className="relative flex aspect-video w-full items-center justify-center overflow-hidden rounded-lg border border-neutral-800 bg-neutral-900">
              {currentCut?.thumbnailDataUrl ? (
                <img
                  src={currentCut.thumbnailDataUrl}
                  alt={currentCut.cutNumber}
                  className="h-full w-full object-contain bg-white"
                />
              ) : (
                <div className="flex flex-col items-center gap-2 text-neutral-500">
                  <span className="text-3xl font-bold text-neutral-300">{currentCut?.cutNumber}</span>
                  <span className="text-xs">{currentCut?.title || t.storyboard.noSketch}</span>
                </div>
              )}

              {currentCut && (
                <>
                  <div className="absolute left-3 top-3 flex items-center gap-2 rounded-md bg-black/75 px-2.5 py-1 text-xs text-white backdrop-blur-xs">
                    {currentCut.colorTag && (
                      <span
                        className="h-2.5 w-2.5 rounded-full"
                        style={{ backgroundColor: currentCut.colorTag }}
                      />
                    )}
                    <span data-testid="animatic-current-cut" className="font-bold">
                      {currentCut.cutNumber}
                    </span>
                    <span className="text-neutral-300">{currentCut.sceneNumber}</span>
                    <span className="rounded bg-indigo-500/30 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-200">
                      {currentCut.cameraHint}
                    </span>
                  </div>
                  <div className="absolute right-3 top-3 rounded-md bg-black/75 px-2 py-1 font-mono text-xs text-neutral-200">
                    {currentEntry?.secondsPlusFrames} ({currentCut.durationFrames}f)
                  </div>
                  {(currentCut.dialogue.trim() || currentCut.actionNotes.trim() || currentCut.sfxNotes.trim() || (currentCut.musicNotes ?? '').trim() || (currentCut.specialTechNotes ?? '').trim()) && (
                    <div className="absolute inset-x-3 bottom-3 space-y-1 rounded-md bg-black/75 px-3 py-2 text-xs text-white backdrop-blur-xs">
                      {currentCut.dialogue.trim() && (
                        <div className="font-medium text-amber-200">「{currentCut.dialogue}」</div>
                      )}
                      {currentCut.actionNotes.trim() && (
                        <div className="text-neutral-300">{currentCut.actionNotes}</div>
                      )}
                      {(currentCut.specialTechNotes ?? '').trim() && (
                        <div className="text-[11px] text-violet-300">
                          {t.storyboard.exportMenu.colSpecialTech}: {currentCut.specialTechNotes}
                        </div>
                      )}
                      {currentCut.sfxNotes.trim() && (
                        <div className="text-[11px] text-sky-300">
                          {t.storyboard.exportMenu.sfxPrefix}: {currentCut.sfxNotes}
                        </div>
                      )}
                      {(currentCut.musicNotes ?? '').trim() && (
                        <div className="text-[11px] text-teal-300">
                          {t.storyboard.exportMenu.musicPrefix}: {currentCut.musicNotes}
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>

            <div className="space-y-1.5">
              <input
                type="range"
                data-testid="animatic-scrubber"
                min={0}
                max={Math.max(0, timing.totalFrames - 1)}
                value={frame}
                onChange={(e) => {
                  const next = Number(e.target.value);
                  setFrame(next);
                }}
                className="w-full accent-indigo-500"
              />
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    data-testid="animatic-play-toggle"
                    onClick={togglePlay}
                    className="atelier-btn atelier-btn-primary !h-8 gap-1.5 px-3 text-xs"
                  >
                    {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                    {playing ? a.pause : a.play}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      stopPlayback();
                      setFrame(0);
                    }}
                    className="atelier-btn !h-8 gap-1 px-2.5 text-xs"
                  >
                    <RotateCcw className="h-3.5 w-3.5" /> {a.stop}
                  </button>
                  <button
                    type="button"
                    onClick={() => setLoop((v) => !v)}
                    className={`atelier-btn !h-8 gap-1 px-2.5 text-xs ${loop ? '!border-indigo-500 !bg-indigo-500/20 text-indigo-200' : ''}`}
                  >
                    <Repeat className="h-3.5 w-3.5" /> {a.loop}
                  </button>
                  {hasAudioTracks && (
                    <button
                      type="button"
                      onClick={() => setSyncAudio((v) => !v)}
                      className={`atelier-btn !h-8 gap-1 px-2.5 text-xs ${syncAudio ? '!border-emerald-500 !bg-emerald-500/20 text-emerald-200' : ''}`}
                    >
                      {syncAudio ? <Volume2 className="h-3.5 w-3.5" /> : <VolumeX className="h-3.5 w-3.5" />}
                      {a.syncAudio}
                    </button>
                  )}
                </div>
                <div data-testid="animatic-frame-counter" className="font-mono text-neutral-300">
                  {counterText}
                </div>
              </div>

              <div className="flex gap-1 overflow-x-auto pt-1">
                {timing.entries.map((entry) => {
                  const active = currentEntry?.cut.id === entry.cut.id;
                  return (
                    <button
                      key={entry.cut.id}
                      type="button"
                      onClick={() => setFrame(entry.startFrame)}
                      className={`shrink-0 rounded border px-2 py-1 text-[11px] font-mono transition ${
                        active
                          ? 'border-indigo-400 bg-indigo-600/30 text-white'
                          : 'border-neutral-800 bg-neutral-900 text-neutral-400 hover:border-neutral-700 hover:text-neutral-200'
                      }`}
                    >
                      {entry.cut.cutNumber} ({entry.secondsPlusFrames})
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
