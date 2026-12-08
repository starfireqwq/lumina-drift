import { clampDpi, type LayerModel, type TileData } from '@atelier/shared';
import type JSZip from 'jszip';
import { clampImportedCanvasDimensions, MAX_IMPORT_CANVAS_DIM } from './kraDecoder';
import type { UnpackedLuminaProject } from './LuminaProjectEngine';
import {
  inspectOraPreviewPng,
  MAX_ORA_XML_BYTES,
  ORA_MIMETYPE,
  OraSafetyError,
  parseOraStackXml,
  type OraParsedNode,
} from './oraCodecCore';
import { loadSafeZipArchive, ZipReadBudget, ZipSafetyError } from './zipSafeGuard';

export {
  ORA_MIMETYPE,
  OraSafetyError,
  cropRgbaToMinimalBounds,
  decodeOraPngToTiles,
  decodePngToRgba,
  downsampleRgbaBox,
  encodeOraDocument,
  encodeRgbaToPng,
  mapBlendModeToOraCompositeOp,
  mapOraCompositeOpToBlendMode,
  parseOraStackXml,
  type OraDecodePngTileOptions,
  type OraDocumentInput,
  type OraNodeInput,
  type OraPaintCrop,
  type OraPaintPixelSource,
  type OraParsedNode,
  type OraParsedStackDocument,
  type OraSafetyErrorCode,
} from './oraCodecCore';

export async function isOraZipArchive(zip: JSZip): Promise<boolean> {
  if (zip.file('stack.xml')) return true;
  const mimetype = zip.file('mimetype');
  if (!mimetype) return false;
  try {
    return (await new ZipReadBudget().readString(mimetype)).trim() === ORA_MIMETYPE;
  } catch {
    return false;
  }
}

export async function unpackOraProject(
  data: Blob | ArrayBuffer | Uint8Array,
  fileName?: string,
  filePath?: string,
  signal?: AbortSignal,
): Promise<UnpackedLuminaProject> {
  signal?.throwIfAborted();
  const { zip, budget } = await loadSafeZipArchive(data).catch((error: unknown) => {
    if (error instanceof ZipSafetyError) throw error;
    throw new OraSafetyError('ORA_INVALID_ARCHIVE', 'Could not open the ORA archive.');
  });
  const stack = zip.file('stack.xml');
  if (!stack) throw new OraSafetyError('ORA_INVALID_ARCHIVE', 'The ORA archive lacks stack.xml.');
  signal?.throwIfAborted();
  const xmlBudget = new ZipReadBudget({ maxSingleFileBytes: MAX_ORA_XML_BYTES, maxTotalBytes: MAX_ORA_XML_BYTES });
  const xml = await xmlBudget.readUint8Array(stack).catch((error: unknown) => {
    if (error instanceof ZipSafetyError) {
      throw new OraSafetyError('ORA_UNSAFE_XML', 'ORA stack.xml exceeds the XML size limit.');
    }
    throw new OraSafetyError('ORA_INVALID_ARCHIVE', 'Could not read ORA stack.xml.');
  });
  signal?.throwIfAborted();
  const { root, width: srcW, height: srcH, xres, yres } = parseOraStackXml(xml);
  const { width, height, scale } = clampImportedCanvasDimensions(srcW, srcH);
  const { LUMINA_APP_VERSION, LUMINA_SCHEMA_VERSION } = await import('./LuminaProjectEngine');
  const now = Date.now();
  const canvasId = `ora_${now}`;
  const sourceName = fileName || (typeof File !== 'undefined' && data instanceof File ? data.name : filePath);
  const title = sourceName?.split(/[/\\]/).pop()?.replace(/\.ora$/i, '').trim().slice(0, 64) || 'OpenRaster';
  const layers: LayerModel[] = [];
  const layerTileProviders: NonNullable<UnpackedLuminaProject['layerTileProviders']> = Object.create(null);

  function walk(nodes: OraParsedNode[], parentId: string | null): void {
    for (let i = nodes.length - 1; i >= 0; i--) {
      const node = nodes[i];
      const id = `${canvasId}_layer_${layers.length + 1}`;
      layers.push({
        id, canvasId, parentId, ownerId: 'local-artist', name: node.name || `Layer ${layers.length + 1}`,
        layerType: node.kind === 'group' ? 'group' : 'raster', blendMode: node.blendMode,
        opacity: node.opacity, isVisible: node.visible, isLocked: node.locked, alphaLocked: false, clipToBelow: false,
        sortOrder: (layers.length + 1) * 10, aclMode: 'owner_only', isPublic: true, createdAt: now, updatedAt: now,
      });
      if (node.kind === 'group') {
        walk(node.children, id);
        continue;
      }
      const entry = zip.file(node.src);
      if (!entry) throw new OraSafetyError('ORA_INVALID_ARCHIVE', `Missing ORA layer entry: ${node.src}`);
      let pending: Promise<TileData[]> | undefined;
      const decodeLayer = async () => {
        signal?.throwIfAborted();
        const pngBytes = await budget.readUint8Array(entry).catch((error: unknown) => {
          if (error instanceof ZipSafetyError) throw error;
          throw new OraSafetyError('ORA_INVALID_ARCHIVE', `Could not read ORA layer entry: ${node.src}`);
        });
        signal?.throwIfAborted();
        const { projectIoWorkerClient } = await import('./projectIoWorkerClient');
        return projectIoWorkerClient.decodeOraLayerPng(pngBytes,
          { offsetX: node.x, offsetY: node.y, srcW, srcH, width, height, scale }, signal);
      };
      layerTileProviders[id] = () => pending ??= decodeLayer().finally(() => { pending = undefined; });
    }
  }
  walk(root.children, null);

  let previewDataUrl: string | null = null;
  for (const name of ['Thumbnails/thumbnail.png', 'mergedimage.png']) {
    const preview = zip.file(name);
    if (!preview) continue;
    signal?.throwIfAborted();
    let bytes: Uint8Array;
    try {
      bytes = await budget.readUint8Array(preview);
    } catch (error) {
      if (error instanceof ZipSafetyError) throw error;
      continue;
    }
    try {
      inspectOraPreviewPng(bytes, Math.max(MAX_IMPORT_CANVAS_DIM, srcW, srcH));
    } catch (error) {
      if (!(error instanceof OraSafetyError)) throw error;
      continue;
    }
    const parts: string[] = [];
    for (let offset = 0; offset < bytes.length; offset += 0x6000) {
      parts.push(btoa(String.fromCharCode(...bytes.subarray(offset, offset + 0x6000))));
    }
    previewDataUrl = `data:image/png;base64,${parts.join('')}`;
    break;
  }
  signal?.throwIfAborted();
  return {
    meta: {
      schemaVersion: LUMINA_SCHEMA_VERSION, appVersion: LUMINA_APP_VERSION, format: 'lumina-drift-project',
      createdAt: now, updatedAt: now, canvas: { id: canvasId, title, width, height, bgColor: '#FFFFFF', dpi: clampDpi(xres ?? yres) },
      layerCount: layers.length, checksum: '',
    },
    layers, layerPngDataUrls: {}, layerTileProviders, vectorStrokes: {}, previewDataUrl,
    filePath: filePath && /\.ora$/i.test(filePath) ? filePath : undefined,
  };
}
