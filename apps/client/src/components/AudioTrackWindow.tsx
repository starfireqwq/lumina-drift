import React, { useEffect, useRef, useState } from 'react';
import {
  AUDIO_CUE_MOUTH_SHAPES,
  AudioCueMouthShape,
  MAX_AUDIO_CUE_MARKERS,
  AudioTrackMeta,
  LayerModel,
  MAX_AUDIO_START_FRAME,
  appendAudioTake,
  formatAudioCueBadge,
  normalizeAudioTrackMeta,
  removeAudioCueMarker,
  resolveAudioClipFrameRange,
  selectAudioTake,
  upsertAudioCueMarker,
} from '@atelier/shared';
import {
  AlertTriangle,
  Headphones,
  Link2,
  MessageSquarePlus,
  Mic,
  Music,
  RotateCcw,
  Scissors,
  Square,
  Trash2,
  Upload,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import {
  AudioAssetSummary,
  ensureAudioBufferLoaded,
  getDecodedAudioBuffer,
  importLocalAudioFile,
  importRecordedAudioBlob,
} from '../engine/AudioTrackEngine';
import {
  AudioRecordError,
  type AudioRecordErrorCode,
  type AudioRecordLevel,
  AudioRecorderController,
  loadSavedRecordLatencyMs,
  playCountdownBeep,
  saveRecordLatencyMs,
} from '../engine/audioRecorder';
import { ToolWindow } from './workspace/ToolWindow';
import { analyzeAudioLipSync, lipSyncResultsToCueMarkers } from '../engine/autoLipSync';

export interface AudioTrackWindowProps {
  open: boolean;
  onClose: () => void;
  audioLayers: LayerModel[];
  assetSummaries: Record<string, AudioAssetSummary>;
  fps: number;
  currentFrame: number;
  canCreate: boolean;
  canEditLayer: (layer: LayerModel) => boolean;
  scrubEnabled: boolean;
  onToggleScrub: () => void;
  onCreateAudioTrack: (name: string, meta: AudioTrackMeta) => void;
  onUpdateAudioTrack: (layerId: string, patch: { name?: string; meta: AudioTrackMeta }) => void;
  onDeleteAudioTrack: (layerId: string) => void;
  onGoToFrame?: (frame: number) => void;
  onStartPlaybackAtFrame?: (frame: number) => void;
  onStopPlayback?: () => void;
  isInVoiceChat?: boolean;
  onLeaveVoiceChat?: () => void;
}

export const AudioTrackWindow: React.FC<AudioTrackWindowProps> = ({
  open,
  onClose,
  audioLayers,
  assetSummaries,
  fps,
  currentFrame,
  canCreate,
  canEditLayer,
  scrubEnabled,
  onToggleScrub,
  onCreateAudioTrack,
  onUpdateAudioTrack,
  onDeleteAudioTrack,
  onGoToFrame,
  onStartPlaybackAtFrame,
  onStopPlayback,
  isInVoiceChat = false,
  onLeaveVoiceChat,
}) => {
  const { t } = useI18n();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const latest = useRef({ audioLayers, fps, open, canEditLayer });
  latest.current = { audioLayers, fps, open, canEditLayer };
  const [linkingAssetId, setLinkingAssetId] = useState<string | null>(null);
  const [cueDraftByLayer, setCueDraftByLayer] = useState<Record<string, string>>({});
  const addFileRef = useRef<HTMLInputElement>(null);
  const linkFileRef = useRef<HTMLInputElement>(null);

  // Direct recording state (A2.3)
  const recorderRef = useRef<AudioRecorderController | null>(null);
  const countdownTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const elapsedTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const recordStartFrameRef = useRef(0);
  const retakeLayerIdRef = useRef<string | null>(null);
  const [recordPhase, setRecordPhase] = useState<'idle' | 'countdown' | 'recording'>('idle');
  const [countdownLeft, setCountdownLeft] = useState(0);
  const [countdownPreset, setCountdownPreset] = useState<0 | 3 | 5>(3);
  const [followPlayback, setFollowPlayback] = useState(true);
  const [latencyMs, setLatencyMs] = useState<number>(() => loadSavedRecordLatencyMs());
  const [detectedLatencyMs, setDetectedLatencyMs] = useState<number | null>(null);
  const [level, setLevel] = useState<AudioRecordLevel>({ rms: 0, peak: 0, clipping: false });
  const [elapsedSec, setElapsedSec] = useState(0);
  const [voiceConflictTarget, setVoiceConflictTarget] = useState<{ retakeLayerId: string | null } | null>(null);

  useEffect(() => {
    return () => {
      if (countdownTimerRef.current) clearInterval(countdownTimerRef.current);
      if (elapsedTimerRef.current) clearInterval(elapsedTimerRef.current);
      void recorderRef.current?.cancel();
    };
  }, []);

  if (!open) return null;

  const formatRecordError = (code: AudioRecordErrorCode): string => {
    switch (code) {
      case 'permissionDenied':
        return t.animation.audioRecErrPermission;
      case 'deviceNotFound':
        return t.animation.audioRecErrNotFound;
      case 'deviceBusy':
        return t.animation.audioRecErrBusy;
      case 'insecureContext':
        return t.animation.audioRecErrInsecure;
      case 'unsupported':
        return t.animation.audioRecErrUnsupported;
      default:
        return t.animation.audioRecErrUnknown;
    }
  };

  const clearRecordTimers = () => {
    if (countdownTimerRef.current) {
      clearInterval(countdownTimerRef.current);
      countdownTimerRef.current = null;
    }
    if (elapsedTimerRef.current) {
      clearInterval(elapsedTimerRef.current);
      elapsedTimerRef.current = null;
    }
  };

  const beginCapture = async (startFrame: number, retakeLayerId: string | null) => {
    setError(null);
    recordStartFrameRef.current = startFrame;
    retakeLayerIdRef.current = retakeLayerId;
    const ctrl = new AudioRecorderController();
    recorderRef.current = ctrl;
    try {
      const info = await ctrl.start({
        latencyMs,
        onLevel: (lv) => setLevel(lv),
      });
      setDetectedLatencyMs(info.estimatedLatencyMs);
      setElapsedSec(0);
      setRecordPhase('recording');
      if (followPlayback) onStartPlaybackAtFrame?.(startFrame);
      const startedAt = Date.now();
      elapsedTimerRef.current = setInterval(() => {
        setElapsedSec((Date.now() - startedAt) / 1000);
      }, 100);
    } catch (err) {
      recorderRef.current = null;
      setRecordPhase('idle');
      const code = err instanceof AudioRecordError ? err.code : 'unknown';
      setError(formatRecordError(code));
    }
  };

  const startRecordFlow = (retakeLayerId: string | null, bypassVoiceCheck = false) => {
    if (recordPhase !== 'idle' || busy) return;
    if (retakeLayerId === null && !canCreate) return;
    if (isInVoiceChat && !bypassVoiceCheck) {
      setVoiceConflictTarget({ retakeLayerId });
      return;
    }
    setVoiceConflictTarget(null);
    setError(null);
    const targetFrame = Math.max(
      0,
      Math.round(
        retakeLayerId
          ? (audioLayers.find((l) => l.id === retakeLayerId)?.meta?.audio?.startFrame ?? currentFrame)
          : currentFrame
      )
    );
    if (countdownPreset <= 0) {
      void beginCapture(targetFrame, retakeLayerId);
      return;
    }
    setRecordPhase('countdown');
    setCountdownLeft(countdownPreset);
    playCountdownBeep(false);
    let left = countdownPreset;
    countdownTimerRef.current = setInterval(() => {
      left -= 1;
      if (left <= 0) {
        clearRecordTimers();
        setCountdownLeft(0);
        playCountdownBeep(true);
        void beginCapture(targetFrame, retakeLayerId);
      } else {
        setCountdownLeft(left);
        playCountdownBeep(false);
      }
    }, 1000);
  };

  const stopRecording = async () => {
    clearRecordTimers();
    if (recordPhase === 'countdown') {
      setRecordPhase('idle');
      setCountdownLeft(0);
      return;
    }
    const ctrl = recorderRef.current;
    if (!ctrl) {
      setRecordPhase('idle');
      return;
    }
    if (followPlayback) onStopPlayback?.();
    setBusy(true);
    try {
      const result = await ctrl.stop();
      recorderRef.current = null;
      setRecordPhase('idle');
      setLevel({ rms: 0, peak: 0, clipping: false });
      const stamp = new Date();
      const timeLabel = `${String(stamp.getHours()).padStart(2, '0')}${String(stamp.getMinutes()).padStart(2, '0')}${String(stamp.getSeconds()).padStart(2, '0')}`;
      const retakeId = retakeLayerIdRef.current;
      retakeLayerIdRef.current = null;
      const existingLayer = retakeId ? audioLayers.find((l) => l.id === retakeId) : undefined;
      const fileName = `rec_${timeLabel}.wav`;
      const asset = await importRecordedAudioBlob(result.blob, fileName);

      if (existingLayer && existingLayer.meta?.audio && canEditLayer(existingLayer)) {
        const nextMeta = appendAudioTake(normalizeAudioTrackMeta(existingLayer.meta.audio), {
          id: `take_${Date.now().toString(36)}`,
          localAssetId: asset.id,
          fileName: asset.fileName,
          durationSec: asset.durationSec,
          recordedAt: Date.now(),
          latencyMs: result.appliedLatencyMs,
        });
        onUpdateAudioTrack(existingLayer.id, { meta: nextMeta });
      } else if (canCreate) {
        const takeId = `take_${Date.now().toString(36)}`;
        const meta: AudioTrackMeta = normalizeAudioTrackMeta({
          localAssetId: asset.id,
          fileName: asset.fileName,
          durationSec: asset.durationSec,
          startFrame: recordStartFrameRef.current,
          volume: 1,
          muted: false,
          takes: [
            {
              id: takeId,
              localAssetId: asset.id,
              fileName: asset.fileName,
              durationSec: asset.durationSec,
              recordedAt: Date.now(),
              latencyMs: result.appliedLatencyMs,
            },
          ],
          activeTakeId: takeId,
        });
        onCreateAudioTrack(`${t.animation.audioRecTrackPrefix} ${timeLabel}`, meta);
      }
    } catch {
      setError(t.animation.audioDecodeError);
      setRecordPhase('idle');
    } finally {
      setBusy(false);
    }
  };

  const cancelRecording = () => {
    clearRecordTimers();
    if (followPlayback && recordPhase === 'recording') onStopPlayback?.();
    const ctrl = recorderRef.current;
    recorderRef.current = null;
    retakeLayerIdRef.current = null;
    setRecordPhase('idle');
    setCountdownLeft(0);
    setLevel({ rms: 0, peak: 0, clipping: false });
    if (ctrl) void ctrl.cancel();
  };

  const handleImportNew = async (file: File | undefined) => {
    if (!file || !canCreate) return;
    setError(null);
    setBusy(true);
    try {
      const asset = await importLocalAudioFile(file);
      const cleanName = asset.fileName.replace(/\.[^.]+$/, '').slice(0, 60) || t.animation.audioTrack;
      const meta: AudioTrackMeta = normalizeAudioTrackMeta({
        localAssetId: asset.id,
        fileName: asset.fileName,
        durationSec: asset.durationSec,
        startFrame: Math.max(0, Math.round(currentFrame)),
        volume: 1,
        muted: false,
      });
      onCreateAudioTrack(cleanName, meta);
    } catch {
      setError(t.animation.audioDecodeError);
    } finally {
      setBusy(false);
    }
  };

  const handleLinkExisting = async (file: File | undefined) => {
    if (!file || !linkingAssetId) return;
    setError(null);
    setBusy(true);
    try {
      await importLocalAudioFile(file, linkingAssetId);
    } catch {
      setError(t.animation.audioDecodeError);
    } finally {
      setLinkingAssetId(null);
      setBusy(false);
    }
  };

  const chip = (active: boolean) =>
    `inline-flex items-center justify-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition disabled:opacity-40 ${
      active
        ? 'border-emerald-400/70 bg-emerald-500/20 text-emerald-100'
        : 'border-neutral-700/80 bg-neutral-900/70 text-neutral-300 hover:bg-neutral-800 hover:text-white'
    }`;

  const numInputCls =
    'w-full min-w-0 rounded-md border border-neutral-700 bg-neutral-900 px-1.5 py-1 text-right font-mono text-[11px] text-neutral-100 outline-none focus:border-emerald-400 disabled:opacity-45';

  return (
    <ToolWindow
      id="anim_audio"
      title={t.animation.audioTrack}
      icon={<Music className="h-3.5 w-3.5 text-emerald-400" />}
      onClose={onClose}
      initial={{ x: -20, y: 120, w: 320, h: 0 }}
      minW={276}
      minH={200}
      bodyClassName="p-3 space-y-2.5 max-h-[75vh] overflow-y-auto"
    >
      <div className="space-y-2.5 text-xs" data-testid="audio-track-window">
        <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/10 px-2.5 py-1.5 text-[11px] leading-snug text-emerald-200/90">
          {t.animation.audioLocalOnlyHint}
        </div>

        {/* Top controls: Import local audio + Scrubbing toggle */}
        <div className="flex flex-wrap items-center gap-1.5">
          <input
            ref={addFileRef}
            type="file"
            accept="audio/*"
            className="hidden"
            onChange={(e) => {
              void handleImportNew(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
          <input
            ref={linkFileRef}
            type="file"
            accept="audio/*"
            className="hidden"
            onChange={(e) => {
              void handleLinkExisting(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            disabled={!canCreate || busy}
            data-testid="audio-import-btn"
            onClick={() => addFileRef.current?.click()}
            className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-emerald-400/60 bg-emerald-500/20 px-2.5 py-1.5 text-[11px] font-medium text-emerald-100 transition hover:bg-emerald-500/30 disabled:opacity-40"
          >
            <Upload className="h-3.5 w-3.5" />
            <span className="truncate">{t.animation.audioAdd}</span>
          </button>

          <button
            type="button"
            aria-pressed={scrubEnabled}
            data-testid="audio-scrub-toggle"
            onClick={onToggleScrub}
            className={chip(scrubEnabled)}
          >
            <Headphones className="h-3.5 w-3.5" />
            <span>{t.animation.audioScrub}</span>
          </button>
        </div>

        {error && (
          <div
            data-testid="audio-error-banner"
            className="rounded-lg border border-red-500/40 bg-red-500/15 px-2.5 py-1.5 text-[11px] leading-snug text-red-200"
          >
            {error}
          </div>
        )}

        {/* Voice chat conflict warning */}
        {voiceConflictTarget && (
          <div
            data-testid="audio-voice-conflict-banner"
            className="space-y-1.5 rounded-lg border border-amber-500/50 bg-amber-500/15 px-2.5 py-2 text-[11px] text-amber-100"
          >
            <div className="flex items-start gap-1.5">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5 text-amber-300" />
              <span>{t.animation.audioRecVoiceConflict}</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                data-testid="audio-voice-continue-btn"
                onClick={() => startRecordFlow(voiceConflictTarget.retakeLayerId, true)}
                className="rounded border border-amber-400/60 bg-amber-500/25 px-2 py-0.5 text-[10px] font-medium hover:bg-amber-500/35"
              >
                {t.animation.audioRecContinueAnyway}
              </button>
              {onLeaveVoiceChat && (
                <button
                  type="button"
                  onClick={() => {
                    onLeaveVoiceChat();
                    startRecordFlow(voiceConflictTarget.retakeLayerId, true);
                  }}
                  className="rounded border border-rose-400/60 bg-rose-500/20 px-2 py-0.5 text-[10px] font-medium text-rose-100 hover:bg-rose-500/30"
                >
                  {t.animation.audioRecLeaveVoiceAndRecord}
                </button>
              )}
              <button
                type="button"
                onClick={() => setVoiceConflictTarget(null)}
                className="rounded border border-neutral-600 bg-neutral-800 px-2 py-0.5 text-[10px] text-neutral-300 hover:bg-neutral-700"
              >
                {t.common.cancel}
              </button>
            </div>
          </div>
        )}

        {/* A2.3 Direct Microphone Recording Panel */}
        <div
          data-testid="audio-record-panel"
          className="space-y-1.5 rounded-xl border border-neutral-800 bg-neutral-950/70 p-2"
        >
          <div className="flex items-center justify-between gap-1.5">
            {recordPhase === 'idle' ? (
              <button
                type="button"
                disabled={!canCreate || busy}
                data-testid="audio-rec-start-btn"
                onClick={() => startRecordFlow(null)}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-rose-500/60 bg-rose-600/25 px-2.5 py-1.5 text-[11px] font-medium text-rose-100 transition hover:bg-rose-600/35 disabled:opacity-40"
              >
                <Mic className="h-3.5 w-3.5" />
                <span>{t.animation.audioRecStart}</span>
              </button>
            ) : (
              <div className="flex flex-1 items-center gap-1.5">
                <button
                  type="button"
                  data-testid="audio-rec-stop-btn"
                  onClick={() => void stopRecording()}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-rose-400 bg-rose-600 px-2.5 py-1.5 text-[11px] font-semibold text-white shadow transition hover:bg-rose-500"
                >
                  <Square className="h-3 w-3 fill-current" />
                  <span>
                    {recordPhase === 'countdown'
                      ? t.animation.audioRecCountdown.replace('{n}', String(countdownLeft))
                      : `${t.animation.audioRecStop} ${elapsedSec.toFixed(1)}s`}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={cancelRecording}
                  title={t.common.cancel}
                  className="rounded-lg border border-neutral-700 bg-neutral-800 px-2 py-1.5 text-[11px] text-neutral-300 hover:bg-neutral-700"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            <select
              aria-label={t.animation.audioRecCountdownLabel}
              value={countdownPreset}
              disabled={recordPhase !== 'idle'}
              onChange={(e) => setCountdownPreset(Number(e.target.value) as 0 | 3 | 5)}
              className="rounded-md border border-neutral-700 bg-neutral-900 px-1.5 py-1 text-[10px] text-neutral-200 disabled:opacity-45"
            >
              <option value={0}>0s</option>
              <option value={3}>3s</option>
              <option value={5}>5s</option>
            </select>
          </div>

          {/* Live VU Meter */}
          <div className="h-2 w-full overflow-hidden rounded-full bg-neutral-900 border border-neutral-800" data-testid="audio-vu-meter">
            <div
              className={`h-full transition-[width] duration-75 ${
                level.clipping ? 'bg-rose-500' : level.rms > 0.7 ? 'bg-amber-400' : 'bg-emerald-400'
              }`}
              style={{ width: `${Math.round((recordPhase === 'recording' ? level.rms : 0) * 100)}%` }}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-neutral-400">
            <label className="flex items-center gap-1 cursor-pointer">
              <input
                type="checkbox"
                data-testid="audio-rec-follow-playback"
                checked={followPlayback}
                disabled={recordPhase !== 'idle'}
                onChange={(e) => setFollowPlayback(e.target.checked)}
                className="accent-emerald-400"
              />
              <span>{t.animation.audioRecFollowPlayback}</span>
            </label>
            <span className="font-mono text-[10px] text-neutral-300">
              {latencyMs >= 0 ? `+${latencyMs}` : latencyMs}ms
              {detectedLatencyMs !== null ? ` (${t.animation.audioRecDetected} ${detectedLatencyMs}ms)` : ''}
            </span>
          </div>

          <label className="flex items-center gap-1.5 text-[10px] text-neutral-400">
            <span className="shrink-0">{t.animation.audioRecLatency}</span>
            <input
              type="range"
              min={-300}
              max={500}
              step={5}
              data-testid="audio-rec-latency-slider"
              value={latencyMs}
              onChange={(e) => {
                const v = Number(e.target.value);
                setLatencyMs(v);
                saveRecordLatencyMs(v);
              }}
              className="min-w-0 flex-1 accent-emerald-400"
            />
            <button
              type="button"
              onClick={() => {
                const next = detectedLatencyMs ?? 0;
                setLatencyMs(next);
                saveRecordLatencyMs(next);
              }}
              title={t.animation.audioRecResetLatency}
              className="rounded border border-neutral-700 p-0.5 text-neutral-400 hover:text-white"
            >
              <RotateCcw className="h-2.5 w-2.5" />
            </button>
          </label>
        </div>

        {/* Audio tracks list */}
        {audioLayers.length === 0 ? (
          <div className="rounded-lg border border-neutral-800 bg-neutral-950/50 px-3 py-3 text-center text-[11px] text-neutral-500">
            {t.animation.audioNoTracks}
          </div>
        ) : (
          <div className="space-y-2">
            {audioLayers.map((layer) => {
              const meta = normalizeAudioTrackMeta(layer.meta?.audio);
              const editable = canEditLayer(layer);
              const range = resolveAudioClipFrameRange(meta, fps);
              const summary = assetSummaries[meta.localAssetId];
              const linked = Boolean(summary?.linked);

              const updateMeta = (patch: Partial<AudioTrackMeta>) => {
                if (!editable) return;
                onUpdateAudioTrack(layer.id, {
                  meta: normalizeAudioTrackMeta({ ...meta, ...patch }),
                });
              };

              const analyzeClip = async () => {
                if (busy || !editable) return;
                setBusy(true);
                setError(null);
                try {
                  const buffer = getDecodedAudioBuffer(meta.localAssetId)
                    ?? await ensureAudioBufferLoaded(meta.localAssetId);
                  const now = latest.current;
                  const track = now.audioLayers.find(item => item.id === layer.id);
                  if (!now.open || !track || !now.canEditLayer(track) || now.fps !== fps ||
                      JSON.stringify(track.meta?.audio) !== JSON.stringify(layer.meta?.audio)) return;
                  if (!buffer) throw new Error(t.animation.audioDecodeError);
                  const speed = meta.speed ?? 1;
                  const first = Math.round((meta.trimStartSec ?? 0) * buffer.sampleRate);
                  const length = Math.min(buffer.length - first,
                    Math.round(range.playableDurationSec * buffer.sampleRate * speed));
                  if (length <= 0) throw new Error(t.animation.emptyClip);
                  const mono = new Float32Array(length);
                  for (let c = 0; c < buffer.numberOfChannels; c++) {
                    const channel = buffer.getChannelData(c);
                    for (let i = 0; i < length; i++) mono[i] += channel[first + i] / buffer.numberOfChannels;
                  }
                  const events = analyzeAudioLipSync(mono, buffer.sampleRate, fps / speed,
                    { startFrameOffset: range.startFrame }).filter(e => e.frame <= range.endFrame);
                  const cueMarkers = lipSyncResultsToCueMarkers(events, meta.cueMarkers);
                  if (cueMarkers.length > MAX_AUDIO_CUE_MARKERS) {
                    throw new Error(t.animation.tooManyCues);
                  }
                  updateMeta({ cueMarkers });
                } catch (err) {
                  setError(err instanceof Error ? err.message : String(err));
                } finally {
                  setBusy(false);
                }
              };

              return (
                <div
                  key={layer.id}
                  data-testid={`audio-track-card-${layer.id}`}
                  className="space-y-2 rounded-xl border border-neutral-800 bg-neutral-900/60 p-2.5"
                >
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={!editable}
                      aria-pressed={meta.muted}
                      data-testid={`audio-mute-btn-${layer.id}`}
                      title={meta.muted ? t.animation.audioUnmute : t.animation.audioMute}
                      onClick={() => updateMeta({ muted: !meta.muted })}
                      className={`shrink-0 rounded-md border p-1 transition disabled:opacity-45 ${
                        meta.muted
                          ? 'border-red-500/50 bg-red-500/15 text-red-300'
                          : 'border-neutral-700 bg-neutral-800 text-emerald-300 hover:bg-neutral-700'
                      }`}
                    >
                      {meta.muted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
                    </button>
                    <input
                      type="text"
                      disabled={!editable}
                      value={layer.name}
                      data-testid={`audio-name-input-${layer.id}`}
                      onChange={(e) => {
                        if (!editable) return;
                        onUpdateAudioTrack(layer.id, { name: e.target.value, meta });
                      }}
                      className="min-w-0 flex-1 rounded-md border border-transparent bg-transparent px-1 py-0.5 text-xs font-medium text-neutral-100 outline-none focus:border-emerald-400/70 focus:bg-neutral-950 disabled:opacity-70"
                    />
                    <button
                      type="button"
                      disabled={!editable || recordPhase !== 'idle' || busy}
                      data-testid={`audio-retake-btn-${layer.id}`}
                      title={t.animation.audioRecRetake}
                      onClick={() => startRecordFlow(layer.id)}
                      className="shrink-0 rounded-md p-1 text-neutral-400 transition hover:bg-rose-500/15 hover:text-rose-300 disabled:opacity-35"
                    >
                      <Mic className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={!editable}
                      data-testid={`audio-delete-btn-${layer.id}`}
                      title={t.animation.audioRemove}
                      onClick={() => onDeleteAudioTrack(layer.id)}
                      className="shrink-0 rounded-md p-1 text-neutral-500 transition hover:bg-red-500/15 hover:text-red-300 disabled:opacity-35"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  {/* Local link status */}
                  {!linked && (
                    <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-2 py-1 text-[10px] text-amber-200">
                      <span className="truncate">{t.animation.audioUnlinked} ({meta.fileName})</span>
                      <button
                        type="button"
                        disabled={busy}
                        data-testid={`audio-link-local-${layer.id}`}
                        onClick={() => {
                          setLinkingAssetId(meta.localAssetId);
                          linkFileRef.current?.click();
                        }}
                        className="inline-flex shrink-0 items-center gap-1 rounded border border-amber-400/60 bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-medium text-amber-100 hover:bg-amber-500/30"
                      >
                        <Link2 className="h-3 w-3" />
                        <span>{t.animation.audioLinkLocal}</span>
                      </button>
                    </div>
                  )}

                  {!editable && (
                    <div className="text-[10px] text-neutral-400">{t.animation.audioReadOnly}</div>
                  )}

                  {/* Volume */}
                  <label className="flex items-center gap-2 text-[11px] text-neutral-400">
                    <span className="w-11 shrink-0 truncate">{t.animation.audioVolume}</span>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      disabled={!editable}
                      data-testid={`audio-volume-slider-${layer.id}`}
                      value={Math.round(meta.volume * 100)}
                      onChange={(e) => updateMeta({ volume: Number(e.target.value) / 100 })}
                      className="min-w-0 flex-1 accent-emerald-400"
                    />
                    <span className="w-9 shrink-0 text-right font-mono text-[10px] text-neutral-200">
                      {Math.round(meta.volume * 100)}%
                    </span>
                  </label>

                  {/* Start frame, End frame, Trim offset */}
                  <div className="grid grid-cols-3 gap-1.5">
                    <label className="space-y-0.5 text-[10px] text-neutral-400">
                      <span className="block truncate">{t.animation.audioStartFrame}</span>
                      <input
                        type="number"
                        min={1}
                        max={MAX_AUDIO_START_FRAME + 1}
                        disabled={!editable}
                        data-testid={`audio-start-input-${layer.id}`}
                        value={range.startFrame + 1}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          if (Number.isFinite(v)) {
                            const nextStart = Math.max(0, Math.min(MAX_AUDIO_START_FRAME, Math.round(v) - 1));
                            const delta = nextStart - range.startFrame;
                            updateMeta({
                              startFrame: nextStart,
                              ...(meta.endFrame !== undefined ? { endFrame: Math.max(nextStart, meta.endFrame + delta) } : {}),
                            });
                          }
                        }}
                        className={numInputCls}
                      />
                    </label>
                    <label className="space-y-0.5 text-[10px] text-neutral-400">
                      <span className="block truncate">{t.animation.audioEndFrame}</span>
                      <input
                        type="number"
                        min={range.startFrame + 1}
                        max={MAX_AUDIO_START_FRAME + 1}
                        disabled={!editable}
                        data-testid={`audio-end-input-${layer.id}`}
                        value={range.endFrame + 1}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          if (Number.isFinite(v)) {
                            const nextEnd = Math.max(range.startFrame, Math.min(MAX_AUDIO_START_FRAME, Math.round(v) - 1));
                            updateMeta({ endFrame: nextEnd });
                          }
                        }}
                        className={numInputCls}
                      />
                    </label>
                    <label className="space-y-0.5 text-[10px] text-neutral-400">
                      <span className="block truncate">{t.animation.audioTrimStart}</span>
                      <input
                        type="number"
                        min={0}
                        max={Math.max(0, Math.floor((meta.durationSec - 0.1) * 10) / 10)}
                        step={0.1}
                        disabled={!editable}
                        value={Math.round((meta.trimStartSec ?? 0) * 10) / 10}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          if (Number.isFinite(v) && v >= 0) {
                            updateMeta({ trimStartSec: v });
                          }
                        }}
                        className={numInputCls}
                      />
                    </label>
                  </div>

                  {/* Retained Takes Switcher (A2.3) */}
                  {(meta.takes?.length ?? 0) > 1 && (
                    <div className="flex flex-wrap items-center gap-1 text-[10px]" data-testid={`audio-takes-row-${layer.id}`}>
                      <span className="text-neutral-400 shrink-0">{t.animation.audioRecTakes}:</span>
                      {(meta.takes ?? []).map((tk, idx) => (
                        <button
                          key={tk.id}
                          type="button"
                          disabled={!editable}
                          data-testid={`audio-take-btn-${layer.id}-${idx + 1}`}
                          onClick={() => onUpdateAudioTrack(layer.id, { meta: selectAudioTake(meta, tk.id) })}
                          className={`rounded border px-1.5 py-0.5 font-mono transition ${
                            meta.activeTakeId === tk.id
                              ? 'border-emerald-400 bg-emerald-500/20 text-emerald-100'
                              : 'border-neutral-700 bg-neutral-800/80 text-neutral-300 hover:bg-neutral-700'
                          }`}
                        >
                          T{idx + 1}
                        </button>
                      ))}
                    </div>
                  )}

                  {/* Quick trim head/tail to current frame */}
                  {editable && (
                    <div className="flex items-center gap-1 text-[10px]">
                      <button
                        type="button"
                        data-testid={`audio-trim-head-${layer.id}`}
                        onClick={() => {
                          const targetF = Math.max(0, Math.round(currentFrame));
                          if (targetF <= range.startFrame || targetF > range.endFrame) return;
                          const deltaSec = ((targetF - range.startFrame) / Math.max(1, fps)) * (meta.speed ?? 1);
                          updateMeta({ startFrame: targetF, trimStartSec: (meta.trimStartSec ?? 0) + deltaSec });
                        }}
                        className="inline-flex items-center gap-1 rounded border border-neutral-700/80 bg-neutral-800/70 px-1.5 py-0.5 text-neutral-300 hover:bg-neutral-700"
                      >
                        <Scissors className="h-2.5 w-2.5" />
                        <span>{t.animation.audioRecTrimHead}</span>
                      </button>
                      <button
                        type="button"
                        data-testid={`audio-trim-tail-${layer.id}`}
                        onClick={() => {
                          const targetF = Math.max(range.startFrame, Math.round(currentFrame));
                          if (targetF >= range.endFrame) return;
                          updateMeta({ endFrame: targetF });
                        }}
                        className="inline-flex items-center gap-1 rounded border border-neutral-700/80 bg-neutral-800/70 px-1.5 py-0.5 text-neutral-300 hover:bg-neutral-700"
                      >
                        <Scissors className="h-2.5 w-2.5" />
                        <span>{t.animation.audioRecTrimTail}</span>
                      </button>
                    </div>
                  )}

                  {/* Lip-sync Cue Markers */}
                  <div className="space-y-1.5 border-t border-neutral-800/80 pt-2">
                    <div className="flex items-center justify-between gap-1 text-[10px]">
                      <span className="font-medium text-neutral-300">
                        {t.animation.audioCueTitle}
                      </span>
                      {editable && (
                        <button type="button" data-testid="audio-auto-lipsync-btn"
                          disabled={busy || !meta.localAssetId}
                          className="rounded bg-indigo-600 px-2 py-1 text-white disabled:opacity-50"
                          onClick={analyzeClip}>
                          {t.animation.autoLipSync}
                        </button>
                      )}
                      <span className="font-mono text-neutral-400">
                        F{Math.max(0, Math.round(currentFrame)) + 1}
                      </span>
                    </div>

                    {editable && (
                      <>
                        <div className="flex flex-wrap items-center gap-1">
                          {AUDIO_CUE_MOUTH_SHAPES.map((shape: AudioCueMouthShape) => {
                            const labelText =
                              shape === 'closed'
                                ? t.animation.audioCueMouthClosed
                                : shape === 'note'
                                  ? t.animation.audioCueMouthNote
                                  : shape;
                            return (
                              <button
                                key={shape}
                                type="button"
                                data-testid={`audio-cue-quick-${layer.id}-${shape}`}
                                onClick={() => {
                                  const draft = (cueDraftByLayer[layer.id] ?? '').trim();
                                  const nextCues = upsertAudioCueMarker(meta.cueMarkers, {
                                    frame: Math.max(0, Math.round(currentFrame)),
                                    mouthShape: shape,
                                    label: draft,
                                  });
                                  updateMeta({ cueMarkers: nextCues });
                                  if (draft) {
                                    setCueDraftByLayer((prev) => ({ ...prev, [layer.id]: '' }));
                                  }
                                }}
                                className="rounded border border-neutral-700 bg-neutral-800/90 px-1.5 py-0.5 text-[10px] font-semibold text-neutral-200 transition hover:border-emerald-500/70 hover:bg-emerald-950/60 hover:text-emerald-200 active:scale-95"
                              >
                                {labelText}
                              </button>
                            );
                          })}
                        </div>

                        <div className="flex items-center gap-1">
                          <input
                            type="text"
                            maxLength={48}
                            data-testid={`audio-cue-label-input-${layer.id}`}
                            value={cueDraftByLayer[layer.id] ?? ''}
                            onChange={(e) =>
                              setCueDraftByLayer((prev) => ({ ...prev, [layer.id]: e.target.value }))
                            }
                            onKeyDown={(e) => {
                              if (e.key !== 'Enter') return;
                              e.preventDefault();
                              const draft = (cueDraftByLayer[layer.id] ?? '').trim();
                              if (!draft) return;
                              const nextCues = upsertAudioCueMarker(meta.cueMarkers, {
                                frame: Math.max(0, Math.round(currentFrame)),
                                mouthShape: 'note',
                                label: draft,
                              });
                              updateMeta({ cueMarkers: nextCues });
                              setCueDraftByLayer((prev) => ({ ...prev, [layer.id]: '' }));
                            }}
                            placeholder={t.animation.audioCueLabelPlaceholder}
                            className="min-w-0 flex-1 rounded border border-neutral-700 bg-neutral-950 px-1.5 py-0.5 text-[11px] text-neutral-100 placeholder:text-neutral-500 focus:border-emerald-500 focus:outline-none"
                          />
                          <button
                            type="button"
                            data-testid={`audio-cue-add-btn-${layer.id}`}
                            disabled={!(cueDraftByLayer[layer.id] ?? '').trim()}
                            onClick={() => {
                              const draft = (cueDraftByLayer[layer.id] ?? '').trim();
                              if (!draft) return;
                              const nextCues = upsertAudioCueMarker(meta.cueMarkers, {
                                frame: Math.max(0, Math.round(currentFrame)),
                                mouthShape: 'note',
                                label: draft,
                              });
                              updateMeta({ cueMarkers: nextCues });
                              setCueDraftByLayer((prev) => ({ ...prev, [layer.id]: '' }));
                            }}
                            title={t.animation.audioCueAddAtFrame}
                            className="inline-flex shrink-0 items-center gap-1 rounded border border-emerald-600/60 bg-emerald-600/20 px-1.5 py-0.5 text-[10px] font-medium text-emerald-200 transition hover:bg-emerald-600/35 disabled:opacity-40"
                          >
                            <MessageSquarePlus className="h-3 w-3" />
                            <span>{t.animation.audioCueAddAtFrame}</span>
                          </button>
                        </div>
                      </>
                    )}

                    {(meta.cueMarkers?.length ?? 0) === 0 ? (
                      <div className="text-[10px] text-neutral-500">{t.animation.audioCueEmpty}</div>
                    ) : (
                      <div className="flex max-h-24 flex-wrap gap-1 overflow-y-auto pt-0.5">
                        {(meta.cueMarkers ?? []).map((cue) => (
                          <span
                            key={cue.id}
                            data-testid={`audio-cue-chip-${cue.id}`}
                            className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] ${
                              cue.frame === Math.round(currentFrame)
                                ? 'border-emerald-400/80 bg-emerald-950/70 text-emerald-100'
                                : 'border-neutral-700/80 bg-neutral-950/80 text-neutral-200'
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => onGoToFrame?.(cue.frame)}
                              title={t.animation.audioCueJumpHint.replace('{n}', String(cue.frame + 1))}
                              className="inline-flex items-center gap-1 text-left hover:text-emerald-300"
                            >
                              <span className="font-mono text-[9px] text-neutral-400">F{cue.frame + 1}</span>
                              <span className="max-w-[96px] truncate font-medium">
                                {formatAudioCueBadge(cue)}
                              </span>
                            </button>
                            {editable && (
                              <button
                                type="button"
                                data-testid={`audio-cue-del-${cue.id}`}
                                onClick={() =>
                                  updateMeta({ cueMarkers: removeAudioCueMarker(meta.cueMarkers, cue.id) })
                                }
                                aria-label={t.common.delete}
                                className="text-neutral-500 hover:text-rose-400"
                              >
                                <X className="h-2.5 w-2.5" />
                              </button>
                            )}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </ToolWindow>
  );
};
