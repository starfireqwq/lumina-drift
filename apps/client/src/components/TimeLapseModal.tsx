import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Download,
  Film,
  FastForward,
  Loader2,
  MousePointer,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Video,
  X,
} from 'lucide-react';
import { CanvasModel, LayerModel } from '@atelier/shared';
import { androidFileBridge } from '../engine/androidExport';
import { ExportEngine } from '../engine/ExportEngine';
import {
  ReplayParticipantInfo,
  ReplayProgress,
  ReplayStatus,
  SeedParticipantInput,
  TimeLapseEngine,
} from '../engine/TimeLapseEngine';
import {
  computeVideoExportDimensionsForResolution,
  getVideoExtensionFromBlob,
  unwrapMediaRecorderError,
  type VideoExportFormat,
  type VideoExportResolution,
} from '../engine/videoExport';
import {
  TIMELAPSE_CROPS,
  TIMELAPSE_END_EFFECTS,
  TIMELAPSE_END_HOLDS,
  TIMELAPSE_TARGETS,
  TIMELAPSE_WATERMARK_MAX,
  estimateTimeLapseDurationSec,
  formatTimeLapseDuration,
  normalizeTimeLapseFinish,
  type TimeLapseEndEffect,
  type TimeLapseFinish,
} from '../engine/timeLapseFinish';

const FINISH_KEY = 'atelier_timelapse_finish';

function loadFinish(): TimeLapseFinish {
  try {
    return normalizeTimeLapseFinish(JSON.parse(localStorage.getItem(FINISH_KEY) ?? 'null'));
  } catch {
    return normalizeTimeLapseFinish(null);
  }
}
import { useI18n } from '../context/I18nContext';
import { atelierAlert } from './atelierDialogStore';
import { listenForAtelierModalEscape } from './AtelierModal';

interface TimeLapseModalProps {
  isOpen: boolean;
  onClose: () => void;
  canvas: CanvasModel | null;
  layers: LayerModel[];
  seedParticipants?: SeedParticipantInput[];
}

