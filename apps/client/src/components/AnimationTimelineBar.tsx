import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { AdjustmentKeysLane } from './workspace/AdjustmentKeysLane';
import { celScopeStore, useCelScopeStore } from './workspace/celScopeStore';
import {
  drawingStops, scrubStopIndex,
  ANIMATION_FPS_CHOICES, AnimationEngine, AnimationTrack, MAX_FLIP_SPAN, MAX_HOLD, MAX_ONION, MAX_TIMELINE_FRAMES, ONION_MODES, OnionSkinConfig, PLAYBACK_SPEEDS, TIMELINE_SLACK, celLayerOf, entryIndexAt, entryStart,
  formatTimecode, parseTimecode, sameOnionConfig, planBatchMoveTrackClips, planMergeTrackClips, planMoveTrackClip, planRepeatCels, planSplitTrackClip, planTrimTrackClip, removeTimelineLabel, trackClipsOf, trackLength, upsertTimelineLabel, upsertTransformKeyframe, removeTransformKeyframe, moveTransformKeyframe, addOpacityFade, type AnimationClip, type OnionMode, type TimecodeMode,
} from '../engine/AnimationEngine';
import {
  clearLightTable,
  externalRefsFor,
  lightIdsFor,
  lightTableHas,
  pegCount,
  pegsOf,
  resetAllPegs,
  setPegsEnabled,
  toggleLightCel,
  type LightTableScope,
  type LightTableState,
} from '../engine/lightTable';
import type { AudioAssetSummary } from '../engine/AudioTrackEngine';
import {
  evaluateTransformKeyframes,
  normalizeAudioTrackMeta,
  resolveAudioClipFrameRange,
  type AudioTrackMeta,
  type CelMark,
  type EvaluatedTransform,
  type KeyframeEasing,
  type LayerModel,
  type TimelineLabel,
  type AdjustmentKey,
  type LiveVideoParams,
  type TransformKeyframe,
} from '@atelier/shared';
import {
  AlignVerticalSpaceAround, ArrowRightToLine, PaintBucket, Box, Camera, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Clapperboard, ClipboardPaste, Copy, Download, Eye, EyeOff, Film, Folder, FolderPlus, Headphones, Lamp, Smile, Link2, ListOrdered, Loader2, MessageSquare, Minus, Music, Pause, Play, Plus,
  Repeat, Repeat2, Scissors, SkipBack, SkipForward, SlidersHorizontal, TableProperties, Tag, Trash2, Users, Volume2, VolumeX, X,
  ExternalLink,
  MoveHorizontal,
} from 'lucide-react';
import { AtelierModal, modalButton } from './AtelierModal';
import { AtelierSwitch } from './AtelierSwitch';
import { frameRuns } from '../engine/AnimationFrameCache';
import { AnimationExportModal, type CompositeExportRequest } from './AnimationExportModal';
import { AudioWaveformCanvas } from './AudioWaveformCanvas';
import { KeyframeCurveEditor } from './KeyframeCurveEditor';
import { OverlayPresence } from './OverlayPresence';
import { usePhoneLayout } from './workspace/dockStore';
import { getUserColor } from '../utils/userColors';
import { getPaletteContrastColor } from '../utils/layerColorDisplay';
import { useI18n } from '../context/I18nContext';
import { VideoTrackRow, type TimelineVideo } from './timeline/VideoTrackRow';
import { soundLike } from './workspace/useVideoObjects';
import { isReducedMotion } from '../theme/motion';
import { useIsCanvasBusyLocked } from '../hooks/useCanvasBusyLock';
import { MAX_VIDEO_FRAMES, VIDEO_IMPORT_FPS_PRESETS, planVideoFrameSamples, type VideoImportRateMode } from '../utils/videoFrames';
import { scene3dStore } from '../engine/reference3d/scene3dStore';
import { useScene3D } from './reference3d/scene3dHooks';
import { captureScene3DKeyframe, removeScene3DKeyframe, upsertScene3DKeyframe } from '../engine/reference3d/scene3dKeyframes';
import type { Scene3DKeyframe } from '../engine/reference3d/scene3d';
import { LIP_SHAPES, lipSyncCues, resolveLipSyncMap, type LipShape, type LipSyncMap } from '../utils/lipSync';
import { TIMELINE_CELL_MAX, TIMELINE_CELL_MIN, timelineRulerStep } from '../utils/timelineZoom';
import { fingerCelHandle, fingerOnEdge, moveRangeEdge, rangeBetween } from '../utils/timelineView';
import { useTimelineView } from './workspace/useTimelineView';

/** What to put in a GIF / video / sequence: one folder (solo), every animation folder (team), or the whole picture */
export type AnimationExportScope = 'folder' | 'folders' | 'all';

export interface AnimationExportPlanRequest {
  scope: AnimationExportScope;
  useRange: boolean;
  /** Explicit 0-based inclusive frame range; overrides useRange when supplied */
  range?: { start: number; end: number } | null;
  /** Leave background transparent instead of filling canvas paper color */
  transparent?: boolean;
  /** Apply active 2D camera frame crop/transform per frame (Phase E1) */
  useCamera?: boolean;
  /** 多鏡頭: every shot not marked skip, one after another (the whole picture of each, no range) */
  film?: boolean;
  /** 多鏡頭: this shot from its first frame to its last (the whole picture, no range) */
  shotId?: string;
}

/** 多鏡頭: a shot the export can name (strip order) */
export interface AnimationExportShot { id: string; label: string; disabled?: boolean }

/** Frames to encode: each segment is one distinct picture shown for `hold` frames */
export interface AnimationExportPlan {
  width: number;
  height: number;
  bgColor: string;
  segments: Array<{ time: number; hold: number }>;
  render: (time: number) => Promise<HTMLCanvasElement>;
  /** Puts the screen back */
  done: () => void;
}

export interface AnimationCelExportItem {
  folderId: string;
  folderName: string;
  celId: string;
  celName: string;
  paletteColor?: string | null;
}

export interface AnimationCelExportPlan {
  width: number;
  height: number;
  projectName?: string;
  items: AnimationCelExportItem[];
  renderCel: (celId: string) => HTMLCanvasElement;
  done: () => void;
}

interface AnimationTimelineBarProps {
  engine: AnimationEngine;
  isOpen: boolean;
  onClose: () => void;
  /** Every animation folder, top of the layer list first; all play on the same clock */
  tracks: AnimationTrack[];
  /** The folder being edited (its cels get onion skin and the edit buttons) */
  activeFolderId: string | null;
  thumbnails?: Record<string, string>;
  subscribeThumbnails?: (cb: () => void) => () => void;
  getThumbnailsSnapshot?: () => Record<string, string>;
  ownerNames: Record<string, string>;
  can: {
    createFolder: boolean;
    /** Folder settings: FPS, shared */
    editFolder: boolean;
    /** Frames per second: the track's, or that of the videos when there is no track */
    editFps?: boolean;
    addCel: boolean;
    /** Entries this viewer may time, move or delete */
    editableEntryIds: Set<string>;
    /** Tracks this viewer may put cels into (own folders and shared ones) */
    addableFolderIds: Set<string>;
    /** Folders whose last cel may be set to stay on to the end */
    staysOnFolderIds: Set<string>;
  };
  /**
   * Drag and drop: the entries (one, or a multi-selection) go to that track, each `delta` frames
   * later (earlier if negative). Other cels keep their frames; a gap shows the drawing before it.
   */
  onPlaceEntries: (entryIds: string[], folderId: string, delta: number) => void;
  /** Drag an entire animation folder clip (or the whole unsplit animation folder) left/right on the timeline */
  onMoveTrackClip?: (folderId: string, clipIndex: number, delta: number) => void;
  /** Batch-shift multiple selected clips on the same track */
  onBatchMoveTrackClips?: (folderId: string, clipIndices: number[], delta: number) => void;
  /** Trim the start or end edge of a track clip non-destructively */
  onTrimTrackClip?: (folderId: string, clipIndex: number, edge: 'start' | 'end', delta: number) => void;
  /** Split a track clip at `frame` into two independently draggable clips (CSP-style) */
  onSplitTrackClip?: (folderId: string, frame: number) => void;
  /** Merge a split clip with its preceding clip */
  onMergeTrackClips?: (folderId: string, rightClipIndex: number) => void;
  /** Effective per-cel palette color tags (resolved from cel or parent animation folder) */
  celPaletteColors?: Record<string, string | null>;
  /** Ctrl+C on the timeline: these entries of that track */
  onCopyEntries: (folderId: string, entryIds: string[]) => void;
  /** Ctrl+V on the timeline: the copied entries, the first one on `frame` of that track */
  onPasteEntries: (folderId: string, frame: number) => void;
  /** 順移: adding / deleting a cel moves the ones after it (off: neighbours give / take frames, later timing stays) */
  ripple: boolean;
  onToggleRipple: () => void;
  /** Timeline length in frames (the player gets it after this render, so it is passed in) */
  timelineLength: number;
  /** The timeline length was set by hand (else it runs to the end of the longest track) */
  lengthIsSet: boolean;
  /** Frames, or null for automatic */
  onSetLength: (frames: number | null) => void;
  /** Light table (透光台): reference cels this viewer picked */
  lightTable: LightTableState;
  onUpdateLightTable: (fn: (state: LightTableState) => LightTableState) => void;
  /** Out-of-Pegs (離位描繪): handles on the canvas for the previous / next onion-skin drawing */
  pegEdit?: boolean;
  onPegEditChange?: (on: boolean) => void;
  pegSide?: 'prev' | 'next';
  onPegSideChange?: (side: 'prev' | 'next') => void;
  /** Drag of an entry's right edge */
  onSetEntryHold: (entryId: string, hold: number) => void;
  /** The last cel of a track stays on to the end of the timeline (or ends after its own hold) */
  onSetLastCelStaysOn?: (folderId: string, on: boolean) => void;
  /** Shoot on Ns: the cels (every cel of the track when null) each stay `hold` frames */
  onSetEntriesHold?: (folderId: string, entryIds: string[] | null, hold: number) => void;
  onCreateFolder: () => void;
  /** A new track with the same timing and nothing drawn (one empty cel per cel) */
  onDuplicateTrackBlank?: (folderId: string) => void;
  /** Lip-sync: from each frame on, the track shows that cel (a mouth drawing of the same track) */
  onPlaceMouthShapes?: (folderId: string, items: Array<{ frame: number; celId: string }>) => void;
  /** Videos as one layer each, topmost first */
  videos?: TimelineVideo[];
  onChangeVideo?: (layerId: string, video: LiveVideoParams) => Promise<void> | void;
  onLinkVideoSound?: (layerId: string, on: boolean) => void;
  /** The sound track that belongs to a video */
  soundOfVideo?: (layerId: string) => string | null;
  onSelectLayer?: (layerId: string) => void;
  /** The part of a video file between two times as one layer (with its sound) */
  onAddVideo?: (file: File, part: { from: number; to: number }) => Promise<boolean>;
  /** Rotoscope: a video's frames as the cels of a new track */
  onImportVideoFrames?: (
    file: File,
    opts: {
      start: number;
      end: number;
      step: number;
      fps: number;
      mode?: VideoImportRateMode;
      importFps?: number;
      keepRealtimeHold?: boolean;
    },
  ) => Promise<boolean>;
  /** Bake 3D keyframe range into standard raster animation cels for tracing or video export */
  onBake3DKeyframes?: () => Promise<boolean>;
  onAddFrame: () => void;
  onDuplicateFrame: () => void;
  onReuseCel: (celId: string) => void;
  /** A blank frame at the playhead: this track shows nothing there */
  onAddBlank: () => void;
  /** The keyframe panel opened or closed (while it is open the canvas shows the motion, also when drawing) */
  onKeyframePanelChange?: (open: boolean) => void;
  onDeleteFrame: () => void;
  onMoveFrame: (direction: -1 | 1) => void;
  onSetHold: (hold: number) => void;
  /** Update ○/● mark or short memo on a cel */
  onUpdateCelMeta: (entryId: string, patch: { mark?: CelMark | null; note?: string | null }) => void;
  /** Save timeline frame labels on the edited folder */
  onUpdateLabels: (labels: TimelineLabel[]) => void;
  /** Repeat selected cels using ref entries (returns true if created) */
  onRepeatEntries: (folderId: string, entryIds: string[], opts: { mode: 'count' | 'toEnd'; count: number }) => Promise<boolean>;
  /** Opens the spacing chart: for the two selected keys, or those around the cel on screen */
  onOpenSpacing?: (folderId: string, entryIds: string[], currentId: string | null) => void;
  /** 跨格自動上色 */
  onOpenCelColor?: (folderId: string) => void;
  /** Rename cels in timeline appearance order (1, 2, 3...) */
  onRenameInOrder: (folderId: string) => void;
  /** Jump to previous (-1) or next (+1) transform keyframe */
  onJumpKeyframe?: (direction: -1 | 1) => void;
  onToggleShared: () => void;
  onFpsChange: (fps: number) => void;
  /** A click on a track: that folder becomes the edited one, at that frame */
  onSelectCell: (folderId: string, time: number) => void;
  planExport: (opts: AnimationExportPlanRequest) => AnimationExportPlan | null;
  /** 多鏡頭: the shots, for exporting the whole film or each shot */
  exportShots?: AnimationExportShot[];
  planCelExport?: (opts: { folderIds: string[] }) => AnimationCelExportPlan | null;
  confirmExport?: () => Promise<boolean>;
  /** 合成腳本 export (layers + a script that builds the comps) */
  onExportComposite?: (req: CompositeExportRequest) => Promise<void>;
  activeLayer?: LayerModel | null;
  canvasWidth?: number;
  canvasHeight?: number;
  onUpdateLayerKeyframes?: (layerId: string, keyframes: TransformKeyframe[]) => void;
  /** Active adjustment layer's timeline keys (absent = read only) */
  onUpdateAdjustmentKeys?: (layerId: string, keys: AdjustmentKey[]) => void;
  /** Live transform preview during direct canvas handle drag (before pointerup commit) */
  liveKeyframeEval?: EvaluatedTransform | null;
  showKeyframeHandles?: boolean;
  onToggleKeyframeHandles?: () => void;
  showMotionPath?: boolean;
  onToggleMotionPath?: () => void;
  /** Phase E1: 2D Camera layer & preview controls */
  cameraLayer?: LayerModel | null;
  cameraWindowOpen?: boolean;
  onToggleCameraWindow?: () => void;
  cameraPreviewActive?: boolean;
  onToggleCameraPreview?: () => void;
  /** Phase E2: Light Table floating ToolWindow toggle */
  lightWindowOpen?: boolean;
  onToggleLightWindow?: () => void;
  /** Opens the onion skin tab of the onion skin & light table window */
  onOpenOnionWindow?: () => void;
  /** The floating playback panel */
  playbackWindowOpen?: boolean;
  onTogglePlaybackWindow?: () => void;
  /** Phase E3: Local Audio Tracks & metadata */
  audioLayers?: LayerModel[];
  audioAssetSummaries?: Record<string, AudioAssetSummary>;
  audioWindowOpen?: boolean;
  onToggleAudioWindow?: () => void;
  audioScrubEnabled?: boolean;
  onToggleAudioScrub?: () => void;
  onToggleAudioMute?: (layerId: string) => void;
  onUpdateAudioTrack?: (layerId: string, patch: { name?: string; meta: AudioTrackMeta }) => void;
  /** Phase 3: Storyboard & X-Sheet drawer toggles */
  storyboardOpen?: boolean;
  storyboardCutCount?: number;
  onToggleStoryboard?: () => void;
  xsheetOpen?: boolean;
  onToggleXSheet?: () => void;
}

const TRACK_LABEL_WIDTH = 96;
const RULER_HEIGHT = 20;
const LIP_SYNC_KEY = 'atelier_lip_sync_map_v1';
const ROW = 58;
const PANEL_LEAVE_MS = 110;
const TIMELINE_LEAVE_MS = 200;
/** The chip beside each onion skin look, in the "before" colour: flat, shaded light to dark, or the drawing's own greys */
const onionSwatch = (mode: OnionMode, color: string) =>
  mode === 'tint'
    ? color
    : mode === 'shade'
      ? `linear-gradient(135deg, color-mix(in srgb, ${color} 30%, black), ${color} 50%, color-mix(in srgb, ${color} 25%, white))`
      : 'linear-gradient(135deg, #262626, #a3a3a3 55%, #f5f5f5)';
const prefersReducedMotion = isReducedMotion;

/**
 * CSP-style timeline: one row per animation folder, one column per frame. A cel spans as many
 * frames as it is held; a reused cel (↻) shows another cel's drawing again. Cels and their timing
 * are layers, so every change is synced and saved; the frame on screen, playback range and onion
 * skin are this viewer's own.
 */
const EMPTY_THUMBS: Record<string, string> = {};
const noopSubscribe = () => () => {};
const AnimThumbImg: React.FC<{
  layerId: string;
  thumbnails: Record<string, string>;
  subscribeThumbnails?: (cb: () => void) => () => void;
  getThumbnailsSnapshot?: () => Record<string, string>;
  className: string;
}> = ({ layerId, thumbnails, subscribeThumbnails, getThumbnailsSnapshot, className }) => {
  const url = useSyncExternalStore(
    subscribeThumbnails ?? noopSubscribe,
    () => (getThumbnailsSnapshot ? getThumbnailsSnapshot()[layerId] : thumbnails[layerId]),
  );
  return url ? <img src={url} alt="" loading="lazy" decoding="async" className={className} /> : null;
};

