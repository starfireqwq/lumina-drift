import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { NumericDraftInput } from './NumericDraftInput';
import JSZip from 'jszip';
import { loadLayerComps, subscribeLayerComps } from '../engine/layerCompsStore';
import { compFileNames, layersForComp } from '../engine/layerCompsExport';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Download,
  FileImage,
  Layers,
  Loader2,
  Printer,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import {
  CanvasModel,
  LayerModel,
  type TileData,
  getPresetSeparationOptions,
  separateRgbaToCmykBuffer,
  type BlackGenerationMode,
  type CmykPrintPresetId,
  type CmykSeparationOptions,
  type VectorStroke,
} from '@atelier/shared';
import {
  ExportEngine, paddedExportRegion,
  ExportFormat,
  getDesktopExportFileBridge,
  LayerCanvasItem,
  type ExportImageFinish,
  type ExportImageTransform,
} from '../engine/ExportEngine';
import { ORA_MIMETYPE } from '../engine/oraCodec';
import { canvasBusyLock } from '../services/canvasBusyLock';
import { buildImagePdf } from '../engine/imagePdf';
import { CANVAS_MAX_DIMENSION, DEFAULT_TILE_SIZE, INFINITE_WORLD_COORD_LIMIT as WORLD_LIMIT } from '@atelier/shared';
import { assertSafeCanvasSize, computeExportDimensions } from '../engine/imageExportMetadata';
import {
  createDefaultExportImageOptions,
  ExportImageSettingsPanel,
  type ExportImageOptionsState,
} from './ExportImageSettingsPanel';
import { usePaperTexture } from '../engine/paperTexture';
import { hasActiveLayerEffects, isPaperTextureVisible } from '@atelier/shared';
import { AtelierSwitch } from './AtelierSwitch';
import { OverlayPresence } from './OverlayPresence';
import { ExportProtectionPanel } from './ExportProtectionPanel';
import {
  isWatermarkActive, loadExportProtection, prepareWatermarkMark, saveExportProtection, type ExportProtectionSettings,
} from '../engine/exportWatermark';
import { LuminaProjectEngine } from '../engine/LuminaProjectEngine';
import { LayerHierarchy } from '../engine/layerHierarchy';
import { psdBakedEffects } from '../engine/psdLayerEffects';
import { folderContent, needsFilterMaskBake, planFolderFilterMasks, readyFilterMaskItems } from '../engine/filterMaskBake';
import type { SvgExportMode, SvgExportScope } from '../engine/svgVectorCodec';
import { collectPsdTextUnsupportedFeatures } from '../engine/psdTextMapping';
import { getSoftProofStore, useSoftProof } from '../engine/color/softProofStore';
import { useI18n } from '../context/I18nContext';
import { AtelierModal, modalButton } from './AtelierModal';
import type { CanvasProjectAccess } from './CanvasWorkspace';
import {
  EXPORT_ICC_STORAGE_KEY, hasAdjustmentLayers, ICC_EMBED_FORMATS, normalizeIccEmbedValue, resolveIccEmbedChoice,
} from './phase8Ui';
import {
  applyPresetToImageOptions,
  BUILTIN_EXPORT_PRESETS,
  deleteExportPreset,
  loadUserExportPresets,
  saveUserExportPresets,
  upsertExportPreset,
  type ExportPreset,
} from '../engine/exportPresets';
import {
  DEFAULT_BATCH_NAMING_TEMPLATES,
  listBatchTopGroups,
  resolveBatchFormat,
  runBatchExport,
  type BatchExportCanvasBundle,
  type BatchExportProgress,
  type BatchExportSourceMode,
  type BatchExportTargetInput,
} from '../engine/batchExport';
import { confirm3DExport, export3DKind } from '../utils/export3DNotice';
import { ApiService } from '../services/api';
import { itemsInCurrentShot, layersInCurrentShot } from '../engine/layerComposite';
import { ExportPresetsBar } from './ExportPresetsBar';
import { BatchExportPanel } from './BatchExportPanel';

const readStoredIccChoice = (): string | null => {
  try { return localStorage.getItem(EXPORT_ICC_STORAGE_KEY); } catch { return null; }
};

interface ExportModalProps {
  isOpen: boolean;
  onClose: () => void;
  canvas: CanvasModel | null;
  layers: LayerModel[];
  activeLayerId?: string | null;
  fastAccess?: CanvasProjectAccess | null;
  getLayerCanvases: () => Promise<LayerCanvasItem[]>;
  openCanvases?: CanvasModel[];
  readCanvasForBatch?: (canvasId: string) => Promise<BatchExportCanvasBundle>;
}

/** Flat single-image formats: they get the finishing passes (paper texture bake, resize/PPI, …) */
const FLAT_IMAGE_FORMATS: ReadonlySet<ExportFormat> = new Set([
  'merged_png', 'transparent_png', 'jpeg', 'webp', 'bmp', 'tga',
]);
const LAYER_COMP_FORMATS: ReadonlySet<ExportFormat> = new Set(['merged_png', 'transparent_png', 'jpeg', 'webp']);
const DPI_CAPABLE_FORMATS: ReadonlySet<ExportFormat> = new Set([
  'merged_png', 'transparent_png', 'jpeg', 'webp', 'bmp', 'tga', 'cmyk_tiff', 'cmyk_psd', 'ora', 'kra',
]);

