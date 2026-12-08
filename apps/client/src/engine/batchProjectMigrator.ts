import type { CanvasModel } from '@atelier/shared';
import { detectProjectFormatFromName, type SupportedProjectFormat } from '../utils/projectFileFormat';
import { encodeClipSummaryItemForNote } from './clipProjectImporter';
import { unpackSupportedProject } from './ExternalProjectImporter';
import {
  LuminaProjectEngine,
  pngDataUrlToTiles,
  type LuminaProjectProgress,
  type ProjectFastAccess,
  type UnpackedLuminaProject,
} from './LuminaProjectEngine';
import { encodeProcreateSummaryItemForNote } from './procreateImporter';

export type BatchMigrationSourceFormat = 'clip' | 'kra' | 'ora' | 'procreate';
export type BatchMigrationItemStatus = 'success' | 'fallback' | 'skipped' | 'failed' | 'cancelled';

export interface BatchMigrationSourceItem {
  id: string;
  name: string;
  size?: number;
  readBytes: () => Promise<Uint8Array> | Uint8Array;
}

export interface BatchMigrationFileResult {
  id: string;
  sourceName: string;
  sourceFormat: BatchMigrationSourceFormat | 'unknown';
  outputName?: string;
  outputPath?: string;
  status: BatchMigrationItemStatus;
  layerCount?: number;
  converted3dCount: number;
  fallbackCount: number;
  skippedItemsCount: number;
  notes: string[];
  outputBytes?: Uint8Array;
  durationMs: number;
}

export interface BatchMigrationProgress {
  currentIndex: number;
  total: number;
  completed: number;
  fileName: string;
  stage: 'reading' | 'unpacking' | 'packing' | 'writing';
  percent: number;
}

export interface BatchMigrationSummary {
  total: number;
  succeeded: number;
  withFallback: number;
  skipped: number;
  failed: number;
  cancelled: number;
  aborted: boolean;
  results: BatchMigrationFileResult[];
}

export const BATCH_MIGRATION_NOTES = {
  unsupported: 'Unsupported file format (only .clip / .kra / .ora / .procreate)',
  empty: 'Empty source file',
  unknown: 'Unknown error',
} as const;

export const BATCH_MIGRATION_NOTE_PREFIXES = {
  converted3d: '3D to raster: ',
  rasterizedFallback: 'Raster cache fallback: ',
  skippedItems: 'Skipped: ',
} as const;

const packProgressFractions: Record<LuminaProjectProgress['stage'], readonly [start: number, span: number]> = {
  prepare: [0.25, 0],
  preview: [0.25, 0.05],
  layers: [0.3, 0.45],
  zip: [0.75, 0.15],
  write: [0.9, 0],
};

function isMigratableFormat(format: SupportedProjectFormat | null): format is BatchMigrationSourceFormat {
  return format === 'clip' || format === 'kra' || format === 'ora' || format === 'procreate';
}

export function detectMigratableFormat(fileName: string | null | undefined): BatchMigrationSourceFormat | null {
  const format = detectProjectFormatFromName(fileName);
  return isMigratableFormat(format) ? format : null;
}

export function isMigratableSourceFileName(fileName: string | null | undefined): boolean {
  return detectMigratableFormat(fileName) !== null;
}

export function allocateUniqueLuminaFileName(sourceName: string, usedLowerNames: Set<string>): string {
  const basename = sourceName.split(/[/\\]/).pop() ?? '';
  const stem = basename.replace(/\.[^.]*$/, '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_');
  let candidate = stem + '.lumina';
  for (let suffix = 2; usedLowerNames.has(candidate.toLowerCase()); suffix += 1) {
    candidate = stem + '_' + suffix + '.lumina';
  }
  usedLowerNames.add(candidate.toLowerCase());
  return candidate;
}

function assertNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw Object.assign(new Error('Batch migration cancelled'), { name: 'AbortError' });
  }
}

function makeResult(item: BatchMigrationSourceItem, status: BatchMigrationItemStatus): BatchMigrationFileResult {
  return {
    id: item.id,
    sourceName: item.name,
    sourceFormat: detectMigratableFormat(item.name) ?? 'unknown',
    status,
    converted3dCount: 0,
    fallbackCount: 0,
    skippedItemsCount: 0,
    notes: [],
    durationMs: 0,
  };
}

function packImportedProject(
  project: UnpackedLuminaProject,
  onProgress: (progress: LuminaProjectProgress) => void,
  signal?: AbortSignal,
) {
  const canvas: CanvasModel = {
    ...project.meta.canvas,
    ownerId: 'local-artist',
    accessMode: 'invite',
    inviteCode: null,
    roomPassHash: null,
    latestSeq: 0,
    createdAt: project.meta.createdAt,
    updatedAt: project.meta.updatedAt,
  };
  const fastAccess: ProjectFastAccess = {
    readLayerTiles: async (layerId) => {
      const provider = project.layerTileProviders?.[layerId];
      if (provider) return provider();
      const url = project.layerPngDataUrls?.[layerId];
      return url && typeof document !== 'undefined' ? pngDataUrlToTiles(url, canvas.width, canvas.height) : [];
    },
    readVectorStrokes: (layerId) => project.vectorStrokes[layerId],
    renderPreviewDataUrl: async () => project.previewDataUrl,
  };
  return LuminaProjectEngine.packProject(canvas, project.layers, async () => [], onProgress, fastAccess, signal, null);
}

