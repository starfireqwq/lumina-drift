import JSZip from 'jszip';
import { zipText } from './zipSafeGuard';
import { writePsd, type Layer } from 'ag-psd';
import type { Language } from '../locales/types';
import type { AnimationTrack } from './AnimationEngine';
import { sanitizeFileNameSegment } from './animationExport';
import { mapHexToPsdLayerColor } from './psdTileExporter';
import {
  exportTracksToXdts,
  normalizeXdtsCelLabel,
  XDTS_BUNDLE_FPS_COMMENT_PREFIX,
  XDTS_SYMBOL_HYPHEN,
  XDTS_SYMBOL_NULL_CELL,
  XDTS_SYMBOL_TICK_1,
  XDTS_SYMBOL_TICK_2,
} from './xdtsCodec';

export type AnimationInteropAssetMode = 'layered-psd' | 'png-cels' | 'both';

export interface AnimationInteropCelDescriptor {
  folderId: string;
  folderName: string;
  celId: string;
  celName: string;
  paletteColor?: string | null;
}

export interface AnimationInteropCelPayload {
  pngBytes?: Uint8Array;
  rgba?: Uint8ClampedArray;
  width?: number;
  height?: number;
}

interface InteropReadmeOptions {
  projectName?: string;
  width?: number;
  height?: number;
  fps: number;
  totalFrames: number;
  tracks: ReadonlyArray<Pick<AnimationTrack, 'name'>>;
  assetMode: AnimationInteropAssetMode;
  xdtsFileName: string;
  psdFileName?: string;
  pngCount: number;
  locale?: Language;
}

export interface AnimationInteropBundleOptions extends Pick<
  InteropReadmeOptions, 'projectName' | 'fps' | 'totalFrames' | 'assetMode' | 'locale'
> {
  tracks: ReadonlyArray<AnimationTrack>;
  width: number;
  height: number;
  cels: ReadonlyArray<AnimationInteropCelDescriptor>;
  loadCel: (cel: AnimationInteropCelDescriptor) => Promise<AnimationInteropCelPayload> | AnimationInteropCelPayload;
  onProgress?: (current: number, total: number) => void;
  signal?: AbortSignal;
}

export interface AnimationInteropBundleResult {
  uint8: Uint8Array;
  blob?: Blob;
  fileName: string;
  xdtsFileName: string;
  xdtsText: string;
  psdFileName?: string;
  pngPaths: string[];
  readmeFileName: string;
  fileCount: number;
}

const README_FILE_NAME = 'README-import.txt';