export const AnimationTimelineBar: React.FC<AnimationTimelineBarProps> = React.memo(({
  engine, isOpen, onClose, tracks, activeFolderId, thumbnails = EMPTY_THUMBS, subscribeThumbnails, getThumbnailsSnapshot, ownerNames, can,
  onCreateFolder, onAddFrame, onDuplicateFrame, onReuseCel, onAddBlank, onKeyframePanelChange, onDeleteFrame, onMoveFrame, onSetHold, onUpdateCelMeta, onUpdateLabels, onRepeatEntries, onOpenSpacing, onOpenCelColor, onRenameInOrder, onJumpKeyframe, onToggleShared, onFpsChange,
  onSelectCell, onDuplicateTrackBlank, onPlaceMouthShapes, onImportVideoFrames, videos = [], onChangeVideo, onLinkVideoSound, soundOfVideo, onSelectLayer, onAddVideo, onBake3DKeyframes, planExport, exportShots, planCelExport, confirmExport, onExportComposite, onPlaceEntries, onMoveTrackClip, onBatchMoveTrackClips, onTrimTrackClip, onSplitTrackClip, onMergeTrackClips, celPaletteColors, onCopyEntries, onPasteEntries, onSetEntryHold, onSetLastCelStaysOn, onSetEntriesHold, ripple, onToggleRipple,
  timelineLength, lengthIsSet, onSetLength, lightTable, onUpdateLightTable,
  pegEdit = false, onPegEditChange, pegSide = 'prev', onPegSideChange,
  activeLayer, canvasWidth = 1920, canvasHeight = 1080, onUpdateLayerKeyframes, onUpdateAdjustmentKeys,
  liveKeyframeEval, showKeyframeHandles, onToggleKeyframeHandles, showMotionPath, onToggleMotionPath,
  cameraLayer = null, cameraWindowOpen = false, onToggleCameraWindow, cameraPreviewActive = false, onToggleCameraPreview,
  lightWindowOpen = false, onToggleLightWindow, onOpenOnionWindow, playbackWindowOpen = false, onTogglePlaybackWindow,
  audioLayers = [], audioAssetSummaries = {}, audioWindowOpen = false, onToggleAudioWindow, audioScrubEnabled = false, onToggleAudioScrub, onToggleAudioMute, onUpdateAudioTrack,
  storyboardOpen = false, storyboardCutCount = 0, onToggleStoryboard,
  xsheetOpen = false, onToggleXSheet,
}) => {
  const { t } = useI18n();
  const busyLocked = useIsCanvasBusyLocked();
  const isPhone = usePhoneLayout();
  const trackLabelWidth = isPhone ? 72 : TRACK_LABEL_WIDTH;
  const [phoneDrawerOpen, setPhoneDrawerOpen] = useState(false);
  // Multi-selected clips for batch shift (Ctrl/Cmd+click clip header)
  const [selectedClips, setSelectedClips] = useState<{ folderId: string; indices: Set<number> } | null>(null);
  // Drag a cel (or the selected cels), drag a cel's right edge to change hold, drag clip(s), or trim clip start/end
  const [drag, setDrag] = useState<null | {
    entryId: string; ids: string[]; fromFolderId: string; mode: 'move' | 'hold' | 'clip' | 'trim'; startX: number; startY: number; started: boolean;
    /** Frame under the pointer when the drag began; the cels/clip move by (frame under the pointer − this) */
    downFrame: number; folderId: string; delta: number; hold: number; origHold: number; origStart: number;
    clipIndex: number; clipIndices?: number[]; trimEdge?: 'start' | 'end'; clipStartFrame: number; clipEndFrame: number;
  }>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  // Multi-selection (one track): Ctrl / ⌘ / Shift + click, or the 多選 toggle on touch screens
  const [selection, setSelection] = useState<{ folderId: string; ids: Set<string> } | null>(null);
  const [multiMode, setMultiMode] = useState(false);
  // 多格一起修改: the canvas tools change every picked cel
  useEffect(() => {
    celScopeStore.pick(isOpen && selection ? selection.folderId : null, selection ? [...selection.ids] : []);
  }, [selection, isOpen]);
  const picksReplaced = useCelScopeStore().replaced;
  useEffect(() => {
    const { picked } = celScopeStore.get();
    if (picksReplaced && picked) setSelection({ folderId: picked.folderId, ids: new Set(picked.ids) });
  }, [picksReplaced]);
  const lastPickRef = useRef<string | null>(null);
  const dragRef = useRef(drag);
  dragRef.current = drag;
  const suppressClickRef = useRef(false);
  const [isPlaying, setIsPlaying] = useState(engine.getIsPlaying());
  const [time, setTime] = useState(engine.getTime());
  const [range, setRange] = useState(engine.getRange());
  const [onionSkin, setOnionSkin] = useState<OnionSkinConfig>(engine.getOnionSkinConfig());
  const [isCollapsed, setIsCollapsed] = useState(false);
  type Panel = null | 'onion' | 'range' | 'reuse' | 'keyframes' | 'light' | 'lipsync' | 'video' | 'scene3d';
  const scene3d = useScene3D();
  // A selected 3D layer shows by its own eye in the layers panel; this is about the scene over the canvas
  const on3DLayer = Boolean(scene3dStore.getActiveLayerId());
  const has3DKeys = (scene3d.keyframes?.length ?? 0) > 0;
  const is3DShown = scene3d.overlay.visible && !on3DLayer;
  /** Keyframes are for a 3D scene somebody uses: a stray press on a canvas without one does nothing */
  const in3DUse = on3DLayer || scene3d.overlay.visible || has3DKeys || !scene3dStore.unused();
  /** The phone's one row makes room for it only then */
  const phone3D = isPhone && !on3DLayer && (is3DShown || has3DKeys);
  const toggle3DShown = () => {
    const on = !is3DShown;
    if (!on) scene3dStore.setSurfacePaintActive(false);
    scene3dStore.update((d) => { d.overlay.visible = on; });
  };
  const [scene3dEasing, setScene3dEasing] = useState<Scene3DKeyframe['easing']>('easeInOut');
  const [baking3D, setBaking3D] = useState(false);
  const [videoDraft, setVideoDraft] = useState<null | {
    file: File;
    duration: number;
    start: number;
    end: number;
    mode: VideoImportRateMode;
    importFps: number;
    step: number;
    keepRealtimeHold: boolean;
    busy: boolean;
  }>(null);
  const videoInputRef = useRef<HTMLInputElement>(null);
  const pickVideo = (file: File | undefined) => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    const probe = document.createElement('video');
    probe.preload = 'metadata';
    probe.muted = true;
    const finish = (duration: number) => {
      URL.revokeObjectURL(url);
      probe.removeAttribute('src');
      if (!(duration > 0) || !Number.isFinite(duration)) { setVideoDraft(null); setVideoError(true); return; }
      setVideoError(false);
      const defaultImportFps = Math.max(1, Math.min(30, fps));
      setVideoDraft({
        file,
        duration,
        start: 0,
        end: Math.round((onAddVideo ? duration : Math.min(duration, MAX_VIDEO_FRAMES / defaultImportFps)) * 100) / 100,
        mode: 'fps',
        importFps: defaultImportFps,
        step: 1,
        keepRealtimeHold: true,
        busy: false,
      });
    };
    probe.onloadedmetadata = () => finish(probe.duration);
    probe.onerror = () => finish(0);
    probe.src = url;
  };
  const [videoError, setVideoError] = useState(false);
  /** Bring a video in whole (one layer), or as cels to trace */
  const [videoAsCels, setVideoAsCels] = useState(false);
  const [videoDragged, setVideoDragged] = useState<{ layerId: string; video: LiveVideoParams } | null>(null);
  const [audioDragged, setAudioDragged] = useState<{ layerId: string; meta: AudioTrackMeta } | null>(null);
  // Which cel is which mouth, per track (this viewer's own; cels named A / I / U / E / O / N are found by name)
  const [lipSaved, setLipSaved] = useState<Record<string, LipSyncMap>>(() => {
    try {
      const v = JSON.parse(localStorage.getItem(LIP_SYNC_KEY) || '{}');
      return v && typeof v === 'object' ? v : {};
    } catch {
      return {};
    }
  });
  const saveLipMap = (folderId: string, map: LipSyncMap) => {
    setLipSaved((prev) => {
      const next = { ...prev, [folderId]: map };
      try { localStorage.setItem(LIP_SYNC_KEY, JSON.stringify(next)); } catch { /* private mode */ }
      return next;
    });
  };
  const [panel, setPanelNow] = useState<Panel>(null);
  // Settings rows glide out before the next one glides in (the row is swapped, not stacked)
  const [panelLeaving, setPanelLeaving] = useState(false);
  const panelTimerRef = useRef(0);
  const setPanel = (next: Panel) => {
    if (next === panel) return;
    window.clearTimeout(panelTimerRef.current);
    if (prefersReducedMotion()) {
      setPanelNow(next);
      return;
    }
    setPanelLeaving(true);
    panelTimerRef.current = window.setTimeout(() => {
      setPanelLeaving(false);
      setPanelNow(next);
    }, PANEL_LEAVE_MS);
  };
  useEffect(() => () => window.clearTimeout(panelTimerRef.current), []);
  useEffect(() => {
    onKeyframePanelChange?.(panel === 'keyframes');
  }, [panel, onKeyframePanelChange]);
  // Opening slides the timeline up from the bottom edge; closing slides it back down before it goes
  const [retained, setRetained] = useState(isOpen);
  useEffect(() => {
    if (isOpen) {
      setRetained(true);
      return;
    }
    if (prefersReducedMotion()) {
      setRetained(false);
      return;
    }
    const id = window.setTimeout(() => setRetained(false), TIMELINE_LEAVE_MS);
    return () => window.clearTimeout(id);
  }, [isOpen]);
  const [loop, setLoop] = useState(engine.getLoop());
  const [playback, setPlayback] = useState(() => ({ speed: engine.getPlaybackSpeed(), dropFrames: engine.getDropFrames() }));
  // Seconds + frames (CSP "1+5") or frame numbers: this viewer's own
  const [timecode, setTimecode] = useState<TimecodeMode>(() => {
    try {
      return localStorage.getItem('atelier_anim_timecode') === 'frames' ? 'frames' : 'sf';
    } catch {
      return 'sf';
    }
  });
  const toggleTimecode = () => {
    const next: TimecodeMode = timecode === 'sf' ? 'frames' : 'sf';
    setTimecode(next);
    try { localStorage.setItem('atelier_anim_timecode', next); } catch { /* kept for this session */ }
  };
  const [lengthDraft, setLengthDraft] = useState<string | null>(null);
  const [jumpDraft, setJumpDraft] = useState<string | null>(null);
  const [flipSpan, setFlipSpan] = useState(() => engine.getFlipSpan());
  const [flipping, setFlipping] = useState(false);
  // RAM Proxy: the personal switch and the frames whose picture is cached (green bar on the ruler)
  const [ramProxy, setRamProxy] = useState(() => engine.getRamProxyEnabled());
  const [cachedFrames, setCachedFrames] = useState<readonly number[]>(() => engine.getCachedFrames());
  const cacheRuns = useMemo(() => frameRuns(cachedFrames), [cachedFrames]);
  // 手翻書 button drag (高速翻頁): declared with the other hooks, before the early return below
  const flipDragRef = useRef<{ pointerId: number; x: number; frames: number[]; origin: number; scrubbing: boolean } | null>(null);
  const [lightKind, setLightKind] = useState<LightTableScope['kind']>('cel');
  const [copiedKeyframe, setCopiedKeyframe] = useState<TransformKeyframe | null>(null);
  const [kfDrag, setKfDrag] = useState<{
    layerId: string;
    kind: 'layer' | 'camera';
    fromFrame: number;
    targetFrame: number;
    started: boolean;
  } | null>(null);
  const kfSuppressClickRef = useRef(false);
  const [gridViewport, setGridViewport] = useState({ left: 0, width: 960 });
  const [showExportModal, setShowExportModal] = useState(false);
  const [celMenu, setCelMenu] = useState<{ entryId: string; folderId: string; frame: number; clipIndex: number; x: number; y: number } | null>(null);
  const [noteModal, setNoteModal] = useState<{ entryId: string; label: string; text: string } | null>(null);
  const [labelModal, setLabelModal] = useState<{ frame: number; text: string; existing: boolean } | null>(null);
  const [repeatModal, setRepeatModal] = useState<{ folderId: string; entryIds: string[]; mode: 'count' | 'toEnd'; count: number; busy: boolean } | null>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const fps = engine.getFps();
  /** Ends a keyframe or audio drag without applying it */
  const abortHandleDragRef = useRef<(() => void) | null>(null);
  const audioTouchRef = useRef(false);
  /** The ruler press became a drag: the long-press menu of a held finger is not wanted */
  const rulerDraggedRef = useRef(false);
  /** End of the timeline while its line on the ruler is dragged */
  const [lengthDrag, setLengthDrag] = useState<number | null>(null);
  const syncGridViewport = (el: HTMLDivElement, cell: number) => {
    const bucketLeft = Math.floor(el.scrollLeft / (cell * 4)) * (cell * 4);
    const w = el.clientWidth || 960;
    setGridViewport((prev) => (prev.left === bucketLeft && prev.width === w ? prev : { left: bucketLeft, width: w }));
  };
  const { cellWidth, zoomBy, zoomToFit, startTimeDrag, pickUpAfterHold, height: timelineHeight, resizing, heightHandle } = useTimelineView({
    engine, isOpen, isPhone, rootRef, gridRef, labelWidth: trackLabelWidth, time, length: Math.max(1, timelineLength),
    abortDrag: () => {
      setDrag(null);
      abortHandleDragRef.current?.();
    },
    onViewChange: syncGridViewport,
  });
  const CELL = cellWidth;

  useEffect(() => {
    if (!isOpen) return;
    setTime(engine.getTime());
    setIsPlaying(engine.getIsPlaying());
    const unsubFrame = engine.onFrameChange((t) => {
      setTime(t);
      setFlipSpan(engine.getFlipSpan());
      setFlipping(engine.isFlipping());
      const nextRange = engine.getRange();
      setRange((prev) => (prev?.start === nextRange?.start && prev?.end === nextRange?.end ? prev : nextRange));
      const nextOnion = engine.getOnionSkinConfig();
      setOnionSkin((prev) => (sameOnionConfig(prev, nextOnion) ? prev : nextOnion));
    });
    const unsubPlay = engine.onPlaybackStateChange((playing) => {
      setIsPlaying(playing);
      setLoop(engine.getLoop());
      setPlayback((prev) => {
        const speed = engine.getPlaybackSpeed(), dropFrames = engine.getDropFrames();
        return prev.speed === speed && prev.dropFrames === dropFrames ? prev : { speed, dropFrames };
      });
    });
    setRamProxy(engine.getRamProxyEnabled());
    setCachedFrames(engine.getCachedFrames());
    const unsubCache = engine.onCacheChange((frames) => {
      setCachedFrames(frames);
      setRamProxy(engine.getRamProxyEnabled());
    });
    return () => {
      unsubFrame();
      unsubPlay();
      unsubCache();
    };
  }, [engine, isOpen]);

  useEffect(() => {
    const el = gridRef.current;
    if (!el || !isOpen || typeof ResizeObserver === 'undefined') return;
    const update = () => syncGridViewport(el, CELL);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [isOpen, cellWidth]);

  // While dragging: follow the pointer over the tracks; drop moves the cel or sets its hold
  const activeLabels = tracks.find((tr) => tr.folderId === activeFolderId)?.labels ?? [];
  const showLabelRow = activeLabels.length > 0;
  const activeKfs = activeLayer?.meta?.keyframes ?? [];
  const showKfRow = Boolean(activeLayer && (panel === 'keyframes' || activeKfs.length > 0));
  const activeAdjustmentKeys = activeLayer?.layerType === 'adjustment' ? activeLayer.meta?.adjustmentKeys ?? [] : [];
  const showAdjustmentRow = activeAdjustmentKeys.length > 0;
  const startKeyframeDiamondDrag = (
    e: React.PointerEvent<HTMLButtonElement>,
    layerId: string,
    kind: 'layer' | 'camera',
    fromFrame: number,
    keyframes: ReadonlyArray<TransformKeyframe>
  ) => {
    if (e.button !== 0 || !onUpdateLayerKeyframes) return;
    e.stopPropagation();
    const startX = e.clientX;
    let started = false;
    let latestTarget = fromFrame;

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      if (!started && Math.abs(dx) < 4) return;
      started = true;
      latestTarget = Math.max(0, Math.min(Math.max(0, length - 1), fromFrame + Math.round(dx / CELL)));
      setKfDrag({ layerId, kind, fromFrame, targetFrame: latestTarget, started: true });
    };
    const cleanup = () => {
      abortHandleDragRef.current = null;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
    };
    const onUp = () => {
      cleanup();
      setKfDrag(null);
      if (started) {
        kfSuppressClickRef.current = true;
        if (latestTarget !== fromFrame) {
          onUpdateLayerKeyframes(layerId, moveTransformKeyframe(keyframes, fromFrame, latestTarget));
          engine.goTo(latestTarget);
        }
      }
    };
    const onCancel = () => {
      cleanup();
      setKfDrag(null);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    abortHandleDragRef.current = onCancel;
  };
  const dragging = Boolean(drag);
  useEffect(() => {
    if (!dragging) return;
    const at = (e: PointerEvent) => {
      const el = gridRef.current!;
      const r = el.getBoundingClientRect();
      const trackTop = RULER_HEIGHT * (1 + (showLabelRow ? 1 : 0) + (showKfRow ? 1 : 0) + (showAdjustmentRow ? 1 : 0));
      return { t: (e.clientX - r.left + el.scrollLeft - trackLabelWidth) / CELL, row: Math.floor((e.clientY - r.top + el.scrollTop - trackTop) / ROW) };
    };
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      // Picked up by a resting finger counts as started: a trembling one moves nothing yet either
      if ((!d.started || (d.delta === 0 && d.hold === d.origHold)) && Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < 5) return;
      setCelMenu(null); // a long rest also opened the menu
      const { t, row } = at(e);
      if (d.mode === 'clip') {
        const el = gridRef.current!;
        const r = el.getBoundingClientRect();
        if (e.clientX > r.right - 28) el.scrollLeft += CELL;
        else if (e.clientX < r.left + trackLabelWidth + 28) el.scrollLeft = Math.max(0, el.scrollLeft - CELL);
        const fromEntries = tracks.find((tr) => tr.folderId === d.fromFolderId)?.entries ?? [];
        const rawDelta = Math.floor(t) - d.downFrame;
        const batchIndices = d.clipIndices && d.clipIndices.length > 1 ? d.clipIndices : null;
        const planned = batchIndices
          ? planBatchMoveTrackClips(fromEntries, batchIndices, rawDelta)
          : planMoveTrackClip(fromEntries, d.clipIndex, rawDelta);
        const clampedDelta = planned ? planned.clampedDelta : 0;
        setDrag({ ...d, started: true, delta: clampedDelta });
        return;
      }
      if (d.mode === 'trim' && d.trimEdge) {
        const el = gridRef.current!;
        const r = el.getBoundingClientRect();
        if (e.clientX > r.right - 28) el.scrollLeft += CELL;
        else if (e.clientX < r.left + trackLabelWidth + 28) el.scrollLeft = Math.max(0, el.scrollLeft - CELL);
        const fromEntries = tracks.find((tr) => tr.folderId === d.fromFolderId)?.entries ?? [];
        const rawDelta = Math.round(t) - d.downFrame;
        const planned = planTrimTrackClip(fromEntries, d.clipIndex, d.trimEdge, rawDelta);
        const clampedDelta = planned ? planned.clampedDelta : 0;
        setDrag({ ...d, started: true, delta: clampedDelta });
        return;
      }
      if (d.mode === 'hold') {
        // Long holds: the grid scrolls on when the edge is dragged near its sides
        const el = gridRef.current!;
        const r = el.getBoundingClientRect();
        if (e.clientX > r.right - 28) el.scrollLeft += CELL;
        else if (e.clientX < r.left + trackLabelWidth + 28) el.scrollLeft = Math.max(0, el.scrollLeft - CELL);
        setDrag({ ...d, started: true, hold: Math.max(1, Math.min(MAX_HOLD, Math.round(t - d.origStart))) });
        return;
      }
      const track = tracks[Math.max(0, Math.min(tracks.length - 1, row))];
      const folderId = track && (track.folderId === d.fromFolderId || can.addableFolderIds.has(track.folderId)) ? track.folderId : d.folderId;
      // By whole frames, wherever the pointer is (a gap is fine); none of the cels before frame 1
      const from = tracks.find((tr) => tr.folderId === d.fromFolderId)?.entries ?? [];
      const earliest = Math.min(...d.ids.map((id) => {
        const i = from.findIndex((x) => x.id === id);
        return i < 0 ? 0 : entryStart(from, i);
      }));
      const delta = Math.max(-earliest, Math.floor(t) - d.downFrame);
      setDrag({ ...d, started: true, folderId, delta });
    };
    const onUp = () => {
      const d = dragRef.current;
      setDrag(null);
      if (!d?.started) return;
      // Picked up by a resting finger and put back where it was: that was a slow tap
      if (d.delta === 0 && d.hold === d.origHold && d.folderId === d.fromFolderId) return;
      // The click that follows the drop is not a frame pick. Released over another element there
      // is no click at all, so the flag must not wait for one (it used to eat the next real click)
      suppressClickRef.current = true;
      setTimeout(() => { suppressClickRef.current = false; }, 0);
      if (d.mode === 'clip') {
        if (d.delta !== 0) {
          if (d.clipIndices && d.clipIndices.length > 1 && onBatchMoveTrackClips) {
            onBatchMoveTrackClips(d.fromFolderId, d.clipIndices, d.delta);
          } else {
            onMoveTrackClip?.(d.fromFolderId, d.clipIndex, d.delta);
          }
        }
        return;
      }
      if (d.mode === 'trim' && d.trimEdge) {
        if (d.delta !== 0) onTrimTrackClip?.(d.fromFolderId, d.clipIndex, d.trimEdge, d.delta);
        return;
      }
      if (d.mode === 'hold') {
        if (d.hold !== d.origHold) onSetEntryHold(d.entryId, d.hold);
        return;
      }
      if (d.folderId !== d.fromFolderId || d.delta !== 0) onPlaceEntries(d.ids, d.folderId, d.delta);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [dragging, tracks, can.addableFolderIds, onPlaceEntries, onMoveTrackClip, onBatchMoveTrackClips, onTrimTrackClip, onSetEntryHold, showLabelRow, showKfRow, showAdjustmentRow, trackLabelWidth]);

  // Dismiss cel context menu on outside click or Escape
  useEffect(() => {
    if (!celMenu) return;
    const onDown = (ev: PointerEvent) => {
      if ((ev.target as HTMLElement | null)?.closest('[data-cel-menu]')) return;
      setCelMenu(null);
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setCelMenu(null);
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [celMenu]);

  // A selection whose cels are gone (deleted, moved by someone) shrinks with them
  useEffect(() => {
    if (!selection) return;
    const live = new Set((tracks.find((t) => t.folderId === selection.folderId)?.entries ?? []).map((e) => e.id));
    const kept = [...selection.ids].filter((id) => live.has(id));
    if (kept.length !== selection.ids.size) setSelection(kept.length ? { folderId: selection.folderId, ids: new Set(kept) } : null);
  }, [tracks, selection]);

  /**
   * Starts dragging a cel, a clip or one of their edges. With a finger that works at once only on
   * what is already selected: elsewhere a swipe has to move along the timeline, so the finger rests first.
   */
  const beginHandleDrag = (e: React.PointerEvent, selected: boolean, next: NonNullable<typeof drag>) => {
    if (e.pointerType === 'touch' && !selected) {
      pickUpAfterHold(e, () => setDrag({ ...next, started: true }));
      return;
    }
    e.stopPropagation();
    setDrag(next);
  };
  const startDrag = (e: React.PointerEvent, track: AnimationTrack, index: number) => {
    if (busyLocked) return;
    const entry = track.entries[index];
    // Touch drags only from the number and the end, so swiping elsewhere still scrolls the timeline
    const mode = e.pointerType === 'touch'
      ? fingerCelHandle(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect())
      : (e.target as HTMLElement).closest('[data-hold-handle]') ? 'hold' : 'move';
    if (!mode || !can.editableEntryIds.has(entry.id) || e.button > 0) return;
    // Dragging one of the selected cels takes all of them along, in track order
    const group = mode === 'move' && selection?.folderId === track.folderId && selection.ids.has(entry.id) && selection.ids.size > 1
      ? track.entries.filter((x) => selection.ids.has(x.id)).map((x) => x.id)
      : [entry.id];
    const grid = gridRef.current;
    const downFrame = grid ? Math.floor((e.clientX - grid.getBoundingClientRect().left + grid.scrollLeft - trackLabelWidth) / CELL) : entryStart(track.entries, index);
    const isSelected = selection?.folderId === track.folderId && selection.ids.has(entry.id);
    beginHandleDrag(e, isSelected, {
      entryId: entry.id, ids: group, fromFolderId: track.folderId, folderId: track.folderId, delta: 0, downFrame,
      mode, startX: e.clientX, startY: e.clientY, started: false,
      hold: entry.hold, origHold: entry.hold, origStart: entryStart(track.entries, index),
      clipIndex: -1, clipStartFrame: 0, clipEndFrame: 0,
    });
  };

  const isClipPicked = (track: AnimationTrack, clip: AnimationClip) =>
    selectedClips?.folderId === track.folderId && selectedClips.indices.has(clip.clipIndex);
  /** Finger on a clip's edge: that press goes on to the clip's bar, which leaves it alone */
  const trimPressRef = useRef<number | null>(null);
  const startClipDrag = (e: React.PointerEvent, track: AnimationTrack, clip: AnimationClip) => {
    if (busyLocked || e.button > 0) return;
    if (trimPressRef.current === e.pointerId) {
      trimPressRef.current = null;
      return;
    }
    if (!can.editableEntryIds.has(clip.firstEntryId)) return;
    if (e.ctrlKey || e.metaKey) {
      e.stopPropagation();
      setSelectedClips((prev) => {
        const next = new Set(prev && prev.folderId === track.folderId ? prev.indices : []);
        if (next.has(clip.clipIndex)) next.delete(clip.clipIndex);
        else next.add(clip.clipIndex);
        return next.size > 0 ? { folderId: track.folderId, indices: next } : null;
      });
      suppressClickRef.current = true;
      setTimeout(() => { suppressClickRef.current = false; }, 0);
      return;
    }
    const grid = gridRef.current;
    const downFrame = grid
      ? Math.floor((e.clientX - grid.getBoundingClientRect().left + grid.scrollLeft - trackLabelWidth) / CELL)
      : clip.startFrame;
    const activeBatch =
      selectedClips && selectedClips.folderId === track.folderId && selectedClips.indices.has(clip.clipIndex) && selectedClips.indices.size > 1
        ? [...selectedClips.indices].sort((a, b) => a - b)
        : undefined;
    beginHandleDrag(e, isClipPicked(track, clip), {
      entryId: clip.firstEntryId,
      ids: clip.entryIds,
      fromFolderId: track.folderId,
      folderId: track.folderId,
      delta: 0,
      downFrame,
      mode: 'clip',
      startX: e.clientX,
      startY: e.clientY,
      started: false,
      hold: 1,
      origHold: 1,
      origStart: clip.startFrame,
      clipIndex: clip.clipIndex,
      clipIndices: activeBatch,
      clipStartFrame: clip.startFrame,
      clipEndFrame: clip.endFrame,
    });
  };

  const startClipTrim = (e: React.PointerEvent, track: AnimationTrack, clip: AnimationClip, edge: 'start' | 'end') => {
    if (busyLocked || e.button > 0) return;
    const targetEntryId = edge === 'start' ? clip.firstEntryId : clip.entryIds[clip.entryIds.length - 1];
    if (!targetEntryId || !can.editableEntryIds.has(targetEntryId)) return;
    const bar = e.currentTarget.parentElement;
    if (e.pointerType === 'touch' && bar && !fingerOnEdge(e.clientX, bar.getBoundingClientRect(), edge)) return;
    // The clip's own bar is underneath: only the edge is dragged
    if (e.pointerType === 'touch') trimPressRef.current = e.pointerId;
    const grid = gridRef.current;
    const downFrame = grid
      ? Math.round((e.clientX - grid.getBoundingClientRect().left + grid.scrollLeft - trackLabelWidth) / CELL)
      : edge === 'start'
        ? clip.startFrame
        : clip.endFrame;
    beginHandleDrag(e, isClipPicked(track, clip), {
      entryId: targetEntryId,
      ids: clip.entryIds,
      fromFolderId: track.folderId,
      folderId: track.folderId,
      delta: 0,
      downFrame,
      mode: 'trim',
      trimEdge: edge,
      startX: e.clientX,
      startY: e.clientY,
      started: false,
      hold: 1,
      origHold: 1,
      origStart: clip.startFrame,
      clipIndex: clip.clipIndex,
      clipStartFrame: clip.startFrame,
      clipEndFrame: clip.endFrame,
    });
  };

  /**
   * Like a file list (and Krita's timeline): a click selects that cel alone, Ctrl / ⌘ (or 多選)
   * adds or removes one, Shift selects the run from the last clicked cel (Ctrl+Shift adds it).
   * Returns true when the click only changed the selection (the playhead stays).
   */
  const pickForSelection = (e: React.MouseEvent, track: AnimationTrack, entryId: string) => {
    const same = selection?.folderId === track.folderId;
    const toggle = e.ctrlKey || e.metaKey || multiMode;
    if (e.shiftKey) {
      let a = track.entries.findIndex((x) => x.id === lastPickRef.current);
      if (a < 0) a = entryIndexAt(track.entries, time); // no anchor yet: the cel at the playhead
      const b = track.entries.findIndex((x) => x.id === entryId);
      const ids = new Set(toggle && same ? selection!.ids : []);
      const [lo, hi] = a >= 0 ? [Math.min(a, b), Math.max(a, b)] : [b, b];
      for (let i = lo; i <= hi; i++) if (can.editableEntryIds.has(track.entries[i].id)) ids.add(track.entries[i].id);
      setSelection(ids.size ? { folderId: track.folderId, ids } : null);
      return true;
    }
    lastPickRef.current = entryId;
    if (toggle) {
      const ids = new Set(same ? selection!.ids : []);
      if (ids.has(entryId)) ids.delete(entryId);
      else if (can.editableEntryIds.has(entryId)) ids.add(entryId);
      setSelection(ids.size ? { folderId: track.folderId, ids } : null);
      return true;
    }
    setSelection(can.editableEntryIds.has(entryId) ? { folderId: track.folderId, ids: new Set([entryId]) } : null);
    return false;
  };

  /** Ctrl+C copies the selected cels (else the one at the playhead); Ctrl+V pastes them at the playhead */
  const onTimelineKey = (e: React.KeyboardEvent) => {
    if (busyLocked) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
    if ((e.target as HTMLElement).closest('input, select, textarea')) return;
    const key = e.key.toLowerCase();
    if (key === 'c') {
      const folderId = selection?.folderId ?? activeFolderId;
      const playheadCel = entries[entryIndexAt(entries, time)];
      const ids = selection ? [...selection.ids] : playheadCel ? [playheadCel.id] : [];
      if (!folderId || ids.length === 0) return;
      onCopyEntries(folderId, ids);
    } else if (key === 'v') {
      if (!activeFolderId) return;
      onPasteEntries(activeFolderId, time);
    } else return;
    // The canvas's own Ctrl+C / Ctrl+V (pixels) must not run as well
    e.preventDefault();
    e.stopPropagation();
  };

  const updateOnion = (patch: Partial<OnionSkinConfig>) => {
    engine.setOnionSkinConfig(patch);
    setOnionSkin(engine.getOnionSkinConfig());
  };

  const active = tracks.find((t) => t.folderId === activeFolderId) ?? null;
  const entries = active?.entries ?? [];
  const currentIdx = entryIndexAt(entries, time);
  const current = entries[currentIdx];
  const length = Math.max(1, timelineLength);
  const canEditEntry = Boolean(current && can.editableEntryIds.has(current.id));
  const realCels = entries.filter((e) => e.ref === undefined);

  // Onion neighbours of the edited folder, for marking them on the timeline
  const onionMarks = new Map<string, 'prev' | 'next'>();
  if (onionSkin.enabled && currentIdx >= 0) {
    const shown = celLayerOf(current);
    const mark = (step: -1 | 1, count: number, kind: 'prev' | 'next') => {
      const seen = new Set<string>(shown ? [shown] : []);
      for (let i = currentIdx + step; i >= 0 && i < entries.length && seen.size - (shown ? 1 : 0) < count; i += step) {
        const id = celLayerOf(entries[i]);
        if (!id || seen.has(id)) continue;
        seen.add(id);
        onionMarks.set(entries[i].id, kind);
      }
    };
    mark(-1, onionSkin.prevFramesCount, 'prev');
    mark(1, onionSkin.nextFramesCount, 'next');
  }

  // Frames shown: the timeline plus room after it to put cels on (Krita shows empty frames too);
  // a cel's edge dragged past the end makes room as it goes
  const dragEnd = drag?.started
    ? drag.mode === 'hold'
      ? drag.origStart + drag.hold
      : drag.mode === 'clip'
        ? Math.max(0, drag.clipEndFrame + drag.delta)
        : drag.mode === 'trim' && drag.trimEdge === 'end'
          ? Math.max(0, drag.clipEndFrame + drag.delta)
          : 0
    : lengthDrag ?? 0;
  // Zoomed out, empty frames fill the visible width so the ruler shows how much time fits
  const fillFrames = Math.ceil(Math.max(0, gridViewport.width - trackLabelWidth) / CELL);
  const shownLength = Math.min(MAX_TIMELINE_FRAMES, Math.max(length + TIMELINE_SLACK, dragEnd + TIMELINE_SLACK, fillFrames));
  const timeAt = (e: React.MouseEvent<HTMLElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return Math.max(0, Math.min(shownLength - 1, Math.floor((e.clientX - rect.left) / CELL)));
  };

  /** Ruler: press or drag moves the playhead, with Shift it marks the playback range */
  const startRulerDrag = (e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    rulerDraggedRef.current = false;
    const first = timeAt(e);
    if (e.shiftKey) {
      const from = Math.min(first, length - 1);
      startTimeDrag(e, { onMove: (f) => engine.setRange(rangeBetween(from, Math.max(0, Math.min(length - 1, Math.floor(f))))) });
      return;
    }
    engine.goTo(first);
    startTimeDrag(e, {
      onMove: (f) => {
        rulerDraggedRef.current = true;
        if (engine.getIsPlaying()) engine.pause();
        const frame = Math.max(0, Math.min(shownLength - 1, Math.floor(f)));
        if (frame !== engine.getTime()) engine.goTo(frame);
      },
    });
  };
  const startRangeEdgeDrag = (e: React.PointerEvent<HTMLElement>, edge: 'start' | 'end') => {
    const from = range ?? { start: 0, end: length - 1 };
    startTimeDrag(e, { onMove: (f) => engine.setRange(moveRangeEdge(from, edge, edge === 'start' ? Math.round(f) : Math.round(f) - 1, length)) });
  };
  /** The length is set once, on release: one undo step */
  const startLengthDrag = (e: React.PointerEvent<HTMLElement>) => {
    let next = length;
    startTimeDrag(e, {
      onMove: (f) => {
        next = Math.max(1, Math.min(MAX_TIMELINE_FRAMES, Math.round(f)));
        setLengthDrag(next);
      },
      onEnd: (committed) => {
        setLengthDrag(null);
        if (committed && next !== length) onSetLength(next);
      },
    });
  };

  if (!isOpen && !retained) return null;
  /** Playback speed × and frame dropping: this viewer's own, the animation's timing stays */
  const playbackControls = (big: boolean) => (
    <>
      <label className={`flex shrink-0 items-center gap-1 ${big ? 'text-[11px] text-neutral-400' : ''}`} title={t.animation.playbackSpeedTitle}>
        <span className={big ? '' : 'text-[10px] font-bold text-neutral-500'}>{t.animation.playbackSpeed}</span>
        <select value={playback.speed} data-testid="timeline-playback-speed" aria-label={t.animation.playbackSpeed}
          onChange={(e) => engine.setPlaybackOptions({ speed: Number(e.target.value) })}
          className={`atelier-field px-1 ${big ? 'h-7 text-xs' : 'h-6 text-[11px]'}`}>
          {PLAYBACK_SPEEDS.map((v) => <option key={v} value={v}>×{v}</option>)}
        </select>
      </label>
      <button type="button" data-testid="timeline-drop-frames" aria-pressed={playback.dropFrames} title={t.animation.dropFramesTitle}
        onClick={() => engine.setPlaybackOptions({ dropFrames: !playback.dropFrames })}
        className={chip(playback.dropFrames)}>{t.animation.dropFrames}</button>
    </>
  );
  const iconBtn = 'flex h-7 min-w-7 shrink-0 whitespace-nowrap items-center justify-center gap-0.5 rounded px-1 text-neutral-300 hover:bg-neutral-800 hover:text-white disabled:opacity-35 disabled:hover:bg-transparent';
  const chip = (on: boolean) => `flex h-7 shrink-0 whitespace-nowrap items-center gap-1 rounded-lg border px-2 text-[11px] font-bold disabled:opacity-40 ${on ? 'border-amber-500/60 bg-amber-500/15 text-amber-300' : 'border-neutral-700/70 text-neutral-300 hover:bg-neutral-800'}`;
  const stepper = (label: string, value: number, set: (n: number) => void, min: number, max: number) => (
    <span className="flex shrink-0 items-center gap-0.5 text-[11px] text-neutral-400">
      {label}
      <button type="button" onClick={() => set(value - 1)} disabled={value <= min} aria-label={`${label} -1`} className={iconBtn}><Minus className="h-3 w-3" /></button>
      <span className="w-5 text-center font-mono text-xs font-bold text-white">{value}</span>
      <button type="button" onClick={() => set(value + 1)} disabled={value >= max} aria-label={`${label} +1`} className={iconBtn}><Plus className="h-3 w-3" /></button>
    </span>
  );
  const onionModeLabel = (m: OnionMode) => (m === 'tint' ? t.animation.onionModeTint : m === 'shade' ? t.animation.onionModeShade : t.animation.onionModeOriginal);
  /** A hold you can also type: the + / − buttons step by one, the box takes any number up to `max` */
  const holdStepper = (label: string, value: number, set: (n: number) => void, editable: boolean) => (
    <span className="flex shrink-0 items-center gap-0.5 text-[11px] text-neutral-400">
      {label}
      <button type="button" onClick={() => set(value - 1)} disabled={!editable || value <= 1} aria-label={`${label} -1`} className={iconBtn}><Minus className="h-3 w-3" /></button>
      <input key={value} defaultValue={value} disabled={!editable} inputMode="numeric" aria-label={label}
        onFocus={(e) => e.currentTarget.select()}
        onKeyDown={(e) => {
          e.stopPropagation(); // typing digits must not step frames
          if (e.key === 'Enter') e.currentTarget.blur();
          if (e.key === 'Escape') { e.currentTarget.value = String(value); e.currentTarget.blur(); }
        }}
        onBlur={(e) => {
          const n = Math.round(Number(e.currentTarget.value));
          if (Number.isFinite(n) && n >= 1 && n !== value) set(Math.min(MAX_HOLD, n));
          else e.currentTarget.value = String(value);
        }}
        className="atelier-field h-6 w-11 px-1 text-center font-mono text-xs font-bold text-white disabled:opacity-60" />
      <button type="button" onClick={() => set(value + 1)} disabled={!editable || value >= MAX_HOLD} aria-label={`${label} +1`} className={iconBtn}><Plus className="h-3 w-3" /></button>
    </span>
  );
  const tc = (frame: number) => formatTimecode(frame, fps, timecode);
  const rangeText = range ? `${tc(range.start)}–${tc(range.end)}` : t.animation.rangeAll;
  // Light table of the cel on screen, or of the whole edited track (including E2 external refs)
  const currentCel = celLayerOf(current);
  const lightScope: LightTableScope | null = lightKind === 'track' ? (activeFolderId ? { kind: 'track', id: activeFolderId } : null) : currentCel ? { kind: 'cel', id: currentCel } : null;
  const lightNow = lightIdsFor(lightTable, activeFolderId, currentCel);
  const lightExternalNow = externalRefsFor(lightTable, activeFolderId, currentCel, { visibleOnly: true });
  /** Shows or hides the 3D over the canvas, right where its keyframes are */
  const show3DButton = (place: 'panel' | 'top' | 'phone') => {
    const label = is3DShown ? t.animation.scene3dHide : t.animation.scene3dShow;
    return (
      <button type="button" data-testid={`timeline-3d-show-${place}`} onClick={toggle3DShown} aria-pressed={is3DShown} aria-label={label} title={label}
        className={`${chip(is3DShown)} ${place === 'phone' ? 'h-8 !gap-0.5 !px-1' : ''}`}>
        {is3DShown ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
        {place === 'phone' ? '3D' : label}
      </button>
    );
  };
  const hasTimelineContent = tracks.length > 0 || Boolean(cameraLayer) || audioLayers.length > 0 || videos.length > 0 || (scene3d.keyframes?.length ?? 0) > 0;
  const lightCount = lightNow.size + lightExternalNow.length;
  const commitLength = () => {
    if (lengthDraft === null) return;
    const frame = parseTimecode(lengthDraft, fps);
    setLengthDraft(null);
    if (frame !== null) onSetLength(Math.min(MAX_TIMELINE_FRAMES, frame + 1));
  };
  const commitJump = () => {
    if (jumpDraft === null) return;
    const target = parseTimecode(jumpDraft, fps);
    setJumpDraft(null);
    if (target !== null) engine.goTo(target);
  };
  const startHoldFlip = () => {
    engine.startFlipLoop();
    setFlipping(engine.isFlipping());
  };
  const stopHoldFlip = () => {
    engine.endFlip();
    setFlipping(false);
  };
  // 手翻書 button: held = the flip loop; dragged sideways while held = flip drawing by drawing (高速翻頁)
  const flipPointer = {
    down: (e: React.PointerEvent<HTMLButtonElement>) => {
      if (e.button > 0) return;
      e.preventDefault();
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // capture unavailable: leaving the button still ends the flip (lostpointercapture / up)
      }
      const { frames, origin } = drawingStops(active?.entries ?? [], engine.getTime());
      flipDragRef.current = { pointerId: e.pointerId, x: e.clientX, frames, origin, scrubbing: false };
      startHoldFlip();
    },
    move: (e: React.PointerEvent<HTMLButtonElement>) => {
      const drag = flipDragRef.current;
      if (!drag || drag.pointerId !== e.pointerId || drag.frames.length < 2) return;
      const dx = e.clientX - drag.x;
      if (!drag.scrubbing && Math.abs(dx) < 10) return;
      drag.scrubbing = true;
      engine.flipTo(drag.frames[scrubStopIndex(drag.origin, dx, drag.frames.length)]);
      setFlipping(true);
    },
    end: (e: React.PointerEvent<HTMLButtonElement>) => {
      const drag = flipDragRef.current;
      if (!drag || drag.pointerId !== e.pointerId) return;
      flipDragRef.current = null;
      stopHoldFlip();
    },
  };
  const pegState = pegsOf(lightTable);
  const pegTotal = pegCount(lightTable);

  return (
    <div ref={rootRef} tabIndex={-1} onKeyDown={onTimelineKey} data-anim-timeline data-phone={isPhone ? '1' : undefined} data-phase={isOpen ? 'open' : 'closing'}
      data-busy-locked={busyLocked ? 'true' : undefined}
      aria-busy={busyLocked || undefined}
      inert={busyLocked || undefined}
      style={{ touchAction: 'none', '--tl-height': timelineHeight ? `${timelineHeight}px` : undefined } as React.CSSProperties}
      className={`atelier-timeline relative z-10 flex shrink-0 flex-col overflow-hidden border-t border-neutral-800 bg-neutral-950/95 outline-none ${resizing ? '' : 'transition-all duration-200'} ${
        isCollapsed ? 'h-10' : timelineHeight ? 'h-[var(--tl-height)] max-h-[70vh]' : isPhone ? 'h-40 max-h-[44vh]' : 'h-52 sm:h-56'
      } ${isOpen && !busyLocked ? '' : 'pointer-events-none'} ${busyLocked ? 'opacity-60' : ''}`}>
      {/* Transport */}
      <div style={{ touchAction: 'pan-x' }} role="toolbar" aria-label={t.animation.timeline}
        className="no-scrollbar flex h-10 shrink-0 items-center gap-1 overflow-x-auto border-b border-neutral-800/80 bg-neutral-900/90 px-2 text-xs text-neutral-300">
        {!isPhone && (
          <div className="flex shrink-0 items-center gap-1.5 border-r border-neutral-800 pr-2 font-bold text-white">
            <Film className="h-4 w-4 text-rose-400" />
            <span className="max-w-[8rem] truncate" title={active?.name}>{active?.name ?? t.animation.timeline}</span>
            {active?.shared && <span title={t.animation.sharedFolderTooltip} className="rounded bg-sky-500/20 px-1 text-[9px] text-sky-300">{t.animation.trackShared}</span>}
          </div>
        )}
        {onToggleStoryboard && !isPhone && (
          <button
            type="button"
            data-testid="timeline-storyboard-btn"
            onClick={onToggleStoryboard}
            aria-pressed={storyboardOpen}
            title={t.storyboard.title}
            className={chip(storyboardOpen || storyboardCutCount > 0)}
          >
            <Clapperboard className="h-3.5 w-3.5" />
            <span>{t.storyboard.openPanel}</span>
            {storyboardCutCount > 0 && <span className="font-mono text-[10px]">{storyboardCutCount}</span>}
          </button>
        )}
        {onToggleXSheet && !isPhone && (
          <button
            type="button"
            data-testid="timeline-xsheet-btn"
            onClick={onToggleXSheet}
            aria-pressed={xsheetOpen}
            title={t.xsheet.title}
            className={chip(xsheetOpen)}
          >
            <TableProperties className="h-3.5 w-3.5" />
            <span>{t.xsheet.openDrawer}</span>
          </button>
        )}
        {hasTimelineContent && isPhone && (
          <>
            <button type="button" onClick={() => engine.goToPrevFrame()} title={t.animation.prevCel} aria-label={t.animation.prevCel} className={`${iconBtn} h-8 min-w-8`}><ChevronLeft className="h-4 w-4" /></button>
            <button type="button" onClick={() => engine.togglePlay()} disabled={(range ? range.end - range.start + 1 : length) < 2}
              title={isPlaying ? t.animation.pause : t.animation.play} aria-label={isPlaying ? t.animation.pause : t.animation.play}
              className={`flex h-8 shrink-0 items-center justify-center rounded-lg px-2.5 text-xs font-bold text-white shadow disabled:opacity-40 ${isPlaying ? 'bg-amber-600' : 'bg-rose-600'}`}>
              {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
            </button>
            <button type="button" onClick={() => engine.goToNextFrame()} title={t.animation.nextCel} aria-label={t.animation.nextCel} className={`${iconBtn} h-8 min-w-8`}><ChevronRight className="h-4 w-4" /></button>
            <span className="flex shrink-0 items-center font-mono text-[11px] text-neutral-400">
              {jumpDraft !== null ? (
                <input
                  autoFocus
                  data-jump-input
                  aria-label={t.animation.jumpToFrame}
                  placeholder={t.animation.jumpToFramePlaceholder}
                  value={jumpDraft}
                  onFocus={(e) => e.currentTarget.select()}
                  onChange={(e) => setJumpDraft(e.target.value)}
                  onBlur={commitJump}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === 'Enter') e.currentTarget.blur();
                    if (e.key === 'Escape') {
                      setJumpDraft(null);
                      e.currentTarget.blur();
                    }
                  }}
                  className="atelier-field h-7 w-14 px-1 text-center font-mono text-[11px] text-white"
                />
              ) : (
                <button
                  type="button"
                  data-jump-trigger
                  onClick={() => setJumpDraft(formatTimecode(time, fps, timecode))}
                  title={t.animation.jumpToFrame}
                  aria-label={t.animation.jumpToFrame}
                  className="rounded px-1 font-mono text-[11px] text-neutral-200 hover:bg-neutral-800"
                >
                  {formatTimecode(time, fps, timecode)}
                </button>
              )}
            </span>
            <button type="button" data-phone-add-cel onClick={onAddFrame} disabled={!can.addCel} title={t.animation.addCel} aria-label={t.animation.addCel}
              className="flex h-8 shrink-0 items-center gap-0.5 rounded-lg border border-indigo-500/50 bg-indigo-500/20 px-2 text-[11px] font-bold text-indigo-200 disabled:opacity-40">
              <Plus className="h-3.5 w-3.5" />
            </button>
            <button type="button" data-phone-onion-toggle onClick={() => updateOnion({ enabled: !onionSkin.enabled })} aria-pressed={onionSkin.enabled}
              title={t.animation.onionSkin} aria-label={t.animation.onionSkin} className={`${chip(onionSkin.enabled)} h-8 px-2`}>
              <Eye className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              data-flip-btn
              disabled={length < 2}
              aria-pressed={flipping}
              title={`${t.animation.flipbookTooltip}\n${t.animPro.flipScrub.tooltip}`}
              onPointerDown={flipPointer.down}
              onPointerMove={flipPointer.move}
              onPointerUp={flipPointer.end}
              onPointerCancel={flipPointer.end}
              onLostPointerCapture={flipPointer.end}
              className={`${chip(flipping)} h-8 touch-none ${phone3D ? '!px-1' : 'px-2'}`}
            >
              {t.animation.flipbook}
            </button>
            {phone3D && show3DButton('phone')}
            <button type="button" data-phone-more onClick={() => setPhoneDrawerOpen(true)} title={t.animation.moreOptions} aria-label={t.animation.moreOptions}
              className={`${iconBtn} ml-auto h-8 ${phone3D ? 'px-1.5' : 'px-2'} border border-neutral-700/70 rounded-lg text-[11px]`}>
              <SlidersHorizontal className="h-3.5 w-3.5" />
            </button>
          </>
        )}
        {hasTimelineContent && !isPhone && (
          <>
            <button type="button" onClick={() => engine.goToStart()} title={t.animation.firstCel} aria-label={t.animation.firstCel} className={iconBtn}><SkipBack className="h-3.5 w-3.5" /></button>
            <button type="button" onClick={() => engine.goToPrevFrame()} title={t.animation.prevCel} aria-label={t.animation.prevCel} className={iconBtn}><ChevronLeft className="h-4 w-4" /></button>
            <button type="button" onClick={() => engine.togglePlay()} disabled={(range ? range.end - range.start + 1 : length) < 2}
              title={isPlaying ? t.animation.pause : t.animation.play}
              className={`flex shrink-0 whitespace-nowrap items-center gap-1 rounded-lg px-3 py-1 text-xs font-bold text-white shadow disabled:opacity-40 ${isPlaying ? 'bg-amber-600 hover:bg-amber-500' : 'bg-rose-600 hover:bg-rose-500'}`}>
              {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
              <span>{isPlaying ? t.animation.pause : t.animation.play}</span>
            </button>
            <button type="button" onClick={() => engine.goToNextFrame()} title={t.animation.nextCel} aria-label={t.animation.nextCel} className={iconBtn}><ChevronRight className="h-4 w-4" /></button>
            <button type="button" onClick={() => engine.goToEnd()} title={t.animation.lastCel} aria-label={t.animation.lastCel} className={iconBtn}><SkipForward className="h-3.5 w-3.5" /></button>
            <button type="button" onClick={() => engine.setLoop(!loop)} aria-pressed={loop} title={t.animation.loop} aria-label={t.animation.loop}
              className={`${iconBtn} ${loop ? 'bg-amber-500/15 !text-amber-300' : ''}`}><Repeat2 className="h-3.5 w-3.5" /></button>
            <span className="flex shrink-0 items-center font-mono text-[11px] text-neutral-400">
              {jumpDraft !== null ? (
                <input
                  autoFocus
                  data-jump-input
                  aria-label={t.animation.jumpToFrame}
                  placeholder={t.animation.jumpToFramePlaceholder}
                  value={jumpDraft}
                  onFocus={(e) => e.currentTarget.select()}
                  onChange={(e) => setJumpDraft(e.target.value)}
                  onBlur={commitJump}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === 'Enter') e.currentTarget.blur();
                    if (e.key === 'Escape') {
                      setJumpDraft(null);
                      e.currentTarget.blur();
                    }
                  }}
                  className="atelier-field h-6 w-16 px-1 text-center font-mono text-[11px] text-white"
                />
              ) : (
                <button
                  type="button"
                  data-jump-trigger
                  onClick={() => setJumpDraft(formatTimecode(time, fps, timecode))}
                  title={t.animation.jumpToFrame}
                  aria-label={t.animation.jumpToFrame}
                  className="rounded px-1 font-mono text-[11px] text-neutral-200 hover:bg-neutral-800 hover:text-white"
                >
                  {formatTimecode(time, fps, timecode)}
                </button>
              )}
              <button
                type="button"
                onClick={toggleTimecode}
                title={t.animation.timecodeToggle}
                aria-label={t.animation.timecodeToggle}
                className="rounded px-0.5 font-mono text-[11px] text-neutral-500 hover:bg-neutral-800 hover:text-neutral-200"
              >
                /{formatTimecode(length - 1, fps, timecode)}
              </button>
            </span>
            <button
              type="button"
              data-flip-btn
              disabled={length < 2}
              aria-pressed={flipping}
              title={`${t.animation.flipbookTooltip}\n${t.animPro.flipScrub.tooltip}`}
              onPointerDown={flipPointer.down}
              onPointerMove={flipPointer.move}
              onPointerUp={flipPointer.end}
              onPointerCancel={flipPointer.end}
              onLostPointerCapture={flipPointer.end}
              className={`${chip(flipping)} touch-none`}
            >
              {t.animation.flipbook} ±{flipSpan}
            </button>
            <label className="ml-1 flex shrink-0 items-center gap-1 border-l border-neutral-800 pl-2" title={t.animation.fpsTooltip}>
              <span className="text-[10px] font-bold text-neutral-500">FPS</span>
              <select value={fps} disabled={!(can.editFps ?? can.editFolder)} onChange={(e) => onFpsChange(Number(e.target.value))} aria-label={t.animation.fpsAria}
                className="atelier-field h-6 px-1 text-[11px]">
                {ANIMATION_FPS_CHOICES.map((f) => <option key={f} value={f}>{f}</option>)}
              </select>
            </label>
            {playbackControls(false)}
            {onTogglePlaybackWindow && (
              <button type="button" data-testid="timeline-playback-window-btn" onClick={onTogglePlaybackWindow} aria-pressed={playbackWindowOpen}
                title={t.animation.playbackWindowHint} aria-label={t.animation.playbackWindowTitle} className={chip(playbackWindowOpen)}>
                <Clapperboard className="h-3.5 w-3.5" />
              </button>
            )}
            <button type="button" data-testid="timeline-onion-btn" onClick={() => setPanel(panel === 'onion' ? null : 'onion')} aria-pressed={panel === 'onion'}
              title={t.animation.onionSkinTooltip} className={chip(onionSkin.enabled)}>
              <Eye className="h-3.5 w-3.5" />{t.animation.onionSkin}
              {onionSkin.enabled && <span className="font-mono text-[10px]">-{onionSkin.prevFramesCount}/+{onionSkin.nextFramesCount}</span>}
            </button>
            <button
              type="button"
              data-testid="timeline-light-table-btn"
              onClick={() => (onToggleLightWindow ? onToggleLightWindow() : setPanel(panel === 'light' ? null : 'light'))}
              aria-pressed={onToggleLightWindow ? lightWindowOpen : panel === 'light'}
              title={t.animation.lightTableTooltip}
              className={chip(lightWindowOpen || (lightTable.enabled && lightCount > 0))}
            >
              <Lamp className="h-3.5 w-3.5" />{t.animation.lightTable}
              {lightTable.enabled && lightCount > 0 && <span className="font-mono text-[10px]">{lightCount}</span>}
            </button>
            {onToggleCameraWindow && (
              <button
                type="button"
                data-testid="timeline-camera-btn"
                onClick={onToggleCameraWindow}
                aria-pressed={cameraWindowOpen}
                title={t.animation.cameraTooltip}
                className={chip(cameraWindowOpen || Boolean(cameraLayer))}
              >
                <Camera className="h-3.5 w-3.5" />{t.animation.camera}
              </button>
            )}
            {cameraLayer && onToggleCameraPreview && (
              <button
                type="button"
                data-testid="timeline-camera-preview-btn"
                onClick={onToggleCameraPreview}
                aria-pressed={cameraPreviewActive}
                title={t.animation.cameraPreview}
                className={chip(cameraPreviewActive)}
              >
                {cameraPreviewActive ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                <span className="hidden lg:inline">{t.animation.cameraPreview}</span>
              </button>
            )}
            {onToggleAudioWindow && (
              <button
                type="button"
                data-testid="timeline-audio-btn"
                onClick={onToggleAudioWindow}
                aria-pressed={audioWindowOpen}
                title={t.animation.audioTooltip}
                className={chip(audioWindowOpen || audioLayers.length > 0)}
              >
                <Music className="h-3.5 w-3.5" />{t.animation.audioTrack}
                {audioLayers.length > 0 && <span className="font-mono text-[10px]">{audioLayers.length}</span>}
              </button>
            )}
            <button type="button" data-testid="timeline-range-btn" onClick={() => setPanel(panel === 'range' ? null : 'range')} aria-pressed={panel === 'range'}
              title={t.animation.rangeTooltip} className={chip(Boolean(range))}>
              <Repeat className="h-3.5 w-3.5" />{t.animation.range} <span className="font-mono text-[10px]">{rangeText}</span>
            </button>
            <button type="button" onClick={() => setPanel(panel === 'keyframes' ? null : 'keyframes')} aria-pressed={panel === 'keyframes'}
              disabled={!activeLayer || !onUpdateLayerKeyframes}
              title={t.animation.keyframeSection}
                    className={chip(panel === 'keyframes' || Boolean(activeLayer?.meta?.keyframes?.length))}>
              <span className="text-[11px] leading-none">◆</span>{t.animation.keyframeSection}
              {Boolean(activeLayer?.meta?.keyframes?.length) && (
                <span className="font-mono text-[10px]">{activeLayer!.meta!.keyframes!.length}</span>
              )}
            </button>
            <button
              type="button"
              data-testid="timeline-3d-kf-top-btn"
              onClick={() => setPanel(panel === 'scene3d' ? null : 'scene3d')}
              aria-pressed={panel === 'scene3d'}
              title={t.animation.scene3dKeyframesTitle}
              className={chip(panel === 'scene3d' || (scene3d.keyframes?.length ?? 0) > 0)}
            >
              <Box className="h-3.5 w-3.5" />{t.animation.scene3dKeyframes}
              {(scene3d.keyframes?.length ?? 0) > 0 && (
                <span className="font-mono text-[10px]">{scene3d.keyframes!.length}</span>
              )}
            </button>
            {(is3DShown || (has3DKeys && !on3DLayer)) && panel !== 'scene3d' && show3DButton('top')}
            <button type="button" data-testid="timeline-export-btn" onClick={() => setShowExportModal(true)} title={t.animation.exportModalTitle}
              className="ml-auto flex h-7 shrink-0 whitespace-nowrap items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-600/20 px-2 text-[11px] font-bold text-emerald-300 hover:bg-emerald-600/30">
              <Download className="h-3 w-3" /><span className="hidden sm:inline">{t.common.export}</span>
            </button>
          </>
        )}
        <div className={`flex shrink-0 items-center ${hasTimelineContent ? '' : 'ml-auto'}`}>
          <button type="button" onClick={() => setIsCollapsed(!isCollapsed)} aria-label={isCollapsed ? t.animation.expandTimeline : t.animation.collapseTimeline} className={iconBtn}>
            {isCollapsed ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          </button>
          <button type="button" onClick={onClose} aria-label={t.animation.closeTimeline} className={iconBtn}><X className="h-3.5 w-3.5" /></button>
        </div>
      </div>

      {!isCollapsed && !hasTimelineContent && panel !== 'scene3d' && panel !== 'video' && (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-3 text-center text-[11px] text-neutral-400">
          <span>{t.animation.createFolderDesc}</span>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <button type="button" onClick={onCreateFolder} disabled={!can.createFolder}
              className="atelier-btn atelier-btn--primary">
              <Plus className="h-3.5 w-3.5" />{t.animation.createFolder}
            </button>
            <button type="button" data-testid="timeline-3d-kf-btn" onClick={() => setPanel('scene3d')}
              title={t.animation.scene3dKeyframesTitle}
              className="atelier-btn">
              <Box className="h-3.5 w-3.5" />{t.animation.scene3dKeyframes}
            </button>
            {onImportVideoFrames && (
              <button type="button" data-testid="timeline-video-empty-btn" onClick={() => setPanel('video')} disabled={!can.createFolder}
                title={onAddVideo ? t.liveLayers.videoModeObjectTitle : t.animation.videoFramesTitle}
                className="atelier-btn">
                <Film className="h-3.5 w-3.5" />{onAddVideo ? t.liveLayers.kindVideo : t.animation.videoFrames}
              </button>
            )}
          </div>
        </div>
      )}

      {!isCollapsed && (hasTimelineContent || panel === 'scene3d' || panel === 'video') && (
        <>
          {/* Edit row, or the settings panel that is open (hidden on phone unless a sub-panel is active) */}
          {(!isPhone || panel !== null) && (
          <div key={panel ?? 'edit'} style={{ touchAction: 'pan-x' }}
            className={`atelier-tl-row no-scrollbar relative flex h-9 shrink-0 items-center gap-1 overflow-x-auto border-b border-neutral-800/60 px-2 text-[11px] text-neutral-300 ${panelLeaving ? 'is-leaving' : ''}`}>
            {panel === 'onion' && (
              <>
                <button type="button" onClick={() => updateOnion({ enabled: !onionSkin.enabled })} aria-pressed={onionSkin.enabled} className={chip(onionSkin.enabled)}>
                  {onionSkin.enabled ? t.animation.onionSkinOn : t.animation.onionSkinOff}
                </button>
                {onOpenOnionWindow && (
                  <button type="button" onClick={() => { setPanel(null); onOpenOnionWindow(); }} title={t.animation.onionOpenWindowHint}
                    data-testid="anim-onion-open-window" className={chip(false)}>
                    <ExternalLink className="h-3.5 w-3.5" />{t.animation.onionOpenWindow}
                  </button>
                )}
                {stepper(t.animation.onionPrev, onionSkin.prevFramesCount, (n) => updateOnion({ prevFramesCount: n }), 0, MAX_ONION)}
                {stepper(t.animation.onionNext, onionSkin.nextFramesCount, (n) => updateOnion({ nextFramesCount: n }), 0, MAX_ONION)}
                <span role="radiogroup" aria-label={t.animation.onionMode} className="flex shrink-0 overflow-hidden rounded-lg border border-neutral-700/70">
                  {ONION_MODES.map((m) => {
                    const on = (onionSkin.mode ?? 'tint') === m;
                    return (
                      <button key={m} type="button" role="radio" aria-checked={on} onClick={() => updateOnion({ mode: m })}
                        className={`flex h-7 items-center gap-1 px-2 text-[11px] font-bold transition-colors ${on ? 'bg-amber-500/15 text-amber-300' : 'text-neutral-300 hover:bg-neutral-800'}`}>
                        <span aria-hidden className="atelier-onion-swatch h-3 w-3 shrink-0 rounded-[3px]" style={{ background: onionSwatch(m, onionSkin.prevColor) }} />
                        {onionModeLabel(m)}
                      </button>
                    );
                  })}
                </span>
                <AtelierSwitch checked={Boolean(onionSkin.keysOnly)} label={t.studioPlus.onionKeysOnly} title={t.studioPlus.onionKeysOnlyHint} showLabel
                  testId="anim-onion-keys-only" onChange={(on) => updateOnion({ keysOnly: on })} />
                <label className="flex shrink-0 items-center gap-1 text-neutral-400">{t.animation.onionSkinOpacity}
                  <input type="range" min="0.05" max="0.9" step="0.05" value={onionSkin.opacity} aria-label={t.animation.onionSkinOpacity}
                    onChange={(e) => updateOnion({ opacity: parseFloat(e.target.value) })} className="h-1 w-16 cursor-pointer accent-amber-500" />
                </label>
                <label className="flex shrink-0 items-center gap-1 text-neutral-400">{t.animation.onionSkinPrev}
                  <input type="color" value={onionSkin.prevColor} onChange={(e) => updateOnion({ prevColor: e.target.value })} aria-label={t.animation.onionSkinPrev} className="h-5 w-5 cursor-pointer rounded" />
                </label>
                <label className="flex shrink-0 items-center gap-1 text-neutral-400">{t.animation.onionSkinNext}
                  <input type="color" value={onionSkin.nextColor} onChange={(e) => updateOnion({ nextColor: e.target.value })} aria-label={t.animation.onionSkinNext} className="h-5 w-5 cursor-pointer rounded" />
                </label>
                <span className="mx-1 h-4 w-px shrink-0 bg-neutral-800" />
                {stepper(t.animation.flipbookSpan, flipSpan, (n) => {
                  engine.setFlipSpan(n);
                  setFlipSpan(engine.getFlipSpan());
                }, 1, MAX_FLIP_SPAN)}
                <span className="mx-1 h-4 w-px shrink-0 bg-neutral-800" />
                <span className="flex shrink-0 items-center gap-1.5" data-anim-pegs>
                  <AtelierSwitch checked={pegEdit} label={t.animPro.pegs.edit} title={t.animPro.pegs.editTooltip} showLabel testId="anim-pegs-edit"
                    disabled={!onPegEditChange} onChange={(on) => onPegEditChange?.(on)} />
                  <OverlayPresence open={pegEdit} kind="popover">
                    <span role="radiogroup" aria-label={t.animPro.pegs.target} className="atelier-p4-reveal flex shrink-0 overflow-hidden rounded-lg border border-neutral-700/70">
                      {(['prev', 'next'] as const).map((side) => (
                        <button key={side} type="button" role="radio" aria-checked={pegSide === side} data-testid={`anim-pegs-${side}`}
                          onClick={() => onPegSideChange?.(side)}
                          className={`flex h-7 items-center px-2 text-[11px] font-bold transition-colors ${pegSide === side ? 'bg-sky-500/15 text-sky-300' : 'text-neutral-300 hover:bg-neutral-800'}`}>
                          {side === 'prev' ? t.animPro.pegs.prev : t.animPro.pegs.next}
                        </button>
                      ))}
                    </span>
                  </OverlayPresence>
                  <AtelierSwitch checked={pegState.enabled} disabled={pegTotal === 0} label={t.animPro.pegs.apply} title={t.animPro.pegs.applyTooltip} showLabel
                    testId="anim-pegs-apply" onChange={(on) => onUpdateLightTable((s) => setPegsEnabled(s, on))} />
                  <button type="button" data-testid="anim-pegs-reset" disabled={pegTotal === 0} onClick={() => onUpdateLightTable(resetAllPegs)} className={chip(false)}>
                    {t.animPro.pegs.resetAll}
                  </button>
                  {pegTotal > 0 && (
                    <span className="shrink-0 font-mono text-[10px] text-sky-300" data-anim-pegs-count>{t.animPro.pegs.count.replace('{count}', String(pegTotal))}</span>
                  )}
                </span>
                <button type="button" onClick={() => setPanel(null)} className={`${iconBtn} ml-auto`}>{t.common.done}</button>
              </>
            )}
            {panel === 'range' && (
              <>
                <span className="shrink-0 text-neutral-400">{t.animation.range} <b className="font-mono text-white">{rangeText}</b></span>
                <button type="button" className={chip(false)} onClick={() => engine.setRange({ start: time, end: range?.end ?? length - 1 })}>[{tc(time)}</button>
                <button type="button" className={chip(false)} onClick={() => engine.setRange({ start: range?.start ?? 0, end: time })}>{tc(time)}]</button>
                <button type="button" className={chip(false)} disabled={!range} onClick={() => engine.setRange(null)}>{t.common.clear}</button>
                <label className="ml-2 flex shrink-0 items-center gap-1 border-l border-neutral-800 pl-2 text-neutral-400" title={t.animation.lengthTooltip}>
                  {t.animation.length}
                  <input value={lengthDraft ?? tc(length - 1)} disabled={!can.editFolder} aria-label={t.animation.lengthTooltip} inputMode="numeric"
                    onChange={(e) => setLengthDraft(e.target.value)} onBlur={commitLength}
                    onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { setLengthDraft(null); e.currentTarget.blur(); } }}
                    className="atelier-field h-6 w-16 px-1 font-mono text-[11px]" />
                </label>
                <button type="button" className={chip(!lengthIsSet)} disabled={!can.editFolder || !lengthIsSet} onClick={() => onSetLength(null)}>{t.animation.lengthAuto}</button>
                <span className="mx-1 h-4 w-px shrink-0 bg-neutral-800" />
                <span className="flex shrink-0 items-center gap-1.5" data-anim-ram-proxy>
                  <AtelierSwitch checked={ramProxy} label={t.animation.ramProxy} title={t.animation.ramProxyTooltip} showLabel testId="anim-ram-proxy-switch"
                    onChange={(next) => { engine.setRamProxyEnabled(next); setRamProxy(next); }} />
                  {ramProxy && (
                    <span className="shrink-0 font-mono text-[10px] text-emerald-300" data-anim-ram-proxy-count>
                      {t.animation.ramProxyCached.replace('{count}', String(cachedFrames.length))}
                    </span>
                  )}
                </span>
                <button type="button" onClick={() => setPanel(null)} className={`${iconBtn} ml-auto`}>{t.common.done}</button>
              </>
            )}
            {panel === 'light' && (
              <>
                <button type="button" onClick={() => onUpdateLightTable((s) => ({ ...s, enabled: !s.enabled }))} aria-pressed={lightTable.enabled} className={chip(lightTable.enabled)}>
                  {lightTable.enabled ? t.animation.lightTableOn : t.animation.lightTableOff}
                </button>
                <span className="flex shrink-0 overflow-hidden rounded-lg border border-neutral-700/70" role="group" aria-label={t.animation.lightTable}>
                  {(['cel', 'track'] as const).map((k) => (
                    <button key={k} type="button" onClick={() => setLightKind(k)} aria-pressed={lightKind === k}
                      className={`h-7 px-2 text-[11px] font-bold ${lightKind === k ? 'bg-amber-500/15 text-amber-300' : 'text-neutral-300 hover:bg-neutral-800'}`}>
                      {k === 'cel' ? t.animation.lightThisCel : t.animation.lightWholeTrack}
                    </button>
                  ))}
                </span>
                {realCels.map((e) => {
                  const on = Boolean(lightScope && lightTableHas(lightTable, lightScope, e.id));
                  return (
                    <button key={e.id} type="button" disabled={!lightScope || (lightKind === 'cel' && e.id === currentCel)} aria-pressed={on}
                      onClick={() => lightScope && onUpdateLightTable((s) => toggleLightCel(s, lightScope, e.id))} className={chip(on)}>
                      <AnimThumbImg layerId={e.id} thumbnails={thumbnails} subscribeThumbnails={subscribeThumbnails} getThumbnailsSnapshot={getThumbnailsSnapshot} className="h-5 w-5 rounded bg-white object-contain" />{e.label}
                    </button>
                  );
                })}
                <label className="flex shrink-0 items-center gap-1 text-neutral-400">{t.animation.lightOpacity}
                  <input type="range" min="0.05" max="1" step="0.05" value={lightTable.opacity} aria-label={t.animation.lightOpacity}
                    onChange={(e) => { const opacity = parseFloat(e.target.value); onUpdateLightTable((s) => ({ ...s, opacity })); }} className="h-1 w-16 cursor-pointer accent-amber-500" />
                </label>
                <button type="button" className={chip(false)} disabled={!lightScope || !lightCount}
                  onClick={() => lightScope && onUpdateLightTable((s) => clearLightTable(s, lightScope))}>{t.animation.lightClear}</button>
                <button type="button" onClick={() => setPanel(null)} className={`${iconBtn} ml-auto`}>{t.common.done}</button>
              </>
            )}
            {panel === 'reuse' && (
              <>
                <span className="shrink-0 text-neutral-400">{t.animation.cel}:</span>
                {realCels.map((e) => (
                  <button key={e.id} type="button" className={chip(false)} onClick={() => { onReuseCel(e.id); setPanel(null); }}>
                    <AnimThumbImg layerId={e.id} thumbnails={thumbnails} subscribeThumbnails={subscribeThumbnails} getThumbnailsSnapshot={getThumbnailsSnapshot} className="h-5 w-5 rounded bg-white object-contain" />{e.label}
                  </button>
                ))}
                <button type="button" onClick={() => setPanel(null)} className={`${iconBtn} ml-auto`}>{t.common.cancel}</button>
              </>
            )}
            {panel === 'lipsync' && activeFolderId && onPlaceMouthShapes && (() => {
              const map = resolveLipSyncMap(realCels, lipSaved[activeFolderId]);
              const shapeName = (shape: LipShape) => (shape === 'closed' ? t.animation.audioCueMouthClosed : shape);
              const cues = lipSyncCues(audioLayers.filter((l) => l.isVisible).map((l) => normalizeAudioTrackMeta(l.meta?.audio).cueMarkers));
              const cueItems = cues.flatMap((c) => (map[c.shape] ? [{ frame: c.frame, celId: map[c.shape]! }] : []));
              return (
                <>
                  <span className="shrink-0 text-neutral-400" title={t.animation.lipSyncTitle}>{t.animation.lipSync}:</span>
                  {LIP_SHAPES.map((shape) => {
                    const celId = map[shape];
                    const put = t.animation.lipSyncPutTitle.replace('{shape}', shapeName(shape));
                    return (
                      <span key={shape} className="flex shrink-0 items-center gap-0.5 rounded-lg border border-neutral-700/70 pl-0.5">
                        <button type="button" data-testid={`lipsync-put-${shape}`} disabled={!celId} title={put} aria-label={put}
                          onClick={() => celId && onPlaceMouthShapes(activeFolderId, [{ frame: time, celId }])}
                          className="flex h-6 items-center gap-1 rounded px-1 text-[11px] font-bold text-neutral-200 hover:bg-neutral-800 disabled:opacity-40">
                          {celId && <AnimThumbImg layerId={celId} thumbnails={thumbnails} subscribeThumbnails={subscribeThumbnails} getThumbnailsSnapshot={getThumbnailsSnapshot} className="h-5 w-5 rounded bg-white object-contain" />}
                          {shapeName(shape)}
                        </button>
                        <select value={celId ?? ''} data-testid={`lipsync-map-${shape}`} aria-label={t.animation.lipSyncMapAria.replace('{shape}', shapeName(shape))}
                          title={t.animation.lipSyncMapAria.replace('{shape}', shapeName(shape))}
                          onChange={(e) => saveLipMap(activeFolderId, { ...map, [shape]: e.target.value || undefined })}
                          className="atelier-field h-6 w-6 px-0 text-[10px]">
                          <option value="">—</option>
                          {realCels.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
                        </select>
                      </span>
                    );
                  })}
                  <button type="button" data-testid="lipsync-apply-cues" disabled={cueItems.length === 0} title={t.animation.lipSyncApplyCuesTitle}
                    onClick={() => onPlaceMouthShapes(activeFolderId, cueItems)} className={chip(false)}>
                    {t.animation.lipSyncApplyCues.replace('{count}', String(cueItems.length))}
                  </button>
                  <button type="button" onClick={() => setPanel(null)} className={`${iconBtn} ml-auto`}>{t.common.close}</button>
                </>
              );
            })()}
            {panel === 'scene3d' && (() => {
              const kfs = scene3d.keyframes ?? [];
              const exact = kfs.find((k) => Math.round(k.frame) === time);
              const jump3D = (dir: -1 | 1) => {
                if (!kfs.length) return;
                if (dir < 0) {
                  const prev = [...kfs].reverse().find((k) => k.frame < time);
                  if (prev) engine.goTo(prev.frame);
                } else {
                  const next = kfs.find((k) => k.frame > time);
                  if (next) engine.goTo(next.frame);
                }
              };
              const commit3DKf = (easingOverride?: Scene3DKeyframe['easing']) => {
                const easing = easingOverride ?? exact?.easing ?? scene3dEasing;
                scene3dStore.update((d) => {
                  const snap = captureScene3DKeyframe(d, time, easing);
                  d.keyframes = upsertScene3DKeyframe(d.keyframes, snap);
                });
              };
              return (
                <>
                  <span className="flex shrink-0 items-center gap-1 text-indigo-300 font-semibold">
                    <Box className="h-3.5 w-3.5" />{t.animation.scene3dKeyframes}:
                  </span>
                  {!on3DLayer && show3DButton('panel')}
                  {!in3DUse && <span className="shrink-0 text-neutral-400" data-testid="timeline-3d-unused">{t.animation.scene3dUnused}</span>}
                  <button type="button" onClick={() => jump3D(-1)} disabled={!kfs.length} title={t.animation.prevKeyframe} className={iconBtn}>◀◆</button>
                  <button type="button" onClick={() => jump3D(1)} disabled={!kfs.length} title={t.animation.nextKeyframe} className={iconBtn}>◆▶</button>
                  <button type="button" data-testid="timeline-3d-kf-add" disabled={!in3DUse} title={in3DUse ? undefined : t.animation.scene3dUnused}
                    onClick={() => commit3DKf()} className={`${chip(Boolean(exact))} disabled:opacity-40`}>
                    ◆ {exact ? t.animation.scene3dKfUpdate : t.animation.scene3dKfAdd}
                  </button>
                  <button
                    type="button"
                    data-testid="timeline-3d-kf-remove"
                    disabled={!exact}
                    onClick={() => scene3dStore.update((d) => {
                      const next = removeScene3DKeyframe(d.keyframes, time);
                      d.keyframes = next.length ? next : undefined;
                    })}
                    className={iconBtn}
                  >
                    <Trash2 className="h-3 w-3" />{t.animation.keyframeRemove}
                  </button>
                  <select
                    value={exact?.easing ?? scene3dEasing}
                    onChange={(e) => {
                      const v = e.target.value as Scene3DKeyframe['easing'];
                      setScene3dEasing(v);
                      if (exact) commit3DKf(v);
                    }}
                    className="atelier-field h-6 px-1 text-[11px]"
                  >
                    <option value="easeInOut">{t.animation.easingEaseInOut}</option>
                    <option value="linear">{t.animation.easingLinear}</option>
                    <option value="easeIn">{t.animation.easingEaseIn}</option>
                    <option value="easeOut">{t.animation.easingEaseOut}</option>
                    <option value="hold">{t.animation.easingStep}</option>
                  </select>
                  {kfs.length > 0 && (
                    <div className="flex items-center gap-1 overflow-x-auto">
                      {kfs.map((k) => (
                        <button
                          key={k.frame}
                          type="button"
                          onClick={() => engine.goTo(k.frame)}
                          className={`rounded px-1.5 py-0.5 text-[10px] ${Math.round(k.frame) === time ? 'bg-amber-500/35 text-amber-100 ring-1 ring-amber-400/60' : 'bg-neutral-800/80 text-neutral-300 hover:text-white'}`}
                        >
                          F{k.frame + 1}
                        </button>
                      ))}
                    </div>
                  )}
                  {onBake3DKeyframes && kfs.length > 0 && (
                    <button
                      type="button"
                      data-testid="timeline-3d-kf-bake"
                      disabled={baking3D}
                      title={t.animation.scene3dBakeToTrackTitle}
                      onClick={async () => {
                        setBaking3D(true);
                        try { await onBake3DKeyframes(); } finally { setBaking3D(false); }
                      }}
                      className={chip(true)}
                    >
                      {baking3D ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                      {t.animation.scene3dBakeToTrack}
                    </button>
                  )}
                  <button type="button" onClick={() => setPanel(null)} className={`${iconBtn} ml-auto`}>{t.common.close}</button>
                </>
              );
            })()}
            {panel === 'video' && onImportVideoFrames && (() => {
              const d = videoDraft;
              const plan = d
                ? planVideoFrameSamples({
                    start: d.start,
                    end: d.end,
                    timelineFps: fps,
                    mode: d.mode,
                    step: d.step,
                    importFps: d.importFps,
                    keepRealtimeHold: d.keepRealtimeHold,
                  })
                : null;
              const count = plan?.times.length ?? 0;
              const num = (v: string, max: number) => Math.max(0, Math.min(max, Math.round((Number(v) || 0) * 100) / 100));
              return (
                <>
                  <span className="shrink-0 text-neutral-400" title={t.animation.videoFramesTitle}>{onAddVideo ? t.liveLayers.kindVideo : t.animation.videoFrames}:</span>
                  <input ref={videoInputRef} type="file" accept="video/*" className="hidden" data-testid="timeline-video-input"
                    onChange={(e) => { pickVideo(e.target.files?.[0]); e.target.value = ''; }} />
                  <button type="button" onClick={() => videoInputRef.current?.click()} disabled={d?.busy} className={chip(Boolean(d))}>
                    {d ? d.file.name.slice(0, 24) : t.animation.videoPick}
                  </button>
                  {d && onAddVideo && (
                    <div className="flex shrink-0 items-center overflow-hidden rounded border border-neutral-700/80 text-[10px]">
                      {([false, true] as const).map((cels) => (
                        <button key={String(cels)} type="button" disabled={d.busy} aria-pressed={videoAsCels === cels} data-testid={`timeline-video-as-${cels ? 'cels' : 'object'}`}
                          title={cels ? t.animation.videoFramesTitle : t.liveLayers.videoModeObjectTitle}
                          onClick={() => {
                            setVideoAsCels(cels);
                            if (cels) setVideoDraft({ ...d, end: num(String(Math.min(d.end, d.start + MAX_VIDEO_FRAMES / d.importFps)), d.duration) });
                          }}
                          className={`px-1.5 py-0.5 ${videoAsCels === cels ? 'bg-indigo-500/30 text-indigo-100' : 'text-neutral-400 hover:text-neutral-200'}`}>
                          {cels ? t.liveLayers.videoModeCels : t.liveLayers.videoModeObject}
                        </button>
                      ))}
                    </div>
                  )}
                  {videoError && !d && <span className="shrink-0 text-[11px] text-rose-400">{t.animation.videoUnsupported}</span>}
                  {d && (
                    <>
                      <label className="flex shrink-0 items-center gap-1 text-[11px] text-neutral-400">{t.animation.videoFrom}
                        <input type="number" min={0} max={d.duration} step={0.1} value={d.start} data-testid="timeline-video-start"
                          onChange={(e) => setVideoDraft({ ...d, start: num(e.target.value, d.duration) })} className="atelier-field h-6 w-14 px-1 text-[11px]" />
                      </label>
                      <label className="flex shrink-0 items-center gap-1 text-[11px] text-neutral-400">{t.animation.videoTo}
                        <input type="number" min={0} max={d.duration} step={0.1} value={d.end} data-testid="timeline-video-end"
                          onChange={(e) => setVideoDraft({ ...d, end: num(e.target.value, d.duration) })} className="atelier-field h-6 w-14 px-1 text-[11px]" />
                        <span className="text-neutral-500">/ {d.duration.toFixed(1)}s</span>
                      </label>
                      {onAddVideo && !videoAsCels ? (
                        <span className="sticky right-0 z-10 flex shrink-0 rounded bg-neutral-900 pl-1"><button type="button" data-testid="timeline-video-add" disabled={d.end <= d.start || d.busy} title={t.liveLayers.videoModeObjectTitle}
                          onClick={async () => {
                            setVideoDraft({ ...d, busy: true });
                            const ok = await onAddVideo(d.file, { from: d.start, to: d.end });
                            setVideoDraft(ok ? null : { ...d, busy: false });
                            if (ok) setPanel(null);
                          }}
                          className={chip(true)}>
                          {d.busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                          {t.liveLayers.videoAdd}
                        </button></span>
                      ) : (<>
                      <div className="flex shrink-0 items-center overflow-hidden rounded border border-neutral-700/80 text-[10px]">
                        <button type="button" onClick={() => setVideoDraft({ ...d, mode: 'fps' })}
                          className={`px-1.5 py-0.5 ${d.mode === 'fps' ? 'bg-indigo-500/30 text-indigo-100' : 'text-neutral-400 hover:text-neutral-200'}`}>
                          {t.animation.videoRateModeFps}
                        </button>
                        <button type="button" onClick={() => setVideoDraft({ ...d, mode: 'step' })}
                          className={`px-1.5 py-0.5 ${d.mode === 'step' ? 'bg-indigo-500/30 text-indigo-100' : 'text-neutral-400 hover:text-neutral-200'}`}>
                          {t.animation.videoRateModeStep}
                        </button>
                      </div>
                      {d.mode === 'fps' ? (
                        <div className="flex shrink-0 items-center gap-1 text-[11px] text-neutral-400">
                          <input type="number" min={1} max={60} step={1} value={d.importFps} data-testid="timeline-video-fps"
                            onChange={(e) => setVideoDraft({ ...d, importFps: Math.max(1, Math.min(60, Math.round(Number(e.target.value) || 1))) })}
                            className="atelier-field h-6 w-12 px-1 text-center text-[11px]" />
                          <span className="text-[10px] text-neutral-500">fps</span>
                          <div className="flex items-center gap-0.5">
                            {VIDEO_IMPORT_FPS_PRESETS.map((preset) => (
                              <button key={preset} type="button" onClick={() => setVideoDraft({ ...d, importFps: preset })}
                                className={`rounded px-1 py-0.5 text-[10px] ${d.importFps === preset ? 'bg-indigo-500/30 text-indigo-100' : 'bg-neutral-800/70 text-neutral-400 hover:text-neutral-200'}`}>
                                {preset}
                              </button>
                            ))}
                          </div>
                          <label className="ml-1 flex cursor-pointer items-center gap-1 text-[10px] text-neutral-400" title={t.animation.videoKeepTimingTitle}>
                            <input type="checkbox" checked={d.keepRealtimeHold}
                              onChange={(e) => setVideoDraft({ ...d, keepRealtimeHold: e.target.checked })}
                              className="h-3 w-3 accent-indigo-500" />
                            <span>{t.animation.videoKeepTiming}</span>
                          </label>
                        </div>
                      ) : (
                        <label className="flex shrink-0 items-center gap-1 text-[11px] text-neutral-400">{t.animation.shootOn}
                          <select value={d.step} data-testid="timeline-video-step" onChange={(e) => setVideoDraft({ ...d, step: Number(e.target.value) })} className="atelier-field h-6 px-1 text-[11px]">
                            {[1, 2, 3, 4, 6, 8].map((n) => <option key={n} value={n}>{n}</option>)}
                          </select>
                        </label>
                      )}
                      <button type="button" data-testid="timeline-video-import" disabled={count === 0 || d.busy}
                        title={t.animation.videoImportTitle.replace('{max}', String(MAX_VIDEO_FRAMES))}
                        onClick={async () => {
                          setVideoDraft({ ...d, busy: true });
                          const ok = await onImportVideoFrames(d.file, {
                            start: d.start,
                            end: d.end,
                            step: d.step,
                            fps,
                            mode: d.mode,
                            importFps: d.importFps,
                            keepRealtimeHold: d.keepRealtimeHold,
                          });
                          setVideoDraft(ok ? null : { ...d, busy: false });
                          if (ok) setPanel(null);
                        }}
                        className={chip(true)}>
                        {d.busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                        {t.animation.videoImport.replace('{count}', String(count))}
                        {plan && plan.hold > 1 ? ` (×${plan.hold})` : ''}
                      </button>
                      </>)}
                    </>
                  )}
                  <button type="button" onClick={() => setPanel(null)} className={`${iconBtn} ml-auto`}>{t.common.close}</button>
                </>
              );
            })()}
            {panel === 'keyframes' && activeLayer && onUpdateLayerKeyframes && (() => {
              const kfs = activeLayer.meta?.keyframes ?? [];
              const defPx = Math.round(canvasWidth / 2);
              const defPy = Math.round(canvasHeight / 2);
              const curEval = liveKeyframeEval ?? evaluateTransformKeyframes(kfs, time, defPx, defPy);
              const exactKf = kfs.find((k) => Math.round(k.frame) === time);
              const curEasing: KeyframeEasing = exactKf?.easing ?? 'easeInOut';
              const curBezier: [number, number, number, number] = exactKf?.bezier ?? [0.42, 0, 0.58, 1];
              const commitKf = (patch: Partial<TransformKeyframe>) => {
                const nextKf: TransformKeyframe = {
                  frame: time,
                  x: exactKf?.x ?? Math.round(curEval.x),
                  y: exactKf?.y ?? Math.round(curEval.y),
                  scaleX: exactKf?.scaleX ?? curEval.scaleX,
                  scaleY: exactKf?.scaleY ?? curEval.scaleY,
                  rotation: exactKf?.rotation ?? curEval.rotation,
                  pivotX: exactKf?.pivotX ?? Math.round(curEval.pivotX),
                  pivotY: exactKf?.pivotY ?? Math.round(curEval.pivotY),
                  opacity: exactKf?.opacity ?? curEval.opacity,
                  easing: exactKf?.easing ?? curEasing,
                  bezier: exactKf?.bezier ?? curBezier,
                  ...patch,
                };
                onUpdateLayerKeyframes(activeLayer.id, upsertTransformKeyframe(kfs, nextKf));
              };
              const handleCopyKf = () => {
                setCopiedKeyframe({
                  frame: time,
                  x: exactKf?.x ?? Math.round(curEval.x),
                  y: exactKf?.y ?? Math.round(curEval.y),
                  scaleX: exactKf?.scaleX ?? curEval.scaleX,
                  scaleY: exactKf?.scaleY ?? curEval.scaleY,
                  rotation: exactKf?.rotation ?? curEval.rotation,
                  pivotX: exactKf?.pivotX ?? Math.round(curEval.pivotX),
                  pivotY: exactKf?.pivotY ?? Math.round(curEval.pivotY),
                  opacity: exactKf?.opacity ?? curEval.opacity,
                  easing: curEasing,
                  ...(curEasing === 'cubicBezier' ? { bezier: [...curBezier] as [number, number, number, number] } : {}),
                });
              };
              const handlePasteKf = () => {
                if (!copiedKeyframe) return;
                onUpdateLayerKeyframes(
                  activeLayer.id,
                  upsertTransformKeyframe(kfs, {
                    ...copiedKeyframe,
                    frame: time,
                    ...(copiedKeyframe.bezier ? { bezier: [...copiedKeyframe.bezier] as [number, number, number, number] } : {}),
                  })
                );
              };
              const numBox = (
                label: string,
                val: number,
                step: number,
                onSet: (n: number) => void,
                opts?: { w?: string; min?: number; max?: number; testId?: string }
              ) => (
                <label className="flex shrink-0 items-center gap-0.5 text-[10px] text-neutral-400">
                  <span className="whitespace-nowrap">{label}</span>
                  <input
                    type="number"
                    step={step}
                    min={opts?.min}
                    max={opts?.max}
                    data-testid={opts?.testId}
                    value={Number.isFinite(val) ? Number(val.toFixed(1)) : 0}
                    onChange={(e) => {
                      const n = parseFloat(e.target.value);
                      if (Number.isFinite(n)) onSet(n);
                    }}
                    className={`h-6 ${opts?.w ?? 'w-12'} rounded border border-neutral-700 bg-neutral-900 px-1 font-mono text-[10px] text-white outline-none`}
                  />
                </label>
              );
              return (
                <>
                  <span className="shrink-0 truncate max-w-[84px] text-[10px] font-semibold text-indigo-300">{activeLayer.name}</span>
                  {onJumpKeyframe && (
                    <>
                      <button type="button" onClick={() => onJumpKeyframe(-1)} title={t.animation.prevKeyframe} aria-label={t.animation.prevKeyframe} className={iconBtn}>◀◆</button>
                      <button type="button" onClick={() => onJumpKeyframe(1)} title={t.animation.nextKeyframe} aria-label={t.animation.nextKeyframe} className={iconBtn}>◆▶</button>
                    </>
                  )}
                  <button type="button" onClick={() => commitKf({})} className={chip(Boolean(exactKf))}>
                    ◆ {t.animation.keyframeAdd}
                  </button>
                  <button
                    type="button"
                    disabled={!exactKf}
                    onClick={() => onUpdateLayerKeyframes(activeLayer.id, removeTransformKeyframe(kfs, time))}
                    className={iconBtn}
                  >
                    <Trash2 className="h-3 w-3" />{t.animation.keyframeRemove}
                  </button>
                  <button
                    type="button"
                    onClick={() => commitKf({ x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0, pivotX: defPx, pivotY: defPy, opacity: 1 })}
                    className={iconBtn}
                  >
                    {t.animation.keyframeReset}
                  </button>
                  <button
                    type="button"
                    data-testid="keyframe-copy-btn"
                    onClick={handleCopyKf}
                    title={t.animation.keyframeCopy}
                    className={iconBtn}
                  >
                    <Copy className="h-3 w-3" />{t.animation.keyframeCopy}
                  </button>
                  <button
                    type="button"
                    disabled={!copiedKeyframe}
                    data-testid="keyframe-paste-btn"
                    onClick={handlePasteKf}
                    title={t.animation.keyframePaste}
                    className={iconBtn}
                  >
                    <ClipboardPaste className="h-3 w-3" />{t.animation.keyframePaste}
                  </button>
                  {onToggleKeyframeHandles && (
                    <button
                      type="button"
                      onClick={onToggleKeyframeHandles}
                      aria-pressed={Boolean(showKeyframeHandles)}
                      title={t.animation.keyframeHandlesTooltip}
                      data-testid="keyframe-handles-toggle"
                      className={chip(Boolean(showKeyframeHandles))}
                    >
                      {t.animation.keyframeHandles}
                    </button>
                  )}
                  {onToggleMotionPath && (
                    <button
                      type="button"
                      onClick={onToggleMotionPath}
                      aria-pressed={Boolean(showMotionPath)}
                      title={t.animation.motionPathTooltip}
                      data-testid="keyframe-motion-path-toggle"
                      className={chip(Boolean(showMotionPath))}
                    >
                      {t.animation.motionPath}
                    </button>
                  )}
                  {numBox(t.animation.keyframeX, curEval.x, 2, (v) => commitKf({ x: v }), { testId: 'keyframe-x-input' })}
                  {numBox(t.animation.keyframeY, curEval.y, 2, (v) => commitKf({ y: v }), { testId: 'keyframe-y-input' })}
                  {numBox(t.animation.keyframeScale, curEval.scaleX * 100, 5, (v) => { const s = Math.max(0.05, v / 100); commitKf({ scaleX: s, scaleY: s }); }, { testId: 'keyframe-scale-input' })}
                  {numBox(t.animation.keyframeRotation, (curEval.rotation * 180) / Math.PI, 5, (deg) => commitKf({ rotation: (deg * Math.PI) / 180 }), { testId: 'keyframe-rot-input' })}
                  {numBox(t.animation.keyframeOpacity, curEval.opacity * 100, 5, (pct) => commitKf({ opacity: Math.max(0, Math.min(1, pct / 100)) }), { min: 0, max: 100, testId: 'keyframe-opacity-input' })}
                  {(['in', 'out'] as const).map((dir) => (
                    <button key={dir} type="button" data-testid={`keyframe-fade-${dir}`} className={chip(false)}
                      title={t.studioPlus.fadeHint.replace('{frames}', String(Math.max(2, Math.round(fps / 2))))}
                      onClick={() => onUpdateLayerKeyframes(activeLayer.id, addOpacityFade(kfs, time, Math.max(2, Math.round(fps / 2)), dir, defPx, defPy))}>
                      {dir === 'in' ? t.studioPlus.fadeIn : t.studioPlus.fadeOut}
                    </button>
                  ))}
                  {numBox(t.animation.keyframePivotX, curEval.pivotX, 4, (v) => commitKf({ pivotX: v }), { testId: 'keyframe-pivot-x-input' })}
                  {numBox(t.animation.keyframePivotY, curEval.pivotY, 4, (v) => commitKf({ pivotY: v }), { testId: 'keyframe-pivot-y-input' })}
                  <KeyframeCurveEditor
                    mode="compact"
                    testIdPrefix="keyframe"
                    easing={curEasing}
                    bezier={curBezier}
                    onChange={({ easing, bezier }) => commitKf({ easing, bezier })}
                  />
                  <button type="button" onClick={() => setPanel(null)} className={`${iconBtn} ml-auto`}>{t.common.done}</button>
                </>
              );
            })()}
            {panel === null && (
              <>
                <button type="button" onClick={onAddFrame} disabled={!can.addCel} title={t.animation.addCel} className={iconBtn}><Plus className="h-3.5 w-3.5" />{t.animation.addCel}</button>
                <button type="button" onClick={onDuplicateFrame} disabled={!can.addCel || !current || current.ref !== undefined || current.isGroup} title={t.animation.duplicateCel} className={iconBtn}><Copy className="h-3.5 w-3.5" />{t.animation.duplicateCel}</button>
                <button type="button" onClick={() => setPanel('reuse')} disabled={!can.addCel || realCels.length === 0} title={t.animation.cel} className={iconBtn}><Repeat className="h-3.5 w-3.5" /></button>
                {onPlaceMouthShapes && (
                  <button type="button" data-testid="timeline-lipsync-btn" onClick={() => setPanel('lipsync')} disabled={!can.addCel || realCels.length === 0}
                    title={t.animation.lipSyncTitle} className={iconBtn}><Smile className="h-3.5 w-3.5" />{t.animation.lipSync}</button>
                )}
                {onImportVideoFrames && (
                  <button type="button" data-testid="timeline-video-btn" onClick={() => setPanel('video')} disabled={!can.createFolder}
                    title={onAddVideo ? t.liveLayers.videoModeObjectTitle : t.animation.videoFramesTitle} className={iconBtn}><Film className="h-3.5 w-3.5" />{onAddVideo ? t.liveLayers.kindVideo : t.animation.videoFrames}</button>
                )}
                <button
                  type="button"
                  data-testid="timeline-3d-kf-btn"
                  onClick={() => setPanel('scene3d')}
                  title={t.animation.scene3dKeyframesTitle}
                  className={chip((scene3d.keyframes?.length ?? 0) > 0)}
                >
                  <Box className="h-3.5 w-3.5" />
                  {t.animation.scene3dKeyframes}
                  {(scene3d.keyframes?.length ?? 0) > 0 ? ` (${scene3d.keyframes!.length})` : ''}
                </button>
                <button type="button" onClick={onAddBlank} disabled={!can.addCel} title={t.animation.blankFrame} className={iconBtn}>
                  <span aria-hidden className="text-sm leading-none text-neutral-400">×</span>{t.animation.blankFrame}
                </button>
                <button
                  type="button"
                  disabled={!can.addCel || (!selection && !current)}
                  title={t.animation.repeatModalTitle}
                  onClick={() => {
                    const folderId = selection?.folderId ?? activeFolderId;
                    const ids = selection && selection.ids.size > 0
                      ? (tracks.find((tr) => tr.folderId === selection.folderId)?.entries.filter((x) => selection.ids.has(x.id)).map((x) => x.id) ?? [])
                      : current ? [current.id] : [];
                    if (!folderId || ids.length === 0) return;
                    setRepeatModal({ folderId, entryIds: ids, mode: 'count', count: 2, busy: false });
                  }}
                  className={iconBtn}
                >
                  <Repeat2 className="h-3.5 w-3.5" />{t.animation.repeatCels}
                </button>
                {onOpenCelColor && (
                  <button
                    type="button"
                    data-testid="timeline-cel-color"
                    disabled={!can.addCel || !current}
                    title={t.celColor.tooltip}
                    onClick={() => { const folderId = selection?.folderId ?? activeFolderId; if (folderId) { onOpenCelColor(folderId); } }}
                    className={iconBtn}
                  >
                    <PaintBucket className="h-3.5 w-3.5" />{t.celColor.title}
                  </button>
                )}
                {onOpenSpacing && (
                  <button
                    type="button"
                    data-testid="timeline-spacing"
                    disabled={!can.addCel || (!selection && !current)}
                    title={t.spacingChart.tooltip}
                    onClick={() => {
                      const folderId = selection?.folderId ?? activeFolderId;
                      if (!folderId) return;
                      onOpenSpacing(folderId, selection ? [...selection.ids] : [], current?.id ?? null);
                    }}
                    className={iconBtn}
                  >
                    <AlignVerticalSpaceAround className="h-3.5 w-3.5" />{t.spacingChart.title}
                  </button>
                )}
                <button
                  type="button"
                  data-testid="timeline-renumber-cels-btn"
                  disabled={!activeFolderId || realCels.length === 0}
                  title={t.animation.renameInOrderTooltip}
                  onClick={() => activeFolderId && onRenameInOrder(activeFolderId)}
                  className={iconBtn}
                >
                  <ListOrdered className="h-3.5 w-3.5" />{t.animation.renameInOrder}
                </button>
                {selectedClips && selectedClips.indices.size >= 2 && onBatchMoveTrackClips && (
                  <div
                    data-testid="timeline-batch-clip-bar"
                    className="flex shrink-0 items-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-200"
                  >
                    <span>{t.xsheet.batchSelectedCount.replace('{count}', String(selectedClips.indices.size))}</span>
                    <button
                      type="button"
                      data-testid="timeline-batch-shift-left"
                      onClick={() => onBatchMoveTrackClips(selectedClips.folderId, [...selectedClips.indices], -1)}
                      className="rounded bg-neutral-900/80 px-1.5 py-0.5 hover:bg-neutral-800"
                    >
                      −1f
                    </button>
                    <button
                      type="button"
                      data-testid="timeline-batch-shift-right"
                      onClick={() => onBatchMoveTrackClips(selectedClips.folderId, [...selectedClips.indices], 1)}
                      className="rounded bg-neutral-900/80 px-1.5 py-0.5 hover:bg-neutral-800"
                    >
                      +1f
                    </button>
                    <button
                      type="button"
                      data-testid="timeline-batch-clear"
                      onClick={() => setSelectedClips(null)}
                      className="rounded px-1 text-neutral-300 hover:text-white"
                      title={t.xsheet.batchClearSelection}
                    >
                      ×
                    </button>
                  </div>
                )}
                {(() => {
                  const canSplitAtTime = Boolean(activeFolderId && onSplitTrackClip && planSplitTrackClip(entries, time));
                  const activeClips = trackClipsOf(entries);
                  const activeClipIdx = activeClips.findIndex((c) => time >= c.startFrame && time < c.endFrame);
                  const mergeTargetIdx = activeClipIdx > 0 ? activeClipIdx : activeClipIdx === 0 && activeClips.length > 1 ? 1 : -1;
                  const canMergeAtTime = Boolean(activeFolderId && onMergeTrackClips && mergeTargetIdx > 0);
                  return (
                    <>
                      <button
                        type="button"
                        data-testid="timeline-split-clip-btn"
                        disabled={!canSplitAtTime}
                        title={t.animation.splitClipTooltip}
                        onClick={() => activeFolderId && onSplitTrackClip?.(activeFolderId, time)}
                        className={iconBtn}
                      >
                        <Scissors className="h-3.5 w-3.5" />{t.animation.splitClip}
                      </button>
                      <button
                        type="button"
                        data-testid="timeline-merge-clips-btn"
                        disabled={!canMergeAtTime}
                        title={t.animation.mergeClipsTooltip}
                        onClick={() => activeFolderId && mergeTargetIdx > 0 && onMergeTrackClips?.(activeFolderId, mergeTargetIdx)}
                        className={iconBtn}
                      >
                        <Link2 className="h-3.5 w-3.5" />{t.animation.mergeClips}
                      </button>
                    </>
                  );
                })()}
                <span className="mx-1 h-4 w-px shrink-0 bg-neutral-800" />
                {current
                  ? holdStepper(t.animation.celHoldFrames, current.hold, (n) => onSetHold(Math.max(1, Math.min(MAX_HOLD, n))), canEditEntry)
                  : <span className="shrink-0 text-neutral-500">—</span>}
                {onSetEntriesHold && activeFolderId && (
                  <span className="flex shrink-0 items-center gap-0.5" data-testid="timeline-shoot-on">
                    <span className="text-[10px] text-neutral-500">{t.animation.shootOn}</span>
                    {[1, 2, 3, 4].map((n) => {
                      const picked = selection?.folderId === activeFolderId && selection.ids.size > 0 ? [...selection.ids] : null;
                      const tip = (picked ? t.animation.shootOnSelectedTitle : t.animation.shootOnTrackTitle).replace(/\{n\}/g, String(n));
                      return (
                        <button key={n} type="button" data-testid={`timeline-shoot-on-${n}`} disabled={entries.length === 0}
                          title={tip} aria-label={tip}
                          onClick={() => onSetEntriesHold(activeFolderId, picked, n)}
                          className={`${iconBtn} !px-1.5 font-mono`}>{n}</button>
                      );
                    })}
                  </span>
                )}
                <button type="button" onClick={() => onMoveFrame(-1)} disabled={!canEditEntry || currentIdx <= 0} title={t.animation.prevCel} aria-label={t.animation.prevCel} className={iconBtn}>◀</button>
                <button type="button" onClick={() => onMoveFrame(1)} disabled={!canEditEntry || currentIdx < 0 || currentIdx >= entries.length - 1} title={t.animation.nextCel} aria-label={t.animation.nextCel} className={iconBtn}>▶</button>
                <button type="button" onClick={onDeleteFrame} disabled={!canEditEntry || entries.length <= 1} title={t.animation.deleteCel} aria-label={t.animation.deleteCel} className={`${iconBtn} hover:!text-rose-400`}><Trash2 className="h-3.5 w-3.5" /></button>
                <span className="mx-1 h-4 w-px shrink-0 bg-neutral-800" />
                <button type="button"
                  disabled={!canEditEntry || !current}
                  aria-pressed={current?.mark === 'key'}
                  title={t.animation.celMarkKey}
                  onClick={() => current && onUpdateCelMeta(current.id, { mark: current.mark === 'key' ? null : 'key' })}
                  className={chip(current?.mark === 'key')}>○</button>
                <button type="button"
                  disabled={!canEditEntry || !current}
                  aria-pressed={current?.mark === 'inbetween'}
                  title={t.animation.celMarkInbetween}
                  onClick={() => current && onUpdateCelMeta(current.id, { mark: current.mark === 'inbetween' ? null : 'inbetween' })}
                  className={chip(current?.mark === 'inbetween')}>●</button>
                <button type="button"
                  disabled={!canEditEntry || !current}
                  aria-pressed={Boolean(current?.note)}
                  title={current?.note ? `${t.animation.celNote}: ${current.note}` : t.animation.celNote}
                  onClick={() => current && setNoteModal({ entryId: current.id, label: current.blank ? t.animation.blankFrame : current.label, text: current.note ?? '' })}
                  className={chip(Boolean(current?.note))}><MessageSquare className="h-3.5 w-3.5" /></button>
                <button type="button"
                  disabled={!can.editFolder}
                  aria-pressed={activeLabels.some((l) => l.frame === time)}
                  title={t.animation.timelineLabelAdd}
                  onClick={() => {
                    const existing = activeLabels.find((l) => l.frame === time);
                    setLabelModal({ frame: time, text: existing?.text ?? '', existing: Boolean(existing) });
                  }}
                  className={chip(activeLabels.some((l) => l.frame === time))}><Tag className="h-3.5 w-3.5" />{t.animation.timelineLabel}</button>
                {can.editFolder && (
                  <button type="button" onClick={onToggleShared} aria-pressed={Boolean(active?.shared)}
                    title={t.animation.sharedFolderTooltip}
                    className={`${chip(Boolean(active?.shared))} ml-1`}><Users className="h-3.5 w-3.5" />{t.animation.trackShared}</button>
                )}
                <button type="button" onClick={onCreateFolder} disabled={!can.createFolder} title={t.animation.createFolder} className={`${iconBtn} ml-auto`}>
                  <Folder className="h-3.5 w-3.5" />{t.animation.newTrack}
                </button>
                {onDuplicateTrackBlank && (
                  <button type="button" data-testid="timeline-duplicate-track-blank" onClick={() => activeFolderId && onDuplicateTrackBlank(activeFolderId)}
                    disabled={!can.createFolder || !activeFolderId} title={t.animation.duplicateTrackBlankTitle} className={iconBtn}>
                    <FolderPlus className="h-3.5 w-3.5" />{t.animation.duplicateTrackBlank}
                  </button>
                )}
              </>
            )}
          </div>
          )}

          {/* Tracks (horizontally virtualized so 10,000+ frames stay <100 DOM nodes) */}
          {(() => {
            const visFrameStart = Math.max(0, Math.floor((gridViewport.left - trackLabelWidth) / CELL) - 4);
            const visFrameEnd = Math.min(shownLength - 1, Math.ceil((gridViewport.left - trackLabelWidth + gridViewport.width) / CELL) + 4);
            const visFrames: number[] = [];
            const rulerStep = timelineRulerStep(CELL, fps);
            for (let f = visFrameStart; f <= visFrameEnd; f++) visFrames.push(f);
            return (
          <div ref={gridRef} className="relative min-h-0 flex-1 select-none overflow-auto" style={{ touchAction: 'none' }} data-testid="timeline-grid"
            onScroll={(e) => syncGridViewport(e.currentTarget, CELL)}
            onPointerDown={() => rootRef.current?.focus({ preventScroll: true })}>
            <div className="relative" style={{ width: trackLabelWidth + shownLength * CELL, minWidth: '100%' }}>
              {/* Ruler */}
              <div className="sticky top-0 z-30 flex border-b border-neutral-800 bg-neutral-900" style={{ height: RULER_HEIGHT }}>
                <div style={{ width: trackLabelWidth }} className="sticky left-0 z-10 flex shrink-0 items-center gap-0.5 border-r border-neutral-800 bg-neutral-900 px-1 text-[10px] leading-5 text-neutral-500"
                  title={t.animation.timelineZoomTitle}>
                  <span className="min-w-0 flex-1 truncate">{t.animation.framesHeader}</span>
                  {!isPhone && <button type="button" data-testid="timeline-zoom-out" aria-label={t.animation.timelineZoomOut} title={t.animation.timelineZoomOut}
                    disabled={cellWidth <= TIMELINE_CELL_MIN} onClick={() => zoomBy(1 / 1.5)}
                    className="flex h-4 w-4 items-center justify-center rounded text-neutral-400 hover:bg-white/10 hover:text-white disabled:opacity-30"><Minus className="h-3 w-3" /></button>}
                  {!isPhone && <button type="button" data-testid="timeline-zoom-in" aria-label={t.animation.timelineZoomIn} title={t.animation.timelineZoomIn}
                    disabled={cellWidth >= TIMELINE_CELL_MAX} onClick={() => zoomBy(1.5)}
                    className="flex h-4 w-4 items-center justify-center rounded text-neutral-400 hover:bg-white/10 hover:text-white disabled:opacity-30"><Plus className="h-3 w-3" /></button>}
                  <button type="button" data-testid="timeline-zoom-fit" aria-label={t.animation.timelineZoomFit} title={t.animation.timelineZoomFit}
                    onClick={zoomToFit}
                    className={`flex h-4 items-center justify-center rounded text-neutral-400 hover:bg-white/10 hover:text-white ${isPhone ? 'w-8' : 'w-4'}`}><MoveHorizontal className="h-3 w-3" /></button>
                </div>
                <div role="slider" aria-label={t.animation.timeAria} aria-valuemin={1} aria-valuemax={shownLength} aria-valuenow={time + 1} tabIndex={0}
                  title={t.animation.rulerDragHint}
                  data-testid="timeline-ruler"
                  onPointerDown={startRulerDrag}
                  onClick={(e) => { if (e.detail === 0) engine.goTo(timeAt(e)); }}
                  onDoubleClick={(e) => {
                    if (!can.editFolder) return;
                    const f = timeAt(e);
                    const existing = activeLabels.find((l) => l.frame === f);
                    setLabelModal({ frame: f, text: existing?.text ?? '', existing: Boolean(existing) });
                  }}
                  onContextMenu={(e) => {
                    if (rulerDraggedRef.current) e.preventDefault();
                    if (!can.editFolder || rulerDraggedRef.current) return;
                    e.preventDefault();
                    const f = timeAt(e);
                    const existing = activeLabels.find((l) => l.frame === f);
                    setLabelModal({ frame: f, text: existing?.text ?? '', existing: Boolean(existing) });
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowRight') engine.goToNextFrame();
                    if (e.key === 'ArrowLeft') engine.goToPrevFrame();
                    if (e.key === 'Home') engine.goToStart();
                    if (e.key === 'End') engine.goToEnd();
                  }}
                  className="relative cursor-pointer" style={{ width: shownLength * CELL }}>
                  {range && <div className="absolute inset-y-0 bg-amber-500/20" style={{ left: range.start * CELL, width: (range.end - range.start + 1) * CELL }} />}
                  {/* RAM Proxy: frames that play back from the cache (virtualized to visible frame range) */}
                  {ramProxy && cacheRuns
                    .filter((r) => r.end >= visFrameStart && r.start <= visFrameEnd)
                    .map((r) => (
                      <div key={r.start} aria-hidden data-anim-cache-run={`${r.start}-${r.end}`}
                        className="atelier-ram-cache-run pointer-events-none absolute top-0 z-[1] h-[3px] rounded-b-sm bg-emerald-400/90"
                        style={{ left: r.start * CELL, width: (r.end - r.start + 1) * CELL }} />
                    ))}
                  {visFrames.map((f) => {
                    // Zoomed in: every frame labelled. Zoomed out: every 2 / 5 / 10 frames, then whole seconds
                    if (rulerStep.every === 1) {
                      // Seconds + frames: each second starts with a bright "s+1", the frames after it count up
                      const second = timecode === 'sf' ? f % fps === 0 : f % 6 === 0;
                      return (
                        <span key={f} className={`absolute top-0 h-5 border-l text-[9px] leading-5 ${second ? 'border-neutral-500 font-bold text-neutral-200' : 'border-neutral-800 text-neutral-600'} ${f >= length ? 'opacity-40' : ''}`}
                          style={{ left: f * CELL, width: CELL, paddingLeft: 2 }}>{timecode === 'sf' && !second ? (f % fps) + 1 : tc(f)}</span>
                      );
                    }
                    const labelled = f % rulerStep.every === 0;
                    const second = f % Math.max(1, Math.round(fps)) === 0;
                    if (!labelled && !second && CELL < 6) return null;
                    const text = rulerStep.seconds ? `${Math.round(f / Math.max(1, fps))}s` : timecode === 'sf' ? tc(f) : String(f + 1);
                    return (
                      <span key={f} data-ruler-label={labelled ? 'true' : undefined}
                        className={`absolute top-0 border-l text-[9px] leading-5 whitespace-nowrap ${labelled ? 'h-5 border-neutral-500 font-bold text-neutral-200' : second ? 'h-3 border-neutral-600' : 'h-2 border-neutral-800'} ${f >= length ? 'opacity-40' : ''}`}
                        style={{ left: f * CELL, paddingLeft: labelled ? 2 : 0 }}>{labelled ? text : null}</span>
                    );
                  })}
                  {/* End of the timeline */}
                  <div aria-hidden className="pointer-events-none absolute inset-y-0 w-0.5 bg-sky-500" style={{ left: (lengthDrag ?? length) * CELL - 1 }} />
                  {can.editFolder && (
                    <span aria-hidden data-testid="timeline-length-handle" title={t.animation.lengthDragHint} onPointerDown={startLengthDrag}
                      className="absolute inset-y-0 z-[3] w-2 cursor-ew-resize rounded-r-sm bg-sky-500/70 hover:bg-sky-400 [@media(pointer:coarse)]:w-4"
                      style={{ left: (lengthDrag ?? length) * CELL }} />
                  )}
                  {lengthDrag !== null && (
                    <span className="pointer-events-none absolute top-0.5 z-[4] whitespace-nowrap rounded bg-sky-500 px-1 font-mono text-[9px] font-bold leading-4 text-black"
                      style={{ left: lengthDrag * CELL + 18 }}>{tc(lengthDrag - 1)}</span>
                  )}
                  {/* Both ends of the playback range; with the range row open there is something to drag even before one is set */}
                  {(range || panel === 'range') && (['start', 'end'] as const).map((edge) => {
                    const shown = range ?? { start: 0, end: length - 1 };
                    return (
                      <span key={edge} aria-hidden data-testid={`timeline-range-${edge}`} title={t.animation.rangeDragHint} onPointerDown={(e) => startRangeEdgeDrag(e, edge)}
                        className={`absolute inset-y-0 z-[2] cursor-ew-resize bg-amber-400/80 hover:bg-amber-300 w-2 [@media(pointer:coarse)]:w-3.5 ${edge === 'start' ? 'rounded-l-sm' : '-translate-x-full rounded-r-sm'}`}
                        style={{ left: (edge === 'start' ? shown.start : shown.end + 1) * CELL }} />
                    );
                  })}
                </div>
              </div>
              {/* Timeline Labels Lane */}
              {showLabelRow && (
                <div data-timeline-labels className="sticky z-30 flex border-b border-neutral-800/80 bg-neutral-950/90" style={{ top: RULER_HEIGHT, height: RULER_HEIGHT }}>
                  <div style={{ width: trackLabelWidth }} className="sticky left-0 z-10 flex shrink-0 items-center gap-1 border-r border-neutral-800 bg-neutral-900 px-1.5 text-[9px] font-semibold text-sky-300 truncate">
                    <Tag className="h-2.5 w-2.5 shrink-0" /><span className="truncate">{t.animation.timelineLabel}</span>
                  </div>
                  <div className="relative" style={{ width: shownLength * CELL }}>
                    {activeLabels
                      .filter((lbl) => lbl.frame >= visFrameStart - 6 && lbl.frame <= visFrameEnd + 2)
                      .map((lbl) => (
                        <button
                          key={lbl.frame}
                          type="button"
                          data-timeline-label={lbl.frame}
                          onClick={(ev) => {
                            ev.stopPropagation();
                            engine.goTo(lbl.frame);
                          }}
                          onContextMenu={(ev) => {
                            if (!can.editFolder) return;
                            ev.preventDefault();
                            ev.stopPropagation();
                            setLabelModal({ frame: lbl.frame, text: lbl.text, existing: true });
                          }}
                          onDoubleClick={(ev) => {
                            if (!can.editFolder) return;
                            ev.stopPropagation();
                            setLabelModal({ frame: lbl.frame, text: lbl.text, existing: true });
                          }}
                          title={`${t.animation.timelineLabelFrame.replace('{frame}', String(lbl.frame + 1))}: ${lbl.text}`}
                          style={{ left: lbl.frame * CELL + 1 }}
                          className={`absolute top-0.5 z-10 flex h-4 max-w-[132px] items-center gap-0.5 truncate rounded px-1.5 text-[9px] font-semibold leading-none transition-colors ${
                            lbl.frame === time
                              ? 'border border-sky-400/80 bg-sky-500/30 text-sky-100'
                              : 'border border-sky-500/40 bg-sky-950/80 text-sky-300 hover:bg-sky-900/80 hover:text-white'
                          }`}
                        >
                          <span className="truncate">{lbl.text}</span>
                        </button>
                      ))}
                  </div>
                </div>
              )}
              {/* Active Layer Transform Keyframes Lane */}
              {showKfRow && (
                <div className="flex border-b border-neutral-800/80 bg-neutral-950/80" style={{ height: RULER_HEIGHT }}>
                  <button
                    type="button"
                    onClick={() => setPanel(panel === 'keyframes' ? null : 'keyframes')}
                    className="sticky left-0 z-[21] flex shrink-0 items-center gap-1 border-r border-neutral-800 bg-neutral-900 px-1.5 text-[9px] font-semibold text-amber-300 truncate"
                    title={t.animation.keyframeSection}
                    style={{ width: trackLabelWidth }}
                  >
                    <span>◆</span><span className="truncate">{activeLayer!.name}</span>
                  </button>
                  <div className="relative cursor-pointer" style={{ width: shownLength * CELL }}
                    onClick={(e) => {
                      const f = timeAt(e);
                      engine.goTo(f);
                      setPanel('keyframes');
                    }}
                  >
                    {activeKfs
                      .filter((k) => k.frame >= visFrameStart && k.frame <= visFrameEnd)
                      .map((k) => {
                        const isDraggingThis =
                          kfDrag?.started &&
                          kfDrag.kind === 'layer' &&
                          kfDrag.layerId === activeLayer!.id &&
                          kfDrag.fromFrame === k.frame;
                        return (
                          <button
                            key={k.frame}
                            type="button"
                            data-testid={`layer-kf-diamond-${k.frame}`}
                            onPointerDown={(e) =>
                              startKeyframeDiamondDrag(e, activeLayer!.id, 'layer', k.frame, activeKfs)
                            }
                            onClick={(e) => {
                              e.stopPropagation();
                              if (kfSuppressClickRef.current) {
                                kfSuppressClickRef.current = false;
                                return;
                              }
                              engine.goTo(k.frame);
                              setPanel('keyframes');
                            }}
                            title={`#${k.frame + 1} (${k.easing}) · ${t.animation.keyframeDragMoveHint}`}
                            style={{ left: k.frame * CELL + CELL / 2 }}
                            className={`absolute top-1/2 -translate-x-1/2 -translate-y-1/2 text-[11px] leading-none transition-transform hover:scale-125 cursor-ew-resize touch-none ${
                              isDraggingThis
                                ? 'text-indigo-400/35'
                                : Math.round(k.frame) === time
                                ? 'text-amber-300 scale-125'
                                : 'text-indigo-400'
                            }`}
                          >
                            ◆
                          </button>
                        );
                      })}
                    {kfDrag?.started && kfDrag.kind === 'layer' && kfDrag.layerId === activeLayer!.id && (
                      <div
                        className="pointer-events-none absolute top-1/2 z-20 flex -translate-x-1/2 -translate-y-1/2 items-center gap-0.5"
                        style={{ left: kfDrag.targetFrame * CELL + CELL / 2 }}
                      >
                        <span className="text-[12px] leading-none text-amber-300 drop-shadow">◆</span>
                        <span className="rounded bg-amber-500/90 px-1 text-[8px] font-bold text-neutral-950">
                          #{kfDrag.targetFrame + 1}
                        </span>
                      </div>
                    )}
                  </div>
                </div>
              )}
              {showAdjustmentRow && activeLayer && (
                <AdjustmentKeysLane layer={activeLayer} keys={activeAdjustmentKeys} cell={CELL} height={RULER_HEIGHT}
                  labelWidth={trackLabelWidth} maxFrame={Math.max(0, length - 1)} time={time}
                  visStart={visFrameStart} visEnd={visFrameEnd} width={shownLength * CELL}
                  onGoTo={(frame) => engine.goTo(frame)}
                  onChange={onUpdateAdjustmentKeys ? (keys) => onUpdateAdjustmentKeys(activeLayer.id, keys) : undefined} />
              )}
              {tracks.map((track) => {
                const isActive = track.folderId === activeFolderId;
                const owner = ownerNames[track.ownerId ?? ''] ?? '';
                const folderPaletteColor = track.paletteColor || null;
                const color = folderPaletteColor || getUserColor(track.ownerId).hex;
                const clips = trackClipsOf(track.entries);
                const clipIndexOfEntry = new Map<string, number>();
                for (const c of clips) {
                  for (const eid of c.entryIds) clipIndexOfEntry.set(eid, c.clipIndex);
                }
                return (
                  <div key={track.folderId} className={`flex border-b border-neutral-800/70 ${isActive ? 'bg-rose-950/20' : ''}`} style={{ height: ROW }}>
                    <button type="button" onClick={() => onSelectCell(track.folderId, time)} aria-pressed={isActive}
                      aria-label={`${track.name} (${owner}${track.shared ? ` · ${t.animation.trackShared}` : ''})`}
                      data-testid={`timeline-track-label-${track.folderId}`}
                      data-palette-color={folderPaletteColor ?? ''}
                      className={`sticky left-0 z-[21] flex shrink-0 flex-col justify-center border-r border-l-4 border-neutral-800 bg-neutral-950 px-1.5 text-left ${isActive ? 'text-white' : 'text-neutral-400'}`}
                      style={{
                        width: trackLabelWidth,
                        borderLeftColor: color,
                        // A tint over the solid background: the frames pass behind the name
                        backgroundImage: folderPaletteColor ? `linear-gradient(${folderPaletteColor}18, ${folderPaletteColor}18)` : undefined,
                      }}>
                      <span className="flex items-center gap-1 truncate text-[11px] font-bold">
                        {folderPaletteColor && (
                          <span aria-hidden className="h-2 w-2 shrink-0 rounded-full ring-1 ring-black/40" style={{ backgroundColor: folderPaletteColor }} />
                        )}
                        <span className="truncate">{track.name}</span>
                      </span>
                      <span className="truncate text-[9px] text-neutral-500">{owner}{track.shared ? `・${t.animation.trackShared}` : ''}・{trackLength(track.entries)}</span>
                    </button>
                    <div className="relative" style={{ width: shownLength * CELL }}
                      onClick={(e) => {
                        if (suppressClickRef.current) {
                          suppressClickRef.current = false;
                          return;
                        }
                        // An empty frame (not a cel) clears the selection
                        if (!(e.target as HTMLElement).closest('[data-entry], [data-clip-bar]')) setSelection(null);
                        onSelectCell(track.folderId, timeAt(e));
                      }}>
                      {/* CSP-style Track Clip containers & draggable top header bars (moves the entire folder/clip on the timeline) */}
                      {clips.map((clip) => {
                        if (clip.endFrame - 1 < visFrameStart || clip.startFrame > visFrameEnd) return null;
                        const clipSpan = Math.max(1, clip.endFrame - clip.startFrame);
                        const clipEditable = can.editableEntryIds.has(clip.firstEntryId);
                        const isClipSelected = Boolean(
                          selectedClips &&
                          selectedClips.folderId === track.folderId &&
                          selectedClips.indices.has(clip.clipIndex),
                        );
                        const isDraggingThisClip =
                          drag?.started &&
                          drag.mode === 'clip' &&
                          drag.fromFolderId === track.folderId &&
                          (drag.clipIndex === clip.clipIndex || Boolean(drag.clipIndices?.includes(clip.clipIndex)));
                        const clipAccent = folderPaletteColor || '#6366F1';
                        const headerText = getPaletteContrastColor(clipAccent);
                        const leftPx = clip.startFrame * CELL + (clip.clipIndex > 0 ? 1 : 0);
                        const widthPx = Math.max(CELL - 2, clipSpan * CELL - (clip.clipIndex > 0 ? 2 : 1));
                        const lastClipEntryId = clip.entryIds[clip.entryIds.length - 1];
                        const canTrimEnd = Boolean(lastClipEntryId && can.editableEntryIds.has(lastClipEntryId));
                        return (
                          <React.Fragment key={`clip-${track.folderId}-${clip.clipIndex}-${clip.firstEntryId}`}>
                            <div
                              data-clip-bar
                              data-testid={`timeline-clip-${track.folderId}-${clip.clipIndex}`}
                              data-clip-selected={isClipSelected ? 'true' : undefined}
                              data-clip-start={clip.startFrame}
                              data-clip-end={clip.endFrame}
                              style={{
                                left: leftPx,
                                width: widthPx,
                                backgroundColor: folderPaletteColor ? `${folderPaletteColor}24` : 'rgba(99, 102, 241, 0.12)',
                                borderColor: isClipSelected ? '#F59E0B' : folderPaletteColor ? `${folderPaletteColor}80` : 'rgba(115, 115, 115, 0.5)',
                              }}
                              className={`pointer-events-none absolute top-0.5 bottom-0.5 rounded-md border transition-opacity ${
                                isClipSelected ? 'ring-1 ring-amber-400/70' : ''
                              } ${
                                isDraggingThisClip ? 'opacity-40' : ''
                              }`}
                            />
                            <div
                              data-clip-bar
                              data-clip-drag-handle
                              data-testid={`timeline-clip-handle-${track.folderId}-${clip.clipIndex}`}
                              title={`${t.animation.dragClipHint} · ${t.xsheet.batchSelectHint}`}
                              onPointerDown={(ev) => startClipDrag(ev, track, clip)}
                              onContextMenu={(ev) => {
                                ev.preventDefault();
                                ev.stopPropagation();
                                const grid = gridRef.current;
                                const clickedFrame = grid
                                  ? Math.max(clip.startFrame, Math.min(clip.endFrame - 1, Math.floor((ev.clientX - grid.getBoundingClientRect().left + grid.scrollLeft - trackLabelWidth) / CELL)))
                                  : clip.startFrame;
                                const hitIdx = entryIndexAt(track.entries, clickedFrame);
                                const hitEntry = track.entries[hitIdx] ?? track.entries[clip.startIndex];
                                if (!hitEntry) return;
                                onSelectCell(track.folderId, clickedFrame);
                                setCelMenu({
                                  entryId: hitEntry.id,
                                  folderId: track.folderId,
                                  frame: clickedFrame,
                                  clipIndex: clip.clipIndex,
                                  x: ev.clientX,
                                  y: ev.clientY,
                                });
                              }}
                              style={{
                                left: leftPx,
                                width: widthPx,
                                backgroundColor: isClipSelected ? '#D97706' : folderPaletteColor ? `${folderPaletteColor}CC` : 'rgba(99, 102, 241, 0.55)',
                                color: isClipSelected ? '#FFFFFF' : folderPaletteColor ? headerText : '#F5F5F5',
                                touchAction: clipEditable ? 'none' : undefined,
                              }}
                              className={`absolute top-0.5 z-10 flex h-3.5 items-center gap-1 overflow-hidden rounded-t-[5px] px-2 text-[9px] font-bold leading-none select-none ${
                                clipEditable ? 'cursor-grab active:cursor-grabbing hover:brightness-110' : 'opacity-75'
                              } ${isDraggingThisClip ? 'opacity-40' : ''}`}
                            >
                              {clipEditable && onTrimTrackClip && (
                                <span
                                  data-clip-trim-handle="start"
                                  data-testid={`timeline-clip-trim-start-${track.folderId}-${clip.clipIndex}`}
                                  title={t.xsheet.trimStartTip}
                                  onPointerDown={(ev) => startClipTrim(ev, track, clip, 'start')}
                                  className="absolute inset-y-0 left-0 w-1.5 cursor-ew-resize bg-white/25 hover:bg-amber-300"
                                />
                              )}
                              <span className="truncate">{clips.length > 1 ? `${track.name} #${clip.clipIndex + 1}` : track.name}</span>
                              {canTrimEnd && onTrimTrackClip && (
                                <span
                                  data-clip-trim-handle="end"
                                  data-testid={`timeline-clip-trim-end-${track.folderId}-${clip.clipIndex}`}
                                  title={t.xsheet.trimEndTip}
                                  onPointerDown={(ev) => startClipTrim(ev, track, clip, 'end')}
                                  className="absolute inset-y-0 right-0 w-1.5 cursor-ew-resize bg-white/25 hover:bg-amber-300"
                                />
                              )}
                            </div>
                          </React.Fragment>
                        );
                      })}
                      {/* Ghost target while trimming a clip edge */}
                      {drag?.started && drag.mode === 'trim' && drag.fromFolderId === track.folderId && (
                        <div
                          aria-hidden
                          data-testid="timeline-clip-trim-ghost"
                          className="pointer-events-none absolute top-0.5 bottom-0.5 z-20 flex items-start justify-end rounded-md border-2 border-dashed border-sky-400 bg-sky-400/20 px-1 pt-0.5"
                          style={{
                            left: Math.max(0, (drag.trimEdge === 'start' ? drag.clipStartFrame + drag.delta : drag.clipStartFrame) * CELL),
                            width: Math.max(
                              CELL,
                              ((drag.trimEdge === 'end' ? drag.clipEndFrame + drag.delta : drag.clipEndFrame) -
                                (drag.trimEdge === 'start' ? drag.clipStartFrame + drag.delta : drag.clipStartFrame)) *
                                CELL,
                            ),
                          }}
                        >
                          <span className="rounded bg-sky-500 px-1 font-mono text-[9px] font-bold text-black">
                            {t.xsheet.trimBadge} {drag.delta > 0 ? `+${drag.delta}f` : `${drag.delta}f`}
                          </span>
                        </div>
                      )}
                      {/* Ghost drop target while dragging an entire animation folder clip */}
                      {drag?.started && drag.mode === 'clip' && drag.fromFolderId === track.folderId && (
                        <div
                          aria-hidden
                          data-testid="timeline-clip-drag-ghost"
                          className="pointer-events-none absolute top-0.5 bottom-0.5 z-20 flex items-start justify-end rounded-md border-2 border-dashed border-amber-400 bg-amber-400/20 px-1 pt-0.5"
                          style={{
                            left: Math.max(0, (drag.clipStartFrame + drag.delta) * CELL),
                            width: Math.max(CELL, (drag.clipEndFrame - drag.clipStartFrame) * CELL),
                          }}
                        >
                          <span className="rounded bg-amber-500 px-1 font-mono text-[9px] font-bold text-black">
                            {drag.delta > 0 ? `+${drag.delta}f` : `${drag.delta}f`}
                          </span>
                        </div>
                      )}
                      {/* Where the dragged cels will land */}
                      {drag?.started && drag.mode === 'move' && drag.folderId === track.folderId && (() => {
                        const from = tracks.find((tr) => tr.folderId === drag.fromFolderId)?.entries ?? [];
                        return from.map((x, i) => (drag.ids.includes(x.id) ? (
                          <div key={`drop-${x.id}`} aria-hidden className="pointer-events-none absolute top-[15px] bottom-1 z-20 rounded-md border-2 border-dashed border-amber-400 bg-amber-400/15"
                            style={{ left: (entryStart(from, i) + drag.delta) * CELL + 1, width: x.hold * CELL - 2 }} />
                        ) : null));
                      })()}
                      {(() => {
                        // Phase 2.4: Precompute prefix start frames & ref label lookup in O(N) once per track
                        // instead of O(N^2) entryStart() + find() per cel so 1,600-frame × 400-cel timelines stay silky smooth.
                        const entryCount = track.entries.length;
                        const starts = new Array<number>(entryCount);
                        const labelById = new Map<string, string>();
                        let accFrame = 0;
                        for (let idx = 0; idx < entryCount; idx++) {
                          const ent = track.entries[idx];
                          starts[idx] = accFrame + (ent.gapBefore ?? 0);
                          accFrame = starts[idx] + ent.hold;
                          labelById.set(ent.id, ent.label);
                        }
                        return track.entries.map((e, i) => {
                        const start = starts[i];
                        const isDragged = drag?.started && drag.mode !== 'clip' && drag.ids.includes(e.id);
                        const hold = isDragged && drag.mode === 'hold' ? drag.hold : e.hold;
                        if (!isDragged && (start + hold - 1 < visFrameStart || start > visFrameEnd)) return null;
                        const shownId = celLayerOf(e);
                        // Shown on to the end: the picture sits at its start, where the drawing is
                        const longTail = Boolean(e.open) && hold > (e.ownHold ?? hold);
                        const isCurrent = isActive && i === currentIdx;
                        const onion = isActive ? onionMarks.get(e.id) : undefined;
                        const editable = can.editableEntryIds.has(e.id);
                        const isSelected = selection?.folderId === track.folderId && selection.ids.has(e.id);
                        const celPaletteColor = celPaletteColors?.[e.id] ?? folderPaletteColor;
                        const entryClipIdx = clipIndexOfEntry.get(e.id) ?? 0;
                        // A reuse whose drawing was deleted shows nothing too, but by accident: it is flagged
                        const broken = e.ref === '' && !e.blank;
                        const tooltipParts: string[] = [];
                        if (e.mark === 'key') tooltipParts.push(t.animation.celMarkKey);
                        else if (e.mark === 'inbetween') tooltipParts.push(t.animation.celMarkInbetween);
                        if (e.note) tooltipParts.push(e.note);
                        if (broken) tooltipParts.push(t.animation.missingCel);
                        const celTooltip = tooltipParts.length > 0 ? tooltipParts.join(' · ') : undefined;
                        return (
                          <div key={e.id} data-entry data-entry-id={e.id} data-blank={e.blank ? '' : undefined} data-mark={e.mark ?? undefined}
                            data-palette-color={celPaletteColor ?? ''}
                            onPointerDown={(ev) => startDrag(ev, track, i)}
                            onClick={(ev) => { if (!suppressClickRef.current && pickForSelection(ev, track, e.id)) ev.stopPropagation(); }}
                            onContextMenu={(ev) => {
                              ev.preventDefault();
                              ev.stopPropagation();
                              const grid = gridRef.current;
                              const clickedFrame = grid
                                ? Math.max(start, Math.min(start + hold - 1, Math.floor((ev.clientX - grid.getBoundingClientRect().left + grid.scrollLeft - trackLabelWidth) / CELL)))
                                : start;
                              onSelectCell(track.folderId, clickedFrame);
                              setCelMenu({
                                entryId: e.id,
                                folderId: track.folderId,
                                frame: clickedFrame,
                                clipIndex: entryClipIdx,
                                x: ev.clientX,
                                y: ev.clientY,
                              });
                            }}
                            aria-selected={isSelected}
                            aria-label={`${track.name} #${start + 1}: ${e.blank ? t.animation.blankFrame : broken ? t.animation.missingCel : e.label} (${e.hold})${e.mark === 'key' ? ` ${t.animation.celMarkKey}` : e.mark === 'inbetween' ? ` ${t.animation.celMarkInbetween}` : ''}${e.note ? ` · ${e.note}` : ''}`}
                            title={celTooltip}
                            className={`absolute top-[15px] bottom-1 flex flex-col overflow-hidden rounded-md border ${
                              isSelected ? 'border-sky-400 ring-2 ring-sky-400/70' : isCurrent ? 'border-rose-400 ring-2 ring-rose-500/70' : broken ? 'border-amber-500/80' : onion === 'prev' ? 'border-red-500/70' : onion === 'next' ? 'border-emerald-500/70' : 'border-neutral-700'
                            } ${e.blank ? 'atelier-blank-cel border-dashed' : e.ref !== undefined ? 'border-dashed bg-neutral-800/60' : 'bg-neutral-900'} ${editable ? 'cursor-grab' : ''} ${isDragged && drag.mode === 'move' ? 'opacity-40' : ''}`}
                            style={{
                              left: start * CELL + 1,
                              width: hold * CELL - 2,
                              backgroundColor: !e.blank && celPaletteColor ? `${celPaletteColor}22` : undefined,
                            }}>
                            {editable && (
                              <span data-hold-handle title={t.animation.celHoldFrames} aria-hidden style={{ touchAction: 'none' }}
                                className={`absolute inset-y-0 right-0 z-10 cursor-ew-resize hover:bg-amber-400/40 ${
                                  isPhone ? 'w-3.5 bg-white/10 border-l border-white/15' : 'w-2 bg-white/0'
                                }`} />
                            )}
                            {isDragged && drag.mode === 'hold' && (
                              <span className="absolute right-2 top-3.5 z-10 rounded bg-amber-500 px-1 font-mono text-[9px] font-bold text-black">{hold}</span>
                            )}
                            <span data-drag-handle style={editable ? { touchAction: 'none' } : undefined}
                              className="flex h-3.5 shrink-0 items-center gap-0.5 truncate px-0.5 text-[9px] font-bold text-neutral-200">
                              {e.ref !== undefined && !e.blank && <Repeat className={`h-2.5 w-2.5 shrink-0 ${broken ? 'text-amber-400' : 'text-sky-300'}`} />}
                              {e.isGroup && e.ref === undefined && <Folder className="h-2.5 w-2.5 shrink-0" />}
                              {isActive && lightTable.enabled && shownId && lightNow.has(shownId) && <Lamp aria-label={t.animation.lightTable} className="h-2.5 w-2.5 shrink-0 text-amber-300" />}
                              <span className="truncate">{e.blank ? '' : e.ref !== undefined ? (labelById.get(e.ref) ?? '—') : e.label}</span>
                              {e.mark && (
                                <span
                                  aria-hidden
                                  className={`ml-auto shrink-0 pr-0.5 text-[10px] leading-none ${e.mark === 'key' ? 'text-amber-300' : 'text-sky-300'}`}
                                >
                                  {e.mark === 'key' ? '○' : '●'}
                                </span>
                              )}
                            </span>
                            {e.note && (
                              <span aria-hidden className="pointer-events-none absolute bottom-1.5 right-1.5 z-10 h-1.5 w-1.5 rounded-full bg-amber-400 ring-1 ring-neutral-950" />
                            )}
                            {e.blank ? (
                              <span aria-hidden className="atelier-blank-mark mx-0.5 flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-sm text-lg font-light leading-none">×</span>
                            ) : (
                              <span className="mx-0.5 flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-sm bg-white/90">
                                {shownId && <AnimThumbImg layerId={shownId} thumbnails={thumbnails} subscribeThumbnails={subscribeThumbnails} getThumbnailsSnapshot={getThumbnailsSnapshot} className={`pointer-events-none h-full w-full object-contain ${longTail ? 'object-left' : ''}`} />}
                              </span>
                            )}
                            {e.open && hold * CELL >= 36 && (
                              <span aria-hidden data-stays-on title={t.animation.celStaysOnHint}
                                className={`absolute bottom-1.5 z-10 rounded bg-neutral-950/70 p-px text-sky-300 ${isPhone ? 'right-4' : 'right-2.5'}`}>
                                <ArrowRightToLine className="h-2.5 w-2.5" />
                              </span>
                            )}
                            <span className="h-1 shrink-0" style={{ backgroundColor: onion === 'prev' ? onionSkin.prevColor : onion === 'next' ? onionSkin.nextColor : (celPaletteColor || getUserColor(e.ownerId).hex), opacity: onion || celPaletteColor ? 1 : 0.7 }} />
                          </div>
                        );
                        });
                      })()}
                    </div>
                  </div>
                );
              })}

              {/* Phase E1: 2D Camera keyframe track row */}
              {cameraLayer && cameraLayer.meta?.camera && (
                <div className="flex border-b border-neutral-800/80 bg-sky-950/20" style={{ height: 30 }} data-testid="timeline-camera-row">
                  <div
                    className="sticky left-0 z-20 flex shrink-0 items-center justify-between gap-1 border-r border-neutral-800 bg-neutral-950/95 px-2 text-[10px] font-medium text-sky-300"
                    style={{ width: trackLabelWidth }}
                  >
                    <button
                      type="button"
                      onClick={() => onToggleCameraWindow?.()}
                      className="flex min-w-0 flex-1 items-center gap-1 text-left hover:text-sky-200"
                      title={t.animation.cameraTooltip}
                    >
                      <Camera className="h-3 w-3 shrink-0" />
                      <span className="truncate">{t.animation.cameraTrack}</span>
                    </button>
                    {onUpdateLayerKeyframes && (
                      <>
                        <button
                          type="button"
                          data-testid="camera-kf-copy-btn"
                          onClick={() => {
                            const camKfs = cameraLayer.meta?.keyframes ?? [];
                            const exact = camKfs.find((k) => Math.round(k.frame) === time);
                            if (exact) {
                              setCopiedKeyframe({
                                ...exact,
                                ...(exact.bezier ? { bezier: [...exact.bezier] as [number, number, number, number] } : {}),
                              });
                            } else {
                              const ev = evaluateTransformKeyframes(camKfs, time, canvasWidth / 2, canvasHeight / 2);
                              setCopiedKeyframe({
                                frame: time,
                                x: Math.round(ev.x),
                                y: Math.round(ev.y),
                                scaleX: ev.scaleX,
                                scaleY: ev.scaleY,
                                rotation: ev.rotation,
                                pivotX: canvasWidth / 2,
                                pivotY: canvasHeight / 2,
                                opacity: 1,
                                easing: 'easeInOut',
                              });
                            }
                          }}
                          title={t.animation.keyframeCopy}
                          className="shrink-0 rounded p-0.5 text-neutral-400 hover:bg-sky-500/20 hover:text-sky-200"
                        >
                          <Copy className="h-2.5 w-2.5" />
                        </button>
                        <button
                          type="button"
                          disabled={!copiedKeyframe}
                          data-testid="camera-kf-paste-btn"
                          onClick={() => {
                            if (!copiedKeyframe) return;
                            const camKfs = cameraLayer.meta?.keyframes ?? [];
                            onUpdateLayerKeyframes(
                              cameraLayer.id,
                              upsertTransformKeyframe(camKfs, {
                                ...copiedKeyframe,
                                frame: time,
                                ...(copiedKeyframe.bezier
                                  ? { bezier: [...copiedKeyframe.bezier] as [number, number, number, number] }
                                  : {}),
                              })
                            );
                          }}
                          title={t.animation.keyframePaste}
                          className="shrink-0 rounded p-0.5 text-neutral-400 hover:bg-sky-500/20 hover:text-sky-200 disabled:opacity-35"
                        >
                          <ClipboardPaste className="h-2.5 w-2.5" />
                        </button>
                      </>
                    )}
                    {onToggleCameraPreview && (
                      <button
                        type="button"
                        onClick={onToggleCameraPreview}
                        aria-pressed={cameraPreviewActive}
                        title={t.animation.cameraPreview}
                        className={`shrink-0 rounded p-0.5 ${cameraPreviewActive ? 'bg-sky-500/30 text-sky-100' : 'text-neutral-400 hover:text-sky-200'}`}
                      >
                        {cameraPreviewActive ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
                      </button>
                    )}
                  </div>
                  <div
                    className="relative flex-1 cursor-pointer"
                    onClick={(e) => {
                      const rect = e.currentTarget.getBoundingClientRect();
                      const f = Math.max(0, Math.min(length - 1, Math.floor((e.clientX - rect.left) / CELL)));
                      engine.goTo(f);
                    }}
                  >
                    {(cameraLayer.meta.keyframes ?? []).map((kf) => {
                      const isDraggingThis =
                        kfDrag?.started &&
                        kfDrag.kind === 'camera' &&
                        kfDrag.layerId === cameraLayer.id &&
                        kfDrag.fromFrame === kf.frame;
                      return (
                        <button
                          key={`cam-kf-${kf.frame}`}
                          type="button"
                          data-testid={`camera-kf-diamond-${kf.frame}`}
                          title={`#${kf.frame + 1} (${kf.easing}) · ${t.animation.keyframeDragMoveHint}`}
                          onPointerDown={(e) =>
                            startKeyframeDiamondDrag(
                              e,
                              cameraLayer.id,
                              'camera',
                              kf.frame,
                              cameraLayer.meta?.keyframes ?? []
                            )
                          }
                          onClick={(e) => {
                            e.stopPropagation();
                            if (kfSuppressClickRef.current) {
                              kfSuppressClickRef.current = false;
                              return;
                            }
                            engine.goTo(kf.frame);
                            onToggleCameraWindow?.();
                          }}
                          className={`absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rotate-45 border border-white shadow transition hover:scale-125 cursor-ew-resize touch-none ${
                            isDraggingThis
                              ? 'bg-sky-400/35'
                              : Math.round(kf.frame) === time
                              ? 'bg-amber-300 scale-110'
                              : 'bg-sky-400'
                          }`}
                          style={{ left: kf.frame * CELL + CELL / 2 }}
                        />
                      );
                    })}
                    {kfDrag?.started && kfDrag.kind === 'camera' && kfDrag.layerId === cameraLayer.id && (
                      <div
                        className="pointer-events-none absolute top-1/2 z-20 flex -translate-x-1/2 -translate-y-1/2 items-center gap-1"
                        style={{ left: kfDrag.targetFrame * CELL + CELL / 2 }}
                      >
                        <span className="h-3 w-3 rotate-45 border border-white bg-amber-300 shadow" />
                        <span className="rounded bg-sky-400 px-1 text-[8px] font-bold text-neutral-950">
                          #{kfDrag.targetFrame + 1}
                        </span>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {videos.map((item) => (
                <VideoTrackRow
                  key={item.layer.id}
                  item={item}
                  selected={activeLayer?.id === item.layer.id}
                  cell={CELL}
                  labelWidth={trackLabelWidth}
                  fps={fps}
                  thumbnail={<AnimThumbImg layerId={item.layer.id} thumbnails={thumbnails} subscribeThumbnails={subscribeThumbnails} getThumbnailsSnapshot={getThumbnailsSnapshot} className="h-5 w-8 shrink-0 rounded-sm object-cover" />}
                  onSelect={(id) => onSelectLayer?.(id)}
                  onChange={(id, next) => onChangeVideo?.(id, next)}
                  onDraft={setVideoDragged}
                  onLink={(id, on) => onLinkVideoSound?.(id, on)}
                  onGoTo={(frame) => engine.goTo(Math.max(0, Math.min(length - 1, frame)))}
                />
              ))}

              {/* Phase E3 / v1.5 Phase 6.1: Real-time Canvas Audio Waveform tracks with inline offset/volume/mute */}
              {audioLayers.map((audLayer) => {
                const saved = normalizeAudioTrackMeta(audLayer.meta?.audio);
                const meta = videoDragged && soundOfVideo?.(videoDragged.layerId) === audLayer.id ? soundLike(saved, videoDragged.video, fps)
                  : audioDragged?.layerId === audLayer.id ? audioDragged.meta : saved;
                const followsVideo = videos.some((v) => v.linked && soundOfVideo?.(v.layer.id) === audLayer.id);
                const clipRange = resolveAudioClipFrameRange(meta, fps);
                const summary = audioAssetSummaries[meta.localAssetId];
                const linked = Boolean(summary?.linked);
                const peaks = summary?.peaks ?? [];
                const leftPx = clipRange.startFrame * CELL + 1;
                const widthPx = Math.max(CELL - 2, clipRange.frameCount * CELL - 2);
                const playheadProgress =
                  time >= clipRange.startFrame && time <= clipRange.endFrame && clipRange.frameCount > 0
                    ? (time - clipRange.startFrame + 0.5) / clipRange.frameCount
                    : -1;

                const startClipDrag = (e: React.PointerEvent<HTMLDivElement>) => {
                  // A finger moves along the timeline here (a clip often fills the row); its tap opens the audio window
                  audioTouchRef.current = e.pointerType === 'touch';
                  if (!onUpdateAudioTrack || e.button !== 0 || audioTouchRef.current) return;
                  e.stopPropagation();
                  const startX = e.clientX;
                  const origStart = clipRange.startFrame;
                  const origEnd = meta.endFrame;
                  let dragged: AudioTrackMeta | null = null;
                  const pointerId = e.pointerId;
                  const onMove = (ev: PointerEvent) => {
                    if (ev.pointerId !== pointerId) return;
                    const deltaFrames = Math.round((ev.clientX - startX) / CELL);
                    if (deltaFrames === 0 && !dragged) return;
                    const nextStart = Math.max(0, origStart + deltaFrames);
                    const appliedDelta = nextStart - origStart;
                    dragged = normalizeAudioTrackMeta({
                      ...meta,
                      startFrame: nextStart,
                      ...(origEnd !== undefined ? { endFrame: Math.max(nextStart, origEnd + appliedDelta) } : {}),
                    });
                    setAudioDragged({ layerId: audLayer.id, meta: dragged });
                  };
                  const onUp = () => {
                    window.removeEventListener('pointermove', onMove);
                    window.removeEventListener('pointerup', onUp);
                    const done = dragged;
                    if (!done) return onToggleAudioWindow?.();
                    onUpdateAudioTrack(audLayer.id, { meta: done }); // one change, one undo step
                    setTimeout(() => setAudioDragged((now) => (now?.meta === done ? null : now)), 400);
                  };
                  window.addEventListener('pointermove', onMove);
                  window.addEventListener('pointerup', onUp);
                };

                return (
                  <div
                    key={audLayer.id}
                    className="flex border-b border-neutral-800/80 bg-emerald-950/15"
                    style={{ height: 38 }}
                    data-testid={`timeline-audio-row-${audLayer.id}`}
                  >
                    <div
                      className="sticky left-0 z-20 flex shrink-0 items-center justify-between gap-1 border-r border-neutral-800 bg-neutral-950/95 px-2 text-[10px] font-medium text-emerald-300"
                      style={{ width: trackLabelWidth }}
                    >
                      <button
                        type="button"
                        onClick={() => onToggleAudioWindow?.()}
                        className="flex min-w-0 flex-1 items-center gap-1 text-left hover:text-emerald-200"
                        title={`${audLayer.name} (${Math.round(meta.volume * 100)}%)${followsVideo ? ` · ${t.liveLayers.videoSoundLinked}` : ''}`}
                      >
                        <Music className="h-3 w-3 shrink-0" />
                        <span className="truncate">{audLayer.name}</span>
                      </button>
                      <span className="shrink-0 font-mono text-[9px] text-emerald-400/75">
                        {meta.muted ? '0%' : `${Math.round(meta.volume * 100)}%`}
                      </span>
                      {onToggleAudioMute && (
                        <button
                          type="button"
                          onClick={() => onToggleAudioMute(audLayer.id)}
                          aria-pressed={meta.muted}
                          data-testid={`timeline-audio-mute-${audLayer.id}`}
                          title={meta.muted ? t.animation.audioUnmute : t.animation.audioMute}
                          className={`shrink-0 rounded p-0.5 ${meta.muted ? 'text-red-400' : 'text-emerald-300 hover:text-emerald-100'}`}
                        >
                          {meta.muted ? <VolumeX className="h-3 w-3" /> : <Volume2 className="h-3 w-3" />}
                        </button>
                      )}
                    </div>
                    <div
                      className="relative flex-1 cursor-pointer"
                      onClick={(e) => {
                        const rect = e.currentTarget.getBoundingClientRect();
                        const f = Math.max(0, Math.min(length - 1, Math.floor((e.clientX - rect.left) / CELL)));
                        engine.goTo(f);
                      }}
                    >
                      <div
                        onPointerDown={startClipDrag}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (!onUpdateAudioTrack || audioTouchRef.current) onToggleAudioWindow?.();
                        }}
                        data-testid={`timeline-audio-clip-${audLayer.id}`}
                        title={`${meta.fileName} · F${clipRange.startFrame + 1}–F${clipRange.endFrame + 1} · ${Math.round(meta.volume * 100)}%`}
                        className={`group/aud absolute top-1 bottom-1 flex items-center overflow-hidden rounded border px-1 transition ${
                          onUpdateAudioTrack ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer'
                        } ${
                          meta.muted
                            ? 'border-neutral-700 bg-neutral-900/70 opacity-60'
                            : linked
                              ? 'border-emerald-500/60 bg-emerald-950/60'
                              : 'border-dashed border-amber-500/60 bg-amber-950/30'
                        }`}
                        style={{ left: leftPx, width: widthPx }}
                      >
                        {linked && peaks.length > 0 ? (
                          <AudioWaveformCanvas
                            peaks={peaks}
                            meta={meta}
                            fps={fps}
                            widthPx={Math.max(20, widthPx - 8)}
                            heightPx={26}
                            playheadProgress={playheadProgress}
                            onSelectCueMarker={(marker) => engine.goTo(marker.frame)}
                            testId={`timeline-audio-waveform-${audLayer.id}`}
                          />
                        ) : (
                          <span className="truncate text-[9px] text-amber-200/90">
                            {t.animation.audioUnlinked} · {meta.fileName}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}

              {/* Playhead */}
              <div data-playhead className="pointer-events-none absolute top-0 bottom-0 z-10 border-x border-rose-500/80 bg-rose-500/10" style={{ left: trackLabelWidth + time * CELL, width: CELL }} />
            </div>
          </div>
            );
          })()}
        </>
      )}

      {/* Kept last: the header look goes to the first row */}
      {!isCollapsed && (
        <div role="separator" aria-orientation="horizontal" tabIndex={0} data-testid="timeline-height-handle"
          aria-label={t.animation.timelineHeightHint} title={t.animation.timelineHeightHint} {...heightHandle}
          className="group absolute inset-x-0 top-0 z-40 flex h-1.5 cursor-ns-resize touch-none justify-center outline-none [@media(pointer:coarse)]:h-2.5">
          <span aria-hidden className={`mt-px h-[3px] rounded-full transition-colors group-hover:bg-rose-400 group-focus-visible:bg-rose-400 ${resizing ? 'w-16 bg-rose-400' : isPhone ? 'w-10 bg-white/35' : 'w-10 bg-white/20'}`} />
        </div>
      )}

      <OverlayPresence open={Boolean(celMenu)}>
        {(() => {
          if (!celMenu) return null;
          const menuTrack = tracks.find((tr) => tr.folderId === celMenu.folderId);
          const menuEntry = menuTrack?.entries.find((x) => x.id === celMenu.entryId);
          if (!menuTrack || !menuEntry) return null;
          const menuEditable = can.editableEntryIds.has(menuEntry.id);
          const menuClips = trackClipsOf(menuTrack.entries);
          const canSplitHere = Boolean(menuEditable && onSplitTrackClip && planSplitTrackClip(menuTrack.entries, celMenu.frame));
          const mergeTargetIdx = celMenu.clipIndex > 0 ? celMenu.clipIndex : celMenu.clipIndex === 0 && menuClips.length > 1 ? 1 : -1;
          const canMergeHere = Boolean(menuEditable && onMergeTrackClips && mergeTargetIdx > 0);
          const left = typeof window !== 'undefined' ? Math.min(window.innerWidth - 196, Math.max(8, celMenu.x)) : celMenu.x;
          const top = typeof window !== 'undefined' ? Math.min(window.innerHeight - 312, Math.max(8, celMenu.y)) : celMenu.y;
          const itemCls = 'flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-neutral-200 hover:bg-neutral-800 disabled:opacity-40 disabled:hover:bg-transparent';
          return (
            <div
              data-cel-menu
              role="menu"
              style={{ left, top }}
              className="atelier-tl-row fixed z-50 w-48 rounded-xl border border-neutral-700/90 bg-neutral-900/95 p-1 shadow-2xl backdrop-blur"
            >
              <button type="button" role="menuitem" disabled={!canSplitHere} className={itemCls}
                data-testid="cel-menu-split-clip"
                onClick={() => {
                  onSplitTrackClip?.(menuTrack.folderId, celMenu.frame);
                  setCelMenu(null);
                }}>
                <Scissors className="h-3.5 w-3.5 shrink-0 text-amber-300" />
                <span className="flex-1 truncate">{t.animation.splitClip}</span>
              </button>
              <button type="button" role="menuitem" disabled={!canMergeHere} className={itemCls}
                data-testid="cel-menu-merge-clips"
                onClick={() => {
                  if (mergeTargetIdx > 0) onMergeTrackClips?.(menuTrack.folderId, mergeTargetIdx);
                  setCelMenu(null);
                }}>
                <Link2 className="h-3.5 w-3.5 shrink-0 text-sky-300" />
                <span className="flex-1 truncate">{t.animation.mergeClips}</span>
              </button>
              {onSetLastCelStaysOn && menuTrack.entries[menuTrack.entries.length - 1].id === menuEntry.id && (
                <button type="button" role="menuitemcheckbox" aria-checked={Boolean(menuEntry.open)} className={itemCls}
                  disabled={!menuEditable || !can.staysOnFolderIds.has(menuTrack.folderId)}
                  data-testid="cel-menu-stays-on" title={t.animation.celStaysOnHint}
                  onClick={() => {
                    onSetLastCelStaysOn(menuTrack.folderId, !menuEntry.open);
                    setCelMenu(null);
                  }}>
                  <ArrowRightToLine className="h-3.5 w-3.5 shrink-0 text-sky-300" />
                  <span className="flex-1 truncate">{t.animation.celStaysOn}</span>
                  {menuEntry.open && <span className="text-[10px] text-sky-300">✓</span>}
                </button>
              )}
              <div className="my-1 h-px bg-neutral-800" />
              <button type="button" role="menuitem" disabled={!menuEditable} className={itemCls}
                onClick={() => {
                  onUpdateCelMeta(menuEntry.id, { mark: menuEntry.mark === 'key' ? null : 'key' });
                  setCelMenu(null);
                }}>
                <span className="w-4 text-center text-amber-300">○</span>
                <span className="flex-1 truncate">{t.animation.celMarkKey}</span>
                {menuEntry.mark === 'key' && <span className="text-[10px] text-amber-300">✓</span>}
              </button>
              <button type="button" role="menuitem" disabled={!menuEditable} className={itemCls}
                onClick={() => {
                  onUpdateCelMeta(menuEntry.id, { mark: menuEntry.mark === 'inbetween' ? null : 'inbetween' });
                  setCelMenu(null);
                }}>
                <span className="w-4 text-center text-sky-300">●</span>
                <span className="flex-1 truncate">{t.animation.celMarkInbetween}</span>
                {menuEntry.mark === 'inbetween' && <span className="text-[10px] text-sky-300">✓</span>}
              </button>
              {menuEntry.mark && (
                <button type="button" role="menuitem" disabled={!menuEditable} className={itemCls}
                  onClick={() => {
                    onUpdateCelMeta(menuEntry.id, { mark: null });
                    setCelMenu(null);
                  }}>
                  <span className="w-4 text-center text-neutral-500">×</span>
                  <span className="flex-1 truncate">{t.animation.celMarkClear}</span>
                </button>
              )}
              <div className="my-1 h-px bg-neutral-800" />
              <button type="button" role="menuitem" disabled={!menuEditable} className={itemCls}
                onClick={() => {
                  setNoteModal({ entryId: menuEntry.id, label: menuEntry.blank ? t.animation.blankFrame : menuEntry.label, text: menuEntry.note ?? '' });
                  setCelMenu(null);
                }}>
                <MessageSquare className="h-3.5 w-3.5 shrink-0 text-neutral-400" />
                <span className="flex-1 truncate">{t.animation.celNote}</span>
              </button>
              <button type="button" role="menuitem" disabled={!can.addCel || !menuEditable} className={itemCls}
                onClick={() => {
                  const menuTrack = tracks.find((tr) => tr.entries.some((x) => x.id === menuEntry.id));
                  if (menuTrack) {
                    const useSelection = selection?.folderId === menuTrack.folderId && selection.ids.has(menuEntry.id) && selection.ids.size > 0;
                    const ids = useSelection
                      ? menuTrack.entries.filter((x) => selection!.ids.has(x.id)).map((x) => x.id)
                      : [menuEntry.id];
                    setRepeatModal({ folderId: menuTrack.folderId, entryIds: ids, mode: 'count', count: 2, busy: false });
                  }
                  setCelMenu(null);
                }}>
                <Repeat2 className="h-3.5 w-3.5 shrink-0 text-neutral-400" />
                <span className="flex-1 truncate">{t.animation.repeatCels}</span>
              </button>
            </div>
          );
        })()}
      </OverlayPresence>

      <OverlayPresence open={Boolean(noteModal)}>
        {noteModal && (
          <AtelierModal
            title={`${t.animation.celNote} · ${noteModal.label}`}
            icon={<MessageSquare />}
            width="sm"
            onClose={() => setNoteModal(null)}
            footer={
              <>
                {noteModal.text.trim() && (
                  <button
                    type="button"
                    className={`${modalButton.secondary} mr-auto`}
                    onClick={() => {
                      onUpdateCelMeta(noteModal.entryId, { note: null });
                      setNoteModal(null);
                    }}
                  >
                    {t.animation.celNoteClear}
                  </button>
                )}
                <button type="button" className={modalButton.secondary} onClick={() => setNoteModal(null)}>{t.common.cancel}</button>
                <button
                  type="button"
                  className={modalButton.primary}
                  onClick={() => {
                    onUpdateCelMeta(noteModal.entryId, { note: noteModal.text.trim() || null });
                    setNoteModal(null);
                  }}
                >
                  {t.common.confirm}
                </button>
              </>
            }
          >
            <input
              autoFocus
              maxLength={120}
              value={noteModal.text}
              placeholder={t.animation.celNotePlaceholder}
              onChange={(e) => setNoteModal({ ...noteModal, text: e.target.value })}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === 'Enter') {
                  onUpdateCelMeta(noteModal.entryId, { note: noteModal.text.trim() || null });
                  setNoteModal(null);
                }
              }}
              className="atelier-field w-full px-3 py-2 text-xs text-white"
            />
          </AtelierModal>
        )}
      </OverlayPresence>

      <OverlayPresence open={Boolean(labelModal)}>
        {labelModal && (
          <AtelierModal
            title={`${t.animation.timelineLabel} · ${t.animation.timelineLabelFrame.replace('{frame}', String(labelModal.frame + 1))}`}
            icon={<Tag />}
            width="sm"
            onClose={() => setLabelModal(null)}
            footer={
              <>
                {labelModal.existing && (
                  <button
                    type="button"
                    className={`${modalButton.danger} mr-auto`}
                    onClick={() => {
                      onUpdateLabels(removeTimelineLabel(activeLabels, labelModal.frame));
                      setLabelModal(null);
                    }}
                  >
                    {t.animation.timelineLabelDelete}
                  </button>
                )}
                <button type="button" className={modalButton.secondary} onClick={() => setLabelModal(null)}>{t.common.cancel}</button>
                <button
                  type="button"
                  className={modalButton.primary}
                  onClick={() => {
                    onUpdateLabels(upsertTimelineLabel(activeLabels, labelModal.frame, labelModal.text));
                    setLabelModal(null);
                  }}
                >
                  {t.common.confirm}
                </button>
              </>
            }
          >
            <input
              autoFocus
              maxLength={40}
              value={labelModal.text}
              placeholder={t.animation.timelineLabelPlaceholder}
              onChange={(e) => setLabelModal({ ...labelModal, text: e.target.value })}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === 'Enter') {
                  onUpdateLabels(upsertTimelineLabel(activeLabels, labelModal.frame, labelModal.text));
                  setLabelModal(null);
                }
              }}
              className="atelier-field w-full px-3 py-2 text-xs text-white"
            />
          </AtelierModal>
        )}
      </OverlayPresence>

      <OverlayPresence open={Boolean(repeatModal)}>
        {repeatModal && (() => {
          const targetTrack = tracks.find((tr) => tr.folderId === repeatModal.folderId);
          const preview = targetTrack
            ? planRepeatCels(targetTrack.entries, repeatModal.entryIds, {
                mode: repeatModal.mode,
                count: repeatModal.count,
                targetEndFrame: length,
              })
            : { items: [], totalFrames: 0, addedFrames: 0, capped: false };
          const canApply = !repeatModal.busy && preview.items.length > 0;
          const submitRepeat = async () => {
            if (!canApply) return;
            setRepeatModal((prev) => (prev ? { ...prev, busy: true } : null));
            const ok = await onRepeatEntries(repeatModal.folderId, repeatModal.entryIds, {
              mode: repeatModal.mode,
              count: repeatModal.count,
            });
            setRepeatModal((prev) => (ok ? null : prev ? { ...prev, busy: false } : null));
          };
          return (
            <AtelierModal
              title={t.animation.repeatModalTitle}
              icon={<Repeat2 />}
              width="sm"
              onClose={() => !repeatModal.busy && setRepeatModal(null)}
              footer={
                <>
                  <button type="button" className={modalButton.secondary} disabled={repeatModal.busy} onClick={() => setRepeatModal(null)}>{t.common.cancel}</button>
                  <button type="button" className={modalButton.primary} disabled={!canApply} onClick={() => void submitRepeat()}>
                    {repeatModal.busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    {t.common.confirm}
                  </button>
                </>
              }
            >
              <div className="space-y-3">
                <div role="radiogroup" className="grid grid-cols-2 gap-2">
                  {([
                    ['count', t.animation.repeatModeCount],
                    ['toEnd', t.animation.repeatModeToEnd],
                  ] as const).map(([mode, label]) => (
                    <button
                      key={mode}
                      type="button"
                      role="radio"
                      aria-checked={repeatModal.mode === mode}
                      onClick={() => setRepeatModal({ ...repeatModal, mode })}
                      className={`atelier-tl-row rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                        repeatModal.mode === mode
                          ? 'border-indigo-400 bg-indigo-500/20 text-white'
                          : 'border-neutral-800 bg-neutral-900/60 text-neutral-400 hover:bg-neutral-800'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                {repeatModal.mode === 'count' && (
                  <label className="flex items-center justify-between gap-2 text-xs text-neutral-300">
                    <span>{t.animation.repeatCountLabel}</span>
                    <input
                      type="number"
                      min={2}
                      max={100}
                      value={repeatModal.count}
                      onChange={(e) => {
                        const n = Math.max(2, Math.min(100, Math.round(Number(e.target.value) || 2)));
                        setRepeatModal({ ...repeatModal, count: n });
                      }}
                      onKeyDown={(e) => {
                        e.stopPropagation();
                        if (e.key === 'Enter') void submitRepeat();
                      }}
                      className="atelier-field h-8 w-20 px-2 text-center font-mono text-xs font-bold text-white"
                    />
                  </label>
                )}
                <p className="text-[11px] text-neutral-400">
                  {preview.items.length > 0
                    ? t.animation.repeatSummary
                        .replace('{total}', String(preview.totalFrames))
                        .replace('{added}', String(preview.items.length))
                    : t.animation.repeatNoRoom}
                </p>
              </div>
            </AtelierModal>
          );
        })()}
      </OverlayPresence>

      {typeof document !== 'undefined' && createPortal(
        <OverlayPresence open={phoneDrawerOpen}>
          <AtelierModal
            title={active?.name ?? t.animation.timeline}
            icon={<SlidersHorizontal />}
            width="md"
            onClose={() => setPhoneDrawerOpen(false)}
            footer={
              <button type="button" className={modalButton.primary} onClick={() => setPhoneDrawerOpen(false)}>{t.common.done}</button>
            }
          >
          <div data-phone-drawer className="space-y-4 text-xs text-neutral-200">
            {/* Cel actions */}
            <section className="space-y-2">
              <div className="text-[11px] font-bold text-neutral-400">{t.animation.celActions}</div>
              <div className="flex flex-wrap gap-1.5">
                <button type="button" onClick={() => { onAddFrame(); setPhoneDrawerOpen(false); }} disabled={!can.addCel} className={chip(false)}>
                  <Plus className="h-3.5 w-3.5" />{t.animation.addCel}
                </button>
                <button type="button" onClick={() => { onDuplicateFrame(); setPhoneDrawerOpen(false); }} disabled={!can.addCel || !current || current.ref !== undefined || current.isGroup} className={chip(false)}>
                  <Copy className="h-3.5 w-3.5" />{t.animation.duplicateCel}
                </button>
                <button type="button" onClick={() => { onAddBlank(); setPhoneDrawerOpen(false); }} disabled={!can.addCel} className={chip(false)}>
                  <span>×</span>{t.animation.blankFrame}
                </button>
                <button type="button" onClick={() => { setPhoneDrawerOpen(false); setPanel('reuse'); }} disabled={!can.addCel || realCels.length === 0} className={chip(false)}>
                  <Repeat className="h-3.5 w-3.5" />{t.animation.cel}
                </button>
                <button
                  type="button"
                  disabled={!can.addCel || (!selection && !current)}
                  onClick={() => {
                    const folderId = selection?.folderId ?? activeFolderId;
                    const ids = selection && selection.ids.size > 0
                      ? (tracks.find((tr) => tr.folderId === selection.folderId)?.entries.filter((x) => selection.ids.has(x.id)).map((x) => x.id) ?? [])
                      : current ? [current.id] : [];
                    if (!folderId || ids.length === 0) return;
                    setPhoneDrawerOpen(false);
                    setRepeatModal({ folderId, entryIds: ids, mode: 'count', count: 2, busy: false });
                  }}
                  className={chip(false)}
                >
                  <Repeat2 className="h-3.5 w-3.5" />{t.animation.repeatCels}
                </button>
                {onOpenCelColor && (
                  <button
                    type="button"
                    data-testid="timeline-cel-color-phone"
                    disabled={!can.addCel || !current}
                    title={t.celColor.tooltip}
                    onClick={() => { const folderId = selection?.folderId ?? activeFolderId; if (folderId) { setPhoneDrawerOpen(false); onOpenCelColor(folderId); } }}
                    className={chip(false)}
                  >
                    <PaintBucket className="h-3.5 w-3.5" />{t.celColor.title}
                  </button>
                )}
                {onOpenSpacing && (
                  <button
                    type="button"
                    data-testid="timeline-spacing-phone"
                    disabled={!can.addCel || (!selection && !current)}
                    title={t.spacingChart.tooltip}
                    onClick={() => {
                      const folderId = selection?.folderId ?? activeFolderId;
                      if (!folderId) return;
                      setPhoneDrawerOpen(false);
                      onOpenSpacing(folderId, selection ? [...selection.ids] : [], current?.id ?? null);
                    }}
                    className={chip(false)}
                  >
                    <AlignVerticalSpaceAround className="h-3.5 w-3.5" />{t.spacingChart.title}
                  </button>
                )}
                <button type="button" onClick={() => { if (activeFolderId) onRenameInOrder(activeFolderId); setPhoneDrawerOpen(false); }} disabled={!activeFolderId || realCels.length === 0} className={chip(false)}>
                  <ListOrdered className="h-3.5 w-3.5" />{t.animation.renameInOrder}
                </button>
                <button type="button" onClick={() => { onMoveFrame(-1); }} disabled={!canEditEntry || currentIdx <= 0} className={chip(false)}>◀ {t.animation.prevCel}</button>
                <button type="button" onClick={() => { onMoveFrame(1); }} disabled={!canEditEntry || currentIdx < 0 || currentIdx >= entries.length - 1} className={chip(false)}>{t.animation.nextCel} ▶</button>
                <button type="button" onClick={() => { onDeleteFrame(); setPhoneDrawerOpen(false); }} disabled={!canEditEntry || entries.length <= 1} className={`${chip(false)} !text-rose-300 border-rose-500/40`}>
                  <Trash2 className="h-3.5 w-3.5" />{t.animation.deleteCel}
                </button>
                <button type="button" onClick={() => setMultiMode((v) => !v)} aria-pressed={multiMode} className={chip(multiMode)}>
                  {t.animation.multiSelect}
                </button>
                <button type="button" onClick={() => { onCreateFolder(); setPhoneDrawerOpen(false); }} disabled={!can.createFolder} className={chip(false)}>
                  <Folder className="h-3.5 w-3.5" />{t.animation.newTrack}
                </button>
                {onDuplicateTrackBlank && (
                  <button type="button" onClick={() => { if (activeFolderId) onDuplicateTrackBlank(activeFolderId); setPhoneDrawerOpen(false); }}
                    disabled={!can.createFolder || !activeFolderId} title={t.animation.duplicateTrackBlankTitle} className={chip(false)}>
                    <FolderPlus className="h-3.5 w-3.5" />{t.animation.duplicateTrackBlank}
                  </button>
                )}
              </div>
              {current && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {holdStepper(t.animation.celHoldFrames, current.hold, (n) => onSetHold(Math.max(1, Math.min(MAX_HOLD, n))), canEditEntry)}
                </div>
              )}
              <div className="flex flex-wrap gap-1.5 pt-1">
                <button type="button" disabled={!canEditEntry || !current} aria-pressed={current?.mark === 'key'}
                  onClick={() => current && onUpdateCelMeta(current.id, { mark: current.mark === 'key' ? null : 'key' })}
                  className={chip(current?.mark === 'key')}>{t.animation.celMarkKey}</button>
                <button type="button" disabled={!canEditEntry || !current} aria-pressed={current?.mark === 'inbetween'}
                  onClick={() => current && onUpdateCelMeta(current.id, { mark: current.mark === 'inbetween' ? null : 'inbetween' })}
                  className={chip(current?.mark === 'inbetween')}>{t.animation.celMarkInbetween}</button>
                <button type="button" disabled={!canEditEntry || !current} aria-pressed={Boolean(current?.note)}
                  onClick={() => {
                    if (!current) return;
                    setPhoneDrawerOpen(false);
                    setNoteModal({ entryId: current.id, label: current.blank ? t.animation.blankFrame : current.label, text: current.note ?? '' });
                  }}
                  className={chip(Boolean(current?.note))}><MessageSquare className="h-3.5 w-3.5" />{t.animation.celNote}</button>
                <button type="button" disabled={!can.editFolder} aria-pressed={activeLabels.some((l) => l.frame === time)}
                  onClick={() => {
                    const existing = activeLabels.find((l) => l.frame === time);
                    setPhoneDrawerOpen(false);
                    setLabelModal({ frame: time, text: existing?.text ?? '', existing: Boolean(existing) });
                  }}
                  className={chip(activeLabels.some((l) => l.frame === time))}><Tag className="h-3.5 w-3.5" />{t.animation.timelineLabel}</button>
              </div>
            </section>

            {/* Onion skin & flipbook */}
            <section className="space-y-2 border-t border-neutral-800 pt-3">
              <div className="text-[11px] font-bold text-neutral-400">{t.animation.onionSkin} · {t.animation.flipbook}</div>
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" onClick={() => updateOnion({ enabled: !onionSkin.enabled })} aria-pressed={onionSkin.enabled} className={chip(onionSkin.enabled)}>
                  <Eye className="h-3.5 w-3.5" />{onionSkin.enabled ? t.animation.onionSkinOn : t.animation.onionSkinOff}
                </button>
                {onOpenOnionWindow && (
                  <button type="button" data-testid="phone-drawer-onion-window" onClick={() => { setPhoneDrawerOpen(false); onOpenOnionWindow(); }} className={chip(false)}>
                    <ExternalLink className="h-3.5 w-3.5" />{t.animation.onionOpenWindow}
                  </button>
                )}
                {stepper(t.animation.onionPrev, onionSkin.prevFramesCount, (n) => updateOnion({ prevFramesCount: n }), 0, MAX_ONION)}
                {stepper(t.animation.onionNext, onionSkin.nextFramesCount, (n) => updateOnion({ nextFramesCount: n }), 0, MAX_ONION)}
                {stepper(t.animation.flipbookSpan, flipSpan, (n) => { engine.setFlipSpan(n); setFlipSpan(engine.getFlipSpan()); }, 1, MAX_FLIP_SPAN)}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                
                <span className="flex flex-wrap items-center gap-1.5" data-anim-pegs-phone>
                  <AtelierSwitch checked={pegEdit} label={t.animPro.pegs.edit} title={t.animPro.pegs.editTooltip} showLabel testId="anim-pegs-edit-phone"
                    disabled={!onPegEditChange} onChange={(on) => onPegEditChange?.(on)} />
                  <OverlayPresence open={pegEdit} kind="popover">
                    <span role="radiogroup" aria-label={t.animPro.pegs.target} className="atelier-p4-reveal flex shrink-0 overflow-hidden rounded-lg border border-neutral-700/70">
                      {(['prev', 'next'] as const).map((side) => (
                        <button key={side} type="button" role="radio" aria-checked={pegSide === side} data-testid={`anim-pegs-${side}-phone`}
                          onClick={() => onPegSideChange?.(side)}
                          className={`flex h-7 items-center px-2 text-[11px] font-bold transition-colors ${pegSide === side ? 'bg-sky-500/15 text-sky-300' : 'text-neutral-300 hover:bg-neutral-800'}`}>
                          {side === 'prev' ? t.animPro.pegs.prev : t.animPro.pegs.next}
                        </button>
                      ))}
                    </span>
                  </OverlayPresence>
                  <AtelierSwitch checked={pegState.enabled} disabled={pegTotal === 0} label={t.animPro.pegs.apply} title={t.animPro.pegs.applyTooltip} showLabel
                    testId="anim-pegs-apply-phone" onChange={(on) => onUpdateLightTable((s) => setPegsEnabled(s, on))} />
                  <button type="button" data-testid="anim-pegs-reset-phone" disabled={pegTotal === 0} onClick={() => onUpdateLightTable(resetAllPegs)} className={chip(false)}>
                    {t.animPro.pegs.resetAll}
                  </button>
                  {pegTotal > 0 && (
                    <span className="shrink-0 font-mono text-[10px] text-sky-300" data-anim-pegs-count>{t.animPro.pegs.count.replace('{count}', String(pegTotal))}</span>
                  )}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span role="radiogroup" aria-label={t.animation.onionMode} className="flex overflow-hidden rounded-lg border border-neutral-700/70">
                  {ONION_MODES.map((m) => {
                    const on = (onionSkin.mode ?? 'tint') === m;
                    return (
                      <button key={m} type="button" role="radio" aria-checked={on} onClick={() => updateOnion({ mode: m })}
                        className={`flex h-7 items-center gap-1 px-2 text-[11px] font-bold ${on ? 'bg-amber-500/15 text-amber-300' : 'text-neutral-300 hover:bg-neutral-800'}`}>
                        <span aria-hidden className="atelier-onion-swatch h-3 w-3 shrink-0 rounded-[3px]" style={{ background: onionSwatch(m, onionSkin.prevColor) }} />
                        {onionModeLabel(m)}
                      </button>
                    );
                  })}
                </span>
                <AtelierSwitch checked={Boolean(onionSkin.keysOnly)} label={t.studioPlus.onionKeysOnly} title={t.studioPlus.onionKeysOnlyHint} showLabel
                  testId="anim-onion-keys-only-phone" onChange={(on) => updateOnion({ keysOnly: on })} />
                <label className="flex items-center gap-1.5 text-[11px] text-neutral-400">
                  {t.animation.onionSkinOpacity}
                  <input type="range" min="0.05" max="0.9" step="0.05" value={onionSkin.opacity}
                    onChange={(e) => updateOnion({ opacity: parseFloat(e.target.value) })} className="h-1 w-20 accent-amber-500" />
                </label>
              </div>
            </section>

            {/* Playback & tools */}
            <section className="space-y-2 border-t border-neutral-800 pt-3">
              <div className="text-[11px] font-bold text-neutral-400">{t.animation.playbackAndExport}</div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button type="button" onClick={() => engine.goToStart()} className={chip(false)}><SkipBack className="h-3.5 w-3.5" />{t.animation.firstCel}</button>
                <button type="button" onClick={() => engine.goToEnd()} className={chip(false)}><SkipForward className="h-3.5 w-3.5" />{t.animation.lastCel}</button>
                <button type="button" onClick={() => engine.setLoop(!loop)} aria-pressed={loop} className={chip(loop)}><Repeat2 className="h-3.5 w-3.5" />{t.animation.loop}</button>
                <button type="button" onClick={toggleTimecode} className={chip(false)}>{formatTimecode(time, fps, timecode)}/{formatTimecode(length - 1, fps, timecode)}</button>
                <label className="flex items-center gap-1 text-[11px] text-neutral-400">
                  <span>FPS</span>
                  <select value={fps} disabled={!(can.editFps ?? can.editFolder)} onChange={(e) => onFpsChange(Number(e.target.value))} aria-label={t.animation.fpsAria}
                    className="atelier-field h-7 px-1.5 text-xs">
                    {ANIMATION_FPS_CHOICES.map((f) => <option key={f} value={f}>{f}</option>)}
                  </select>
                </label>
                {playbackControls(true)}
                <button type="button" onClick={() => { setPhoneDrawerOpen(false); setPanel('range'); }} className={chip(Boolean(range))}>
                  <Repeat className="h-3.5 w-3.5" />{t.animation.range}
                </button>
                <button type="button" data-testid="phone-drawer-light-btn" onClick={() => { setPhoneDrawerOpen(false); if (onToggleLightWindow) onToggleLightWindow(); else setPanel('light'); }} className={chip(lightWindowOpen || (lightTable.enabled && lightCount > 0))}>
                  <Lamp className="h-3.5 w-3.5" />{t.animation.lightTable}
                </button>
                {onToggleCameraWindow && (
                  <button type="button" data-testid="phone-drawer-camera-btn" onClick={() => { setPhoneDrawerOpen(false); onToggleCameraWindow(); }} className={chip(cameraWindowOpen || Boolean(cameraLayer))}>
                    <Camera className="h-3.5 w-3.5" />{t.animation.camera}
                  </button>
                )}
                {cameraLayer && onToggleCameraPreview && (
                  <button type="button" data-testid="phone-drawer-camera-preview-btn" onClick={() => { setPhoneDrawerOpen(false); onToggleCameraPreview(); }} className={chip(cameraPreviewActive)}>
                    {cameraPreviewActive ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}{t.animation.cameraPreview}
                  </button>
                )}
                {onToggleStoryboard && (
                  <button type="button" data-testid="phone-drawer-storyboard-btn" onClick={() => { setPhoneDrawerOpen(false); onToggleStoryboard(); }} className={chip(storyboardOpen || storyboardCutCount > 0)}>
                    <Clapperboard className="h-3.5 w-3.5" />{t.storyboard.openPanel}
                  </button>
                )}
                {onToggleXSheet && (
                  <button type="button" data-testid="phone-drawer-xsheet-btn" onClick={() => { setPhoneDrawerOpen(false); onToggleXSheet(); }} className={chip(xsheetOpen)}>
                    <TableProperties className="h-3.5 w-3.5" />{t.xsheet.openDrawer}
                  </button>
                )}
                {onToggleAudioWindow && (
                  <button type="button" data-testid="phone-drawer-audio-btn" onClick={() => { setPhoneDrawerOpen(false); onToggleAudioWindow(); }} className={chip(audioWindowOpen || audioLayers.length > 0)}>
                    <Music className="h-3.5 w-3.5" />{t.animation.audioTrack}
                  </button>
                )}
                {onToggleAudioScrub && (
                  <button type="button" data-testid="phone-drawer-audio-scrub-btn" onClick={() => onToggleAudioScrub()} aria-pressed={audioScrubEnabled} className={chip(audioScrubEnabled)}>
                    <Headphones className="h-3.5 w-3.5" />{t.animation.audioScrub}
                  </button>
                )}
                <button type="button" disabled={!activeLayer || !onUpdateLayerKeyframes} onClick={() => { setPhoneDrawerOpen(false); setPanel('keyframes'); }} className={chip(Boolean(activeLayer?.meta?.keyframes?.length))}>
                  ◆ {t.animation.keyframeSection}
                </button>
                {can.editFolder && (
                  <button type="button" onClick={onToggleShared} aria-pressed={Boolean(active?.shared)} className={chip(Boolean(active?.shared))}>
                    <Users className="h-3.5 w-3.5" />{t.animation.trackShared}
                  </button>
                )}
                <button type="button" data-testid="phone-drawer-export-btn" onClick={() => { setPhoneDrawerOpen(false); setShowExportModal(true); }}
                  className="flex h-7 items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-600/20 px-2.5 text-[11px] font-bold text-emerald-300">
                  <Download className="h-3.5 w-3.5" />{t.common.export}
                </button>
              </div>
            </section>
          </div>
          </AtelierModal>
        </OverlayPresence>,
        document.body
      )}

      <AnimationExportModal
        open={showExportModal}
        onClose={() => setShowExportModal(false)}
        tracks={tracks}
        activeFolderId={activeFolderId}
        fps={fps}
        timelineLength={length}
        playbackRange={range}
        timecodeMode={timecode}
        canvasWidth={canvasWidth}
        canvasHeight={canvasHeight}
        cameraFrameSize={
          cameraLayer && cameraLayer.isVisible && cameraLayer.meta?.camera
            ? { width: cameraLayer.meta.camera.width, height: cameraLayer.meta.camera.height }
            : null
        }
        planExport={planExport}
        exportShots={exportShots}
        planCelExport={planCelExport}
        confirmExport={confirmExport}
        onExportComposite={onExportComposite}
        audioLayers={audioLayers}
        audioAssetSummaries={audioAssetSummaries}
      />
    </div>
  );
});
AnimationTimelineBar.displayName = 'AnimationTimelineBar';