export async function runBatchProjectMigration(options: {
  items: ReadonlyArray<BatchMigrationSourceItem>;
  writeOutput?: (outputName: string, data: Uint8Array, item: BatchMigrationSourceItem) => Promise<string | void>;
  retainOutputBytes?: boolean;
  signal?: AbortSignal;
  onProgress?: (progress: BatchMigrationProgress) => void;
  onFileComplete?: (result: BatchMigrationFileResult) => void;
}): Promise<BatchMigrationSummary> {
  const { items, writeOutput, retainOutputBytes, signal, onProgress, onFileComplete } = options;
  const total = items.length;
  const summary: BatchMigrationSummary = {
    total, succeeded: 0, withFallback: 0, skipped: 0, failed: 0, cancelled: 0, aborted: false, results: [],
  };
  const usedLowerNames = new Set<string>();
  const countKey = {
    success: 'succeeded', fallback: 'withFallback', skipped: 'skipped', failed: 'failed', cancelled: 'cancelled',
  } as const;
  let lastPercent = 0;

  function complete(result: BatchMigrationFileResult) {
    summary.results.push(result);
    summary[countKey[result.status]] += 1;
    onFileComplete?.(result);
  }

  function cancelRemaining(currentIndex: number, startedAt?: number) {
    summary.aborted = true;
    for (let index = currentIndex; index < total; index += 1) {
      const result = makeResult(items[index], 'cancelled');
      if (index === currentIndex && startedAt !== undefined) result.durationMs = Date.now() - startedAt;
      complete(result);
    }
  }

  for (const [currentIndex, item] of items.entries()) {
    if (signal?.aborted) {
      cancelRemaining(currentIndex);
      break;
    }

    const startedAt = Date.now();
    let stage: BatchMigrationProgress['stage'] = 'reading';
    function report(nextStage: BatchMigrationProgress['stage'], itemFraction: number, completed = currentIndex) {
      stage = nextStage;
      const fraction = Math.min(1, Math.max(0, itemFraction));
      const percent = Math.max(lastPercent, ((currentIndex + fraction) / total) * 100);
      lastPercent = percent;
      onProgress?.({ currentIndex, total, completed, fileName: item.name, stage, percent });
    }

    let result: BatchMigrationFileResult;
    try {
      result = await migrateCurrentFile();
    } catch (error) {
      if (signal?.aborted && (error as { name?: string } | null)?.name === 'AbortError') {
        cancelRemaining(currentIndex, startedAt);
        break;
      }
      result = makeResult(item, 'failed');
      const message = (error as { message?: unknown } | null)?.message;
      result.notes = [typeof message === 'string' && message ? message : BATCH_MIGRATION_NOTES.unknown];
    }

    result.durationMs = Date.now() - startedAt;
    report(stage, 1, currentIndex + 1);
    complete(result);

    async function migrateCurrentFile(): Promise<BatchMigrationFileResult> {
      const file = makeResult(item, 'skipped');
      report('reading', 0);
      assertNotAborted(signal);
      if (file.sourceFormat === 'unknown') {
        file.notes = [BATCH_MIGRATION_NOTES.unsupported];
        return file;
      }
      const bytes = await item.readBytes();
      assertNotAborted(signal);
      if (bytes.byteLength === 0) {
        file.notes = [BATCH_MIGRATION_NOTES.empty];
        return file;
      }
      report('unpacking', 0.1);
      assertNotAborted(signal);
      const { format, project } = await unpackSupportedProject(bytes, item.name, undefined, signal);
      assertNotAborted(signal);
      if (!isMigratableFormat(format)) {
        file.notes = [BATCH_MIGRATION_NOTES.unsupported];
        return file;
      }

      report('packing', 0.25);
      const { uint8 } = await packImportedProject(project, ({ stage, percent }) => {
        const [start, span] = packProgressFractions[stage];
        report('packing', start + span * percent / 100);
      }, signal);
      report('writing', 0.9);
      assertNotAborted(signal);
      const outputName = allocateUniqueLuminaFileName(item.name, usedLowerNames);
      const outputPath = await writeOutput?.(outputName, uint8, item);

      // Tile providers can add fallback details while they decode pixels during packing.
      const { converted3d = [], rasterizedFallback = [], skipped = [] } = project.clipImportSummary ?? {};
      file.notes = [
        ...converted3d.map((name) => BATCH_MIGRATION_NOTE_PREFIXES.converted3d + name),
        ...rasterizedFallback.map((name) => BATCH_MIGRATION_NOTE_PREFIXES.rasterizedFallback + name),
        ...skipped.map((item) => BATCH_MIGRATION_NOTE_PREFIXES.skippedItems + encodeClipSummaryItemForNote(item)),
      ];
      file.converted3dCount = converted3d.length;
      file.fallbackCount = rasterizedFallback.length;
      file.skippedItemsCount = skipped.length;
      const procreateSummary = project.procreateImportSummary;
      if (procreateSummary) {
        if (procreateSummary.fallbackToThumbnail) file.fallbackCount += 1;
        file.skippedItemsCount += procreateSummary.skipped.length;
        for (const item of procreateSummary.skipped) {
          file.notes.push(BATCH_MIGRATION_NOTE_PREFIXES.skippedItems + encodeProcreateSummaryItemForNote(item));
        }
      }
      file.status = file.converted3dCount || file.fallbackCount || file.skippedItemsCount ? 'fallback' : 'success';
      file.layerCount = project.layers.length;
      file.outputName = outputName;
      if (typeof outputPath === 'string') file.outputPath = outputPath;
      if (retainOutputBytes) file.outputBytes = uint8;
      return file;
    }
  }

  return summary;
}