const readmeCopy = {
  'zh-TW': {
    title: '動畫互通包', project: '專案', canvas: '畫布', frames: '幀', tracks: '軌道', files: '檔案',
    xdts: 'XDTS 律表', psd: '含軌道群組的分層賽璐珞', png: 'PNG 賽璐珞', readme: '匯入說明',
    external: '在支援 XDTS 的動畫軟體中匯入',
    steps: [
      '1. 解壓縮 ZIP，並在軟體的律表匯入功能中選取 .xdts 檔。',
      '2. 依軌道載入 PSD 群組中的圖層，或載入對應資料夾中的 PNG。依名稱對應律表上的賽璐珞。',
      '3. 確認場景的 FPS 與時間軸長度。',
    ],
    lumina: '將 ZIP 拖入 Lumina Drift，或透過「開啟專案」選取 ZIP，以自動還原動畫資料夾和時間軸。',
  },
  'zh-CN': {
    title: '动画互通包', project: '工程', canvas: '画布', frames: '帧', tracks: '轨道', files: '文件',
    xdts: 'XDTS 律表', psd: '含轨道组的分层赛璐珞', png: 'PNG 赛璐珞', readme: '导入说明',
    external: '在支持 XDTS 的动画软件中导入',
    steps: [
      '1. 解压 ZIP，在软件的律表导入功能中选择 .xdts 文件。',
      '2. 按轨道载入 PSD 组中的图层，或载入对应文件夹中的 PNG。按名称与律表中的赛璐珞对应。',
      '3. 确认场景的 FPS 和时间轴长度。',
    ],
    lumina: '将 ZIP 拖入 Lumina Drift，或通过“打开工程”选择 ZIP，即可自动还原动画文件夹和时间轴。',
  },
  'en-US': {
    title: 'Animation Interoperability Bundle', project: 'Project', canvas: 'Canvas', frames: 'frames', tracks: 'Tracks', files: 'Files',
    xdts: 'XDTS exposure sheet', psd: 'Layered cels in track groups', png: 'PNG cels', readme: 'Import instructions',
    external: 'Import into an animation tool that supports XDTS',
    steps: [
      '1. Extract the ZIP and select the .xdts file in the exposure-sheet import dialog.',
      '2. For each track, load the layers from its PSD group or the PNG files in its folder. Match cels to the sheet by name.',
      '3. Check the scene FPS and timeline length.',
    ],
    lumina: 'Drag the ZIP into Lumina Drift or select it in Open Project to restore the animation folders and timeline automatically.',
  },
  'ja-JP': {
    title: 'アニメーション連携パック', project: 'プロジェクト', canvas: 'キャンバス', frames: 'フレーム', tracks: 'トラック', files: 'ファイル',
    xdts: 'XDTS タイムシート', psd: 'トラックごとにグループ化したセルのレイヤー', png: 'PNG セル', readme: '読み込み手順',
    external: 'XDTS 対応のアニメーションソフトに読み込む',
    steps: [
      '1. ZIP を展開し、タイムシートの読み込み機能で .xdts ファイルを選択します。',
      '2. トラックごとに PSD グループのレイヤーか、対応するフォルダーの PNG を読み込み、名前でセルをタイムシートに対応付けます。',
      '3. シーンの FPS とタイムラインの長さを確認します。',
    ],
    lumina: 'ZIP を Lumina Drift にドラッグするか、「プロジェクトを開く」で選択すると、アニメーションフォルダーとタイムラインが自動的に復元されます。',
  },
} satisfies Record<Language, object>;

export function buildInteropReadmeText(options: InteropReadmeOptions): string {
  const copy = readmeCopy[options.locale ?? 'en-US'];
  const psdFile = options.assetMode !== 'png-cels' ? options.psdFileName : undefined;
  return [
    copy.title,
    '',
    `${copy.project}  ${options.projectName?.trim() || options.xdtsFileName.replace(/\.xdts$/i, '')}`,
    ...(options.width && options.height ? [`${copy.canvas}  ${options.width} × ${options.height}`] : []),
    `${options.fps} FPS · ${options.totalFrames} ${copy.frames}`,
    '',
    copy.tracks,
    ...options.tracks.map(track => `- ${track.name}`),
    '',
    copy.files,
    `- ${options.xdtsFileName} — ${copy.xdts}`,
    ...(psdFile ? [`- ${psdFile} — ${copy.psd}`] : []),
    ...(options.assetMode !== 'layered-psd' ? [`- cels/ — ${copy.png} (${options.pngCount})`] : []),
    `- ${README_FILE_NAME} — ${copy.readme}`,
    '',
    copy.external,
    ...copy.steps,
    '',
    copy.lumina,
    '',
  ].join('\n');
}

function uniqueName(raw: string, fallback: string, used: Set<string>): string {
  const stem = sanitizeFileNameSegment(raw.trim()) || fallback;
  // Windows also reserves device names followed by an extension.
  const deviceStem = stem.split('.')[0];
  const base = sanitizeFileNameSegment(deviceStem) === `_${deviceStem}` ? `_${stem}` : stem;
  let name = base;
  let suffix = 2;
  while (used.has(name.normalize('NFC').toLowerCase())) name = `${base}_${suffix++}`;
  used.add(name.normalize('NFC').toLowerCase());
  return name;
}

function checkAbort(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  throw typeof DOMException !== 'undefined'
    ? new DOMException('Export cancelled', 'AbortError')
    : Object.assign(new Error('Export cancelled'), { name: 'AbortError' });
}