export const ExportModal: React.FC<ExportModalProps> = ({
  isOpen,
  onClose,
  canvas,
  layers,
  activeLayerId,
  fastAccess,
  getLayerCanvases,
  openCanvases = [],
  readCanvasForBatch,
}) => {
  const { t } = useI18n();
  const [exportMode, setExportMode] = useState<'single' | 'batch'>('single');
  const [userPresets, setUserPresets] = useState<ExportPreset[]>(() => loadUserExportPresets());
  const [activePresetId, setActivePresetId] = useState<string | null>(null);
  const [presetNotice, setPresetNotice] = useState<string | null>(null);
  const [batchSourceMode, setBatchSourceMode] = useState<BatchExportSourceMode>('canvases');
  const [batchSelectedIds, setBatchSelectedIds] = useState<Set<string>>(() => new Set());
  const [batchNamingTemplate, setBatchNamingTemplate] = useState<string>(DEFAULT_BATCH_NAMING_TEMPLATES.canvases);
  const [batchProgress, setBatchProgress] = useState<BatchExportProgress | null>(null);
  const [batchSuccessCount, setBatchSuccessCount] = useState<number | null>(null);
  const [selectedFormat, setSelectedFormat] = useState<ExportFormat>('lumina');
  const [exportDepth, setExportDepth] = useState<8 | 16>(16);
  const showDepth = canvas?.colorDepth === 16 && exportMode === 'single' &&
    ['merged_png', 'transparent_png', 'psd'].includes(selectedFormat);
  const tileExport = showDepth && (selectedFormat !== 'psd' || exportDepth === 16);
  const [range, setRange] = useState<'all' | 'frame'>('all');
  const [editingNumber, setEditingNumber] = useState(false);
  const [padding, setPadding] = useState(64);
  // PDF uses the same opaque image settings and encoding as JPEG.
  const [pdfPage, setPdfPage] = useState(false);
  const infinite = canvas?.canvasMode === 'infinite';
  const useRegion = isOpen && infinite && exportMode === 'single' && FLAT_IMAGE_FORMATS.has(selectedFormat);
  const asPdf = useRegion && selectedFormat === 'jpeg' && pdfPage;
  const regionAccess = useRegion && fastAccess?.ready && fastAccess.canvasId === canvas?.id ? fastAccess : null;
  const frame = regionAccess?.getInfiniteExportFrame?.();
  const bounds = regionAccess?.getContentBounds?.();
  const selectedRegion = !useRegion ? undefined : range === 'frame' ? frame ?? undefined
    : bounds ? paddedExportRegion(bounds, padding) : undefined;
  const labels = t.infiniteCanvas;
  let regionError = '';
  if (useRegion) {
    if (!regionAccess?.renderRegionCanvas) regionError = t.navbar.projectLoading;
    else if (!selectedRegion) regionError = range === 'frame' ? labels.enable : labels.empty;
    else {
      const { x, y, width, height } = selectedRegion;
      if (x < -WORLD_LIMIT || y < -WORLD_LIMIT || x + width > WORLD_LIMIT || y + height > WORLD_LIMIT) regionError = labels.tooLarge;
      try { assertSafeCanvasSize(width, height); } catch { regionError = labels.tooLarge; }
    }
  }
  // 圖層組合: one image per comp (PNG / JPG / WebP), zipped
  const layerComps = useSyncExternalStore(subscribeLayerComps, () => loadLayerComps(canvas?.id ?? ''));
  const [perLayerComp, setPerLayerComp] = useState(false);
  const [svgScope, setSvgScope] = useState<SvgExportScope>('all_visible');
  const [svgMode, setSvgMode] = useState<SvgExportMode>('centerline');
  // 用紙紋理: flat exports can bake this viewer's paper grain in (on by default when a grain is shown)
  const paperTexture = usePaperTexture(canvas?.id);
  const [bakePaper, setBakePaper] = useState(true);
  // 作品保護: watermark and Noise Shield for flat exports (remembered on this device)
  const [protection, setProtection] = useState<ExportProtectionSettings>(loadExportProtection);
  const updateProtection = (next: ExportProtectionSettings) => {
    setProtection(next);
    saveExportProtection(next);
  };
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [exportSuccess, setExportSuccess] = useState<boolean>(false);
  const [savedFilePath, setSavedFilePath] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [imageOpts, setImageOpts] = useState<ExportImageOptionsState>(() =>
    createDefaultExportImageOptions(canvas?.width ?? 1920, canvas?.height ?? 1080, canvas?.dpi ?? 300, false)
  );
  const [pickedSave, setPickedSave] = useState<{ fileId: string; filePath: string; format: ExportFormat } | null>(null);
  const [renderPreviewUrl, setRenderPreviewUrl] = useState<string | null>(null);
  const [renderPreviewLoading, setRenderPreviewLoading] = useState(false);
  const desktopExportFile = getDesktopExportFileBridge();

  useEffect(() => {
    if (!isOpen || !canvas) return;
    setExportDepth(16);
    setRange('all');
    setPadding(64);
    setPdfPage(false);
    setImageOpts(
      createDefaultExportImageOptions(
        canvas.width,
        canvas.height,
        canvas.dpi || 300,
        selectedFormat === 'transparent_png',
      )
    );
    setPickedSave(null);
    setSavedFilePath(null);
    setRenderPreviewUrl(null);
  }, [isOpen, canvas?.id, canvas?.width, canvas?.height, canvas?.dpi]);

  const handleSelectFormat = (next: ExportFormat) => {
    setPdfPage(false);
    setSelectedFormat(next);
    setPickedSave(null);
    setSavedFilePath(null);
    if (next === 'transparent_png') {
      setImageOpts((prev) => ({ ...prev, transparent: true }));
    } else if (next === 'merged_png') {
      setImageOpts((prev) => ({ ...prev, transparent: false }));
    }
  };

  useEffect(() => {
    if (!isOpen || !canvas || tileExport || !FLAT_IMAGE_FORMATS.has(selectedFormat) || !imageOpts.showPreview) return;
    if (regionError) { setRenderPreviewUrl(null); setRenderPreviewLoading(false); return; }
    let cancelled = false;
    setRenderPreviewLoading(true);
    (async () => {
      try {
        let merged: HTMLCanvasElement;
        const transparentBg =
          (selectedFormat === 'merged_png' ||
            selectedFormat === 'transparent_png' ||
            selectedFormat === 'webp' ||
            selectedFormat === 'tga') &&
          imageOpts.transparent;
        if (selectedRegion && regionAccess?.renderRegionCanvas) {
          merged = regionAccess.renderRegionCanvas(selectedRegion, transparentBg);
        } else {
          const read = await getLayerCanvasesRef.current();
          if (cancelled || !read?.length) return;
          const items = await readyFilterMaskItems(read, canvas.width, canvas.height);
          if (cancelled) return;
          merged = ExportEngine.compositeLayers(items, canvas.width, canvas.height, transparentBg ? null : canvas.bgColor || '#FFFFFF');
        }
        const scale = Math.min(1, 220 / Math.max(1, merged.width, merged.height));
        const pw = Math.max(1, Math.round(merged.width * scale));
        const ph = Math.max(1, Math.round(merged.height * scale));
        const tmp = document.createElement('canvas');
        tmp.width = pw;
        tmp.height = ph;
        const ctx = tmp.getContext('2d');
        if (ctx) {
          ctx.imageSmoothingEnabled = imageOpts.resample === 'smooth';
          ctx.drawImage(merged, 0, 0, pw, ph);
          if (!cancelled) setRenderPreviewUrl(tmp.toDataURL('image/png'));
        }
        tmp.width = 0;
        tmp.height = 0;
        merged.width = 0;
        merged.height = 0;
      } catch {
        if (!cancelled) setRenderPreviewUrl(null);
      } finally {
        if (!cancelled) setRenderPreviewLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isOpen, tileExport, canvas?.id, canvas?.width, canvas?.height, canvas?.bgColor, selectedFormat, imageOpts.showPreview, imageOpts.transparent, imageOpts.resample, regionError,
    selectedRegion?.x, selectedRegion?.y, selectedRegion?.width, selectedRegion?.height]);
  // Embedded ICC (PNG / JPEG / PSD): none, the built-in sRGB, or an imported RGB profile (assigned)
  const softProof = useSoftProof();
  const [storedIcc, setStoredIcc] = useState<string | null>(readStoredIccChoice);
  // Phase 6.2: True CMYK 4-channel separation options & live TAC preview
  const [cmykOpts, setCmykOpts] = useState<CmykSeparationOptions>(() =>
    getPresetSeparationOptions('japan-color-2001-coated')
  );
  const [cmykPreviewRgba, setCmykPreviewRgba] = useState<{
    rgba: Uint8ClampedArray;
    width: number;
    height: number;
  } | null>(null);
  const [cmykPreviewLoading, setCmykPreviewLoading] = useState(false);
  const tacCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const getLayerCanvasesRef = useRef(getLayerCanvases);
  getLayerCanvasesRef.current = getLayerCanvases;
  const previewLoadedForKeyRef = useRef<string | null>(null);
  const isCmykFormat = selectedFormat === 'cmyk_tiff' || selectedFormat === 'cmyk_psd';

  useEffect(() => {
    if (!isOpen || !canvas || !isCmykFormat) return;
    const key = `${canvas.id}:${canvas.width}x${canvas.height}:${canvas.bgColor ?? ''}`;
    if (previewLoadedForKeyRef.current === key) return;
    let cancelled = false;
    setCmykPreviewLoading(true);
    void getLayerCanvasesRef.current()
      .then((items) => items && readyFilterMaskItems(items, canvas.width, canvas.height))
      .then((items) => {
        if (cancelled || !items || items.length === 0) {
          if (!cancelled) setCmykPreviewLoading(false);
          return;
        }
        const composite = ExportEngine.compositeLayers(
          items,
          canvas.width,
          canvas.height,
          canvas.bgColor || '#FFFFFF'
        );
        const scale = Math.min(1, 240 / Math.max(1, canvas.width, canvas.height));
        const pw = Math.max(1, Math.round(canvas.width * scale));
        const ph = Math.max(1, Math.round(canvas.height * scale));
        const tmp = document.createElement('canvas');
        tmp.width = pw;
        tmp.height = ph;
        const ctx = tmp.getContext('2d', { willReadFrequently: true });
        if (!ctx) {
          if (!cancelled) setCmykPreviewLoading(false);
          return;
        }
        ctx.fillStyle = canvas.bgColor || '#FFFFFF';
        ctx.fillRect(0, 0, pw, ph);
        ctx.drawImage(composite, 0, 0, pw, ph);
        const data = ctx.getImageData(0, 0, pw, ph).data;
        tmp.width = 0;
        tmp.height = 0;
        if (!cancelled) {
          previewLoadedForKeyRef.current = key;
          setCmykPreviewRgba({ rgba: new Uint8ClampedArray(data), width: pw, height: ph });
          setCmykPreviewLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) setCmykPreviewLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, canvas?.id, canvas?.width, canvas?.height, canvas?.bgColor, isCmykFormat]);

  useEffect(() => {
    if (!isOpen) {
      previewLoadedForKeyRef.current = null;
      setCmykPreviewRgba(null);
      setCmykPreviewLoading(false);
    }
  }, [isOpen]);

  const cmykTacPreview = useMemo(() => {
    if (!isCmykFormat || !cmykPreviewRgba) return null;
    return separateRgbaToCmykBuffer(
      cmykPreviewRgba.rgba,
      cmykPreviewRgba.width,
      cmykPreviewRgba.height,
      cmykOpts,
      true
    );
  }, [isCmykFormat, cmykPreviewRgba, cmykOpts]);

  useEffect(() => {
    const el = tacCanvasRef.current;
    if (!el || cmykPreviewLoading || !cmykTacPreview?.warningOverlayRgba) return;
    el.width = cmykTacPreview.width;
    el.height = cmykTacPreview.height;
    const ctx = el.getContext('2d');
    if (!ctx) return;
    const img = ctx.createImageData(cmykTacPreview.width, cmykTacPreview.height);
    img.data.set(cmykTacPreview.warningOverlayRgba);
    ctx.putImageData(img, 0, 0);
  }, [cmykTacPreview, cmykPreviewLoading]);

  const topGroups = useMemo(() => listBatchTopGroups(layers), [layers]);

  useEffect(() => {
    if (!isOpen) return;
    setUserPresets(loadUserExportPresets());
    setBatchProgress(null);
    setBatchSuccessCount(null);
    setPresetNotice(null);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || !canvas) return;
    if (batchSourceMode === 'canvases') {
      const list = openCanvases.length > 0 ? openCanvases : [canvas];
      setBatchSelectedIds(new Set(list.map((c) => c.id)));
    } else {
      const folders = topGroups.filter((g) => g.isFolder);
      const defaults = folders.length > 0 ? folders : topGroups;
      setBatchSelectedIds(new Set(defaults.map((g) => g.id)));
    }
  }, [isOpen, canvas?.id, batchSourceMode, openCanvases, topGroups]);

  if (!isOpen || !canvas) return null;

  // Filters other programs cannot keep editable are worked into the exported copy; say which layers that is
  const filterPlan = ['psd', 'ora', 'kra'].includes(selectedFormat) ? planFolderFilterMasks(layers, selectedFormat === 'psd' ? psdBakedEffects : undefined) : null;
  const namesOf = (list: readonly LayerModel[]) => {
    const names = list.slice(0, 5).map(({ name }) => name).join(', ');
    return list.length > 5 ? `${names} … (${list.length})` : names;
  };
  const filteredLayers = filterPlan?.layers.filter(needsFilterMaskBake) ?? [];
  const inMerged = new Set(filterPlan?.merged.flatMap((folder) => folderContent(folder, layers).map(({ id }) => id)));
  const styledLayers = (filterPlan?.layers ?? []).filter((layer) => layer.layerType !== 'group' && !inMerged.has(layer.id)
    && (selectedFormat === 'psd' ? psdBakedEffects(layer.meta?.effects) !== null : hasActiveLayerEffects(layer.meta?.effects)));
  const psdTextUnsupported = selectedFormat === 'psd' ? collectPsdTextUnsupportedFeatures(layers) : [];
  const fileNotes = [
    ...(psdTextUnsupported.length ? [t.export.psdTextUnsupportedWarning.replace('{names}', psdTextUnsupported.map((i) => `${i.layerName} (${i.features.join('/')})`).join(', '))] : []),
    ...(filteredLayers.length ? [t.toolsM6.fileFiltersBaked.replace('{names}', () => namesOf(filteredLayers))] : []),
    ...(styledLayers.length ? [t.toolsM6.fileStylesBaked.replace('{names}', () => namesOf(styledLayers))] : []),
    ...(filterPlan?.merged.length ? [t.toolsM6.fileFoldersMerged.replace('{names}', () => namesOf(filterPlan.merged))] : []),
  ];

  const showSvgScope = selectedFormat === 'svg' && exportMode === 'single';
  const svgLayers = showSvgScope && fastAccess?.ready && fastAccess.canvasId === canvas.id
    ? fastAccess.readExportLayers() : layers;
  const svgHierarchy = showSvgScope && svgScope === 'all_visible' ? new LayerHierarchy(svgLayers) : null;
  const exportedSvgVectorLayers = showSvgScope ? svgLayers.filter((layer) => layer.layerType === 'vector' && (
    svgHierarchy
      ? layer.isVisible && [...svgHierarchy.ancestors(layer)].every((parent) => parent.isVisible)
      : layer.id === activeLayerId
  )) : [];
  const hasSvgLayers = !showSvgScope || exportedSvgVectorLayers.length > 0;
  const svgBrushedCount = showSvgScope && fastAccess?.ready && fastAccess.canvasId === canvas.id
    ? exportedSvgVectorLayers.reduce((sum, layer) => {
      const list = fastAccess.readVectorStrokes?.(layer.id);
      return sum + (list ? list.filter((s) => Boolean(s.brush)).length : 0);
    }, 0)
    : 0;

  const canBakePaper = FLAT_IMAGE_FORMATS.has(selectedFormat) && isPaperTextureVisible(paperTexture);
  const rgbProfiles = softProof.profiles.length ? getSoftProofStore().listRgbEmbedProfiles() : [];
  const iccValue = normalizeIccEmbedValue(storedIcc, rgbProfiles);
  const chooseIcc = (value: string) => {
    setStoredIcc(value);
    try { localStorage.setItem(EXPORT_ICC_STORAGE_KEY, value); } catch { /* private mode */ }
  };

  const formats: Array<{
    id: ExportFormat;
    title: string;
    desc: string;
    icon: React.ReactNode;
    ext: string;
    badge?: string;
  }> = [
    {
      id: 'lumina',
      title: t.export.lumina,
      desc: t.export.luminaDesc,
      icon: <Sparkles className="w-5 h-5 text-cyan-400" />,
      ext: '.lumina',
      badge: 'Lumina Native',
    },
    {
      id: 'psd',
      title: t.export.psd,
      desc: t.export.psdDesc,
      icon: <Layers className="w-5 h-5 text-indigo-400" />,
      ext: '.psd',
      badge: 'PSD',
    },
    {
      id: 'cmyk_tiff',
      title: t.export.cmykTiff,
      desc: t.export.cmykTiffDesc,
      icon: <Printer className="w-5 h-5 text-cyan-300" />,
      ext: '.tif',
      badge: 'CMYK TIFF',
    },
    {
      id: 'cmyk_psd',
      title: t.export.cmykPsd,
      desc: t.export.cmykPsdDesc,
      icon: <Printer className="w-5 h-5 text-pink-400" />,
      ext: '.psd',
      badge: 'CMYK PSD',
    },
    {
      id: 'ora',
      title: t.export.ora,
      desc: t.export.oraDesc,
      icon: <Sparkles className="w-5 h-5 text-emerald-400" />,
      ext: '.ora',
      badge: 'OpenRaster',
    },
    {
      id: 'kra',
      title: t.export.kra,
      desc: t.export.kraDesc,
      icon: <Layers className="w-5 h-5 text-fuchsia-400" />,
      ext: '.kra',
      badge: 'KRA',
    },
    {
      id: 'svg',
      title: t.export.svg,
      desc: t.export.svgDesc,
      icon: <Layers className="w-5 h-5 text-teal-400" />,
      ext: '.svg',
      badge: 'SVG 1.1',
    },
    {
      id: 'merged_png',
      title: t.export.mergedPng,
      desc: t.export.mergedPngDesc,
      icon: <FileImage className="w-5 h-5 text-amber-400" />,
      ext: '.png',
    },
    {
      id: 'jpeg',
      title: t.export.jpeg,
      desc: t.export.jpegDesc,
      icon: <FileImage className="w-5 h-5 text-rose-400" />,
      ext: '.jpg',
      badge: 'JPEG / JPG',
    },
    {
      id: 'webp',
      title: t.export.webp,
      desc: t.export.webpDesc,
      icon: <FileImage className="w-5 h-5 text-teal-400" />,
      ext: '.webp',
      badge: 'WebP',
    },
    {
      id: 'transparent_png',
      title: t.export.transparentPng,
      desc: t.export.transparentPngDesc,
      icon: <FileImage className="w-5 h-5 text-cyan-400" />,
      ext: '.png',
    },
    {
      id: 'bmp',
      title: t.export.bmp,
      desc: t.export.bmpDesc,
      icon: <FileImage className="w-5 h-5 text-lime-400" />,
      ext: '.bmp',
      badge: 'BMP',
    },
    {
      id: 'tga',
      title: t.export.tga,
      desc: t.export.tgaDesc,
      icon: <FileImage className="w-5 h-5 text-orange-400" />,
      ext: '.tga',
      badge: 'TGA',
    },
    {
      id: 'layers_zip',
      title: t.export.layersZip,
      desc: t.export.layersZipDesc,
      icon: <Archive className="w-5 h-5 text-violet-400" />,
      ext: '.zip',
    },
  ];

  const sourceWidth = selectedRegion?.width ?? canvas.width;
  const sourceHeight = selectedRegion?.height ?? canvas.height;
  // The shared settings panel caps manual percentages at 400. Feed it exact
  // pixel dimensions for larger presets so its summary and the encoder agree.
  const integerScale = imageOpts.resizeMode === 'scale' && imageOpts.scalePercent > 400
    ? Math.min(1600, imageOpts.scalePercent) / 100 : 1;
  const outputOptions = integerScale > 1 ? {
    ...imageOpts, resizeMode: 'dimensions' as const, unit: 'px' as const,
    widthValue: sourceWidth * integerScale, heightValue: sourceHeight * integerScale,
  } : imageOpts;
  const canScale = (factor: number) => {
    const w = sourceWidth * factor;
    const h = sourceHeight * factor;
    if (Math.max(w, h) > CANVAS_MAX_DIMENSION) return false;
    try { assertSafeCanvasSize(w, h); return true; } catch { return false; }
  };
  const selectedFormatMeta = asPdf ? { title: 'PDF', ext: '.pdf' } : formats.find((f) => f.id === selectedFormat);
  const safeTitle = (canvas.title || 'lumina_artwork').replace(/[\\/:*?"<>|]/g, '_');
  const defaultExportFilename = (() => {
    switch (selectedFormat) {
      case 'cmyk_tiff': return `${safeTitle}_CMYK.tif`;
      case 'cmyk_psd': return `${safeTitle}_CMYK.psd`;
      case 'transparent_png': return `${safeTitle}_transparent.png`;
      case 'layers_zip': return `${safeTitle}_layers.zip`;
      default: return `${safeTitle}${selectedFormatMeta?.ext ?? '.png'}`;
    }
  })();

  const handlePickSaveLocation = async () => {
    if (!desktopExportFile || selectedFormat === 'lumina') return;
    const ext = (selectedFormatMeta?.ext ?? '.png').replace(/^\./, '');
    const picked = await desktopExportFile.pickSavePath({
      title: t.export.chooseSaveLocation,
      defaultName: defaultExportFilename,
      extension: ext,
      filterName: selectedFormatMeta?.title,
    });
    if (!picked.canceled && picked.fileId && picked.filePath) {
      setPickedSave({ fileId: picked.fileId, filePath: picked.filePath, format: selectedFormat });
    }
  };

  const handleExport = async () => {
    if (regionError) return;
    if (!await confirm3DExport(layers, export3DKind(selectedFormat), t)) return;
    const activeFastAccess = fastAccess && fastAccess.ready && fastAccess.canvasId === canvas.id ? fastAccess : null;
    const exportBusy = canvasBusyLock.acquire({
      reason: 'export-critical',
      messageKey: 'exportCritical',
      progress: 2,
      detail: canvas.title,
      timeoutMs: 120_000,
    });
    try {
      setIsExporting(true);
      setExportSuccess(false);
      setError(null);
      // Let React paint the exporting state & progress bar immediately before heavy work starts
      await new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));

      const readCanvasItems = async () => {
        const items = await getLayerCanvases();
        if (!items?.length) throw new Error(t.export.noValidData);
        return items;
      };

      const readFastFlat = async (includeBg: boolean): Promise<HTMLCanvasElement | null> => {
        if (useRegion) {
          if (!selectedRegion || !activeFastAccess?.renderRegionCanvas) throw new Error(t.export.noValidData);
          await activeFastAccess.flushEdits();
          return activeFastAccess.renderRegionCanvas(selectedRegion, !includeBg);
        }
        if (!activeFastAccess?.renderFlatCompositeCanvas) return null;
        await activeFastAccess.flushEdits();
        const flatCanvas = await activeFastAccess.renderFlatCompositeCanvas(includeBg, (fraction) => {
          exportBusy.update({ progress: Math.round(5 + fraction * 80) });
        });
        if (flatCanvas) exportBusy.update({ progress: 90 });
        return flatCanvas;
      };

      const icc = ICC_EMBED_FORMATS.has(selectedFormat) ? resolveIccEmbedChoice(iccValue, rgbProfiles) : null;
      const flat = !tileExport && FLAT_IMAGE_FORMATS.has(selectedFormat);
      if (flat && integerScale > 1) assertSafeCanvasSize(sourceWidth * integerScale, sourceHeight * integerScale);
      const computedDims = computeExportDimensions({
        sourceWidth, sourceHeight,
        sourceDpi: canvas.dpi || 300,
        mode: flat ? outputOptions.resizeMode : 'scale',
        scalePercent: flat ? imageOpts.scalePercent : 100,
        targetWidthValue: outputOptions.widthValue,
        targetHeightValue: outputOptions.heightValue,
        unit: outputOptions.unit,
        targetDpi: imageOpts.dpi,
      });
      const transform: ExportImageTransform = {
        targetWidth: computedDims.width,
        targetHeight: computedDims.height,
        dpi: computedDims.dpi,
        resample: imageOpts.resample,
      };
      const quality = Math.max(0.1, Math.min(1, imageOpts.quality / 100));
      const mark = flat && isWatermarkActive(protection.watermark)
        ? await prepareWatermarkMark(protection.watermark, sourceWidth, sourceHeight) : null;
      const seed = crypto.getRandomValues(new Uint32Array(1))[0] | 0;
      const finish: ExportImageFinish = {
        paper: canBakePaper && bakePaper ? paperTexture : null,
        watermark: mark ? { settings: protection.watermark, mark } : null,
        noise: flat && protection.noise !== 'off' ? { level: protection.noise, seed } : null,
      };
      let blob!: Blob;
      let filename!: string;
      const compsActive = !tileExport && !useRegion && perLayerComp && exportMode === 'single' && layerComps.length > 0 && LAYER_COMP_FORMATS.has(selectedFormat);

      if (tileExport) {
        if (!activeFastAccess) throw new Error(t.navbar.projectLoading);
        await activeFastAccess.flushEdits();
        const raster = layersInCurrentShot(activeFastAccess.readExportLayers())
          .filter(layer => layer.layerType === 'raster' && (selectedFormat === 'psd' || layer.isVisible))
          .sort((a, b) => a.sortOrder - b.sortOrder);
        const tileLayers: Array<{ layer: LayerModel; tiles: TileData[]; opacity: number; visible: boolean }> = [];
        for (const layer of raster) {
          const tiles = await activeFastAccess.readLayerTiles(layer.id);
          // The compositor uses col/row times tileSize. Use pixel origins for unaligned export frames.
          const shifted = selectedRegion ? tiles.map(tile => {
            const size = (tile as typeof tile & { tileSize?: number }).tileSize ?? DEFAULT_TILE_SIZE;
            return { ...tile, tileSize: 1, col: tile.col * size - selectedRegion.x, row: tile.row * size - selectedRegion.y };
          }) : tiles;
          tileLayers.push({ layer, tiles: shifted, opacity: layer.opacity, visible: layer.isVisible });
        }
        const transparent = selectedFormat === 'transparent_png';
        const options = {
          layers: tileLayers, width: sourceWidth, height: sourceHeight,
          bgColor: transparent ? null : canvas.bgColor || '#FFFFFF',
        };
        if (selectedFormat === 'psd') {
          blob = await ExportEngine.exportPsd16FromTiles({ ...options, dpi: computedDims.dpi, iccProfile: icc?.bytes });
          filename = `${safeTitle}.psd`;
        } else {
          blob = exportDepth === 16
            ? await ExportEngine.exportPng16FromTiles({ ...options, colorSpace: canvas.colorSpace })
            : await ExportEngine.exportDitheredPng8FromTiles16(options);
          filename = transparent ? `${safeTitle}_transparent.png` : `${safeTitle}.png`;
        }
        exportBusy.update({ progress: 100 });
      } else if (compsActive) {
        const ext = selectedFormat === 'jpeg' ? 'jpg' : selectedFormat === 'webp' ? 'webp' : 'png';
        const names = compFileNames(layerComps, safeTitle).map((name) => name.replace(/\.png$/, `.${ext}`));
        const zip = new JSZip();
        const transparent = selectedFormat !== 'jpeg' && imageOpts.transparent;
        for (let i = 0; i < layerComps.length; i += 1) {
          const read = await readCanvasItems();
          const shown = layersForComp(layerComps[i], read.map((item) => item.layer));
          const items = read.map((item, k) => ({ ...item, layer: shown[k] }));
          const bg = transparent ? null : canvas.bgColor || '#FFFFFF';
          const image = selectedFormat === 'jpeg'
            ? await ExportEngine.exportJpeg(items, canvas.width, canvas.height, bg ?? '#FFFFFF', quality, { icc, finish, transform })
            : selectedFormat === 'webp'
              ? await ExportEngine.exportWebp(items, canvas.width, canvas.height, bg, quality, { finish, transform })
              : await ExportEngine.exportPng(items, canvas.width, canvas.height, bg, names[i], { icc, finish, transform });
          zip.file(names[i], image);
          exportBusy.update({ progress: Math.round(5 + ((i + 1) / layerComps.length) * 85) });
        }
        blob = await zip.generateAsync({ type: 'blob', compression: 'STORE' });
        filename = `${safeTitle}_comps.zip`;
      } else switch (selectedFormat) {
        case 'lumina': {
          const model = infinite && activeFastAccess?.getInfiniteExportFrame
            ? { ...canvas, exportFrame: activeFastAccess.getInfiniteExportFrame() } : canvas;
          const saved = await LuminaProjectEngine.saveProject(
            model, activeFastAccess?.readExportLayers() ?? layers, activeFastAccess ? getLayerCanvases : readCanvasItems,
            {
              saveAs: true,
              preferredFormat: 'lumina',
              fastAccess: activeFastAccess ?? undefined,
              prepare: activeFastAccess?.flushEdits,
            },
          );
          if (!saved.saved) {
            setIsExporting(false);
            return;
          }
          setExportSuccess(true);
          setTimeout(() => setExportSuccess(false), 4000);
          return;
        }

        case 'svg': {
          let exportLayers: LayerModel[];
          let vectorStrokes: Record<string, VectorStroke[] | undefined>;
          if (activeFastAccess) {
            await activeFastAccess.flushEdits();
            exportLayers = layersInCurrentShot(activeFastAccess.readExportLayers());
            vectorStrokes = Object.fromEntries(exportLayers
              .filter((layer) => layer.layerType === 'vector')
              .map((layer) => [layer.id, activeFastAccess.readVectorStrokes(layer.id)]));
          } else {
            const items = await readCanvasItems();
            exportLayers = items.map(({ layer }) => layer);
            vectorStrokes = Object.fromEntries(items.map(({ layer, vectorStrokes }) => [layer.id, vectorStrokes]));
          }
          blob = ExportEngine.exportSvg(exportLayers, vectorStrokes, {
            width: canvas.width,
            height: canvas.height,
            title: canvas.title,
            scope: svgScope,
            mode: svgMode,
            activeLayerId,
          });
          filename = `${safeTitle}.svg`;
          break;
        }

        case 'psd':
          if (activeFastAccess) {
            await activeFastAccess.flushEdits();
            const { uint8 } = await ExportEngine.exportPhotoshopPsdFromTiles({
              layers: layersInCurrentShot(activeFastAccess.readExportLayers()),
              width: canvas.width,
              height: canvas.height,
              bgColor: canvas.bgColor || '#FFFFFF',
              readLayerCropped: activeFastAccess.readLayerCroppedPixels,
              options: { icc },
            });
            blob = new Blob([uint8 as BlobPart], { type: 'image/vnd.adobe.photoshop' });
          } else {
            blob = await ExportEngine.exportPhotoshopPsd(
              itemsInCurrentShot(await readCanvasItems()), canvas.width, canvas.height, canvas.bgColor, { icc },
            );
          }
          filename = `${safeTitle}.psd`;
          break;

        case 'cmyk_tiff': {
          const res = await ExportEngine.exportCmykTiff(
            await readCanvasItems(),
            canvas.width,
            canvas.height,
            canvas.bgColor || '#FFFFFF',
            {
              separation: cmykOpts,
              dpi: computedDims.dpi,
              compression: 'packbits',
            }
          );
          blob = res.blob;
          filename = `${safeTitle}_CMYK.tif`;
          break;
        }

        case 'cmyk_psd': {
          const res = await ExportEngine.exportCmykPsd(
            itemsInCurrentShot(await readCanvasItems()),
            canvas.width,
            canvas.height,
            canvas.bgColor || '#FFFFFF',
            {
              separation: cmykOpts,
              dpi: computedDims.dpi,
              compression: 'rle',
              includeLayers: true,
            }
          );
          blob = res.blob;
          filename = `${safeTitle}_CMYK.psd`;
          break;
        }

        case 'ora': {
          const { width, height, bgColor } = canvas;
          const dpi = computedDims.dpi;
          if (activeFastAccess) {
            await activeFastAccess.flushEdits();
            const { uint8 } = await ExportEngine.exportOpenRasterFromTiles({
              width, height, bgColor, dpi,
              layers: layersInCurrentShot(activeFastAccess.readExportLayers()),
              readLayerCropped: activeFastAccess.readLayerCroppedPixels,
              renderPreviewDataUrl: activeFastAccess.renderPreviewDataUrl,
            });
            blob = new Blob([uint8 as BlobPart], { type: ORA_MIMETYPE });
          } else {
            blob = await ExportEngine.exportOpenRaster(itemsInCurrentShot(await readCanvasItems()), width, height, bgColor, { dpi });
          }
          filename = `${safeTitle}.ora`;
          break;
        }

        case 'kra': {
          const { width, height, bgColor } = canvas;
          const opts = { title: canvas.title || 'Lumina', dpi: computedDims.dpi };
          if (activeFastAccess) {
            await activeFastAccess.flushEdits();
            blob = await ExportEngine.exportKritaFromTiles({
              ...opts, width, height, bgColor,
              layers: layersInCurrentShot(activeFastAccess.readExportLayers()),
              readLayerCropped: activeFastAccess.readLayerCroppedPixels,
              renderPreviewDataUrl: activeFastAccess.renderPreviewDataUrl,
            });
          } else {
            blob = await ExportEngine.exportKrita(itemsInCurrentShot(await readCanvasItems()), width, height, bgColor, opts);
          }
          filename = `${safeTitle}.kra`;
          break;
        }

        case 'merged_png': {
          const flatCanvas = await readFastFlat(!imageOpts.transparent);
          try {
            blob = await ExportEngine.exportPng(
              flatCanvas ? [] : await readCanvasItems(),
              sourceWidth,
              sourceHeight,
              imageOpts.transparent ? null : canvas.bgColor,
              `${safeTitle}.png`,
              { icc, finish, transform, flatCanvas, region: selectedRegion }
            );
          } finally {
            if (flatCanvas) { flatCanvas.width = 0; flatCanvas.height = 0; }
          }
          exportBusy.update({ progress: 100 });
          filename = `${safeTitle}.png`;
          break;
        }

        case 'jpeg': {
          const flatCanvas = await readFastFlat(true);
          try {
            blob = await ExportEngine.exportJpeg(
              flatCanvas ? [] : await readCanvasItems(),
              sourceWidth,
              sourceHeight,
              canvas.bgColor || '#FFFFFF',
              quality,
              { icc, finish, transform, flatCanvas, region: selectedRegion }
            );
          } finally {
            if (flatCanvas) { flatCanvas.width = 0; flatCanvas.height = 0; }
          }
          exportBusy.update({ progress: 100 });
          filename = `${safeTitle}.jpg`;
          if (asPdf) {
            const { width, height, dpi } = computedDims;
            const jpeg = new Uint8Array(await blob.arrayBuffer());
            blob = new Blob([buildImagePdf([{ jpeg, width, height }], {
              title: canvas.title, pageWidth: width * 72 / dpi, pageHeight: height * 72 / dpi,
            })], { type: 'application/pdf' });
            filename = `${safeTitle}.pdf`;
          }
          break;
        }

        case 'webp': {
          const flatCanvas = await readFastFlat(!imageOpts.transparent);
          try {
            blob = await ExportEngine.exportWebp(
              flatCanvas ? [] : await readCanvasItems(),
              sourceWidth,
              sourceHeight,
              imageOpts.transparent ? null : canvas.bgColor,
              quality,
              { finish, transform, flatCanvas, region: selectedRegion }
            );
          } finally {
            if (flatCanvas) { flatCanvas.width = 0; flatCanvas.height = 0; }
          }
          exportBusy.update({ progress: 100 });
          filename = `${safeTitle}.webp`;
          break;
        }

        case 'transparent_png': {
          const flatCanvas = await readFastFlat(!imageOpts.transparent);
          try {
            blob = await ExportEngine.exportPng(
              flatCanvas ? [] : await readCanvasItems(),
              sourceWidth,
              sourceHeight,
              imageOpts.transparent ? null : canvas.bgColor,
              `${safeTitle}_transparent.png`,
              { icc, finish, transform, flatCanvas, region: selectedRegion }
            );
          } finally {
            if (flatCanvas) { flatCanvas.width = 0; flatCanvas.height = 0; }
          }
          exportBusy.update({ progress: 100 });
          filename = `${safeTitle}_transparent.png`;
          break;
        }

        case 'bmp': {
          const flatCanvas = await readFastFlat(true);
          try {
            blob = await ExportEngine.exportBmp(
              flatCanvas ? [] : await readCanvasItems(),
              sourceWidth,
              sourceHeight,
              canvas.bgColor || '#FFFFFF',
              { finish, transform, flatCanvas, region: selectedRegion }
            );
          } finally {
            if (flatCanvas) { flatCanvas.width = 0; flatCanvas.height = 0; }
          }
          exportBusy.update({ progress: 100 });
          filename = `${safeTitle}.bmp`;
          break;
        }

        case 'tga': {
          const bpp = imageOpts.transparent ? 32 : 24;
          const flatCanvas = await readFastFlat(bpp === 24);
          try {
            blob = await ExportEngine.exportTga(
              flatCanvas ? [] : await readCanvasItems(),
              sourceWidth,
              sourceHeight,
              imageOpts.transparent ? null : canvas.bgColor || '#FFFFFF',
              { bitsPerPixel: bpp, finish, transform, flatCanvas, region: selectedRegion }
            );
          } finally {
            if (flatCanvas) { flatCanvas.width = 0; flatCanvas.height = 0; }
          }
          exportBusy.update({ progress: 100 });
          filename = `${safeTitle}.tga`;
          break;
        }

        case 'layers_zip':
          blob = await ExportEngine.exportLayersZip(
            await readCanvasItems(),
            canvas.width,
            canvas.height,
            canvas.bgColor,
            safeTitle
          );
          filename = `${safeTitle}_layers.zip`;
          break;

        default:
          throw new Error(t.export.unsupportedFormat);
      }

      const ext = compsActive ? 'zip' : (selectedFormatMeta?.ext ?? '.png').replace(/^\./, '');
      const activePicked = !compsActive && pickedSave && pickedSave.format === selectedFormat ? pickedSave : null;
      const saveResult = await ExportEngine.saveExportBlob(blob, filename, {
        extension: ext,
        filterName: compsActive ? 'ZIP' : selectedFormatMeta?.title,
        title: t.export.title,
        pickedFileId: activePicked?.fileId ?? null,
      });
      if (saveResult.canceled) {
        return;
      }
      setPickedSave(null);
      setSavedFilePath(saveResult.filePath ?? null);
      setExportSuccess(true);
      setTimeout(() => setExportSuccess(false), 4000);
    } catch (err: any) {
      setError(String(err?.message || err));
    } finally {
      exportBusy.release();
      setIsExporting(false);
    }
  };

  const allPresets = [...BUILTIN_EXPORT_PRESETS, ...userPresets];
  const activePreset = activePresetId ? allPresets.find((p) => p.id === activePresetId) ?? null : null;

  const flashPresetNotice = (msg: string) => {
    setPresetNotice(msg);
    setTimeout(() => {
      setPresetNotice((prev) => (prev === msg ? null : prev));
    }, 3500);
  };

  const handleApplyPreset = (preset: ExportPreset) => {
    setActivePresetId(preset.id);
    setPdfPage(false);
    setSelectedFormat(preset.format);
    setPickedSave(null);
    setSavedFilePath(null);
    setImageOpts((prev) =>
      applyPresetToImageOptions(preset, canvas.width, canvas.height, canvas.dpi || 300, prev.showPreview),
    );
    setBakePaper(preset.bakePaper);
    chooseIcc(normalizeIccEmbedValue(preset.iccChoice, rgbProfiles));
    if (preset.cmykOpts) {
      setCmykOpts(preset.cmykOpts);
    }
    updateProtection(preset.protection);
    flashPresetNotice(t.export.presetsAppliedNotice.replace('{name}', preset.name));
  };

  const handleSavePreset = (name: string) => {
    const { presets, saved } = upsertExportPreset(userPresets, {
      name,
      format: selectedFormat,
      imageOpts: outputOptions,
      bakePaper,
      iccChoice: iccValue,
      cmykOpts: isCmykFormat ? cmykOpts : undefined,
      protection,
    });
    const persisted = saveUserExportPresets(presets);
    setUserPresets(persisted);
    setActivePresetId(saved.id);
    flashPresetNotice(t.export.presetsSavedNotice.replace('{name}', saved.name));
  };

  const handleDeletePreset = (presetId: string) => {
    const next = saveUserExportPresets(deleteExportPreset(userPresets, presetId));
    setUserPresets(next);
    if (activePresetId === presetId) {
      setActivePresetId(null);
    }
    flashPresetNotice(t.export.presetsDeletedNotice);
  };

  const handleChangeBatchSourceMode = (mode: BatchExportSourceMode) => {
    setBatchSourceMode(mode);
    setBatchNamingTemplate((prev) => {
      if (
        !prev.trim() ||
        prev === DEFAULT_BATCH_NAMING_TEMPLATES.canvases ||
        prev === DEFAULT_BATCH_NAMING_TEMPLATES.top_groups
      ) {
        return DEFAULT_BATCH_NAMING_TEMPLATES[mode];
      }
      return prev;
    });
  };

  const batchAvailableTargets: BatchExportTargetInput[] =
    batchSourceMode === 'canvases'
      ? (openCanvases.length > 0 ? openCanvases : [canvas]).map((c) => ({
          id: c.id,
          canvasId: c.id,
          canvasTitle: c.title || 'Untitled',
        }))
      : topGroups.map((g) => ({
          id: g.id,
          canvasId: canvas.id,
          canvasTitle: canvas.title || 'Untitled',
          groupName: g.name,
        }));

  const batchSelectedTargets = batchAvailableTargets.filter((item) => batchSelectedIds.has(item.id));

  const handleToggleBatchTarget = (id: string) => {
    setBatchSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleBatchExport = async () => {
    if (batchSelectedTargets.length === 0) return;
    const others = [...new Set(batchSelectedTargets.map(({ canvasId }) => canvasId))].filter((id) => id !== canvas.id);
    const batchLayers = [
      ...(batchSelectedTargets.some(({ canvasId }) => canvasId === canvas.id) ? layers : []),
      ...(await Promise.all(others.map((id) => ApiService.getLayers(id).catch(() => [])))).flat(),
    ];
    if (!await confirm3DExport(batchLayers, export3DKind(resolveBatchFormat(selectedFormat)), t)) return;
    const abortCtrl = new AbortController();
    const exportBusy = canvasBusyLock.acquire({
      reason: 'export-critical',
      messageKey: 'exportCritical',
      progress: 0,
      detail: `${canvas.title} (${batchSelectedTargets.length})`,
      timeoutMs: 120_000,
      onCancel: () => abortCtrl.abort(),
    });
    try {
      setIsExporting(true);
      setExportSuccess(false);
      setBatchSuccessCount(null);
      setError(null);
      setBatchProgress({
        completed: 0,
        total: batchSelectedTargets.length,
        currentFilename: '',
        percent: 0,
      });

      const resolvedFormat = resolveBatchFormat(selectedFormat);
      const icc = ICC_EMBED_FORMATS.has(resolvedFormat) ? resolveIccEmbedChoice(iccValue, rgbProfiles) : null;
      const activeFastAccess = fastAccess && fastAccess.ready && fastAccess.canvasId === canvas.id ? fastAccess : null;

      const loadCanvasBundle = async (canvasId: string): Promise<BatchExportCanvasBundle> => {
        if (canvasId === canvas.id) {
          if (activeFastAccess) {
            await activeFastAccess.flushEdits();
          }
          const items = await getLayerCanvases();
          if (!items?.length) throw new Error(t.export.noValidData);
          return { canvas, layers, items };
        }
        if (readCanvasForBatch) {
          return readCanvasForBatch(canvasId);
        }
        throw new Error(t.export.noValidData);
      };

      const result = await runBatchExport({
        sourceMode: batchSourceMode,
        targets: batchSelectedTargets,
        config: {
          format: selectedFormat,
          imageOpts,
          bakePaper: canBakePaper && bakePaper,
          paperTexture,
          icc,
          cmykOpts,
          protection,
          presetName: activePreset?.name,
          svgMode,
          namingTemplate: batchNamingTemplate,
        },
        archiveBaseName: activePreset ? `${safeTitle}_${activePreset.name}` : safeTitle,
        loadCanvasBundle,
        signal: abortCtrl.signal,
        onProgress: (p) => {
          setBatchProgress(p);
          exportBusy.update({
            progress: p.percent,
            detail: p.currentFilename ? `${p.currentFilename} (${p.completed}/${p.total})` : undefined,
          });
        },
      });

      if (result.canceled || !result.zipBlob) {
        return;
      }

      const saveResult = await ExportEngine.saveExportBlob(result.zipBlob, result.zipFilename, {
        extension: 'zip',
        filterName: 'ZIP Archive',
        title: t.export.modeBatch,
      });
      if (saveResult.canceled) {
        return;
      }
      setSavedFilePath(saveResult.filePath ?? null);
      setBatchSuccessCount(result.entries.length);
      setExportSuccess(true);
      setTimeout(() => setExportSuccess(false), 4500);
    } catch (err: any) {
      setError(String(err?.message || err));
    } finally {
      exportBusy.release();
      setBatchProgress(null);
      setIsExporting(false);
    }
  };

  return (
    <AtelierModal closeOnEsc={!editingNumber}
      title={t.export.title}
      icon={<Download />}
      subtitle={t.export.subtitle}
      width="lg"
      onClose={onClose}
      footer={
        <>
          <span role="status" className="mr-auto text-[11px] text-neutral-400">
            {exportSuccess ? (
              <span className="flex items-center gap-1.5 font-medium text-emerald-400">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span className="truncate">
                  {batchSuccessCount !== null
                    ? t.export.batchExportSuccess.replace('{count}', String(batchSuccessCount))
                    : savedFilePath
                      ? `${t.export.savedToPath}: ${savedFilePath}`
                      : t.export.downloadStarted}
                </span>
              </span>
            ) : batchProgress && isExporting ? (
              <span className="text-indigo-300">
                {t.export.batchExportingProgress
                  .replace('{completed}', String(batchProgress.completed))
                  .replace('{total}', String(batchProgress.total))}
              </span>
            ) : (
              <>{sourceWidth} × {sourceHeight} px · {canvas.dpi || 300} PPI · {layers.length} {t.export.layersCount}</>
            )}
          </span>
          <button type="button" onClick={onClose} disabled={isExporting} className={modalButton.secondary}>{t.common.cancel}</button>
          {exportMode === 'batch' ? (
            <button
              type="button"
              onClick={() => void handleBatchExport()}
              disabled={isExporting || batchSelectedTargets.length === 0}
              data-testid="export-batch-run"
              className={modalButton.primary}
            >
              {isExporting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Archive className="h-4 w-4" />}
              {isExporting
                ? t.export.exporting
                : t.export.batchExportButton.replace('{count}', String(batchSelectedTargets.length))}
            </button>
          ) : (
            <button type="button" onClick={handleExport} disabled={isExporting || !!regionError} data-testid="export-download" className={modalButton.primary}>
              {isExporting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
              {isExporting ? t.export.exporting : t.export.download}
            </button>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <ExportPresetsBar
          builtInPresets={BUILTIN_EXPORT_PRESETS}
          userPresets={userPresets}
          activePresetId={activePresetId}
          disabled={isExporting}
          onApplyPreset={handleApplyPreset}
          onSavePreset={handleSavePreset}
          onDeletePreset={handleDeletePreset}
        />

        {presetNotice && (
          <div
            role="status"
            data-testid="export-preset-notice"
            className="rounded-lg border border-emerald-500/40 bg-emerald-950/35 px-2.5 py-1 text-[11px] text-emerald-200"
          >
            {presetNotice}
          </div>
        )}

        <div className="flex gap-1.5 rounded-lg border border-neutral-800 bg-neutral-950/80 p-1" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={exportMode === 'single'}
            disabled={isExporting}
            data-testid="export-mode-single"
            onClick={() => setExportMode('single')}
            className={`flex-1 rounded-md px-3 py-1.5 text-xs font-semibold transition ${
              exportMode === 'single'
                ? 'bg-indigo-600 text-white shadow'
                : 'text-neutral-400 hover:text-neutral-200'
            }`}
          >
            {t.export.modeSingle}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={exportMode === 'batch'}
            disabled={isExporting}
            data-testid="export-mode-batch"
            onClick={() => setExportMode('batch')}
            className={`flex-1 rounded-md px-3 py-1.5 text-xs font-semibold transition ${
              exportMode === 'batch'
                ? 'bg-indigo-600 text-white shadow'
                : 'text-neutral-400 hover:text-neutral-200'
            }`}
          >
            {t.export.modeBatch}
          </button>
        </div>

        {exportMode === 'batch' && (
          <BatchExportPanel
            sourceMode={batchSourceMode}
            onChangeSourceMode={handleChangeBatchSourceMode}
            currentCanvas={canvas}
            openCanvases={openCanvases}
            topGroups={topGroups}
            selectedIds={batchSelectedIds}
            onToggleTarget={handleToggleBatchTarget}
            onSelectAll={() => setBatchSelectedIds(new Set(batchAvailableTargets.map((item) => item.id)))}
            onClearAll={() => setBatchSelectedIds(new Set())}
            namingTemplate={batchNamingTemplate}
            onChangeNamingTemplate={setBatchNamingTemplate}
            format={selectedFormat}
            formatLabel={selectedFormatMeta?.title ?? selectedFormat}
            presetName={activePreset?.name ?? null}
            imageOpts={imageOpts}
            watermarkActive={isWatermarkActive(protection.watermark)}
            disabled={isExporting}
          />
        )}

        {exportMode === 'single' && (
        <div role="radiogroup" aria-label={t.export.format} className="flex flex-col gap-2">
        {formats.map((f) => {
          const isSelected = !asPdf && selectedFormat === f.id;
          return (
            <button key={f.id} type="button" role="radio" aria-checked={isSelected} data-testid={`export-format-${f.id}`} onClick={() => handleSelectFormat(f.id)}
              className={`flex items-start gap-3 rounded-lg border p-3 text-left transition ${isSelected ? 'border-indigo-500 bg-indigo-600/15' : 'border-neutral-800 hover:border-neutral-700 hover:bg-neutral-800/40'}`}>
              <span className="mt-0.5 shrink-0 rounded-md bg-neutral-800 p-1.5">{f.icon}</span>
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span className="text-xs font-semibold text-white">{f.title}</span>
                  {f.badge && <span className="rounded border border-neutral-700 px-1.5 font-mono text-[10px] text-neutral-400">{f.badge}</span>}
                </span>
                <span className="mt-0.5 block text-[11px] leading-relaxed text-neutral-400">{f.desc}</span>
              </span>
              <span className={`mt-1 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${isSelected ? 'border-indigo-500 bg-indigo-600' : 'border-neutral-600'}`}>
                {isSelected && <span className="h-1.5 w-1.5 rounded-full bg-white" />}
              </span>
            </button>
          );
        })}
        {infinite && <button type="button" role="radio" aria-checked={asPdf} data-testid="export-format-pdf"
          className="rounded-lg border border-neutral-700 p-3 text-left text-xs aria-checked:border-indigo-500 aria-checked:bg-indigo-600/15"
          onClick={() => { handleSelectFormat('jpeg'); setPdfPage(true); }}>PDF</button>}
        {showDepth && <div className="space-y-1 rounded-lg bg-neutral-900 p-3 text-xs text-neutral-200">
          <label className="flex items-center justify-between gap-2">{t.colorDepth.exportBitDepth}
            <select data-testid="export-bit-depth" className="rounded bg-neutral-800 p-2" value={exportDepth}
              onChange={e => setExportDepth(e.target.value === '16' ? 16 : 8)}>
              <option value={16}>{selectedFormat === 'psd' ? '16-bit PSD' : `${t.colorDepth.export16Bit} PNG`}</option>
              <option value={8}>{selectedFormat === 'psd' ? '8-bit PSD' : t.colorDepth.export8BitDither}</option>
            </select>
          </label>
          {tileExport && <p className="text-amber-200">{t.colorDepth.rasterHint}</p>}
        </div>}
        {useRegion && <fieldset className="space-y-2 rounded-lg border border-neutral-700 p-3 text-xs text-neutral-200">
          <legend>{labels.range}</legend>
          <label className="flex items-center gap-2"><input type="radio" name="infinite-range" checked={range === 'all'}
            onChange={() => setRange('all')} />{labels.all}</label>
          {range === 'all' && <div className="flex flex-wrap items-center gap-1">
            <label>{labels.padding} <NumericDraftInput onEditingChange={setEditingNumber} className="atelier-field w-20 px-2" integer min={0} max={32768} value={padding}
              onCommit={setPadding} /> px</label>
            {[0, 32, 64, 128].map(n => <button key={n} type="button" className="rounded bg-neutral-800 px-2 py-1 aria-pressed:bg-indigo-600"
              aria-pressed={padding === n} onClick={() => setPadding(n)}>{n}</button>)}
          </div>}
          <label className="flex flex-wrap items-center gap-2"><input type="radio" name="infinite-range" checked={range === 'frame'}
            onChange={() => setRange('frame')} />{labels.frame}
            {frame && <span>({frame.x}, {frame.y}) · {frame.width} × {frame.height} px</span>}
          </label>
          {!frame && range === 'all' && <p className="text-neutral-400">{labels.enable}</p>}
          {selectedRegion && <output className="block font-mono">{sourceWidth} × {sourceHeight} px</output>}
          {regionError && <p role="status" className="text-amber-300">{regionError}</p>}
        </fieldset>}
        {tileExport && selectedFormat !== 'psd' && desktopExportFile && (
          <button type="button" className={modalButton.secondary} onClick={() => void handlePickSaveLocation()}>
            {pickedSave?.format === selectedFormat ? pickedSave.filePath : t.export.saveLocation}
          </button>
        )}
        {!tileExport && !asPdf && FLAT_IMAGE_FORMATS.has(selectedFormat) && (
          <div className="flex flex-wrap items-center gap-2 text-xs text-neutral-300">
            <span>{t.canvas.integerScale}</span>
            {[1, 2, 4, 8, 16].map(n => (
              <button key={n} type="button" data-testid={`export-integer-scale-${n}x`}
                disabled={!canScale(n)}
                aria-pressed={imageOpts.resizeMode === 'scale' && imageOpts.scalePercent === n * 100 && imageOpts.resample === 'pixelated'}
                className="rounded border border-neutral-700 px-2 py-1 hover:bg-neutral-800 aria-pressed:border-indigo-500 disabled:opacity-40"
                // The shared encoder calls nearest-neighbor sampling "pixelated".
                onClick={() => setImageOpts(prev => ({ ...prev, resizeMode: 'scale', scalePercent: n * 100, resample: 'pixelated' }))}>
                {n}×
              </button>
            ))}
          </div>
        )}
        {(!tileExport || selectedFormat === 'psd') && (DPI_CAPABLE_FORMATS.has(selectedFormat) || (Boolean(desktopExportFile) && selectedFormat !== 'lumina')) && (
          <ExportImageSettingsPanel
            format={selectedFormat}
            isFlatImage={!tileExport && FLAT_IMAGE_FORMATS.has(selectedFormat)}
            sourceWidth={sourceWidth}
            sourceHeight={sourceHeight}
            sourceDpi={canvas.dpi || 300}
            value={outputOptions}
            onChange={next => {
              if (integerScale > 1 && next.resizeMode === 'dimensions' && next.unit === 'px'
                && next.widthValue === outputOptions.widthValue && next.heightValue === outputOptions.heightValue) {
                setImageOpts({ ...next, resizeMode: 'scale' });
              } else if (integerScale > 1 && next.resizeMode === 'scale' && next.scalePercent > 400) {
                setImageOpts({ ...next, scalePercent: 100 });
              } else {
                setImageOpts(next);
              }
            }}
            canPickSaveLocation={Boolean(desktopExportFile) && selectedFormat !== 'lumina'}
            pickedFilePath={pickedSave && pickedSave.format === selectedFormat ? pickedSave.filePath : null}
            onPickSaveLocation={() => void handlePickSaveLocation()}
            onClearSaveLocation={() => setPickedSave(null)}
            previewDataUrl={renderPreviewUrl}
            previewLoading={renderPreviewLoading}
          />
        )}
        {!tileExport && !useRegion && exportMode === 'single' && layerComps.length > 0 && LAYER_COMP_FORMATS.has(selectedFormat) && (
          <label className="mt-1 flex items-start gap-2 rounded-xl border border-neutral-700 bg-neutral-900/75 p-3 text-sm text-neutral-200">
            <input type="checkbox" data-testid="export-per-layer-comp" className="mt-0.5 accent-indigo-500"
              checked={perLayerComp} onChange={(e) => setPerLayerComp(e.target.checked)} />
            <span className="min-w-0">
              <span className="block">{t.export.perLayerComp.replace('{n}', String(layerComps.length))}</span>
              <span className="block text-xs text-neutral-500">{t.export.perLayerCompHint}</span>
            </span>
          </label>
        )}
        {selectedFormat === 'svg' && (
          <div className="mt-1 space-y-3 rounded-xl border border-neutral-700 bg-neutral-900/75 p-3 text-sm text-neutral-200">
            {showSvgScope && (
              <label className="flex flex-wrap items-center justify-between gap-2">
                <span>{t.export.svgScopeLabel}</span>
                <select
                  className="rounded-md border border-neutral-700 bg-neutral-900 px-2 py-1"
                  value={svgScope}
                  onChange={(event) => setSvgScope(event.target.value as SvgExportScope)}
                >
                  <option value="all_visible">{t.export.svgScopeAllVisible}</option>
                  <option value="active_layer">{t.export.svgScopeActiveLayer}</option>
                </select>
              </label>
            )}
            <label className="flex flex-wrap items-center justify-between gap-2">
              <span>{t.export.svgModeLabel}</span>
              <select
                className="rounded-md border border-neutral-700 bg-neutral-900 px-2 py-1"
                value={svgMode}
                onChange={(event) => setSvgMode(event.target.value as SvgExportMode)}
              >
                <option value="centerline">{t.export.svgModeCenterline}</option>
                <option value="outline">{t.export.svgModeOutline}</option>
              </select>
            </label>
            {!hasSvgLayers && (
              <p role="status" className="flex items-center gap-2 text-xs text-amber-300">
                <AlertTriangle aria-hidden="true" className="h-4 w-4 shrink-0" />
                {t.export.svgNoVectorWarning}
              </p>
            )}
            {svgBrushedCount > 0 && (
              <div role="status" data-testid="svg-brush-warning" className="flex flex-col gap-2 rounded-lg border border-amber-500/40 bg-amber-950/30 p-2.5 text-xs text-amber-200">
                <p className="flex items-start gap-2">
                  <AlertTriangle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{t.export.svgBrushFallbackWarning.replace('{count}', String(svgBrushedCount))}</span>
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    data-testid="svg-switch-png"
                    onClick={() => setSelectedFormat('transparent_png')}
                    className="rounded-md bg-amber-500/20 px-2.5 py-1 text-[11px] font-medium text-amber-100 hover:bg-amber-500/35"
                  >
                    {t.export.svgSwitchToPng}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
        {isCmykFormat && (
          <div
            data-testid="export-cmyk-panel"
            className="mt-1 space-y-3 rounded-xl border border-cyan-500/30 bg-neutral-900/75 p-3 text-xs text-neutral-200"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 font-semibold text-cyan-200">
                <Printer className="h-3.5 w-3.5" />
                {t.export.cmykSettingsTitle}
              </span>
              <select
                aria-label={t.export.cmykPreset}
                data-testid="export-cmyk-preset"
                value={cmykOpts.presetId}
                onChange={(e) => {
                  const id = e.target.value as CmykPrintPresetId;
                  if (id === 'custom') {
                    setCmykOpts((prev) => ({ ...prev, presetId: 'custom' }));
                  } else {
                    setCmykOpts(getPresetSeparationOptions(id));
                  }
                }}
                className="rounded border border-neutral-700 bg-neutral-950 px-2 py-1 text-[11px] text-neutral-100"
              >
                <option value="japan-color-2001-coated">Japan Color 2001 Coated (300%)</option>
                <option value="fogra39">FOGRA39 / ISO Coated v2 (330%)</option>
                <option value="us-web-coated-swop">US Web Coated SWOP v2 (300%)</option>
                <option value="custom">{t.export.cmykPresetCustom}</option>
              </select>
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div className="space-y-1">
                <span className="text-[11px] text-neutral-400">{t.export.cmykBlackGen}</span>
                <div className="flex gap-1" role="radiogroup" aria-label={t.export.cmykBlackGen}>
                  {(['gcr', 'ucr'] as BlackGenerationMode[]).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      role="radio"
                      aria-checked={cmykOpts.blackGeneration === mode}
                      data-testid={`export-cmyk-mode-${mode}`}
                      onClick={() =>
                        setCmykOpts((prev) => ({
                          ...prev,
                          presetId: 'custom',
                          blackGeneration: mode,
                          blackStart: mode === 'ucr' ? Math.max(prev.blackStart, 0.3) : Math.min(prev.blackStart, 0.15),
                        }))
                      }
                      className={`flex-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition ${
                        cmykOpts.blackGeneration === mode
                          ? 'border-cyan-400/80 bg-cyan-500/20 text-white'
                          : 'border-neutral-700 bg-neutral-950/70 text-neutral-400 hover:text-neutral-200'
                      }`}
                    >
                      {mode === 'gcr' ? t.export.cmykModeGcr : t.export.cmykModeUcr}
                    </button>
                  ))}
                </div>
              </div>

              <label className="space-y-1">
                <span className="flex items-center justify-between text-[11px] text-neutral-400">
                  <span>{t.export.cmykBlackStrength}</span>
                  <span className="font-mono text-neutral-200">{Math.round(cmykOpts.blackStrength * 100)}%</span>
                </span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={1}
                  data-testid="export-cmyk-black-strength"
                  value={Math.round(cmykOpts.blackStrength * 100)}
                  onChange={(e) =>
                    setCmykOpts((prev) => ({
                      ...prev,
                      presetId: 'custom',
                      blackStrength: Number(e.target.value) / 100,
                    }))
                  }
                  className="w-full accent-cyan-400"
                />
              </label>

              <label className="space-y-1">
                <span className="flex items-center justify-between text-[11px] text-neutral-400">
                  <span>{t.export.cmykBlackStart}</span>
                  <span className="font-mono text-neutral-200">{Math.round(cmykOpts.blackStart * 100)}%</span>
                </span>
                <input
                  type="range"
                  min={0}
                  max={80}
                  step={1}
                  data-testid="export-cmyk-black-start"
                  value={Math.round(cmykOpts.blackStart * 100)}
                  onChange={(e) =>
                    setCmykOpts((prev) => ({
                      ...prev,
                      presetId: 'custom',
                      blackStart: Number(e.target.value) / 100,
                    }))
                  }
                  className="w-full accent-cyan-400"
                />
              </label>

              <label className="space-y-1">
                <span className="flex items-center justify-between text-[11px] text-neutral-400">
                  <span>{t.export.cmykTacLimit}</span>
                  <span className="font-mono text-neutral-200">{cmykOpts.tacLimit}%</span>
                </span>
                <input
                  type="range"
                  min={200}
                  max={400}
                  step={5}
                  data-testid="export-cmyk-tac-limit"
                  value={cmykOpts.tacLimit}
                  onChange={(e) =>
                    setCmykOpts((prev) => ({
                      ...prev,
                      presetId: 'custom',
                      tacLimit: Number(e.target.value),
                    }))
                  }
                  className="w-full accent-amber-400"
                />
              </label>
            </div>

            <label className="flex cursor-pointer items-center gap-2 text-[11px] text-neutral-300">
              <input
                type="checkbox"
                data-testid="export-cmyk-enforce-tac"
                checked={cmykOpts.enforceTacLimit}
                onChange={(e) =>
                  setCmykOpts((prev) => ({ ...prev, enforceTacLimit: e.target.checked }))
                }
                className="h-3.5 w-3.5 rounded border-neutral-600 bg-neutral-800 accent-cyan-500"
              />
              <span>{t.export.cmykEnforceTac}</span>
            </label>

            {/* Live TAC warning preview */}
            <div
              data-testid="export-cmyk-tac-warning"
              data-over-limit={cmykTacPreview?.stats.overLimit ? 'true' : 'false'}
              className={`flex items-center gap-3 rounded-lg border p-2.5 ${
                cmykTacPreview?.stats.overLimit
                  ? 'border-amber-500/60 bg-amber-950/35 text-amber-100'
                  : 'border-emerald-600/40 bg-emerald-950/25 text-emerald-100'
              }`}
            >
              <div className="relative flex h-16 w-20 shrink-0 items-center justify-center overflow-hidden rounded border border-neutral-700/80 bg-neutral-950">
                {cmykPreviewLoading ? (
                  <Loader2 className="h-4 w-4 animate-spin text-neutral-400" />
                ) : (
                  <canvas
                    ref={tacCanvasRef}
                    data-testid="export-cmyk-tac-preview-canvas"
                    className="max-h-full max-w-full object-contain"
                  />
                )}
              </div>
              <div className="min-w-0 flex-1 space-y-1 text-[11px]">
                <div className="flex items-center gap-1.5 font-semibold">
                  {cmykTacPreview?.stats.overLimit ? (
                    <>
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                      <span>{t.export.cmykTacOverWarning}</span>
                    </>
                  ) : (
                    <>
                      <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                      <span>{t.export.cmykTacSafe}</span>
                    </>
                  )}
                </div>
                {cmykTacPreview && (
                  <div className="flex flex-wrap gap-x-3 gap-y-0.5 font-mono text-[10px] opacity-90">
                    <span>
                      {t.export.cmykPeakTac}: {cmykTacPreview.stats.maxRawTacPct.toFixed(1)}%
                      {cmykOpts.enforceTacLimit && cmykTacPreview.stats.overLimit
                        ? ` → ${cmykTacPreview.stats.maxFinalTacPct.toFixed(1)}%`
                        : ''}
                    </span>
                    <span>
                      {t.export.cmykExceededArea}: {(cmykTacPreview.stats.exceededRatio * 100).toFixed(1)}%
                    </span>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
        {fileNotes.map((note) => (
          <p key={note} data-testid="export-filter-note" className="rounded-md border border-neutral-700 bg-neutral-900/60 px-2.5 py-1.5 text-[11px] text-neutral-300">{note}</p>
        ))}
        {(selectedFormat === 'kra' || selectedFormat === 'ora') && hasAdjustmentLayers(layers) && (
          <p className="rounded-md border border-amber-700/70 bg-amber-950/40 px-2.5 py-1.5 text-[11px] text-amber-200">{t.export.adjustmentsLeftOut.replace('{file}', `.${selectedFormat}`)}</p>
        )}
        {(!tileExport || selectedFormat === 'psd') && ICC_EMBED_FORMATS.has(selectedFormat) && (
          <label className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-neutral-300">
            <span className="font-semibold">{t.export.iccEmbed}</span>
            <select data-testid="export-icc-embed" value={iccValue} onChange={(e) => chooseIcc(e.target.value)}
              className="min-w-0 max-w-full rounded border border-neutral-700 bg-neutral-950 px-2 py-1 text-neutral-100">
              <option value="none">{t.export.iccNone}</option>
              <option value="srgb">{t.export.iccSrgb}</option>
              {rgbProfiles.map((p) => (
                <option key={p.id} value={p.id}>{t.export.iccAssign.replace('{name}', p.label)}</option>
              ))}
            </select>
            <span className="basis-full text-neutral-500">{t.export.iccHint}</span>
          </label>
        )}
        <OverlayPresence open={!tileExport && canBakePaper} kind="popover">
          <div className="atelier-p4-reveal flex min-w-0 items-center justify-between gap-3 rounded-md border border-neutral-800 bg-neutral-900/50 px-2.5 py-1.5"
            data-testid="export-paper-bake">
            <span className="min-w-0 text-[11px] text-neutral-300">
              <span className="block truncate font-semibold">{t.paperTexture.exportBake}</span>
              <span className="block text-neutral-500">{t.paperTexture.exportBakeHint}</span>
            </span>
            <AtelierSwitch testId="export-paper-bake-toggle" checked={bakePaper} label={t.paperTexture.exportBake} onChange={setBakePaper} />
          </div>
        </OverlayPresence>
        <OverlayPresence open={!tileExport && FLAT_IMAGE_FORMATS.has(selectedFormat)} kind="popover">
          <ExportProtectionPanel value={protection} onChange={updateProtection} aspect={sourceWidth / Math.max(1, sourceHeight)} />
        </OverlayPresence>
        </div>
        )}
        {error && <p role="alert" className="rounded-md border border-rose-700 bg-rose-950/60 px-2.5 py-2 text-rose-200">{t.export.exportFailed}：{error}</p>}
      </div>
    </AtelierModal>
  );
};