export const TimeLapseModal: React.FC<TimeLapseModalProps> = ({
  isOpen,
  onClose,
  canvas,
  layers,
  seedParticipants = [],
}) => {
  const { t } = useI18n();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<TimeLapseEngine | null>(null);
  const recordedVideoUrlRef = useRef<string | null>(null);
  const savingRef = useRef(false);

  const [status, setStatus] = useState<ReplayStatus>('idle');
  const [progress, setProgress] = useState<ReplayProgress>({
    currentOpIndex: 0,
    totalOps: 0,
    currentSeq: 0,
    progressPercent: 0,
    status: 'idle',
    loadedOps: 0,
    expectedTotalOps: 0,
    error: null,
  });
  const [participants, setParticipants] = useState<ReplayParticipantInfo[]>([]);
  const [showCursors, setShowCursors] = useState<boolean>(true);
  const [speed, setSpeed] = useState<number>(4);
  const [isRecording, setIsRecording] = useState<boolean>(false);
  const [recordProgress, setRecordProgress] = useState<number>(0);
  const [isSaving, setIsSaving] = useState(false);
  const [recording, setRecording] = useState<{
    blob: Blob; filename: string; extension: VideoExportFormat; url: string | null;
  } | null>(null);
  const [videoFormat, setVideoFormat] = useState<VideoExportFormat>('webm');
  const [videoResolution, setVideoResolution] = useState<VideoExportResolution>('4k');
  const [finish, setFinishState] = useState<TimeLapseFinish>(loadFinish);
  const setFinish = (patch: Partial<TimeLapseFinish>) => {
    setFinishState((prev) => {
      const next = normalizeTimeLapseFinish({ ...prev, ...patch });
      try {
        localStorage.setItem(FINISH_KEY, JSON.stringify(next));
      } catch {
        // storage blocked: keep it for this session only
      }
      return next;
    });
  };

  const seedRef = useRef(seedParticipants);
  seedRef.current = seedParticipants;

  const layersRef = useRef(layers);
  layersRef.current = layers;

  const startLoad = useCallback(() => {
    const engine = engineRef.current;
    if (!engine || !canvas) return;
    setParticipants([]);
    setProgress({
      currentOpIndex: 0,
      totalOps: 0,
      currentSeq: 0,
      progressPercent: 0,
      status: 'loading',
      loadedOps: 0,
      expectedTotalOps: 0,
      error: null,
    });
    void engine.loadCanvasHistory(
      canvas.id,
      canvas.width,
      canvas.height,
      canvas.bgColor,
      layersRef.current,
      seedRef.current
    );
  }, [canvas?.id, canvas?.width, canvas?.height, canvas?.bgColor]);

  // Initialize engine when modal opens
  useEffect(() => {
    if (!isOpen || !canvas || !canvasRef.current) return;

    const engine = new TimeLapseEngine(canvasRef.current, {
      onProgress: (p) => setProgress(p),
      onStatusChange: (s) => setStatus(s),
      onParticipantsChange: (list) => setParticipants(list),
      showCursors,
    });

    engineRef.current = engine;
    engine.setSpeed(speed);
    startLoad();

    return () => {
      engine.destroy();
      engineRef.current = null;
      setRecording(null);
      setIsRecording(false);
      if (recordedVideoUrlRef.current) {
        URL.revokeObjectURL(recordedVideoUrlRef.current);
        recordedVideoUrlRef.current = null;
      }
    };
  }, [isOpen, canvas?.id, startLoad]);

  // Keep seed participants updated while modal stays open
  useEffect(() => {
    engineRef.current?.setSeedParticipants(seedParticipants);
  }, [seedParticipants]);

  // Sync cursor overlay toggle
  useEffect(() => {
    engineRef.current?.setShowCursors(showCursors);
  }, [showCursors]);

  const handlePlayPause = () => {
    if (!engineRef.current) return;
    if (status === 'playing') {
      engineRef.current.pause();
    } else {
      engineRef.current.play();
    }
  };

  const handleRewind = () => {
    if (!engineRef.current) return;
    engineRef.current.seek(0);
  };

  const handleSpeedChange = (newSpeed: number) => {
    setSpeed(newSpeed);
    engineRef.current?.setSpeed(newSpeed);
  };

  const handleScrubberChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = parseInt(e.target.value, 10);
    engineRef.current?.seek(val);
  };

  const saveRecording = async (video: NonNullable<typeof recording>) => {
    const engine = engineRef.current;
    if (!engine || savingRef.current) return;
    savingRef.current = true;
    setIsSaving(true);
    try {
      engine.prepareForVideoSave();
      await ExportEngine.saveExportBlob(video.blob, video.filename, { extension: video.extension });
    } catch (err) {
      if (engineRef.current === engine) {
        await atelierAlert(unwrapMediaRecorderError(err).message, { tone: 'danger' });
      }
    } finally {
      savingRef.current = false;
      setIsSaving(false);
    }
  };

  const handleExportVideo = async () => {
    const engine = engineRef.current;
    if (!engine || progress.totalOps === 0 || isRecording || savingRef.current) return;

    try {
      setIsRecording(true);
      setRecordProgress(0);
      if (recordedVideoUrlRef.current) {
        URL.revokeObjectURL(recordedVideoUrlRef.current);
        recordedVideoUrlRef.current = null;
      }
      setRecording(null);

      const blob = await engine.exportTimeLapseVideo(
        videoFormat,
        (pct) => {
          if (engineRef.current === engine) setRecordProgress(pct);
        },
        videoResolution,
        finish
      );

      if (engineRef.current !== engine) return;
      const extension = getVideoExtensionFromBlob(blob, videoFormat);
      const filename = `lumina_timelapse_${canvas?.title || 'drawing'}.${extension}`;
      const url = androidFileBridge() ? null : URL.createObjectURL(blob);
      recordedVideoUrlRef.current = url;
      const video = { blob, filename, extension, url };
      setRecording(video);
      setIsRecording(false);
      if (!url) await saveRecording(video);
    } catch (err: unknown) {
      if (engineRef.current !== engine) return;
      const error = unwrapMediaRecorderError(err);
      await atelierAlert(`匯出縮時影片失敗: ${error.message}`, { tone: 'danger' });
    } finally {
      if (engineRef.current === engine) setIsRecording(false);
    }
  };

  // Esc closes the replay like the other dialogs; not while a video export is being recorded
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    if (!isOpen || isRecording) return;
    return listenForAtelierModalEscape(window, () => onCloseRef.current());
  }, [isOpen, isRecording]);

  if (!isOpen) return null;

  const loadedCount = progress.loadedOps ?? 0;
  const expectedCount = progress.expectedTotalOps ?? 0;
  const srcWidth = canvas?.width || 2048;
  const srcHeight = canvas?.height || 2048;
  const res1080 = computeVideoExportDimensionsForResolution(srcWidth, srcHeight, '1080p');
  const res2k = computeVideoExportDimensionsForResolution(srcWidth, srcHeight, '2k');
  const res4k = computeVideoExportDimensionsForResolution(srcWidth, srcHeight, '4k');

  return (
    <div role="dialog" aria-modal="true" className="atelier-modal-backdrop fixed inset-0 z-[70] flex items-center justify-center p-4 animate-in fade-in duration-200">
      <div className="atelier-modal w-full max-w-4xl flex flex-col overflow-hidden max-h-[92vh]">
        {/* Modal Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-neutral-800 bg-neutral-900">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-lg bg-indigo-600/20 text-indigo-400 border border-indigo-500/30">
              <Film className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-white tracking-wide">
                {t.replay.title}
              </h3>
              <p className="text-xs text-neutral-400">{t.replay.subtitle}</p>
            </div>
          </div>
          <button
            onClick={onClose}
            aria-label={t.common.close}
            className="p-1.5 text-neutral-400 hover:text-white hover:bg-neutral-800 rounded-lg transition"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Modal Body */}
        <div className="p-5 flex flex-col gap-4 overflow-y-auto">
          {/* Canvas Display Viewport */}
          <div className="relative w-full aspect-video bg-neutral-950 rounded-xl border border-neutral-800 flex items-center justify-center overflow-hidden shadow-inner">
            <canvas
              ref={canvasRef}
              className="max-h-full max-w-full object-contain rounded"
              style={{
                aspectRatio: canvas ? `${canvas.width} / ${canvas.height}` : '1 / 1',
              }}
            />

            {status === 'loading' && (
              <div className="absolute inset-0 bg-black/65 flex flex-col items-center justify-center gap-2 text-neutral-300 px-4">
                <Loader2 className="w-7 h-7 animate-spin text-indigo-400" />
                <span className="text-xs font-medium">{t.replay.loadingOps}</span>
                {loadedCount > 0 && (
                  <span className="text-[11px] font-mono text-indigo-300">
                    {expectedCount > 0
                      ? `${loadedCount.toLocaleString()} / ${expectedCount.toLocaleString()}`
                      : loadedCount.toLocaleString()}
                  </span>
                )}
              </div>
            )}

            {status === 'error' && (
              <div className="absolute inset-0 bg-black/75 flex flex-col items-center justify-center gap-3 text-center px-6">
                <div className="p-2.5 rounded-full bg-rose-500/20 text-rose-400 border border-rose-500/30">
                  <AlertCircle className="w-6 h-6" />
                </div>
                <div className="space-y-1 max-w-md">
                  <p className="text-xs font-semibold text-rose-300">{t.replay.loadError}</p>
                  <p className="text-xs text-neutral-300 break-words">
                    {progress.error || t.replay.loadError}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={startLoad}
                  className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium transition"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>{t.replay.retry}</span>
                </button>
              </div>
            )}

            {progress.totalOps === 0 && status !== 'loading' && status !== 'error' && (
              <div className="absolute inset-0 bg-black/40 flex items-center justify-center text-neutral-400 text-xs">
                {t.replay.noOpsWarning}
              </div>
            )}
          </div>

          {/* Contributors strip */}
          {participants.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 px-3 py-2 rounded-xl bg-neutral-900/60 border border-neutral-800/80 text-[11px]">
              <span className="text-neutral-400 font-medium mr-1">{t.replay.contributors}:</span>
              {participants.map((p) => (
                <div
                  key={p.userId}
                  className="flex items-center gap-1.5 rounded-full px-2 py-0.5 bg-neutral-800/90 border border-neutral-700/80 text-neutral-200"
                >
                  {p.avatarUrl ? (
                    <img
                      src={p.avatarUrl}
                      alt={p.displayName}
                      className="w-4 h-4 rounded-full object-cover border border-white/40 shrink-0"
                    />
                  ) : (
                    <span
                      className="w-4 h-4 rounded-full flex items-center justify-center text-[9px] font-bold text-white shrink-0"
                      style={{ backgroundColor: p.color }}
                    >
                      {(p.displayName || '畫').charAt(0).toUpperCase()}
                    </span>
                  )}
                  <span
                    className="w-1.5 h-1.5 rounded-full shrink-0"
                    style={{ backgroundColor: p.color }}
                  />
                  <span className="font-medium max-w-[120px] truncate">{p.displayName}</span>
                  {typeof p.opCount === 'number' && p.opCount > 0 && (
                    <span className="text-neutral-400 font-mono text-[10px]">
                      {p.opCount.toLocaleString()}
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* Timeline & Scrubber Bar */}
          <div className="flex flex-col gap-1.5 bg-neutral-900/60 p-3 rounded-xl border border-neutral-800">
            <div className="flex items-center justify-between text-xs text-neutral-400 font-mono">
              <span>
                {t.replay.currentOp}: #{progress.currentOpIndex.toLocaleString()}
              </span>
              <span className="text-indigo-400 font-semibold">
                {progress.progressPercent}%
              </span>
              <span>
                {t.replay.totalOps}: {progress.totalOps.toLocaleString()}
              </span>
            </div>

            <input
              type="range"
              min={0}
              max={progress.totalOps}
              value={progress.currentOpIndex}
              onChange={handleScrubberChange}
              disabled={progress.totalOps === 0 || isRecording || isSaving}
              className="w-full h-1.5 bg-neutral-800 rounded-lg appearance-none cursor-pointer accent-indigo-500"
            />
          </div>

          {/* Playback Controls & Speed Selectors */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            {/* Play, Pause, Rewind, Cursor Toggle */}
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handlePlayPause}
                disabled={progress.totalOps === 0 || isRecording || isSaving}
                className="flex items-center gap-1.5 px-4 py-2 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-medium text-xs rounded-xl shadow-lg shadow-indigo-950 transition"
              >
                {status === 'playing' ? (
                  <>
                    <Pause className="w-4 h-4" />
                    <span>{t.replay.pause}</span>
                  </>
                ) : (
                  <>
                    <Play className="w-4 h-4" />
                    <span>{t.replay.play}</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={handleRewind}
                disabled={progress.totalOps === 0 || isRecording || isSaving}
                title={t.replay.restart}
                className="p-2 bg-neutral-800 hover:bg-neutral-700 disabled:opacity-50 text-neutral-300 hover:text-white rounded-xl transition"
              >
                <RotateCcw className="w-4 h-4" />
              </button>

              <button
                type="button"
                onClick={() => setShowCursors((prev) => !prev)}
                disabled={isRecording}
                aria-pressed={showCursors}
                className={`flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-xl border transition ${
                  showCursors
                    ? 'bg-indigo-600/20 border-indigo-500/50 text-indigo-300'
                    : 'bg-neutral-900 border-neutral-800 text-neutral-400 hover:text-white'
                }`}
              >
                <MousePointer className="w-3.5 h-3.5" />
                <span>{t.replay.showCursors}</span>
              </button>
            </div>

            {/* Speeds + Estimated Total Duration */}
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1 bg-neutral-900 p-1 rounded-xl border border-neutral-800 text-xs">
                <span className="px-2 text-neutral-400 flex items-center gap-1 text-[11px]">
                  <FastForward className="w-3.5 h-3.5" />
                  {t.replay.speed}:
                </span>
                {[1, 4, 16, 64].map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => handleSpeedChange(s)}
                    className={`px-2.5 py-1 rounded-lg font-medium transition ${
                      speed === s
                        ? 'bg-indigo-600 text-white'
                        : 'text-neutral-400 hover:text-white'
                    }`}
                  >
                    {s}x
                  </button>
                ))}
              </div>
              {progress.totalOps > 0 && (
                <span
                  data-testid="timelapse-estimated-duration"
                  className="px-2.5 py-1 rounded-lg bg-neutral-900/90 border border-neutral-800 text-[11px] text-indigo-300 font-mono tabular-nums"
                >
                  {t.replay.estimatedDuration.replace(
                    '{duration}',
                    formatTimeLapseDuration(
                      estimateTimeLapseDurationSec(
                        progress.totalOps,
                        speed,
                        finish.targetSec,
                        Math.max(finish.endHoldSec, finish.endEffect !== 'none' ? 0.9 : 0),
                      ),
                    ),
                  )}
                </span>
              )}
            </div>

            {/* E1 finishing: end hold, paced length, social crop, signature */}
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-neutral-400" data-testid="timelapse-finish">
              <label className="flex items-center gap-1">{t.studioPlus.tlEndHold}
                <select aria-label={t.studioPlus.tlEndHold} data-testid="timelapse-end-hold" value={String(finish.endHoldSec)} disabled={isRecording}
                  onChange={(e) => setFinish({ endHoldSec: Number(e.target.value) as TimeLapseFinish['endHoldSec'] })} className="bg-neutral-800 border border-neutral-700 text-neutral-300 rounded-lg text-xs px-2 py-1.5 outline-none">
                  {TIMELAPSE_END_HOLDS.map((s) => <option key={s} value={String(s)}>{s}s</option>)}
                </select>
              </label>
              <label className="flex items-center gap-1">{t.studioPlus.tlEndEffect}
                <select aria-label={t.studioPlus.tlEndEffect} data-testid="timelapse-end-effect" value={finish.endEffect} disabled={isRecording}
                  onChange={(e) => setFinish({ endEffect: e.target.value as TimeLapseEndEffect })} className="bg-neutral-800 border border-neutral-700 text-neutral-300 rounded-lg text-xs px-2 py-1.5 outline-none">
                  {TIMELAPSE_END_EFFECTS.map((ef) => {
                    const labels: Record<TimeLapseEndEffect, string> = {
                      none: t.studioPlus.tlEndEffectNone,
                      fade: t.studioPlus.tlEndEffectFade,
                      expand: t.studioPlus.tlEndEffectExpand,
                      zoom: t.studioPlus.tlEndEffectZoom,
                      wipe: t.studioPlus.tlEndEffectWipe,
                    };
                    return <option key={ef} value={ef}>{labels[ef]}</option>;
                  })}
                </select>
              </label>
              <label className="flex items-center gap-1" title={t.studioPlus.tlTargetHint}>{t.studioPlus.tlTarget}
                <select aria-label={t.studioPlus.tlTarget} data-testid="timelapse-target" value={String(finish.targetSec)} disabled={isRecording}
                  onChange={(e) => setFinish({ targetSec: Number(e.target.value) as TimeLapseFinish['targetSec'] })} className="bg-neutral-800 border border-neutral-700 text-neutral-300 rounded-lg text-xs px-2 py-1.5 outline-none">
                  {TIMELAPSE_TARGETS.map((s) => <option key={s} value={String(s)}>{s === 0 ? t.studioPlus.tlTargetOff : `${s}s`}</option>)}
                </select>
              </label>
              <label className="flex items-center gap-1">{t.studioPlus.tlCrop}
                <select aria-label={t.studioPlus.tlCrop} data-testid="timelapse-crop" value={finish.crop} disabled={isRecording}
                  onChange={(e) => setFinish({ crop: e.target.value as TimeLapseFinish['crop'] })} className="bg-neutral-800 border border-neutral-700 text-neutral-300 rounded-lg text-xs px-2 py-1.5 outline-none">
                  {TIMELAPSE_CROPS.map((c) => <option key={c} value={c}>{c === 'original' ? t.studioPlus.tlCropOriginal : c}</option>)}
                </select>
              </label>
              <label className="flex items-center gap-1">{t.studioPlus.tlWatermark}
                <input type="text" data-testid="timelapse-watermark" value={finish.watermark} maxLength={TIMELAPSE_WATERMARK_MAX} disabled={isRecording}
                  placeholder={t.studioPlus.tlWatermarkPlaceholder} onChange={(e) => setFinish({ watermark: e.target.value })}
                  className="w-32 bg-neutral-800 border border-neutral-700 text-neutral-200 rounded-lg text-xs px-2 py-1.5 outline-none" />
              </label>
            </div>

            {/* Video Export Button */}
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label={t.replay.resolution}
                value={videoResolution}
                onChange={(e) => setVideoResolution(e.target.value as VideoExportResolution)}
                disabled={isRecording}
                title={t.replay.resolution}
                className="bg-neutral-800 border border-neutral-700 text-neutral-300 rounded-lg text-xs px-2 py-1.5 outline-none font-mono"
              >
                <option value="1080p">1080p ({res1080.width}×{res1080.height})</option>
                <option value="2k">2K ({res2k.width}×{res2k.height})</option>
                <option value="4k">4K ({res4k.width}×{res4k.height})</option>
              </select>

              <select
                aria-label={t.replay.format}
                value={videoFormat}
                onChange={(e) => setVideoFormat(e.target.value as VideoExportFormat)}
                disabled={isRecording}
                title={t.replay.format}
                className="bg-neutral-800 border border-neutral-700 text-neutral-300 rounded-lg text-xs px-2 py-1.5 outline-none font-mono"
              >
                <option value="webm">WebM (VP9)</option>
                <option value="mp4">MP4 (AVC相容)</option>
                <option value="mov">MOV (QuickTime)</option>
              </select>

              <button
                type="button"
                onClick={handleExportVideo}
                disabled={progress.totalOps === 0 || isRecording || isSaving}
                className="flex items-center gap-1.5 px-3.5 py-2 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-medium text-xs rounded-xl shadow-lg shadow-emerald-950 transition"
              >
                {isRecording ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>{t.replay.recording} ({recordProgress}%)</span>
                  </>
                ) : (
                  <>
                    <Video className="w-4 h-4" />
                    <span>{t.replay.exportVideo}</span>
                  </>
                )}
              </button>
            </div>
          </div>

          {/* Download Box if video recorded */}
          {recording && (
            <div className="mt-2 p-3.5 bg-emerald-950/40 border border-emerald-800/80 rounded-xl flex items-center justify-between text-xs text-emerald-300 animate-in fade-in duration-200">
              <div className="flex items-center gap-2">
                <Video className="w-4 h-4 text-emerald-400" />
                <span className="font-medium">{t.replay.exportComplete}</span>
              </div>
              {recording.url ? <a
                href={recording.url}
                download={recording.filename}
                className="flex items-center gap-1.5 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white font-bold rounded-lg shadow transition"
              >
                <Download className="w-3.5 h-3.5" />
                <span>{t.replay.downloadVideo}</span>
              </a> : (
                <button type="button" disabled={isSaving} onClick={() => void saveRecording(recording)}
                  className="flex items-center gap-1.5 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-bold rounded-lg shadow transition">
                  {isSaving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
                  <span>{t.replay.downloadVideo}</span>
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
