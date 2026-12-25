import { useEffect, useRef, type RefObject } from 'react';
import type { CanvasModel, LayerModel } from '@atelier/shared';
import type { ClipLinkedVideo } from '../../engine/clipProjectImporter';
import type { Translations } from '../../locales/types';
import { importLocalAudioFile } from '../../engine/AudioTrackEngine';
import { canvasBusyLock } from '../../services/canvasBusyLock';
import { MAX_VIDEO_FRAMES } from '../../utils/videoFrames';
import { atelierChoose, atelierConfirm } from '../atelierDialogStore';
import type { AddVideoOptions } from './useVideoObjects';
import type { VideoPlacement } from './useTimelineClipOps';

/** The videos a just opened .clip links to, and where that .clip is (desktop app only) */
export interface PendingClipVideos {
  canvasId: string;
  filePath?: string;
  videos: ClipLinkedVideo[];
}

interface ClipVideoBridge {
  findClipVideo?: (payload: { clipPath: string; recorded: string }) => Promise<{ ok: boolean; filePath?: string }>;
  readClipVideo?: (payload: { clipPath: string; recorded: string }) => Promise<{ ok: boolean; fileName?: string; mimeType?: string; data?: Uint8Array }>;
}

const pickVideo = () => new Promise<File | null>((resolve) => {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'video/*';
  input.onchange = () => resolve(input.files?.[0] ?? null);
  input.oncancel = () => resolve(null);
  input.click();
});

/** Offers to bring in the external videos of an imported .clip where the original showed them: each as one layer, or as cels. */
export function useClipLinkedVideos(deps: {
  pending: PendingClipVideos | null | undefined;
  onDone?: () => void;
  canvas: CanvasModel | null;
  ready: boolean;
  layersRef: RefObject<LayerModel[]>;
  t: Translations;
  addVideo: (file: File, opts: AddVideoOptions) => Promise<boolean>;
  importVideoFrames: (file: File, opts: { start: number; end: number; step: number; fps: number; place?: VideoPlacement }) => Promise<boolean>;
}): void {
  const ref = useRef(deps);
  ref.current = deps;
  const { pending, canvas, ready } = deps;
  useEffect(() => {
    if (!pending || !ready || canvas?.id !== pending.canvasId) return;
    let stopped = false;
    const here = () => !stopped && ref.current.canvas?.id === pending.canvasId;
    const free = async () => {
      while (here() && canvasBusyLock.isLocked()) await new Promise((r) => setTimeout(r, 200));
      return here();
    };
    void (async () => {
      const bridge = (window as unknown as { atelierDesktop?: ClipVideoBridge }).atelierDesktop;
      for (const video of pending.videos) {
        if (!(await free())) return;
        const text = ref.current.t.navbar;
        const say = (line: string, filePath = '') => line.replace('{name}', () => video.fileName).replace('{path}', () => filePath);
        const options = { title: text.clipVideoTitle, confirmLabel: ref.current.t.liveLayers.videoAdd, otherLabel: text.clipVideoConvert, cancelLabel: text.clipVideoSkip };
        const link = pending.filePath ? { clipPath: pending.filePath, recorded: video.path } : null;
        const found = link ? await bridge?.findClipVideo?.(link).catch(() => null) : null;
        let file: File | null = null;
        let answer: 'confirm' | 'other' | null = null;
        if (link && found?.ok && found.filePath) {
          // Nothing is read before the person has seen which file it is
          answer = await atelierChoose(say(text.clipVideoFound, found.filePath), options);
          if (!answer) continue;
          const read = await bridge?.readClipVideo?.(link).catch(() => null);
          if (read?.ok && read.data) file = new File([read.data as BlobPart], read.fileName || video.fileName, { type: read.mimeType || 'video/mp4' });
        } else {
          if (!(await atelierConfirm(say(link ? text.clipVideoMissing : text.clipVideoChoose), { title: text.clipVideoTitle, confirmLabel: text.clipVideoPick, cancelLabel: text.clipVideoSkip }))) continue;
          file = await pickVideo();
          if (file) answer = await atelierChoose(say(text.clipVideoHow), options);
          if (!answer) continue;
        }
        if (!file || !(await free())) continue;
        const place = ref.current.layersRef.current.find((l) => l.meta?.audio?.localAssetId === video.assetId);
        const frames = video.endFrame - video.startFrame + 1;
        if (answer === 'confirm') {
          await ref.current.addVideo(file, {
            from: 0, to: frames / video.fps, fps: video.fps,
            place: { ...video, afterId: place?.id ?? null, parentId: place?.parentId ?? null, soundLayerId: place?.id },
          });
          continue;
        }
        const done = await ref.current.importVideoFrames(file, {
          start: 0, end: frames / video.fps, step: Math.ceil(frames / MAX_VIDEO_FRAMES), fps: video.fps,
          place: { ...video, afterId: place?.id ?? null, parentId: place?.parentId ?? null },
        });
        // Its sound goes to the audio track the import made; a silent video simply has none
        if (done) await importLocalAudioFile(file, video.assetId).catch(() => {});
      }
      if (!stopped) ref.current.onDone?.();
    })();
    return () => { stopped = true; };
  }, [pending, canvas?.id, ready]);
}