export async function buildAnimationInteropBundleZip(
  options: AnimationInteropBundleOptions,
): Promise<AnimationInteropBundleResult> {
  const { assetMode, cels, width, height, signal } = options;
  checkAbort(signal);
  const projectName = options.projectName?.trim() || 'animation';
  const safeBase = uniqueName(projectName, 'animation', new Set());
  const wantsPng = assetMode !== 'layered-psd';
  const wantsPsd = assetMode !== 'png-cels';
  const xdtsFileName = `${safeBase}.xdts`;
  const psdFileName = wantsPsd ? `${safeBase}-cels.psd` : undefined;
  const trackNames = new Set(['__macosx']);
  const tracks = options.tracks.map((track, i) => ({
    ...track,
    name: uniqueName(track.name, `Track ${i + 1}`, trackNames),
  }));
  const reservedCels = [XDTS_SYMBOL_NULL_CELL, XDTS_SYMBOL_TICK_1, XDTS_SYMBOL_TICK_2, XDTS_SYMBOL_HYPHEN];
  const trackAssets = new Map(tracks.map(track => [track.folderId, {
    track,
    celNameById: new Map<string, string>(),
    celNames: new Set(reservedCels.map(name => name.toLowerCase())),
    entriesById: new Map(track.entries.map(entry => [entry.id, entry])),
    children: [] as Layer[],
  }]));
  const assets = cels.flatMap(cel => {
    const group = trackAssets.get(cel.folderId);
    if (!group || group.celNameById.has(cel.celId)) return [];
    const name = uniqueName(cel.celName, '1', group.celNames);
    group.celNameById.set(cel.celId, name);
    return [{ cel, group, name }];
  });

  const xdtsText = exportTracksToXdts(tracks, options.totalFrames, {
    name: projectName,
    resolveCelLabel: (track, entry) => {
      const group = trackAssets.get(track.folderId)!;
      const id = entry.ref ?? entry.id;
      const existing = group.celNameById.get(id);
      if (existing) return existing;
      const name = uniqueName(normalizeXdtsCelLabel(entry, group.entriesById), '1', group.celNames);
      group.celNameById.set(id, name);
      return name;
    },
  });
  const zip = new JSZip();
  zip.file(xdtsFileName, zipText(xdtsText));

  const pngPaths: string[] = [];
  for (const [index, { cel, group, name }] of assets.entries()) {
    checkAbort(signal);
    const payload = await options.loadCel(cel);
    checkAbort(signal);
    if (wantsPng && payload.pngBytes) {
      const path = `cels/${group.track.name}/${name}.png`;
      zip.file(path, payload.pngBytes, { compression: 'STORE' });
      pngPaths.push(path);
    }
    if (wantsPsd) {
      group.children.push({
        name,
        layerColor: mapHexToPsdLayerColor(cel.paletteColor),
        ...(payload.rgba ? {
          imageData: { width: payload.width ?? width, height: payload.height ?? height, data: payload.rgba },
        } : {}),
      });
    }
    options.onProgress?.(index + 1, assets.length);
    if (index % 4 === 3) await new Promise<void>(resolve => setTimeout(resolve, 0));
  }

  checkAbort(signal);
  if (psdFileName) {
    const children: Layer[] = Array.from(trackAssets.values(), ({ track, children }) => ({
      name: track.name,
      opened: true,
      layerColor: mapHexToPsdLayerColor(track.paletteColor),
      children,
    }));
    zip.file(psdFileName, writePsd({ width, height, children }, { noBackground: true }));
  }
  zip.file(README_FILE_NAME, buildInteropReadmeText({
    projectName, width, height, tracks, assetMode, xdtsFileName, psdFileName,
    fps: options.fps, totalFrames: options.totalFrames, pngCount: pngPaths.length, locale: options.locale,
  }));

  const buffer = await zip.generateAsync({
    type: 'arraybuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
    comment: `${XDTS_BUNDLE_FPS_COMMENT_PREFIX}${options.fps}`,
  });
  checkAbort(signal);
  const uint8 = new Uint8Array(buffer);
  return {
    uint8,
    blob: typeof Blob === 'undefined' ? undefined : new Blob([uint8], { type: 'application/zip' }),
    fileName: `${safeBase}-anim-interop.zip`,
    xdtsFileName,
    xdtsText,
    psdFileName,
    pngPaths,
    readmeFileName: README_FILE_NAME,
    fileCount: 2 + (psdFileName ? 1 : 0) + pngPaths.length,
  };
}
