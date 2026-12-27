import { foilGifStep, foilMotionAt, type FoilMotion } from '@atelier/shared';
import type { LayerManager } from './LayerManager';
import { FoilCard } from './foilCard';
import { computeVideoExportDimensions, getVideoLimitsForResolution, isSafariWebKit, isVideoContainerLikelySupported, type VideoSupportEnvironment, type VideoExportResolution } from './videoExport';

export const FOIL_EXPORT_FORMATS = ['mp4', 'webm', 'gif', 'apng'] as const;
export type FoilExportFormat = typeof FOIL_EXPORT_FORMATS[number];
export function getFoilExportFormatAvailability(env?: VideoSupportEnvironment) {
  const video = (format: 'mp4' | 'webm') => {
    const supported = isVideoContainerLikelySupported(format, env);
    const safariWebm = format === 'webm' && isSafariWebKit(env?.userAgent, env?.vendor);
    return { supported, reason: supported ? null : safariWebm ? 'safari-no-webm' : 'no-encoder' };
  };
  return {
    mp4: video('mp4'), webm: video('webm'),
    gif: { supported: true, reason: null }, apng: { supported: true, reason: null },
  };
}

export function resolveDefaultFoilExportFormat(preferred: FoilExportFormat, availability: ReturnType<typeof getFoilExportFormatAvailability>): FoilExportFormat {
  return availability[preferred].supported ? preferred : FOIL_EXPORT_FORMATS.find((id) => availability[id].supported) ?? 'gif';
}

export interface ReadyFoilExport {
  url: string;
  filename: string;
  blob: Blob;
  mimeType: string;
  sizeBytes: number;
}

export function replaceReadyFoilExport(previous: ReadyFoilExport | null, next: { blob: Blob; filename: string } | null): ReadyFoilExport | null {
  const ready = next && { ...next, url: URL.createObjectURL(next.blob), mimeType: next.blob.type.split(';')[0], sizeBytes: next.blob.size };
  if (previous) URL.revokeObjectURL(previous.url);
  return ready;
}

export const holdsTransparency = (format: FoilExportFormat): boolean => format === 'gif' || format === 'apng';
export type FoilExportSize = '480p' | '720p' | VideoExportResolution;
/** GIF and APNG hold every picture nearly whole: a few seconds in 4K would be hundreds of megabytes */
export const foilExportSizes = (format: FoilExportFormat): readonly FoilExportSize[] => (holdsTransparency(format) ? ['480p', '720p', '1080p'] : ['1080p', '2k', '4k']);

/** For the same reason a GIF or APNG stops at ten seconds; a video may be as long as a motion can get */
export const FOIL_PICTURES_SECONDS = 10;
export const foilExportTooLong = (format: FoilExportFormat, motion: Pick<FoilMotion, 'fps' | 'length'>): boolean => holdsTransparency(format) && motion.length > motion.fps * FOIL_PICTURES_SECONDS;

/** The card in the frame of that size (1920×1080, 2560×1440, 3840×2160, or upright), in its own proportions */
export function foilExportSize(canvasWidth: number, canvasHeight: number, size: FoilExportSize): { width: number; height: number } {
  const short = size === '480p' ? 480 : size === '720p' ? 720 : 0;
  const limits = short ? { maxLongSide: Math.round((short * 16) / 9), maxShortSide: short, maxPixels: Infinity } : getVideoLimitsForResolution(size as VideoExportResolution);
  // Far above every frame, so that a small work fills it as well
  const scale = Math.ceil(4096 / Math.max(1, Math.min(canvasWidth, canvasHeight)));
  return computeVideoExportDimensions(canvasWidth * scale, canvasHeight * scale, limits);
}

/** The motion of the tilt preview as a file. Nothing is kept when it is cancelled: the file is handed over once it is whole */
export async function exportFoilMotion({ layerManager, motion, format, width, height, signal, onProgress }: {
  layerManager: LayerManager;
  motion: FoilMotion;
  format: FoilExportFormat;
  width: number;
  height: number;
  signal: AbortSignal;
  onProgress: (done: number, total: number) => void;
}): Promise<Blob> {
  const stop = () => { if (signal.aborted) throw new DOMException('Export cancelled', 'AbortError'); };
  stop();
  if (!holdsTransparency(format)) {
    width = Math.max(2, Math.floor(width / 2) * 2);
    height = Math.max(2, Math.floor(height / 2) * 2);
  }
  if (foilExportTooLong(format, motion)) throw new Error(`${format} stops at ${FOIL_PICTURES_SECONDS} seconds`);
  const { ExportEngine } = await import('./ExportEngine');
  const view = await layerManager.openFoilView(Math.min(Math.max(width, height), layerManager.foilViewLimit()), () => !signal.aborted);
  if (!view) {
    stop();
    throw new Error('The picture could not be read');
  }
  const out = document.createElement('canvas');
  out.width = width;
  out.height = height;
  let card: FoilCard | null = null;
  try {
    stop();
    const turning = card = new FoilCard();
    const step = format === 'gif' ? foilGifStep(motion.fps) : 1, fps = motion.fps / step, total = Math.ceil(motion.length / step);
    const background = holdsTransparency(format) ? motion.background : motion.background ?? '#ffffff';
    const frame = async (index: number) => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      stop();
      const pose = foilMotionAt(motion, index * step), picture = view.draw(pose.x, pose.y);
      if (!picture) throw new Error('The picture could not be drawn');
      try {
        turning.draw(picture, { ...pose, shineOnly: motion.shineOnly, background }, out);
      } finally {
        picture.width = picture.height = 0;
      }
      onProgress(index + 1, total);
      return out;
    };
    let blob: Blob;
    if (format === 'gif') {
      blob = await ExportEngine.exportGifAnimation(async (i) => ({ canvas: await frame(i), hold: 1 }), total, width, height, fps, { signal, transparent: background === null });
    } else if (format === 'apng') {
      const { encodeApng } = await import('./apngEncoder');
      const at = async (i: number) => ({ rgba: (await frame(i)).getContext('2d')!.getImageData(0, 0, width, height).data, delayMs: 1000 / fps });
      blob = new Blob([await encodeApng({ length: total, at }, width, height) as BlobPart], { type: 'image/apng' });
    } else {
      blob = await ExportEngine.exportVideoAnimation(async (i) => ({ canvas: await frame(i), hold: 1 }), total, width, height, fps, format, '4k', { signal, includeAudio: false, disableWebmFallback: isSafariWebKit() });
    }
    stop();
    return blob;
  } finally {
    card?.close();
    view.close();
    out.width = out.height = 0;
  }
}
