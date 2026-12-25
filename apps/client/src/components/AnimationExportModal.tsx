import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Download,
  Film,
  FolderOutput,
  Images,
  LayoutGrid,
  Layers,
  Loader2,
  Music,
  Package,
  Clapperboard,
  Plus,
  Sparkles,
  Trash2,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  estimateMotionBlurExportMultiplier,
  formatSrt,
  formatVtt,
  isAudioLayer,
  isSubtitleLayer,
  normalizeAudioTrackMeta,
  normalizeSubtitleMeta,
  planExportAudioMix,
  type LayerModel,
} from '@atelier/shared';
import { drawSubtitlesOnCanvas } from '../engine/subtitleRenderer';
import { AtelierModal, modalButton } from './AtelierModal';
import { encodeApng, type ApngFrame } from '../engine/apngEncoder';
import { buildSpriteAtlas, planSpriteSheet } from '../engine/spriteSheet';
import { OverlayPresence } from './OverlayPresence';
import { useI18n } from '../context/I18nContext';
import { canvasBusyLock } from '../services/canvasBusyLock';
import { formatTimecode, type AnimationTrack, type TimecodeMode } from '../engine/AnimationEngine';
import type { AnimationInteropAssetMode } from '../engine/animationInteropBundle';
import {
  renderMixedAudioTrack,
  type AudioAssetSummary,
  type PlayableAudioTrackItem,
} from '../engine/AudioTrackEngine';
import {
  computeScaledExportDimensions,
  DEFAULT_LINE_COLOR_RULES,
  formatCelFileName,
  formatSequenceFileName,
  resolveExportFrameRange,
  resolveExportRegion,
  type CelExportFormat,
  type CelNamingMode,
  type ExportCropRect,
  type ExportRangeMode,
  type LineColorRule,
  type SequenceFrameMode,
} from '../engine/animationExport';
import {
  buildVideoRecorderCandidates,
  computeVideoExportDimensionsForResolution,
  getVideoExtensionFromBlob,
  isWebCodecsAudioEncoderAvailable,
  isWebCodecsVideoEncoderAvailable,
  resolveVideoBitrateBps,
  unwrapMediaRecorderError,
  type AudioMuxFallbackReason,
  type DesktopIntermediateFormat,
  type VideoBitratePreset,
  type VideoColorRange,
  type VideoColorSpaceTag,
  type VideoExportResolution,
} from '../engine/videoExport';
import { ExportFrameError, ExportQueueController, type ExportQueueSnapshot } from '../engine/exportQueue';
import { encodeStereoPcmToWav, type WavBitDepth } from '../engine/wavEncoder';
import type {
  AnimationCelExportPlan,
  AnimationExportPlan,
  AnimationExportPlanRequest,
  AnimationExportShot,
  AnimationExportScope,
} from './AnimationTimelineBar';

export type AnimationExportMode = 'mp4' | 'gif' | 'apng' | 'spritesheet' | 'sequence' | 'cels' | 'interop' | 'composite';

/** 合成腳本: what the workspace packs (layers as pictures + a script that builds the comps) */
export interface CompositeExportRequest {
  scope: 'canvas' | 'current' | 'film' | 'each';
  fullSequence: boolean;
  flattenFolders: boolean;
  clipMode: 'bake' | 'matte';
  signal: AbortSignal;
  onProgress: (done: number, total: number) => void;
}

interface DesktopExportFolderBridge {
  pickDirectory: (title?: string) => Promise<{ canceled: boolean; dirId?: string; dirPath?: string }>;
  writeFile: (dirId: string, fileName: string, data: Uint8Array) => Promise<{ ok: boolean; filePath?: string; error?: string }>;
  deleteFile?: (dirId: string, fileName: string) => Promise<{ ok: boolean; error?: string }>;
  closeDirectory: (dirId: string) => Promise<boolean>;
}

interface DesktopExportFileBridge {
  pickSavePath: (payload: { title?: string; defaultName: string; extension: string; filterName?: string }) => Promise<{
    canceled: boolean;
    fileId?: string;
    filePath?: string;
  }>;
}

interface FfmpegProbeInfo {
  available: boolean;
  path?: string;
  version?: string;
  encoders: { prores_ks: boolean; dnxhd: boolean; libvpx_vp9: boolean; png: boolean };
  error?: string;
}

interface DesktopFfmpegBridge {
  probe: (customPath?: string) => Promise<FfmpegProbeInfo>;
  pickExecutable: () => Promise<{ canceled: boolean; filePath?: string; probe?: FfmpegProbeInfo }>;
}

function getDesktopExportFolder(): DesktopExportFolderBridge | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as unknown as { atelierDesktop?: { exportFolder?: DesktopExportFolderBridge } })
    .atelierDesktop?.exportFolder;
}

function getDesktopExportFile(): DesktopExportFileBridge | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as unknown as { atelierDesktop?: { exportFile?: DesktopExportFileBridge } })
    .atelierDesktop?.exportFile;
}

function getDesktopFfmpeg(): DesktopFfmpegBridge | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as unknown as { atelierDesktop?: { ffmpeg?: DesktopFfmpegBridge } })
    .atelierDesktop?.ffmpeg;
}

export interface AnimationExportModalProps {
  open: boolean;
  onClose: () => void;
  tracks: AnimationTrack[];
  activeFolderId: string | null;
  fps: number;
  timelineLength: number;
  playbackRange: { start: number; end: number } | null;
  timecodeMode: TimecodeMode;
  canvasWidth: number;
  canvasHeight: number;
  /** Optional D3 camera crop rect (reserved for Phase E1; null = full canvas) */
  cameraCropRect?: ExportCropRect | null;
  /** Phase E1: active 2D camera frame output dimensions when a visible camera layer exists */
  cameraFrameSize?: { width: number; height: number } | null;
  planExport: (opts: AnimationExportPlanRequest) => AnimationExportPlan | null;
  /** 多鏡頭: the shots in strip order (export the current shot, the whole film, or each shot) */
  exportShots?: AnimationExportShot[];
  planCelExport?: (opts: { folderIds: string[] }) => AnimationCelExportPlan | null;
  /** Tells the painter what happens to 3D layers; false: do not export */
  confirmExport?: () => Promise<boolean>;
  /** 合成腳本: pack the layers for a compositing app (the workspace renders and saves the ZIP) */
  onExportComposite?: (req: CompositeExportRequest) => Promise<void>;
  /** Phase 6.1: Audio layers & local asset summaries for MP4/WebM audio mixing */
  audioLayers?: LayerModel[];
  audioAssetSummaries?: Record<string, AudioAssetSummary>;
  /** A2.4: Subtitle layers for burn-in or sidecar SRT/VTT export */
  subtitleLayers?: LayerModel[];
  /** A3.3: Full layer list for estimating motion-blur export cost multiplier */
  allLayers?: LayerModel[];
}

export const AnimationExportModal: React.FC<AnimationExportModalProps> = ({
  open,
  onClose,
  tracks,
  activeFolderId,
  fps,
  timelineLength,
  playbackRange,
  timecodeMode,
  canvasWidth,
  canvasHeight,
  cameraCropRect = null,
  cameraFrameSize = null,
  planExport,
  exportShots,
  planCelExport,
  confirmExport,
  onExportComposite,
  audioLayers = [],
  audioAssetSummaries = {},
  subtitleLayers = [],
  allLayers = [],
}) => {
  const { t, language } = useI18n();
  const folderBridge = getDesktopExportFolder();
  const fileBridge = getDesktopExportFile();
  const ffmpegBridge = getDesktopFfmpeg();
  const hasFolderBridge = Boolean(folderBridge);
  const webCodecsReady = useMemo(() => isWebCodecsVideoEncoderAvailable(), []);
  const audioEncoderReady = useMemo(() => isWebCodecsAudioEncoderAvailable(), []);
  const canRecord = typeof MediaRecorder !== 'undefined';
  const mp4Supported = useMemo(
    () =>
      webCodecsReady ||
      buildVideoRecorderCandidates(canvasWidth, canvasHeight, 'mp4').some((c) => c.extension === 'mp4'),
    [canvasWidth, canvasHeight, webCodecsReady]
  );

  const [mode, setMode] = useState<AnimationExportMode>('mp4');
  // A1 Sprite Sheet layout: 0 columns = square-ish grid
  const [spriteColumns, setSpriteColumns] = useState(0);
  const [spritePadding, setSpritePadding] = useState(2);
  const [videoContainer, setVideoContainer] = useState<'mp4' | 'webm' | 'mov-png'>('mp4');
  const [intermediateFormat, setIntermediateFormat] = useState<DesktopIntermediateFormat>('none');
  const [videoTransparent, setVideoTransparent] = useState<boolean>(false);
  const [bitratePreset, setBitratePreset] = useState<VideoBitratePreset>('high');
  const [customBitrateMbps, setCustomBitrateMbps] = useState<number>(24);
  const [colorSpaceTag, setColorSpaceTag] = useState<VideoColorSpaceTag>('rec709');
  const [colorRange, setColorRange] = useState<VideoColorRange>('limited');
  const [includeAudio, setIncludeAudio] = useState<boolean>(true);
  const [videoResolution, setVideoResolution] = useState<VideoExportResolution>('4k');
  const [seqIncludeWav, setSeqIncludeWav] = useState<boolean>(true);
  const [seqWavBitDepth, setSeqWavBitDepth] = useState<WavBitDepth>(16);
  const [ffmpegProbe, setFfmpegProbe] = useState<FfmpegProbeInfo | null>(null);
  const [ffmpegCustomPath, setFfmpegCustomPath] = useState<string>(() => {
    try { return globalThis.localStorage?.getItem('atelier_ffmpeg_custom_path') ?? ''; } catch { return ''; }
  });
  const [ffmpegProbing, setFfmpegProbing] = useState(false);
  const queueRef = useRef<ExportQueueController | null>(null);
  if (!queueRef.current) queueRef.current = new ExportQueueController();
  const [queueSnap, setQueueSnap] = useState<ExportQueueSnapshot>(() => queueRef.current!.getSnapshot());
  const [scope, setScope] = useState<AnimationExportScope>('folder');
  /** 多鏡頭: the current shot (the usual options), the whole film as one file, or one file per shot */
  const [shotScope, setShotScope] = useState<'current' | 'film' | 'each'>('current');
  const [compositeFullSequence, setCompositeFullSequence] = useState(false);
  const [compositeFlatten, setCompositeFlatten] = useState(false);
  const [compositeKeepClips, setCompositeKeepClips] = useState(false);
  const [useCameraFrame, setUseCameraFrame] = useState<boolean>(Boolean(cameraFrameSize));
  const [rangeMode, setRangeMode] = useState<ExportRangeMode>('all');
  const [customStartText, setCustomStartText] = useState('1');
  const [customEndText, setCustomEndText] = useState('1');

  // D1 Sequence options
  const [seqDestination, setSeqDestination] = useState<'zip' | 'folder'>(() => (hasFolderBridge ? 'folder' : 'zip'));
  const [seqPrefix, setSeqPrefix] = useState('frame');
  const [seqSuffix, setSeqSuffix] = useState('');
  const [seqSeparator, setSeqSeparator] = useState('_');
  const [seqStartNum, setSeqStartNum] = useState(1);
  const [seqZeroPad, setSeqZeroPad] = useState(4);
  const [seqTransparent, setSeqTransparent] = useState(true);
  /** GIF: keep the see-through background instead of white */
  const [gifTransparent, setGifTransparent] = useState(false);
  const [burnSubtitles, setBurnSubtitles] = useState(true);
  const [subtitleSidecar, setSubtitleSidecar] = useState<'none' | 'srt' | 'vtt'>('none');
  const [disableMotionBlurExport, setDisableMotionBlurExport] = useState(false);
  const [overrideMotionBlurSamples, setOverrideMotionBlurSamples] = useState<number>(0);
  const [seqFrameMode, setSeqFrameMode] = useState<SequenceFrameMode>('every-frame');
  const [sizeMode, setSizeMode] = useState<'original' | 'scale'>('original');
  const [scalePercent, setScalePercent] = useState(100);

  // D4 Per-cel options
  const [celDestination, setCelDestination] = useState<'zip' | 'folder'>(() => (hasFolderBridge ? 'folder' : 'zip'));
  const [selectedFolderIds, setSelectedFolderIds] = useState<string[]>([]);
  const [celNamingMode, setCelNamingMode] = useState<CelNamingMode>('folder-cel');
  const [celPrefix, setCelPrefix] = useState('');
  const [celSuffix, setCelSuffix] = useState('');
  const [celSeparator, setCelSeparator] = useState('_');
  const [celFormat, setCelFormat] = useState<CelExportFormat>('png');
  const [celTgaBpp, setCelTgaBpp] = useState<24 | 32>(24);
  const [celTransparent, setCelTransparent] = useState(true);
  const [interopAssetMode, setInteropAssetMode] = useState<AnimationInteropAssetMode>('both');
  const [interopTransparent, setInteropTransparent] = useState(true);
  const [binarizeEnabled, setBinarizeEnabled] = useState(false);
  const [binarizeBg, setBinarizeBg] = useState<'white' | 'transparent'>('white');
  const [lineRules, setLineRules] = useState<LineColorRule[]>(() => DEFAULT_LINE_COLOR_RULES.map((r) => ({ ...r })));

  // Progress / feedback / abort
  const [progressText, setProgressText] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  // Persists multi-shot queue directory handle & collected blobs across pause/resume/retry cycles
  const queueDirIdRef = useRef<string | null>(null);
  const queueCollectedRef = useRef<Array<{ name: string; blob: Blob }>>([]);

  // Subscribe to multi-shot export queue snapshots
  useEffect(() => queueRef.current?.subscribe(setQueueSnap), []);

  // Release any held queue directory session when modal closes or unmounts
  useEffect(() => {
    if (!open && queueDirIdRef.current && folderBridge) {
      const id = queueDirIdRef.current;
      queueDirIdRef.current = null;
      void folderBridge.closeDirectory(id).catch(() => {});
    }
  }, [open, folderBridge]);

  useEffect(() => () => {
    if (queueDirIdRef.current && folderBridge) {
      const id = queueDirIdRef.current;
      queueDirIdRef.current = null;
      void folderBridge.closeDirectory(id).catch(() => {});
    }
  }, [folderBridge]);

  // Auto-probe system FFmpeg when desktop export modal opens (Option B: zero bundled binaries)
  const runFfmpegProbe = async (overridePath?: string) => {
    if (!ffmpegBridge) return;
    setFfmpegProbing(true);
    try {
      const target = (overridePath ?? ffmpegCustomPath).trim() || undefined;
      const res = await ffmpegBridge.probe(target);
      setFfmpegProbe(res);
    } catch {
      setFfmpegProbe({
        available: false,
        encoders: { prores_ks: false, dnxhd: false, libvpx_vp9: false, png: false },
      });
    } finally {
      setFfmpegProbing(false);
    }
  };

  useEffect(() => {
    if (open && ffmpegBridge && ffmpegProbe === null) {
      void runFfmpegProbe();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, ffmpegBridge]);

  // Sync defaults when opening modal
  useEffect(() => {
    if (!open) return;
    setStatusNotice(null);
    setUseCameraFrame(Boolean(cameraFrameSize));
    const len = Math.max(1, timelineLength);
    setCustomStartText(formatTimecode(playbackRange?.start ?? 0, fps, timecodeMode));
    setCustomEndText(formatTimecode(playbackRange?.end ?? len - 1, fps, timecodeMode));
    if (selectedFolderIds.length === 0 || !selectedFolderIds.some((id) => tracks.some((tr) => tr.folderId === id))) {
      setSelectedFolderIds(activeFolderId ? [activeFolderId] : tracks.map((tr) => tr.folderId));
    }
  }, [open, activeFolderId, tracks, timelineLength, playbackRange, fps, timecodeMode, cameraFrameSize]);

  const activeTrack = tracks.find((tr) => tr.folderId === activeFolderId) ?? tracks[0];
  const isCelAssetExport = mode === 'cels' || mode === 'interop';
  const isComposite = mode === 'composite';
  const applyingCamera = Boolean(cameraFrameSize) && useCameraFrame && !isCelAssetExport;
  const exportRegion = useMemo(
    () =>
      applyingCamera && cameraFrameSize
        ? { x: 0, y: 0, width: cameraFrameSize.width, height: cameraFrameSize.height }
        : resolveExportRegion(canvasWidth, canvasHeight, cameraCropRect),
    [applyingCamera, cameraFrameSize, canvasWidth, canvasHeight, cameraCropRect]
  );

  const scaledDims = useMemo(
    () =>
      sizeMode === 'scale'
        ? computeScaledExportDimensions(exportRegion.width, exportRegion.height, { scalePercent })
        : { width: exportRegion.width, height: exportRegion.height },
    [exportRegion.width, exportRegion.height, sizeMode, scalePercent]
  );

  const resolvedRange = useMemo(
    () =>
      resolveExportFrameRange(Math.max(1, timelineLength), {
        mode: rangeMode,
        playbackRange,
        customStartText,
        customEndText,
        fps,
      }),
    [timelineLength, rangeMode, playbackRange, customStartText, customEndText, fps]
  );

  const motionBlurEstimate = useMemo(() => {
    if (!allLayers.length) return null;
    const hasAny = allLayers.some((l) => l.meta?.motionBlur?.enabled || l.meta?.motionBlur?.ghosting?.enabled);
    if (!hasAny) return null;
    return estimateMotionBlurExportMultiplier(
      allLayers,
      resolvedRange.start,
      resolvedRange.end,
      canvasWidth,
      canvasHeight,
      overrideMotionBlurSamples > 0 ? overrideMotionBlurSamples : undefined
    );
  }, [allLayers, resolvedRange.start, resolvedRange.end, canvasWidth, canvasHeight, overrideMotionBlurSamples]);

  const seqPreviewName = useMemo(
    () =>
      formatSequenceFileName(0, {
        prefix: seqPrefix,
        suffix: seqSuffix,
        separator: seqSeparator,
        startNumber: seqStartNum,
        zeroPad: seqZeroPad,
        extension: 'png',
      }),
    [seqPrefix, seqSuffix, seqSeparator, seqStartNum, seqZeroPad]
  );

  const firstSelectedTrack = tracks.find((tr) => selectedFolderIds.includes(tr.folderId)) ?? activeTrack;
  const firstSelectedCel = firstSelectedTrack?.entries.find((e) => e.ref === undefined);
  const celPreviewName = useMemo(
    () =>
      formatCelFileName(
        firstSelectedTrack?.name ?? 'Folder',
        firstSelectedCel?.label ?? '1',
        {
          mode: celNamingMode,
          prefix: celPrefix,
          suffix: celSuffix,
          separator: celSeparator,
          extension: celFormat,
        }
      ),
    [firstSelectedTrack?.name, firstSelectedCel?.label, celNamingMode, celPrefix, celSuffix, celSeparator, celFormat]
  );

  const selectedTracks = useMemo(
    () => tracks.filter(track => selectedFolderIds.includes(track.folderId)),
    [tracks, selectedFolderIds],
  );
  const selectedCelCount = useMemo(
    () => selectedTracks.reduce((count, track) => count + track.entries.filter(entry => entry.ref === undefined).length, 0),
    [selectedTracks],
  );

  const celFormatForcesWhite = celFormat === 'bmp' || (celFormat === 'tga' && celTgaBpp === 24);
  const busy = progressText !== null;

  const canExportNow = (() => {
    if (busy) return false;
    if (mode === 'mp4') return (webCodecsReady || canRecord) && resolvedRange.valid;
    if (mode === 'gif' || mode === 'apng' || mode === 'spritesheet' || mode === 'sequence') return resolvedRange.valid;
    if (isCelAssetExport) return Boolean(planCelExport) && selectedCelCount > 0;
    if (isComposite) return Boolean(onExportComposite);
    return false;
  })();

  const toggleFolderSelection = (folderId: string) => {
    setSelectedFolderIds((prev) =>
      prev.includes(folderId) ? prev.filter((id) => id !== folderId) : [...prev, folderId]
    );
  };

  const addCustomLineRule = () => {
    if (lineRules.length >= 8) return;
    setLineRules((prev) => [
      ...prev,
      { id: `custom_${Date.now()}`, hex: '#FF00FF', enabled: true, threshold: 160 },
    ]);
  };

  const videoSupportsAlpha =
    intermediateFormat === 'prores-4444' ||
    (intermediateFormat === 'none' && (videoContainer === 'webm' || videoContainer === 'mov-png'));

  const handleStopExport = () => {
    abortRef.current?.abort();
    queueRef.current?.cancel();
  };

  const handleRunExport = async (queueAction: 'fresh' | 'resume' | 'retry' = 'fresh') => {
    if (!canExportNow) return;
    if (queueAction === 'fresh' && confirmExport && !await confirmExport()) return;
    setStatusNotice(null);
    const controller = new AbortController();
    abortRef.current = controller;

    let keepDirOpen = false;
    let pickedDirId: string | null = queueAction === 'fresh' ? null : queueDirIdRef.current;
    if (queueAction === 'fresh' && queueDirIdRef.current && folderBridge) {
      const staleId = queueDirIdRef.current;
      queueDirIdRef.current = null;
      void folderBridge.closeDirectory(staleId).catch(() => {});
    }
    const ensureFolderWriter = async (dest: 'zip' | 'folder') => {
      if (dest !== 'folder' || !folderBridge) return undefined;
      if (pickedDirId) {
        const dirId = pickedDirId;
        return async (fileName: string, data: Uint8Array) => {
          const res = await folderBridge.writeFile(dirId, fileName, data);
          if (!res.ok) throw new Error(res.error || 'Write failed');
        };
      }
      const pick = await folderBridge.pickDirectory(t.animation.exportPickFolder);
      if (pick.canceled || !pick.dirId) return null;
      pickedDirId = pick.dirId;
      return async (fileName: string, data: Uint8Array) => {
        const res = await folderBridge.writeFile(pick.dirId!, fileName, data);
        if (!res.ok) throw new Error(res.error || 'Write failed');
      };
    };

    const cleanupFolderFile = async (fileName: string) => {
      if (!pickedDirId || !folderBridge?.deleteFile) return;
      await folderBridge.deleteFile(pickedDirId, fileName).catch(() => {});
    };

    const exportBusy = canvasBusyLock.acquire({
      reason: 'export-critical',
      messageKey: 'exportAnimation',
      progress: 0,
      timeoutMs: 120_000,
      onCancel: () => controller.abort(),
    });

    try {
      setProgressText(t.animation.preparing);
      const { ExportEngine } = await import('../engine/ExportEngine');

      if (mode === 'composite' && onExportComposite) {
        await onExportComposite({
          scope: exportShots?.length ? shotScope : 'canvas',
          fullSequence: compositeFullSequence,
          flattenFolders: compositeFlatten,
          clipMode: compositeKeepClips ? 'matte' : 'bake',
          signal: controller.signal,
          onProgress: (cur, tot) => {
            exportBusy.update({ progress: Math.round((cur / Math.max(1, tot)) * 100), detail: `${cur}/${tot}` });
            setProgressText(t.animation.renderingFrame.replace('{current}', String(cur)).replace('{total}', String(tot)));
          },
        });
        onClose();
        return;
      }

      // 多鏡頭: the whole film or one file per shot (each shot's files are put in one ZIP)
      const multiShot = shotScope !== 'current' && Boolean(exportShots?.length);
      const eachShots = shotScope === 'each' && exportShots?.length ? exportShots.filter((sh) => !sh.disabled) : null;
      let run: AnimationExportShot | null = null;
      if (queueAction === 'fresh') queueCollectedRef.current = [];
      const collected = queueCollectedRef.current;
      const fileSafe = (name: string) => name.replace(/[\\/:*?"<>|\s]+/g, '_').replace(/^_+|_+$/g, '') || 'shot';
      const planFor = (req: AnimationExportPlanRequest) => planExport({
        ...req,
        ...(shotScope === 'film' && multiShot ? { film: true } : {}),
        ...(run ? { shotId: run.id } : {}),
        ...(disableMotionBlurExport ? { disableMotionBlur: true } : {}),
        ...(overrideMotionBlurSamples > 0 ? { motionBlurSamples: overrideMotionBlurSamples } : {}),
      });
      const deliver = (blob: Blob, name: string) => {
        if (eachShots) collected.push({ name: run ? `${fileSafe(run.label)}_${name}` : name, blob });
        else ExportEngine.downloadBlob(blob, name);
      };
      const finish = () => {
        if (!eachShots) onClose();
      };
      const runOne = async (
        jobSignal: AbortSignal = controller.signal,
        onJobProgress?: (cur: number, tot: number) => void,
      ): Promise<string | undefined> => {
        if (mode === 'apng' || mode === 'spritesheet') {
          // Transparent frames: APNG keeps full alpha, a sprite sheet is cut out by game engines
          const plan = planFor({
            scope,
            useRange: rangeMode === 'playback',
            range: { start: resolvedRange.start, end: resolvedRange.end },
            transparent: true,
            useCamera: applyingCamera,
          });
          if (!plan || plan.segments.length === 0) {
            setStatusNotice({ kind: 'error', text: t.animation.noFramesToExport });
            return;
          }
          try {
            const crop = applyingCamera ? null : cameraCropRect;
            const region = crop ?? { x: 0, y: 0, width: plan.width, height: plan.height };
            const total = plan.segments.length;
            const sheet = mode === 'spritesheet'
              ? planSpriteSheet(total, region.width, region.height, { columns: spriteColumns, padding: spritePadding })
              : null;
            const out = document.createElement('canvas');
            out.width = sheet ? sheet.sheetWidth : region.width;
            out.height = sheet ? sheet.sheetHeight : region.height;
            const octx = out.getContext('2d', { willReadFrequently: !sheet })!;
            const apngFrames: ApngFrame[] = [];
            for (let i = 0; i < total; i++) {
              if (controller.signal.aborted) throw new DOMException('aborted', 'AbortError');
              exportBusy.update({ progress: Math.round(((i + 1) / total) * 100), detail: `${i + 1}/${total}` });
              setProgressText(t.animation.renderingFrame.replace('{current}', String(i + 1)).replace('{total}', String(total)));
              await new Promise((r) => setTimeout(r, 0));
              const frame = await plan.render(plan.segments[i].time);
              if (sheet) {
                const r = sheet.rects[i];
                octx.imageSmoothingQuality = 'high';
                octx.drawImage(frame, region.x, region.y, region.width, region.height, r.x, r.y, r.w, r.h);
              } else {
                octx.clearRect(0, 0, out.width, out.height);
                octx.drawImage(frame, region.x, region.y, region.width, region.height, 0, 0, region.width, region.height);
                apngFrames.push({
                  rgba: octx.getImageData(0, 0, out.width, out.height).data.slice(),
                  delayMs: (Math.max(1, plan.segments[i].hold) * 1000) / Math.max(1, fps),
                });
              }
            }
            setProgressText(t.studioPlus.encoding);
            const stamp = Date.now();
            if (sheet) {
              const png = await new Promise<Blob>((resolve, reject) => out.toBlob((b) => (b ? resolve(b) : reject(new Error('png encode failed'))), 'image/png'));
              const imageName = `spritesheet_${stamp}.png`;
              const atlas = buildSpriteAtlas(sheet, plan.segments.map((s) => s.hold), fps, imageName);
              const { default: JSZip } = await import('jszip');
              const zip = new JSZip();
              zip.file(imageName, png);
              zip.file(`spritesheet_${stamp}.json`, JSON.stringify(atlas, null, 2));
              deliver(await zip.generateAsync({ type: 'blob' }), `spritesheet_${stamp}.zip`);
            } else {
              const bytes = await encodeApng(apngFrames, out.width, out.height);
              deliver(new Blob([bytes as BlobPart], { type: 'image/apng' }), `animation_${stamp}.png`);
            }
            finish();
          } finally {
            plan.done();
          }
          return;
        }

        if (mode === 'mp4' || mode === 'gif') {
          const wantsAlpha =
            (mode === 'gif' && gifTransparent) ||
            (mode === 'mp4' && videoSupportsAlpha && videoTransparent);
          const plan = planFor({
            scope,
            useRange: rangeMode === 'playback',
            range: { start: resolvedRange.start, end: resolvedRange.end },
            transparent: wantsAlpha,
            useCamera: applyingCamera,
          });
          if (!plan || plan.segments.length === 0) {
            setStatusNotice({ kind: 'error', text: t.animation.noFramesToExport });
            return;
          }
          try {
            const total = plan.segments.length;
            const visibleSubs = subtitleLayers
              .filter((l) => isSubtitleLayer(l) && l.isVisible !== false)
              .map((l) => normalizeSubtitleMeta(l.meta?.subtitle));
            const next = async (i: number) => {
              onJobProgress?.(i + 1, total);
              exportBusy.update({
                progress: Math.round(((i + 1) / Math.max(1, total)) * 100),
                detail: `${i + 1}/${total}`,
              });
              setProgressText(
                t.animation.renderingFrame.replace('{current}', String(i + 1)).replace('{total}', String(total))
              );
              await new Promise((r) => setTimeout(r, 0));
              const frameCanvas = await plan.render(plan.segments[i].time);
              if (burnSubtitles && visibleSubs.length > 0) {
                const ctx = frameCanvas.getContext('2d');
                if (ctx) {
                  for (const sub of visibleSubs) {
                    drawSubtitlesOnCanvas(ctx, sub.cues, plan.segments[i].time, sub.style, frameCanvas.width, frameCanvas.height);
                  }
                }
              }
              return { canvas: frameCanvas, hold: plan.segments[i].hold };
            };
            const emitSubtitleSidecar = () => {
              if (subtitleSidecar === 'none' || visibleSubs.length === 0) return;
              const mergedCues = visibleSubs.flatMap((s) => s.cues);
              if (mergedCues.length === 0) return;
              const text = subtitleSidecar === 'srt'
                ? formatSrt(mergedCues, fps, -resolvedRange.start)
                : formatVtt(mergedCues, fps, -resolvedRange.start);
              const mime = subtitleSidecar === 'srt' ? 'application/x-subrip;charset=utf-8' : 'text/vtt;charset=utf-8';
              deliver(new Blob(['\uFEFF' + text], { type: mime }), `subtitles_${Date.now()}.${subtitleSidecar}`);
            };
            let blob: Blob;
            const effectiveCrop = applyingCamera ? null : cameraCropRect;
            if (mode === 'gif') {
              blob = await ExportEngine.exportGifAnimation(next, total, plan.width, plan.height, fps, {
                signal: jobSignal,
                cropRegion: effectiveCrop,
                transparent: gifTransparent,
              });
            } else {
              const playableAudioTracks: PlayableAudioTrackItem[] = audioLayers
                .filter((layer) => isAudioLayer(layer) && layer.isVisible)
                .map((layer) => ({
                  layerId: layer.id,
                  meta: normalizeAudioTrackMeta(layer.meta?.audio),
                }));
              const audioMix =
                includeAudio && !multiShot && playableAudioTracks.length > 0
                  ? await renderMixedAudioTrack(
                      playableAudioTracks,
                      resolvedRange.start,
                      resolvedRange.end,
                      fps,
                      48000
                    )
                  : null;
              const targetDims = computeVideoExportDimensionsForResolution(
                exportRegion.width,
                exportRegion.height,
                videoResolution,
              );
              const videoOpts = {
                signal: jobSignal,
                cropRegion: effectiveCrop,
                transparent: wantsAlpha,
                bitratePreset,
                customBitrateMbps,
                colorSpaceTag,
                colorRange,
                intermediateFormat,
                includeAudio,
                audioMix,
              };

              // Option B: System FFmpeg intermediate export (ProRes 422 HQ / ProRes 4444 / DNxHR HQX)
              if (
                intermediateFormat !== 'none' &&
                intermediateFormat !== 'mov-png-rgba' &&
                ffmpegBridge &&
                ffmpegProbe?.available &&
                ffmpegProbe.path
              ) {
                const defaultName = run
                  ? `${fileSafe(run.label)}_${intermediateFormat}_${Date.now()}.mov`
                  : `animation_${intermediateFormat}_${Date.now()}.mov`;
                let destination: { fileId: string } | { dirId: string; fileName: string } | null = null;
                if (eachShots) {
                  if (!pickedDirId && folderBridge) {
                    const pick = await folderBridge.pickDirectory(t.animation.exportPickFolder);
                    if (pick.canceled || !pick.dirId) return undefined;
                    pickedDirId = pick.dirId;
                  }
                  if (pickedDirId) destination = { dirId: pickedDirId, fileName: defaultName };
                } else if (fileBridge) {
                  const picked = await fileBridge.pickSavePath({
                    title: t.animation.exportModalTitle,
                    defaultName,
                    extension: 'mov',
                    filterName: 'QuickTime MOV',
                  });
                  if (picked.canceled || !picked.fileId) return undefined;
                  destination = { fileId: picked.fileId };
                }
                if (!destination) throw new Error('Desktop save dialog is unavailable');
                await ExportEngine.exportFfmpegIntermediateAnimation({
                  exePath: ffmpegProbe.path,
                  format: intermediateFormat,
                  destination,
                  nextFrame: next,
                  frameCount: total,
                  width: plan.width,
                  height: plan.height,
                  targetWidth: targetDims.width,
                  targetHeight: targetDims.height,
                  fps,
                  options: videoOpts,
                });
                emitSubtitleSidecar();
                if (!eachShots) {
                  setStatusNotice({ kind: 'success', text: t.animation.exportFolderDone.replace('{count}', '1') });
                }
                return defaultName;
              }

              // Pure-TS lossless PNG-in-MOV (alpha + optional PCM audio)
              if (videoContainer === 'mov-png' || intermediateFormat === 'mov-png-rgba') {
                blob = await ExportEngine.exportMovPngAnimation(
                  next,
                  total,
                  plan.width,
                  plan.height,
                  fps,
                  {
                    ...videoOpts,
                    targetWidth: targetDims.width,
                    targetHeight: targetDims.height,
                    onProgress: ({ currentFrame, totalFrames }) => {
                      setProgressText(
                        t.animation.exportEncodingFrame
                          .replace('{current}', String(currentFrame))
                          .replace('{total}', String(totalFrames))
                      );
                    },
                  },
                );
                const outName = `animation_${Date.now()}.mov`;
                deliver(blob, outName);
                emitSubtitleSidecar();
                finish();
                return outName;
              }

              const audioFallbackRef: { reason: AudioMuxFallbackReason } = { reason: 'none' };
              blob = await ExportEngine.exportVideoAnimation(
                next,
                total,
                plan.width,
                plan.height,
                fps,
                videoContainer,
                videoResolution,
                {
                  ...videoOpts,
                  onAudioFallback: (reason) => {
                    audioFallbackRef.reason = reason;
                  },
                  onProgress: ({ currentFrame, totalFrames }) => {
                    setProgressText(
                      t.animation.exportEncodingFrame
                        .replace('{current}', String(currentFrame))
                        .replace('{total}', String(totalFrames))
                    );
                  },
                }
              );
              const ext = getVideoExtensionFromBlob(blob, videoContainer);
              const outName = `animation_${Date.now()}.${ext}`;
              deliver(blob, outName);
              emitSubtitleSidecar();
              if (
                includeAudio &&
                audioMix &&
                audioMix.mixedTrackCount > 0 &&
                (audioFallbackRef.reason === 'encoder-unsupported' || audioFallbackRef.reason === 'encode-failed')
              ) {
                setStatusNotice({
                  kind: 'success',
                  text:
                    audioFallbackRef.reason === 'encoder-unsupported'
                      ? t.animation.exportAudioEncoderUnsupported
                      : t.animation.exportAudioMixFallback,
                });
              } else {
                finish();
              }
              return outName;
            }
            const ext = 'gif';
            const outName = `animation_${Date.now()}.${ext}`;
            deliver(blob, outName);
            emitSubtitleSidecar();
            finish();
            return outName;
          } finally {
            plan.done();
          }
        }

        if (mode === 'sequence') {
          const writer = await ensureFolderWriter(seqDestination);
          if (writer === null) return undefined; // User cancelled directory picker
          const plan = planFor({
            scope,
            useRange: rangeMode === 'playback',
            range: { start: resolvedRange.start, end: resolvedRange.end },
            transparent: seqTransparent,
            useCamera: applyingCamera,
          });
          if (!plan || plan.segments.length === 0) {
            setStatusNotice({ kind: 'error', text: t.animation.noFramesToExport });
            return undefined;
          }
          try {
            let audioWav: { fileName: string; bytes: Uint8Array } | null = null;
            if (seqIncludeWav && !multiShot) {
              const playableAudioTracks: PlayableAudioTrackItem[] = audioLayers
                .filter((layer) => isAudioLayer(layer) && layer.isVisible)
                .map((layer) => ({
                  layerId: layer.id,
                  meta: normalizeAudioTrackMeta(layer.meta?.audio),
                }));
              if (playableAudioTracks.length > 0) {
                const audioMix = await renderMixedAudioTrack(
                  playableAudioTracks,
                  resolvedRange.start,
                  resolvedRange.end,
                  fps,
                  48000,
                );
                if (audioMix && audioMix.mixedTrackCount > 0 && audioMix.frameCount > 0) {
                  const totalTicks = plan.segments.reduce((s, seg) => s + Math.max(1, Math.floor(seg.hold) || 1), 0);
                  const wavBytes = encodeStereoPcmToWav(audioMix.left, audioMix.right, audioMix.sampleRate, {
                    bitDepth: seqWavBitDepth,
                    targetDurationSec: totalTicks / Math.max(1, fps),
                  });
                  const base = run ? `${fileSafe(run.label)}_${seqPrefix || 'sequence'}` : (seqPrefix || 'sequence');
                  audioWav = { fileName: `${base}_audio.wav`, bytes: wavBytes };
                }
              }
            }
            const res = await ExportEngine.exportImageSequence({
              segments: plan.segments,
              renderFrame: (time) => plan.render(time),
              srcWidth: plan.width,
              srcHeight: plan.height,
              targetWidth: scaledDims.width,
              targetHeight: scaledDims.height,
              cropRegion: applyingCamera ? null : cameraCropRect,
              transparent: seqTransparent,
              bgColor: plan.bgColor,
              frameMode: seqFrameMode,
              naming: {
                prefix: run ? `${fileSafe(run.label)}_${seqPrefix}` : seqPrefix,
                suffix: seqSuffix,
                separator: seqSeparator,
                startNumber: seqStartNum,
                zeroPad: seqZeroPad,
                extension: 'png',
              },
              signal: jobSignal,
              audioWav,
              onCleanupWrittenFile: writer ? cleanupFolderFile : undefined,
              onProgress: (cur, tot) => {
                onJobProgress?.(cur, tot);
                exportBusy.update({
                  progress: Math.round((cur / Math.max(1, tot)) * 100),
                  detail: `${cur}/${tot}`,
                });
                setProgressText(
                  t.animation.renderingFrame.replace('{current}', String(cur)).replace('{total}', String(tot))
                );
              },
              onWriteFile: writer,
            });
            if (res.blob) {
              const zipName = `${seqPrefix || 'sequence'}_${Date.now()}.zip`;
              deliver(res.blob, zipName);
              finish();
              return zipName;
            }
            setStatusNotice({
              kind: 'success',
              text: t.animation.exportFolderDone.replace('{count}', String(res.fileCount)),
            });
            return `${res.fileCount} files`;
          } finally {
            plan.done();
          }
        }
        return undefined;
      };
      if (mode === 'apng' || mode === 'spritesheet' || mode === 'mp4' || mode === 'gif' || mode === 'sequence') {
        if (eachShots && eachShots.length > 0 && queueRef.current) {
          const queue = queueRef.current;
          if (queueAction === 'fresh') {
            queue.enqueue(
              eachShots.map((sh) => ({
                id: `shot-${sh.id}`,
                shotId: sh.id,
                shotName: sh.label,
                totalFrames: Math.max(1, resolvedRange.frameCount),
              })),
              true,
            );
          } else if (queueAction === 'resume') {
            queue.resume();
          }
          const shotById = new Map(eachShots.map((sh) => [sh.id, sh]));
          const finalSnap = await queue.start(async (job, ctx) => {
            run = shotById.get(job.shotId) ?? null;
            if (!run) throw new ExportFrameError(`Shot not found: ${job.shotName}`, 0, job.shotId);
            if (ctx.isPauseRequested()) return { paused: true };
            const outputName = await runOne(ctx.signal, ctx.onProgress);
            return { outputName, paused: ctx.isPauseRequested() };
          });
          if (finalSnap.failedCount > 0 || finalSnap.paused) {
            if (pickedDirId) {
              queueDirIdRef.current = pickedDirId;
              keepDirOpen = true;
            }
          }
          if (finalSnap.failedCount > 0) {
            const firstFail = finalSnap.jobs.find((j) => j.status === 'failed');
            setStatusNotice({
              kind: 'error',
              text: firstFail?.failedFrameIndex
                ? `${firstFail.shotName}: ${t.animation.exportQueueFailedFrame.replace('{frame}', String(firstFail.failedFrameIndex))} — ${firstFail.errorMessage ?? ''}`
                : `${t.animation.exportFailed}: ${firstFail?.errorMessage ?? ''}`,
            });
            return;
          }
          if (finalSnap.paused) return;
          if (finalSnap.jobs.some((j) => j.status === 'cancelled')) return;
        } else {
          run = null;
          await runOne(controller.signal);
        }
        queueCollectedRef.current = [];
        queueDirIdRef.current = null;
        if (eachShots && collected.length) {
          const { default: JSZip } = await import('jszip');
          const zip = new JSZip();
          for (const item of collected) {
            if (/\.zip$/i.test(item.name)) {
              const inner = await JSZip.loadAsync(await item.blob.arrayBuffer());
              const dir = item.name.replace(/\.zip$/i, '');
              for (const [path, file] of Object.entries(inner.files)) {
                if (!file.dir) zip.file(`${dir}/${path}`, await file.async('uint8array'));
              }
            } else {
              zip.file(item.name, item.blob);
            }
          }
          ExportEngine.downloadBlob(await zip.generateAsync({ type: 'blob' }), `shots_${Date.now()}.zip`);
          onClose();
        } else if (eachShots && pickedDirId) {
          setStatusNotice({ kind: 'success', text: t.animation.exportFolderDone.replace('{count}', String(eachShots.length)) });
        }
        return;
      }

      if (mode === 'interop') {
        const plan = planCelExport?.({ folderIds: selectedFolderIds });
        if (!plan || plan.items.length === 0) {
          setStatusNotice({ kind: 'error', text: t.animation.exportNoCels });
          return;
        }
        try {
          const res = await ExportEngine.exportAnimationInteropBundle({
            tracks: selectedTracks,
            totalFrames: timelineLength,
            fps,
            items: plan.items,
            renderCel: plan.renderCel,
            srcWidth: plan.width,
            srcHeight: plan.height,
            targetWidth: scaledDims.width,
            targetHeight: scaledDims.height,
            cropRegion: cameraCropRect,
            transparentBackground: interopTransparent,
            assetMode: interopAssetMode,
            projectName: plan.projectName,
            locale: language,
            signal: controller.signal,
            onProgress: (cur, tot) => {
              exportBusy.update({ progress: Math.round((cur / tot) * 100), detail: `${cur}/${tot}` });
              setProgressText(t.animation.renderingFrame.replace('{current}', String(cur)).replace('{total}', String(tot)));
            },
          });
          if (!res.blob) throw new Error('ZIP download is unavailable');
          ExportEngine.downloadBlob(res.blob, res.fileName);
          onClose();
        } finally {
          plan.done();
        }
        return;
      }

      if (mode === 'cels') {
        if (!planCelExport) return;
        const writer = await ensureFolderWriter(celDestination);
        if (writer === null) return;
        const plan = planCelExport({ folderIds: selectedFolderIds });
        if (!plan || plan.items.length === 0) {
          setStatusNotice({ kind: 'error', text: t.animation.exportNoCels });
          return;
        }
        try {
          const res = await ExportEngine.exportAnimationCels({
            items: plan.items,
            renderCel: (celId) => plan.renderCel(celId),
            srcWidth: plan.width,
            srcHeight: plan.height,
            targetWidth: scaledDims.width,
            targetHeight: scaledDims.height,
            cropRegion: cameraCropRect,
            format: celFormat,
            tgaBitsPerPixel: celFormat === 'tga' ? celTgaBpp : undefined,
            transparentBackground: celFormatForcesWhite ? false : celTransparent,
            binarize: {
              enabled: binarizeEnabled,
              rules: lineRules,
              background: celFormatForcesWhite ? 'white' : binarizeBg,
            },
            naming: {
              mode: celNamingMode,
              prefix: celPrefix,
              suffix: celSuffix,
              separator: celSeparator,
              extension: celFormat,
            },
            signal: controller.signal,
            onProgress: (cur, tot) => {
              exportBusy.update({
                progress: Math.round((cur / Math.max(1, tot)) * 100),
                detail: `${cur}/${tot}`,
              });
              setProgressText(
                t.animation.renderingFrame.replace('{current}', String(cur)).replace('{total}', String(tot))
              );
            },
            onWriteFile: writer,
          });
          if (res.blob) {
            ExportEngine.downloadBlob(res.blob, `cels_${Date.now()}.zip`);
            onClose();
          } else {
            setStatusNotice({
              kind: 'success',
              text: t.animation.exportFolderDone.replace('{count}', String(res.fileCount)),
            });
          }
        } finally {
          plan.done();
        }
      }
    } catch (err) {
      const isAbort =
        (err instanceof DOMException && err.name === 'AbortError') ||
        (err instanceof Error && err.name === 'AbortError');
      if (isAbort) {
        setStatusNotice({ kind: 'error', text: t.animation.exportCancelled });
      } else {
        setStatusNotice({ kind: 'error', text: `${t.animation.exportFailed}: ${unwrapMediaRecorderError(err).message}` });
      }
    } finally {
      exportBusy.release();
      if (!keepDirOpen && pickedDirId && folderBridge) {
        if (queueDirIdRef.current === pickedDirId) queueDirIdRef.current = null;
        void folderBridge.closeDirectory(pickedDirId).catch(() => {});
      }
      abortRef.current = null;
      setProgressText(null);
    }
  };

  const primaryButtonLabel = (() => {
    if (progressText) return progressText;
    if (mode === 'mp4' && !mp4Supported && canRecord) return t.animation.exportWebm;
    if ((mode === 'sequence' && seqDestination === 'folder') || (mode === 'cels' && celDestination === 'folder')) {
      return hasFolderBridge ? t.animation.exportPickFolder : t.animation.exportDownload;
    }
    return t.animation.exportDownload;
  })();

  const modeCards: ReadonlyArray<{
    id: AnimationExportMode;
    label: string;
    hint: string;
    icon: React.ReactNode;
  }> = [
    { id: 'mp4', label: t.animation.exportVideo, hint: 'MP4 / WebM', icon: <Film className="h-3.5 w-3.5" /> },
    { id: 'gif', label: 'GIF', hint: 'GIF', icon: <Sparkles className="h-3.5 w-3.5" /> },
    { id: 'apng', label: 'APNG', hint: t.studioPlus.apngHint, icon: <Sparkles className="h-3.5 w-3.5" /> },
    { id: 'spritesheet', label: t.studioPlus.spriteSheet, hint: 'PNG + JSON', icon: <LayoutGrid className="h-3.5 w-3.5" /> },
    { id: 'sequence', label: t.animation.exportSequence, hint: 'PNG', icon: <Images className="h-3.5 w-3.5" /> },
    { id: 'cels', label: t.animation.exportCels, hint: 'PNG / TGA / BMP', icon: <Layers className="h-3.5 w-3.5" /> },
    { id: 'interop', label: t.animation.exportInteropBundle, hint: 'PSD / PNG + XDTS', icon: <Package className="h-3.5 w-3.5" /> },
    ...(onExportComposite ? [{ id: 'composite' as const, label: t.compositeExport.mode, hint: 'PNG + JSX', icon: <Clapperboard className="h-3.5 w-3.5" /> }] : []),
  ];

  const inputCls =
    'w-full min-w-0 rounded-lg border border-neutral-700 bg-neutral-900 px-2 py-1 text-xs text-neutral-100 outline-none focus:border-indigo-500 disabled:opacity-50';

  const folderSelection = isCelAssetExport && (
    <div className="space-y-1.5 rounded-xl border border-neutral-800 bg-neutral-900/40 p-2.5">
      <div className="text-[11px] font-medium text-neutral-400">{t.animation.exportCelFolders}</div>
      <div className="max-h-24 space-y-1 overflow-y-auto pr-1">
        {tracks.map((tr) => {
          const realCount = tr.entries.filter((e) => e.ref === undefined).length;
          return (
            <label
              key={tr.folderId}
              className="flex cursor-pointer items-center justify-between gap-2 rounded-lg border border-neutral-800/80 px-2 py-1 text-xs text-neutral-200 hover:bg-neutral-800/60"
            >
              <span className="flex min-w-0 items-center gap-2">
                <input
                  type="checkbox"
                  checked={selectedFolderIds.includes(tr.folderId)}
                  disabled={busy}
                  onChange={() => toggleFolderSelection(tr.folderId)}
                />
                <span className="truncate">{tr.name}</span>
              </span>
              <span className="shrink-0 font-mono text-[10px] text-neutral-500">{realCount}</span>
            </label>
          );
        })}
      </div>
    </div>
  );
  const sizeControls = (
    <>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium text-neutral-400">{t.animation.exportSize}</span>
        <div className="flex gap-1">
          {(['original', 'scale'] as const).map((sm) => (
            <button
              key={sm}
              type="button"
              disabled={busy}
              onClick={() => setSizeMode(sm)}
              className={`rounded-md border px-2 py-0.5 text-[11px] ${
                sizeMode === sm
                  ? 'border-indigo-500/80 bg-indigo-600/20 text-white'
                  : 'border-neutral-800 text-neutral-400'
              }`}
            >
              {sm === 'original' ? t.animation.exportSizeOriginal : t.animation.exportSizeScale}
            </button>
          ))}
        </div>
      </div>
      {sizeMode === 'scale' && (
        <div className="flex items-center gap-2">
          <input
            type="number"
            min={10}
            max={400}
            value={scalePercent}
            aria-label={t.animation.exportSizeScale}
            onChange={(e) => setScalePercent(Math.max(10, Math.min(400, Number(e.target.value) || 100)))}
            disabled={busy}
            className={`${inputCls} w-20 font-mono`}
          />
          <span className="font-mono text-[11px] text-neutral-400">
            % → {scaledDims.width}×{scaledDims.height}
          </span>
        </div>
      )}
    </>
  );

  const modalNode = (
    <OverlayPresence open={open}>
      <AtelierModal
        width="lg"
        title={t.animation.exportModalTitle}
        icon={<Film />}
        onClose={() => {
          if (!busy) onClose();
        }}
        footer={
          <div className="flex w-full flex-wrap items-center justify-between gap-2">
            <span className="min-w-0 truncate text-[11px] text-neutral-400">
              {applyingCamera ? t.animation.exportRegionCamera : t.animation.exportRegionFull} ·{' '}
              {mode === 'sequence' || isCelAssetExport
                ? `${scaledDims.width}×${scaledDims.height}`
                : `${exportRegion.width}×${exportRegion.height}`}
              {mode === 'interop' && ` · ${t.animation.exportInteropTrackCount.replace('{count}', String(selectedTracks.length))} · ${timelineLength}f`}
              {mode === 'cels' && ` · ${selectedCelCount}`}
              {!isCelAssetExport && !isComposite && ` · ${resolvedRange.frameCount}f (${(resolvedRange.frameCount / Math.max(1, fps)).toFixed(1)}${t.common.seconds})`}
            </span>
            <div className="flex shrink-0 items-center gap-2">
              {busy ? (
                <button type="button" className={modalButton.danger} onClick={handleStopExport}>
                  {t.animation.exportCancelAction}
                </button>
              ) : (
                <button type="button" className={modalButton.secondary} onClick={onClose}>
                  {t.common.cancel}
                </button>
              )}
              <button
                type="button"
                data-testid="anim-export-submit"
                className={modalButton.primary}
                onClick={() => void handleRunExport()}
                disabled={!canExportNow}
              >
                {busy ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (mode === 'sequence' && seqDestination === 'folder' && hasFolderBridge) ||
                  (mode === 'cels' && celDestination === 'folder' && hasFolderBridge) ? (
                  <FolderOutput className="h-3.5 w-3.5" />
                ) : (
                  <Download className="h-3.5 w-3.5" />
                )}
                <span className="truncate">{primaryButtonLabel}</span>
              </button>
            </div>
          </div>
        }
      >
        <div className="space-y-3 overflow-x-hidden" data-testid="anim-export-modal">
          <div className="atelier-filter-refine !mx-0 !mt-0 !mb-1" data-on={busy ? 'true' : 'false'} />

          <div
            role="radiogroup"
            aria-label={t.animation.exportFormat}
            className="grid grid-cols-2 gap-1.5 sm:grid-cols-3"
          >
            {modeCards.map((card) => {
              const active = mode === card.id;
              return (
                <button
                  key={card.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  aria-pressed={active}
                  disabled={busy}
                  data-testid={`anim-export-mode-${card.id}`}
                  onClick={() => {
                    setMode(card.id);
                    setStatusNotice(null);
                  }}
                  className={`atelier-filter-card flex min-w-0 flex-col gap-0.5 rounded-xl border px-2.5 py-2 text-left transition ${
                    active
                      ? 'border-indigo-400/80 bg-indigo-600/20 text-white'
                      : 'border-neutral-800 bg-neutral-900/40 text-neutral-400 hover:bg-neutral-800/70'
                  }`}
                >
                  <span className="flex items-center gap-1.5 text-xs font-semibold">
                    <span className="shrink-0">{card.icon}</span>
                    <span className="truncate">{card.label}</span>
                  </span>
                  <span className="truncate text-[10px] text-neutral-500">{card.hint}</span>
                </button>
              );
            })}
          </div>

          {statusNotice && (
            <div
              role="status"
              data-testid="anim-export-status"
              className={`rounded-lg border px-3 py-2 text-xs ${
                statusNotice.kind === 'error'
                  ? 'border-rose-700/60 bg-rose-950/40 text-rose-200'
                  : 'border-emerald-700/60 bg-emerald-950/40 text-emerald-200'
              }`}
            >
              {statusNotice.text}
            </div>
          )}

          {mode === 'gif' && (
            <div className="space-y-1 rounded-xl border border-neutral-800 bg-neutral-900/40 p-2.5">
              <label className="flex items-center gap-2 text-xs text-neutral-200">
                <input type="checkbox" data-testid="anim-gif-transparent" checked={gifTransparent} disabled={busy}
                  onChange={(e) => setGifTransparent(e.target.checked)} />
                <span>{t.animation.exportTransparentBg}</span>
              </label>
              <p className="text-[11px] leading-snug text-neutral-500">{t.animation.exportGifTransparentHint}</p>
            </div>
          )}

          {/* Subtitle export options (A2.4) */}
          {(mode === 'mp4' || mode === 'gif') && subtitleLayers.some((l) => isSubtitleLayer(l) && l.isVisible !== false) && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-500/30 bg-sky-950/20 px-3 py-2 text-xs">
              <label className="flex items-center gap-2 text-sky-100 cursor-pointer">
                <input
                  type="checkbox"
                  data-testid="anim-export-burn-subtitles"
                  checked={burnSubtitles}
                  disabled={busy}
                  onChange={(e) => setBurnSubtitles(e.target.checked)}
                  className="accent-sky-400"
                />
                <span>{t.animation.subtitleBurnIn}</span>
              </label>
              <label className="flex items-center gap-1.5 text-[11px] text-neutral-300">
                <span>{t.animation.subtitleSidecarLabel}</span>
                <select
                  data-testid="anim-export-subtitle-sidecar"
                  value={subtitleSidecar}
                  disabled={busy}
                  onChange={(e) => setSubtitleSidecar(e.target.value as 'none' | 'srt' | 'vtt')}
                  className="rounded border border-neutral-700 bg-neutral-900 px-1.5 py-0.5 text-[11px] text-neutral-100"
                >
                  <option value="none">{t.animation.subtitleSidecarNone}</option>
                  <option value="srt">.SRT</option>
                  <option value="vtt">.VTT</option>
                </select>
              </label>
            </div>
          )}

          {/* Mode: Video (D2 + Phase 6.1 Audio Mixing) */}
          {mode === 'mp4' && (() => {
            const playableAudioTracks: PlayableAudioTrackItem[] = audioLayers
              .filter((layer) => isAudioLayer(layer) && layer.isVisible)
              .map((layer) => ({
                layerId: layer.id,
                meta: normalizeAudioTrackMeta(layer.meta?.audio),
              }));
            const mixPlan = planExportAudioMix(
              playableAudioTracks,
              resolvedRange.start,
              resolvedRange.end,
              fps
            );
            const linkedActiveCount = mixPlan.clips.filter(
              (c) => audioAssetSummaries[c.localAssetId]?.linked
            ).length;
            const unlinkedActiveCount = mixPlan.clips.length - linkedActiveCount;

            const effectiveBitrateMbps = Math.round(
              resolveVideoBitrateBps(videoResolution, bitratePreset, customBitrateMbps) / 1_000_000
            );
            const proresReady = Boolean(ffmpegProbe?.available && ffmpegProbe.encoders.prores_ks);
            const dnxhrReady = Boolean(ffmpegProbe?.available && ffmpegProbe.encoders.dnxhd);

            return (
              <div className="space-y-2.5 rounded-xl border border-neutral-800 bg-neutral-900/50 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs text-neutral-300">{t.animation.exportVideoContainer}</span>
                  <div className="flex flex-wrap items-center gap-1" role="radiogroup" aria-label={t.animation.exportVideoContainer}>
                    {([
                      { id: 'mp4', label: 'MP4', inter: 'none' as DesktopIntermediateFormat },
                      { id: 'webm', label: 'WebM', inter: 'none' as DesktopIntermediateFormat },
                      { id: 'mov-png', label: t.animation.exportContainerMovPng, inter: 'mov-png-rgba' as DesktopIntermediateFormat },
                    ]).map((opt) => {
                      const active = intermediateFormat === opt.inter && (opt.inter !== 'none' || videoContainer === opt.id);
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          data-testid={`anim-export-container-${opt.id}`}
                          disabled={busy}
                          onClick={() => {
                            setVideoContainer(opt.id as 'mp4' | 'webm' | 'mov-png');
                            setIntermediateFormat(opt.inter);
                            if (opt.id === 'mp4') setVideoTransparent(false);
                          }}
                          className={`rounded-lg border px-2 py-1 text-[11px] font-medium transition ${
                            active
                              ? 'border-indigo-400/80 bg-indigo-500/20 text-white'
                              : 'border-neutral-700 bg-neutral-900/70 text-neutral-400 hover:text-neutral-200'
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                    {proresReady && (
                      <>
                        <button
                          type="button"
                          role="radio"
                          aria-checked={intermediateFormat === 'prores-422-hq'}
                          data-testid="anim-export-container-prores422"
                          disabled={busy}
                          onClick={() => { setIntermediateFormat('prores-422-hq'); setVideoTransparent(false); }}
                          className={`rounded-lg border px-2 py-1 text-[11px] font-medium transition ${
                            intermediateFormat === 'prores-422-hq'
                              ? 'border-indigo-400/80 bg-indigo-500/20 text-white'
                              : 'border-neutral-700 bg-neutral-900/70 text-neutral-400 hover:text-neutral-200'
                          }`}
                        >
                          ProRes 422 HQ
                        </button>
                        <button
                          type="button"
                          role="radio"
                          aria-checked={intermediateFormat === 'prores-4444'}
                          data-testid="anim-export-container-prores4444"
                          disabled={busy}
                          onClick={() => setIntermediateFormat('prores-4444')}
                          className={`rounded-lg border px-2 py-1 text-[11px] font-medium transition ${
                            intermediateFormat === 'prores-4444'
                              ? 'border-indigo-400/80 bg-indigo-500/20 text-white'
                              : 'border-neutral-700 bg-neutral-900/70 text-neutral-400 hover:text-neutral-200'
                          }`}
                        >
                          ProRes 4444
                        </button>
                      </>
                    )}
                    {dnxhrReady && (
                      <button
                        type="button"
                        role="radio"
                        aria-checked={intermediateFormat === 'dnxhr-hqx'}
                        data-testid="anim-export-container-dnxhr"
                        disabled={busy}
                        onClick={() => { setIntermediateFormat('dnxhr-hqx'); setVideoTransparent(false); }}
                        className={`rounded-lg border px-2 py-1 text-[11px] font-medium transition ${
                          intermediateFormat === 'dnxhr-hqx'
                            ? 'border-indigo-400/80 bg-indigo-500/20 text-white'
                            : 'border-neutral-700 bg-neutral-900/70 text-neutral-400 hover:text-neutral-200'
                        }`}
                      >
                        DNxHR HQX
                      </button>
                    )}
                  </div>
                </div>

                {/* Transparency toggle */}
                <div className="space-y-1 border-t border-neutral-800/70 pt-2">
                  <label className={`flex items-center gap-2 text-xs ${videoSupportsAlpha ? 'cursor-pointer text-neutral-200' : 'text-neutral-500'}`}>
                    <input
                      type="checkbox"
                      data-testid="anim-export-video-transparent"
                      checked={videoSupportsAlpha && videoTransparent}
                      disabled={busy || !videoSupportsAlpha}
                      onChange={(e) => setVideoTransparent(e.target.checked)}
                    />
                    <span>{t.animation.exportTransparentBg}</span>
                  </label>
                  {!videoSupportsAlpha && (
                    <p className="text-[10px] leading-snug text-neutral-500">{t.animation.exportAlphaUnsupportedHint}</p>
                  )}
                </div>

                {/* Bitrate & Color space tags */}
                <div className="grid grid-cols-1 gap-2 border-t border-neutral-800/70 pt-2">
                  <label className="flex flex-col gap-1 text-[11px] text-neutral-300">
                    <span className="flex items-center justify-between">
                      <span>{t.animation.exportBitrateLabel}</span>
                      <span className="font-mono text-[10px] text-indigo-300">{effectiveBitrateMbps} Mbps</span>
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <select
                        data-testid="anim-export-bitrate-preset"
                        value={bitratePreset}
                        disabled={busy || intermediateFormat !== 'none'}
                        onChange={(e) => setBitratePreset(e.target.value as VideoBitratePreset)}
                        className="min-w-[140px] flex-1 rounded-lg border border-neutral-700 bg-neutral-800 px-2 py-1 text-xs text-neutral-200 outline-none"
                      >
                        <option value="standard">{t.animation.exportBitrateStandard}</option>
                        <option value="high">{t.animation.exportBitrateHigh}</option>
                        <option value="master">{t.animation.exportBitrateMaster}</option>
                        <option value="custom">{t.animation.exportBitrateCustom}</option>
                      </select>
                      {bitratePreset === 'custom' && intermediateFormat === 'none' && (
                        <input
                          type="number"
                          min={1}
                          max={200}
                          step={1}
                          data-testid="anim-export-bitrate-custom"
                          value={customBitrateMbps}
                          disabled={busy}
                          onChange={(e) => setCustomBitrateMbps(Math.max(1, Math.min(200, Number(e.target.value) || 16)))}
                          className="w-20 rounded-lg border border-neutral-700 bg-neutral-900 px-2 py-1 font-mono text-xs text-neutral-100"
                        />
                      )}
                    </div>
                  </label>
                  <label className="flex flex-col gap-1 text-[11px] text-neutral-300">
                    <span>{t.animation.exportColorSpaceLabel}</span>
                    <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                      <select
                        data-testid="anim-export-color-space"
                        value={colorSpaceTag}
                        disabled={busy}
                        onChange={(e) => setColorSpaceTag(e.target.value as VideoColorSpaceTag)}
                        className="min-w-0 w-full rounded-lg border border-neutral-700 bg-neutral-800 px-2 py-1 text-xs text-neutral-200 outline-none"
                      >
                        <option value="rec709">Rec.709</option>
                        <option value="srgb">sRGB</option>
                        <option value="bt601">BT.601</option>
                      </select>
                      <select
                        data-testid="anim-export-color-range"
                        value={colorRange}
                        disabled={busy}
                        onChange={(e) => setColorRange(e.target.value as VideoColorRange)}
                        className="min-w-0 w-full rounded-lg border border-neutral-700 bg-neutral-800 px-2 py-1 text-xs text-neutral-200 outline-none"
                      >
                        <option value="limited">{t.animation.exportColorRangeLimited}</option>
                        <option value="full">{t.animation.exportColorRangeFull}</option>
                      </select>
                    </div>
                  </label>
                </div>

                {/* Desktop-only Option B: System FFmpeg probe status */}
                {ffmpegBridge && (
                  <div className="space-y-1 rounded-lg border border-neutral-800 bg-neutral-950/50 px-2.5 py-2 text-[10px]" data-testid="anim-export-ffmpeg-box">
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <span className="font-semibold text-neutral-300">{t.animation.exportFfmpegTitle}</span>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          disabled={busy || ffmpegProbing}
                          data-testid="anim-export-ffmpeg-rescan"
                          onClick={() => void runFfmpegProbe()}
                          className="rounded border border-neutral-700 bg-neutral-800 px-1.5 py-0.5 text-[10px] text-neutral-200 hover:bg-neutral-700 disabled:opacity-50"
                        >
                          {t.animation.exportFfmpegRescan}
                        </button>
                        <button
                          type="button"
                          disabled={busy || ffmpegProbing}
                          data-testid="anim-export-ffmpeg-pick"
                          onClick={async () => {
                            const picked = await ffmpegBridge.pickExecutable();
                            if (!picked.canceled && picked.filePath) {
                              setFfmpegCustomPath(picked.filePath);
                              try { globalThis.localStorage?.setItem('atelier_ffmpeg_custom_path', picked.filePath); } catch { /* ignore */ }
                              if (picked.probe) setFfmpegProbe(picked.probe);
                              else void runFfmpegProbe(picked.filePath);
                            }
                          }}
                          className="rounded border border-neutral-700 bg-neutral-800 px-1.5 py-0.5 text-[10px] text-neutral-200 hover:bg-neutral-700 disabled:opacity-50"
                        >
                          {t.animation.exportFfmpegPickExe}
                        </button>
                      </div>
                    </div>
                    <p className={ffmpegProbe?.available ? 'text-emerald-300/90' : 'text-neutral-400'}>
                      {ffmpegProbe?.available
                        ? t.animation.exportFfmpegFound.replace('{version}', ffmpegProbe.version || 'ffmpeg')
                        : t.animation.exportFfmpegMissing}
                    </p>
                    {!ffmpegProbe?.available && (
                      <p className="text-neutral-500">{t.animation.exportFfmpegHint}</p>
                    )}
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-neutral-800/70 pt-2">
                  <span className="text-xs text-neutral-300">{t.replay.resolution}</span>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-full border border-indigo-500/40 bg-indigo-500/10 px-2 py-0.5 text-[10px] text-indigo-300">
                      {webCodecsReady ? t.animation.exportOfflineEncoder : t.animation.exportFallbackRecorder}
                    </span>
                    <select
                      aria-label={t.replay.resolution}
                      value={videoResolution}
                      onChange={(e) => setVideoResolution(e.target.value as VideoExportResolution)}
                      disabled={busy}
                      className="rounded-lg border border-neutral-700 bg-neutral-800 px-2 py-1 font-mono text-xs text-neutral-200 outline-none"
                    >
                      {(['1080p', '2k', '4k'] as const).map((tier) => {
                        const dims = computeVideoExportDimensionsForResolution(
                          exportRegion.width,
                          exportRegion.height,
                          tier
                        );
                        const label = tier === '1080p' ? '1080p' : tier.toUpperCase();
                        return (
                          <option key={tier} value={tier}>
                            {label} ({dims.width}×{dims.height})
                          </option>
                        );
                      })}
                    </select>
                  </div>
                </div>
                <div className="border-t border-neutral-800/80 pt-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="flex cursor-pointer items-center gap-2 text-xs text-neutral-200">
                      <input
                        type="checkbox"
                        data-testid="anim-export-include-audio"
                        checked={includeAudio}
                        onChange={(e) => setIncludeAudio(e.target.checked)}
                        disabled={busy}
                        className="h-3.5 w-3.5 rounded border-neutral-600 bg-neutral-800 accent-emerald-500"
                      />
                      <span className="flex items-center gap-1.5">
                        {includeAudio ? (
                          <Volume2 className="h-3.5 w-3.5 text-emerald-400" />
                        ) : (
                          <VolumeX className="h-3.5 w-3.5 text-neutral-500" />
                        )}
                        {t.animation.exportIncludeAudio}
                      </span>
                    </label>
                    <span
                      data-testid="anim-export-audio-status"
                      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] ${
                        includeAudio && linkedActiveCount > 0
                          ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                          : 'border-neutral-700 bg-neutral-800/60 text-neutral-400'
                      }`}
                    >
                      <Music className="h-2.5 w-2.5" />
                      {linkedActiveCount > 0
                        ? t.animation.exportAudioTracksActive.replace('{count}', String(linkedActiveCount))
                        : t.animation.exportAudioTracksNone}
                    </span>
                  </div>
                  {includeAudio && unlinkedActiveCount > 0 && (
                    <p className="mt-1 text-[10px] text-amber-300/90">
                      {t.animation.exportAudioUnlinkedHint}
                    </p>
                  )}
                  {includeAudio && linkedActiveCount > 0 && !audioEncoderReady && webCodecsReady && (
                    <p className="mt-1 text-[10px] text-amber-300/90">
                      {t.animation.exportAudioEncoderUnsupported}
                    </p>
                  )}
                </div>
              </div>
            );
          })()}

          {/* A3.3 Motion blur & ghosting export time multiplier notice */}
          {!isCelAssetExport && !isComposite && motionBlurEstimate && (
            <div
              data-testid="anim-export-motion-blur-summary"
              className="flex flex-col gap-1.5 rounded-xl border border-sky-500/30 bg-sky-500/10 px-2.5 py-2 text-[11px]"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-sky-200">{t.motionBlur.exportSummaryTitle}</span>
                <span
                  data-testid="anim-export-motion-blur-mult"
                  className="rounded-full border border-sky-400/40 bg-sky-500/20 px-2 py-0.5 font-mono text-[10px] font-bold text-sky-100"
                >
                  {disableMotionBlurExport
                    ? '×1.0'
                    : `×${motionBlurEstimate.multiplier.toFixed(1)}`}
                </span>
              </div>
              <p className="text-[10px] text-sky-100/85">
                {disableMotionBlurExport
                  ? t.motionBlur.exportDisabled
                  : motionBlurEstimate.movingFrames > 0 || motionBlurEstimate.hasGhosting
                    ? t.motionBlur.exportMultiplier
                        .replace('{mult}', motionBlurEstimate.multiplier.toFixed(1))
                        .replace('{moving}', String(motionBlurEstimate.movingFrames))
                        .replace('{total}', String(motionBlurEstimate.totalFrames))
                        .replace('{samples}', String(motionBlurEstimate.activeSamples))
                    : t.motionBlur.exportStillOnly}
              </p>
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-sky-500/20 pt-1.5 text-[10px]">
                <label className="flex cursor-pointer items-center gap-1.5 text-neutral-200">
                  <input
                    type="checkbox"
                    data-testid="anim-export-disable-motion-blur"
                    checked={disableMotionBlurExport}
                    onChange={(e) => setDisableMotionBlurExport(e.target.checked)}
                    disabled={busy}
                    className="h-3.5 w-3.5 accent-sky-500"
                  />
                  {t.motionBlur.exportDisableToggle}
                </label>
                {!disableMotionBlurExport && (
                  <label className="flex items-center gap-1.5 text-neutral-300">
                    <span>{t.motionBlur.exportOverrideSamples}</span>
                    <select
                      value={overrideMotionBlurSamples}
                      onChange={(e) => setOverrideMotionBlurSamples(Number(e.target.value))}
                      disabled={busy}
                      className="rounded border border-neutral-700 bg-neutral-900 px-1.5 py-0.5 font-mono text-[10px] text-white"
                    >
                      <option value={0}>{t.common.default}</option>
                      <option value={8}>8</option>
                      <option value={16}>16</option>
                      <option value={24}>24</option>
                      <option value={32}>32</option>
                    </select>
                  </label>
                )}
              </div>
            </div>
          )}

          {/* Multi-shot export queue status & controls (A4.1) */}
          {queueSnap.jobs.length > 0 && (
            <div
              data-testid="anim-export-queue"
              className="space-y-1.5 rounded-xl border border-indigo-500/30 bg-indigo-950/20 p-2.5 text-xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-indigo-200">{t.animation.exportQueueTitle}</span>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[10px] text-neutral-300">
                    {t.animation.exportQueueSummary
                      .replace('{done}', String(queueSnap.completedCount))
                      .replace('{failed}', String(queueSnap.failedCount))
                      .replace('{pending}', String(queueSnap.pendingCount))}
                  </span>
                  {queueSnap.running && !queueSnap.paused && (
                    <button
                      type="button"
                      data-testid="anim-queue-pause"
                      onClick={() => queueRef.current?.pause()}
                      className="rounded border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] text-amber-200"
                    >
                      {t.animation.exportQueuePause}
                    </button>
                  )}
                  {queueSnap.paused && (
                    <button
                      type="button"
                      data-testid="anim-queue-resume"
                      onClick={() => {
                        void handleRunExport('resume');
                      }}
                      className="rounded border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] text-emerald-200"
                    >
                      {t.animation.exportQueueResume}
                    </button>
                  )}
                  {!queueSnap.running && queueSnap.failedCount > 0 && (
                    <button
                      type="button"
                      data-testid="anim-queue-retry-failed"
                      onClick={() => {
                        queueRef.current?.retryAllFailed();
                        void handleRunExport('retry');
                      }}
                      className="rounded border border-rose-500/40 bg-rose-500/15 px-2 py-0.5 text-[10px] text-rose-200"
                    >
                      {t.animation.exportQueueRetryFailed}
                    </button>
                  )}
                </div>
              </div>
              <div className="max-h-32 space-y-1 overflow-y-auto pr-1">
                {queueSnap.jobs.map((job) => {
                  const pct = job.totalFrames > 0 ? Math.min(100, Math.round((job.currentFrame / job.totalFrames) * 100)) : 0;
                  const statusLabel =
                    job.status === 'running' ? t.animation.exportQueueStatusRunning
                    : job.status === 'paused' ? t.animation.exportQueueStatusPaused
                    : job.status === 'done' ? t.animation.exportQueueStatusDone
                    : job.status === 'failed' ? t.animation.exportQueueStatusFailed
                    : job.status === 'cancelled' ? t.animation.exportQueueStatusCancelled
                    : t.animation.exportQueueStatusPending;
                  return (
                    <div key={job.id} className="rounded-lg border border-neutral-800 bg-neutral-900/70 px-2 py-1">
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="min-w-0 truncate font-medium text-neutral-200">{job.shotName}</span>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <span className={
                            job.status === 'done' ? 'text-emerald-300'
                            : job.status === 'failed' ? 'text-rose-300'
                            : job.status === 'running' ? 'text-indigo-300'
                            : 'text-neutral-400'
                          }>
                            {statusLabel} {job.status === 'running' ? `${pct}%` : ''}
                          </span>
                          {(job.status === 'failed' || job.status === 'cancelled') && !queueSnap.running && (
                            <button
                              type="button"
                              onClick={() => {
                                if (queueRef.current?.retryJob(job.id)) {
                                  void handleRunExport('retry');
                                }
                              }}
                              className="rounded border border-neutral-700 px-1.5 py-0.5 text-[10px] text-neutral-200 hover:bg-neutral-800"
                            >
                              {t.animation.exportQueueRetry}
                            </button>
                          )}
                        </div>
                      </div>
                      {job.status === 'failed' && (
                        <p className="mt-0.5 truncate text-[10px] text-rose-300/90">
                          {job.failedFrameIndex
                            ? t.animation.exportQueueFailedFrame.replace('{frame}', String(job.failedFrameIndex))
                            : ''} {job.errorMessage ?? ''}
                        </p>
                      )}
                      {job.status === 'running' && (
                        <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-neutral-800">
                          <div className="h-full bg-indigo-400 transition-all" style={{ width: `${pct}%` }} />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Phase E1: Camera framing region toggle when a visible camera layer exists */}
          {!isCelAssetExport && !isComposite && cameraFrameSize && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-500/30 bg-sky-500/10 px-2.5 py-2">
              <span className="text-[11px] font-medium text-sky-200">
                {t.animation.camera} ({cameraFrameSize.width}×{cameraFrameSize.height})
              </span>
              <div className="flex items-center gap-1" role="radiogroup" aria-label={t.animation.camera}>
                <button
                  type="button"
                  role="radio"
                  aria-checked={useCameraFrame}
                  disabled={busy}
                  data-testid="anim-export-region-camera"
                  onClick={() => setUseCameraFrame(true)}
                  className={`rounded-lg border px-2 py-1 text-[11px] font-medium transition ${
                    useCameraFrame
                      ? 'border-sky-400/80 bg-sky-500/25 text-white'
                      : 'border-neutral-700 bg-neutral-900/70 text-neutral-400 hover:text-neutral-200'
                  }`}
                >
                  {t.animation.exportRegionCamera}
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={!useCameraFrame}
                  disabled={busy}
                  data-testid="anim-export-region-full"
                  onClick={() => setUseCameraFrame(false)}
                  className={`rounded-lg border px-2 py-1 text-[11px] font-medium transition ${
                    !useCameraFrame
                      ? 'border-indigo-400/80 bg-indigo-500/25 text-white'
                      : 'border-neutral-700 bg-neutral-900/70 text-neutral-400 hover:text-neutral-200'
                  }`}
                >
                  {t.animation.exportRegionFull}
                </button>
              </div>
            </div>
          )}

          {/* 多鏡頭: which shots go into the file */}
          {!isCelAssetExport && Boolean(exportShots?.length) && (
            <div className="space-y-1.5 rounded-xl border border-neutral-800 bg-neutral-900/40 p-2.5" data-testid="anim-export-shots">
              <div className="text-[11px] font-medium text-neutral-400">{t.shots.exportShots}</div>
              <div role="radiogroup" aria-label={t.shots.exportShots} className="grid grid-cols-3 gap-1">
                {([
                  ['current', t.shots.exportCurrent],
                  ['film', t.shots.exportFilm],
                  ['each', t.shots.exportEach],
                ] as const).map(([id, label]) => (
                  <button key={id} type="button" role="radio" aria-checked={shotScope === id} disabled={busy}
                    data-testid={`anim-export-shots-${id}`} onClick={() => setShotScope(id)}
                    className={`truncate rounded-lg border px-1.5 py-1.5 text-[11px] transition disabled:opacity-40 ${
                      shotScope === id ? 'border-indigo-500/80 bg-indigo-600/20 text-white' : 'border-neutral-800 text-neutral-400 hover:bg-neutral-800/70'
                    }`}>
                    {label}
                  </button>
                ))}
              </div>
              {shotScope !== 'current' && !isComposite && <p className="text-[10px] leading-snug text-neutral-500">{t.shots.exportFilmHint}</p>}
            </div>
          )}

          {/* Timeline Scope & Range (shared by Video, GIF, Image Sequence) */}
          {!isCelAssetExport && !isComposite && (shotScope === 'current' || !exportShots?.length) && (
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div className="space-y-1.5 rounded-xl border border-neutral-800 bg-neutral-900/40 p-2.5">
                <div className="text-[11px] font-medium text-neutral-400">{t.animation.exportContent}</div>
                <div role="radiogroup" aria-label={t.animation.exportContent} className="space-y-1">
                  {([
                    ['folder', activeTrack?.name ?? t.animation.timeline],
                    ['folders', `${t.animation.timeline} (${tracks.length})`],
                    ['all', t.animation.rangeAll],
                  ] as const).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      role="radio"
                      aria-checked={scope === id}
                      disabled={busy}
                      onClick={() => setScope(id)}
                      className={`flex w-full items-center justify-between rounded-lg border px-2.5 py-1.5 text-left text-xs transition ${
                        scope === id
                          ? 'border-indigo-500/80 bg-indigo-600/20 text-white'
                          : 'border-neutral-800 text-neutral-400 hover:bg-neutral-800/70'
                      }`}
                    >
                      <span className="truncate">{label}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5 rounded-xl border border-neutral-800 bg-neutral-900/40 p-2.5">
                <div className="text-[11px] font-medium text-neutral-400">{t.animation.exportRangeMode}</div>
                <div className="grid grid-cols-3 gap-1">
                  {([
                    ['all', t.animation.rangeAll, false],
                    ['playback', t.animation.exportRangePlayback, !playbackRange],
                    ['custom', t.animation.exportRangeCustom, false],
                  ] as const).map(([id, label, disabled]) => (
                    <button
                      key={id}
                      type="button"
                      disabled={busy || disabled}
                      onClick={() => setRangeMode(id)}
                      className={`truncate rounded-lg border px-1.5 py-1.5 text-[11px] transition disabled:opacity-40 ${
                        rangeMode === id
                          ? 'border-indigo-500/80 bg-indigo-600/20 text-white'
                          : 'border-neutral-800 text-neutral-400 hover:bg-neutral-800/70'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                {rangeMode === 'playback' && playbackRange && (
                  <p className="font-mono text-[11px] text-neutral-400">
                    {formatTimecode(playbackRange.start, fps, timecodeMode)} –{' '}
                    {formatTimecode(playbackRange.end, fps, timecodeMode)}
                  </p>
                )}
                {rangeMode === 'custom' && (
                  <div className="space-y-1">
                    <div className="grid grid-cols-2 gap-1.5">
                      <input
                        type="text"
                        aria-label="Start frame"
                        data-testid="anim-export-range-start"
                        value={customStartText}
                        onChange={(e) => setCustomStartText(e.target.value)}
                        disabled={busy}
                        className={`${inputCls} font-mono`}
                        placeholder="1+1"
                      />
                      <input
                        type="text"
                        aria-label="End frame"
                        data-testid="anim-export-range-end"
                        value={customEndText}
                        onChange={(e) => setCustomEndText(e.target.value)}
                        disabled={busy}
                        className={`${inputCls} font-mono`}
                        placeholder={formatTimecode(Math.max(0, timelineLength - 1), fps, timecodeMode)}
                      />
                    </div>
                    {!resolvedRange.valid && (
                      <p className="text-[10px] text-rose-400">{t.animation.exportRangeInvalid}</p>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Mode: Sprite Sheet (A1) */}
          {mode === 'spritesheet' && (
            <div className="grid grid-cols-1 gap-2 rounded-xl border border-neutral-800 bg-neutral-900/40 px-3 py-2 sm:grid-cols-2" data-testid="anim-export-sprite-options">
              <label className="flex min-w-0 items-center justify-between gap-2 text-xs text-neutral-300">
                <span className="truncate">{t.studioPlus.spriteColumns}</span>
                <input type="number" min={0} max={64} step={1} value={spriteColumns} disabled={busy} data-testid="anim-export-sprite-columns"
                  onChange={(e) => setSpriteColumns(Math.max(0, Math.min(64, Math.floor(Number(e.target.value) || 0))))}
                  className={`${inputCls} !w-20 text-right`} title={t.studioPlus.spriteColumnsHint} />
              </label>
              <label className="flex min-w-0 items-center justify-between gap-2 text-xs text-neutral-300">
                <span className="truncate">{t.studioPlus.spritePadding}</span>
                <input type="number" min={0} max={64} step={1} value={spritePadding} disabled={busy} data-testid="anim-export-sprite-padding"
                  onChange={(e) => setSpritePadding(Math.max(0, Math.min(64, Math.floor(Number(e.target.value) || 0))))}
                  className={`${inputCls} !w-20 text-right`} />
              </label>
            </div>
          )}

          {/* Mode: Image Sequence (D1) */}
          {mode === 'sequence' && (
            <div className="space-y-2.5">
              {hasFolderBridge && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-neutral-800 bg-neutral-900/40 px-3 py-2">
                  <span className="text-xs text-neutral-300">{t.animation.exportDestination}</span>
                  <div className="flex gap-1.5">
                    {(['folder', 'zip'] as const).map((dest) => (
                      <button
                        key={dest}
                        type="button"
                        disabled={busy}
                        onClick={() => setSeqDestination(dest)}
                        className={`rounded-lg border px-2.5 py-1 text-xs ${
                          seqDestination === dest
                            ? 'border-indigo-500/80 bg-indigo-600/20 text-white'
                            : 'border-neutral-800 text-neutral-400 hover:bg-neutral-800'
                        }`}
                      >
                        {dest === 'folder' ? t.animation.exportDestFolder : t.animation.exportDestZip}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Naming */}
              <div className="space-y-2 rounded-xl border border-neutral-800 bg-neutral-900/40 p-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-neutral-400">{t.animation.exportNaming}</span>
                  <span
                    data-testid="anim-seq-preview-name"
                    className="rounded bg-neutral-950 px-2 py-0.5 font-mono text-[11px] text-indigo-300"
                  >
                    {t.animation.exportPreviewName}: {seqPreviewName}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                  <label className="space-y-0.5 text-[10px] text-neutral-400">
                    <span>{t.animation.exportPrefix}</span>
                    <input
                      type="text"
                      data-testid="anim-seq-prefix"
                      value={seqPrefix}
                      onChange={(e) => setSeqPrefix(e.target.value)}
                      disabled={busy}
                      className={inputCls}
                    />
                  </label>
                  <label className="space-y-0.5 text-[10px] text-neutral-400">
                    <span>{t.animation.exportSuffix}</span>
                    <input
                      type="text"
                      value={seqSuffix}
                      onChange={(e) => setSeqSuffix(e.target.value)}
                      disabled={busy}
                      className={inputCls}
                    />
                  </label>
                  <label className="space-y-0.5 text-[10px] text-neutral-400">
                    <span>{t.animation.exportSeparator}</span>
                    <input
                      type="text"
                      value={seqSeparator}
                      maxLength={3}
                      onChange={(e) => setSeqSeparator(e.target.value)}
                      disabled={busy}
                      className={`${inputCls} font-mono`}
                    />
                  </label>
                  <label className="space-y-0.5 text-[10px] text-neutral-400">
                    <span>{t.animation.exportStartNum}</span>
                    <input
                      type="number"
                      min={0}
                      max={99999}
                      value={seqStartNum}
                      onChange={(e) => setSeqStartNum(Math.max(0, Number(e.target.value) || 0))}
                      disabled={busy}
                      className={`${inputCls} font-mono`}
                    />
                  </label>
                  <label className="space-y-0.5 text-[10px] text-neutral-400">
                    <span>{t.animation.exportZeroPad}</span>
                    <input
                      type="number"
                      min={1}
                      max={8}
                      value={seqZeroPad}
                      onChange={(e) => setSeqZeroPad(Math.max(1, Math.min(8, Number(e.target.value) || 1)))}
                      disabled={busy}
                      className={`${inputCls} font-mono`}
                    />
                  </label>
                </div>
              </div>

              {/* Frame mode, Size, Transparent BG */}
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <div className="space-y-1.5 rounded-xl border border-neutral-800 bg-neutral-900/40 p-2.5">
                  <div className="text-[11px] font-medium text-neutral-400">{t.animation.exportFrameMode}</div>
                  <div className="flex flex-col gap-1">
                    {([
                      ['every-frame', t.animation.exportEveryFrame],
                      ['distinct-frames', t.animation.exportDistinctFrames],
                    ] as const).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        disabled={busy}
                        data-testid={`anim-seq-mode-${id}`}
                        onClick={() => setSeqFrameMode(id)}
                        className={`rounded-lg border px-2.5 py-1.5 text-left text-xs ${
                          seqFrameMode === id
                            ? 'border-indigo-500/80 bg-indigo-600/20 text-white'
                            : 'border-neutral-800 text-neutral-400 hover:bg-neutral-800/70'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-2 rounded-xl border border-neutral-800 bg-neutral-900/40 p-2.5">
                  {sizeControls}
                  <label className="flex items-center gap-2 pt-0.5 text-xs text-neutral-200">
                    <input
                      type="checkbox"
                      data-testid="anim-seq-transparent"
                      checked={seqTransparent}
                      disabled={busy}
                      onChange={(e) => setSeqTransparent(e.target.checked)}
                    />
                    <span>{t.animation.exportTransparentBg}</span>
                  </label>
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-neutral-800/70 pt-2">
                    <label className="flex items-center gap-2 text-xs text-neutral-200">
                      <input
                        type="checkbox"
                        data-testid="anim-seq-include-wav"
                        checked={seqIncludeWav}
                        disabled={busy}
                        onChange={(e) => setSeqIncludeWav(e.target.checked)}
                      />
                      <span>{t.animation.exportIncludeWavBundle}</span>
                    </label>
                    {seqIncludeWav && (
                      <select
                        aria-label={t.animation.exportWavBitDepth}
                        data-testid="anim-seq-wav-depth"
                        value={seqWavBitDepth}
                        disabled={busy}
                        onChange={(e) => setSeqWavBitDepth(Number(e.target.value) === 24 ? 24 : 16)}
                        className="rounded border border-neutral-700 bg-neutral-800 px-1.5 py-0.5 font-mono text-[10px] text-neutral-200"
                      >
                        <option value={16}>16-bit</option>
                        <option value={24}>24-bit</option>
                      </select>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {isComposite && (
            <div className="space-y-2 rounded-xl border border-neutral-800 bg-neutral-900/40 p-2.5" data-testid="anim-composite-options">
              {([
                ['full', compositeFullSequence, setCompositeFullSequence, t.compositeExport.fullSequence],
                ['flatten', compositeFlatten, setCompositeFlatten, t.compositeExport.flattenFolders],
                ['clips', compositeKeepClips, setCompositeKeepClips, t.compositeExport.keepClipping],
              ] as const).map(([id, value, set, label]) => (
                <label key={id} className="flex items-start gap-2 text-xs text-neutral-200">
                  <input type="checkbox" className="mt-0.5" data-testid={`anim-composite-${id}`} checked={value} disabled={busy}
                    onChange={(e) => set(e.target.checked)} />
                  <span>{label}</span>
                </label>
              ))}
              <p className="text-[10px] leading-snug text-neutral-500">{t.compositeExport.hint}</p>
            </div>
          )}

          {mode === 'interop' && (
            <div className="space-y-2.5">
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {folderSelection}
                <div className="space-y-2 rounded-xl border border-neutral-800 bg-neutral-900/40 p-2.5">
                  <div className="text-[11px] font-medium text-neutral-400">{t.animation.exportInteropAssetMode}</div>
                  <div className="flex flex-wrap gap-1" role="group" aria-label={t.animation.exportInteropAssetMode}>
                    {([
                      ['layered-psd', t.animation.exportInteropLayeredPsd],
                      ['png-cels', t.animation.exportInteropPngCels],
                      ['both', t.animation.exportInteropBoth],
                    ] as const).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        data-testid={`anim-interop-asset-${id}`}
                        disabled={busy}
                        aria-pressed={interopAssetMode === id}
                        onClick={() => setInteropAssetMode(id)}
                        className={`rounded-lg border px-2 py-1 text-xs ${
                          interopAssetMode === id
                            ? 'border-indigo-500/80 bg-indigo-600/20 text-white'
                            : 'border-neutral-800 text-neutral-400 hover:bg-neutral-800'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <label className="flex items-center gap-2 text-xs text-neutral-200">
                    <input
                      type="checkbox"
                      checked={interopTransparent}
                      disabled={busy}
                      onChange={(e) => setInteropTransparent(e.target.checked)}
                    />
                    <span>{t.animation.exportTransparentBg}</span>
                  </label>
                </div>
              </div>
              <div className="space-y-2 rounded-xl border border-neutral-800 bg-neutral-900/40 p-2.5">
                {sizeControls}
              </div>
              <p className="rounded-xl border border-neutral-800 bg-neutral-900/40 px-3 py-2 text-xs text-neutral-300">
                {t.animation.exportInteropHint}
              </p>
            </div>
          )}

          {/* Mode: Per-Cel Export (D4) */}
          {mode === 'cels' && (
            <div className="space-y-2.5">
              {hasFolderBridge && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-neutral-800 bg-neutral-900/40 px-3 py-2">
                  <span className="text-xs text-neutral-300">{t.animation.exportDestination}</span>
                  <div className="flex gap-1.5">
                    {(['folder', 'zip'] as const).map((dest) => (
                      <button
                        key={dest}
                        type="button"
                        disabled={busy}
                        onClick={() => setCelDestination(dest)}
                        className={`rounded-lg border px-2.5 py-1 text-xs ${
                          celDestination === dest
                            ? 'border-indigo-500/80 bg-indigo-600/20 text-white'
                            : 'border-neutral-800 text-neutral-400 hover:bg-neutral-800'
                        }`}
                      >
                        {dest === 'folder' ? t.animation.exportDestFolder : t.animation.exportDestZip}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Animation folder selection + format */}
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {folderSelection}

                <div className="space-y-2 rounded-xl border border-neutral-800 bg-neutral-900/40 p-2.5">
                  <div className="text-[11px] font-medium text-neutral-400">{t.animation.exportCelFormat}</div>
                  <div className="grid grid-cols-2 gap-1">
                    {([
                      ['png', 32, 'PNG'],
                      ['tga', 24, 'TGA 24-bit'],
                      ['tga', 32, 'TGA 32-bit'],
                      ['bmp', 24, 'BMP 24-bit'],
                    ] as const).map(([fmt, bpp, label]) => {
                      const active = celFormat === fmt && (fmt !== 'tga' || celTgaBpp === bpp);
                      return (
                        <button
                          key={`${fmt}-${bpp}`}
                          type="button"
                          disabled={busy}
                          data-testid={`anim-cel-fmt-${fmt}-${bpp}`}
                          onClick={() => {
                            setCelFormat(fmt);
                            if (fmt === 'tga') setCelTgaBpp(bpp);
                          }}
                          className={`rounded-lg border px-2 py-1 text-xs font-mono ${
                            active
                              ? 'border-indigo-500/80 bg-indigo-600/20 text-white'
                              : 'border-neutral-800 text-neutral-400 hover:bg-neutral-800'
                          }`}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>
                  {!binarizeEnabled && !celFormatForcesWhite && (
                    <label className="flex items-center gap-2 text-xs text-neutral-200">
                      <input
                        type="checkbox"
                        checked={celTransparent}
                        disabled={busy}
                        onChange={(e) => setCelTransparent(e.target.checked)}
                      />
                      <span>{t.animation.exportTransparentBg}</span>
                    </label>
                  )}
                </div>
              </div>

              {/* Cel Naming */}
              <div className="space-y-2 rounded-xl border border-neutral-800 bg-neutral-900/40 p-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {([
                      ['folder-cel', t.animation.exportCelNamingFolder],
                      ['cel-only', t.animation.exportCelNamingOnly],
                    ] as const).map(([nm, label]) => (
                      <button
                        key={nm}
                        type="button"
                        disabled={busy}
                        onClick={() => setCelNamingMode(nm)}
                        className={`rounded-md border px-2 py-0.5 text-[11px] ${
                          celNamingMode === nm
                            ? 'border-indigo-500/80 bg-indigo-600/20 text-white'
                            : 'border-neutral-800 text-neutral-400'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <span
                    data-testid="anim-cel-preview-name"
                    className="rounded bg-neutral-950 px-2 py-0.5 font-mono text-[11px] text-indigo-300"
                  >
                    {t.animation.exportPreviewName}: {celPreviewName}
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <label className="space-y-0.5 text-[10px] text-neutral-400">
                    <span>{t.animation.exportPrefix}</span>
                    <input
                      type="text"
                      value={celPrefix}
                      onChange={(e) => setCelPrefix(e.target.value)}
                      disabled={busy}
                      className={inputCls}
                    />
                  </label>
                  <label className="space-y-0.5 text-[10px] text-neutral-400">
                    <span>{t.animation.exportSuffix}</span>
                    <input
                      type="text"
                      value={celSuffix}
                      onChange={(e) => setCelSuffix(e.target.value)}
                      disabled={busy}
                      className={inputCls}
                    />
                  </label>
                  <label className="space-y-0.5 text-[10px] text-neutral-400">
                    <span>{t.animation.exportSeparator}</span>
                    <input
                      type="text"
                      value={celSeparator}
                      maxLength={3}
                      onChange={(e) => setCelSeparator(e.target.value)}
                      disabled={busy}
                      className={`${inputCls} font-mono`}
                    />
                  </label>
                </div>
              </div>

              {/* Paint-ready Line Art Binarization */}
              <div className="space-y-2 rounded-xl border border-neutral-800 bg-neutral-900/40 p-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-neutral-100">
                    <input
                      type="checkbox"
                      data-testid="anim-cel-binarize-toggle"
                      checked={binarizeEnabled}
                      disabled={busy}
                      onChange={(e) => setBinarizeEnabled(e.target.checked)}
                    />
                    <span>{t.animation.exportBinarize}</span>
                  </label>
                  {binarizeEnabled && (
                    <div className="flex items-center gap-1.5 text-[11px]">
                      <span className="text-neutral-400">{t.animation.exportBinarizeBg}:</span>
                      {(['white', 'transparent'] as const).map((bg) => {
                        const disabledBg = bg === 'transparent' && celFormatForcesWhite;
                        const effectiveBg = celFormatForcesWhite ? 'white' : binarizeBg;
                        return (
                          <button
                            key={bg}
                            type="button"
                            disabled={busy || disabledBg}
                            onClick={() => setBinarizeBg(bg)}
                            className={`rounded-md border px-2 py-0.5 disabled:opacity-40 ${
                              effectiveBg === bg
                                ? 'border-indigo-500/80 bg-indigo-600/20 text-white'
                                : 'border-neutral-800 text-neutral-400'
                            }`}
                          >
                            {bg === 'white' ? t.animation.exportBinarizeWhite : t.animation.exportBinarizeTransparent}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {binarizeEnabled && (
                  <div className="space-y-1.5 pt-1">
                    {lineRules.map((rule) => (
                      <div
                        key={rule.id}
                        className="flex flex-wrap items-center gap-2 rounded-lg border border-neutral-800/80 bg-neutral-950/60 px-2 py-1.5"
                      >
                        <input
                          type="checkbox"
                          data-testid={`anim-cel-rule-check-${rule.id}`}
                          checked={rule.enabled}
                          disabled={busy}
                          onChange={(e) =>
                            setLineRules((prev) =>
                              prev.map((r) => (r.id === rule.id ? { ...r, enabled: e.target.checked } : r))
                            )
                          }
                        />
                        <input
                          type="color"
                          value={rule.hex}
                          disabled={busy}
                          onChange={(e) =>
                            setLineRules((prev) =>
                              prev.map((r) => (r.id === rule.id ? { ...r, hex: e.target.value.toUpperCase() } : r))
                            )
                          }
                          className="h-5 w-7 cursor-pointer rounded border border-neutral-700 bg-transparent p-0"
                        />
                        <span className="w-16 font-mono text-[11px] text-neutral-300">{rule.hex}</span>
                        <span className="text-[10px] text-neutral-400">{t.animation.exportThreshold}</span>
                        <input
                          type="range"
                          min={0}
                          max={255}
                          value={rule.threshold}
                          disabled={busy || !rule.enabled}
                          onChange={(e) =>
                            setLineRules((prev) =>
                              prev.map((r) => (r.id === rule.id ? { ...r, threshold: Number(e.target.value) } : r))
                            )
                          }
                          className="min-w-[80px] flex-1 accent-indigo-500"
                        />
                        <span className="w-7 text-right font-mono text-[11px] text-neutral-300">{rule.threshold}</span>
                        {rule.id.startsWith('custom_') && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => setLineRules((prev) => prev.filter((r) => r.id !== rule.id))}
                            className="rounded p-1 text-neutral-500 hover:bg-neutral-800 hover:text-rose-400"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                    ))}
                    {lineRules.length < 8 && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={addCustomLineRule}
                        className="inline-flex items-center gap-1 rounded-lg border border-dashed border-neutral-700 px-2.5 py-1 text-[11px] text-neutral-300 hover:border-indigo-500 hover:text-white"
                      >
                        <Plus className="h-3 w-3" />
                        <span>{t.animation.exportAddLineColor}</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </AtelierModal>
    </OverlayPresence>
  );

  return typeof document !== 'undefined' ? createPortal(modalNode, document.body) : modalNode;
};
