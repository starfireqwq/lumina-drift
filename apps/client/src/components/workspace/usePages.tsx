import React, { Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import {
  facingPage, layersInShot, pageBindingOf, pageFoldersOf, shotFoldersOf, shotOfLayer, soloFoldersOf,
  type CanvasModel, type LayerModel, type PageBinding, type PageMeta,
} from '@atelier/shared';
import { useI18n } from '../../context/I18nContext';
import { EVENT_START_PAGES, usePageView } from '../../services/pageView';
import type { AnimationEngine } from '../../engine/AnimationEngine';
import { PagePictures } from '../../engine/pagePictures';
import type { LayerManager } from '../../engine/LayerManager';
import type { CanvasViewport } from '../../engine/Viewport';
import { hideReferenceOnly3D } from '../../engine/layerComposite';
import { atelierConfirm } from '../atelierDialogStore';
import { canvasBusyLock } from '../../services/canvasBusyLock';
import { sanitizeFileNameSegment } from '../../engine/animationExport';
import { detectConstrainedDevice } from '../../engine/gpuProfile';
import { PageStripBar } from './PageStripBar';
import type { PageExportRequest } from '../PageExportModal';
import type { ShotThumbSource } from './useShotThumbnails';

const PageExportModal = React.lazy(() => import('../PageExportModal').then((m) => ({ default: m.PageExportModal })));

type LayerExtra = { meta?: LayerModel['meta']; select?: boolean; belowLayerId?: string };

interface PagesDeps {
  canvas: CanvasModel | null;
  layers: LayerModel[];
  layersRef: RefObject<LayerModel[]>;
  activeLayerRef: RefObject<LayerModel | null>;
  /** The page (or shot) this viewer is on */
  currentId: string | null;
  canEdit: boolean;
  selfId: string | null;
  isEngineReady: boolean;
  layerManagerRef: RefObject<LayerManager | null>;
  viewportRef: RefObject<CanvasViewport | null>;
  containerRef: RefObject<HTMLDivElement | null>;
  animEngineRef: RefObject<AnimationEngine | null>;
  requestRenderRef: RefObject<() => void>;
  isBusy(): boolean;
  /** Tools that hold pixels in the air (transform, filter windows…) */
  toolHoldsPixels: boolean;
  wrapAround: boolean;
  /** The paper's colour (null = see-through) */
  paper: string | null;
  thumbSource: ShotThumbSource | null;
  /** Shows these layers once the pictures of their videos are there */
  showExactly(layers: LayerModel[]): Promise<void>;
  displayLayersFor(layers: LayerModel[], opts: { time?: number; shot?: string | null; personal?: boolean }): LayerModel[];
  displayLayersRef: RefObject<LayerModel[]>;
  localVisibilityRef: RefObject<Record<string, boolean>>;
  asOneStep<A extends unknown[], R>(run: (...args: A) => Promise<R>): (...args: A) => Promise<R>;
  createLayer(name: string, blendMode: 'normal', layerType: 'group' | 'raster', above: string | undefined, parentId: string | null, extra: LayerExtra): Promise<LayerModel | null>;
  groupLayers(ids: string[], opts: { name: string; meta: LayerModel['meta'] }): Promise<LayerModel | null>;
  deleteLayer(id: string): Promise<boolean>;
  updateLayer(id: string, props: Partial<LayerModel>): void;
  reorder(id: string, toIndex: number): Promise<void>;
  duplicate(id: string): Promise<void>;
  selectLayer(id: string): void;
  /** Shows a page: this viewer's own choice */
  go(id: string): void;
  fitView(): void;
  warn(message: string, ms?: number): void;
}

/** 多頁作品: the page bar, the pages around the current one, and everything done to pages */
export function usePages(deps: PagesDeps) {
  const { t } = useI18n();
  const tr = t.pages;
  const view = usePageView();
  const d = useRef(deps);
  d.current = deps;
  const { canvas, layers, currentId } = deps;
  const pages = useMemo(() => pageFoldersOf(layers), [layers]);
  const at = pages.findIndex((p) => p.id === currentId);
  const rtl = Boolean(pages[0]?.meta?.page?.rtl), noCover = Boolean(pages[0]?.meta?.page?.noCover);
  const binding = useMemo<PageBinding>(() => pageBindingOf(pages), [rtl, noCover, pages.length > 0]); // eslint-disable-line react-hooks/exhaustive-deps
  const facing = view.spread && at >= 0 && !deps.wrapAround ? facingPage(at, pages.length, binding) : null;
  const facingId = facing ? pages[facing.index].id : null;
  const prevId = view.trace && !deps.wrapAround ? pages[at - 1]?.id ?? null : null;
  const nextId = view.trace && !deps.wrapAround && at >= 0 ? pages[at + 1]?.id ?? null : null;
  const [exporting, setExporting] = useState(false);

  // ---------- the pages around the current one ----------
  const picturesRef = useRef<PagePictures | null>(null);
  const hasPages = pages.length > 1;
  useEffect(() => {
    const lm = deps.layerManagerRef.current, viewport = deps.viewportRef.current;
    if (!deps.isEngineReady || !hasPages || !canvas || !lm || !viewport) return;
    const serials = new WeakMap<object, number>();
    let nextSerial = 1;
    const serialOf = (o: object) => {
      let s = serials.get(o);
      if (s === undefined) serials.set(o, (s = nextSerial++));
      return s;
    };
    const tries = new Map<string, number>();
    let pressed = false, lastInput = 0;
    const down = () => { pressed = true; lastInput = performance.now(); };
    const up = () => { pressed = false; lastInput = performance.now(); };
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', up, true);
    const pageLayers = (pageId: string, withShared: boolean) => {
      const all = d.current.layersRef.current;
      const inside = layersInShot(all, pageId);
      return withShared ? inside : inside.filter((l) => shotOfLayer(inside, l.id) === pageId);
    };
    const pictures = new PagePictures({
      width: canvas.width,
      height: canvas.height,
      maxSide: Math.min(lm.maxTextureSize, detectConstrainedDevice().isConstrained ? 1536 : 3072),
      scale: () => viewport.getState().zoom * viewport.getDisplayScale(),
      signature: (pageId, withShared) => {
        if (!d.current.layersRef.current.some((l) => l.id === pageId)) return null;
        const eyes = d.current.localVisibilityRef.current;
        return `${lm.getPlaybackProxyContextKey()}|${d.current.animEngineRef.current?.getTime() ?? 0}|${
          pageLayers(pageId, withShared).map((l) => `${serialOf(l)}.${lm.getLayerVersion(l.id)}${l.id in eyes ? eyes[l.id] : ''}`).join(',')}`;
      },
      prepare: (pageId) => {
        const cold = pageLayers(pageId, true).filter((l) => l.isVisible && lm.isColdLayer(l.id)).map((l) => l.id);
        const tried = (tries.get(pageId) ?? 0) + 1;
        if (!cold.length || tried > 12) { tries.delete(pageId); return true; }
        tries.set(pageId, tried);
        lm.prefetch(cold);
        return false;
      },
      render: (pageId, withShared, width, height) => {
        const now = d.current;
        const shown = now.displayLayersFor(hideReferenceOnly3D(now.layersRef.current), { time: now.animEngineRef.current?.getTime() ?? 0, shot: pageId });
        lm.syncLayers(withShared ? shown : shown.map((l) => (l.parentId || l.id === pageId || !l.isVisible ? l : { ...l, isVisible: false })));
        try {
          return lm.renderPlaybackProxy(width, height, false);
        } finally {
          lm.syncLayers(now.displayLayersRef.current); // the page being worked on again, before the next paint
        }
      },
      idle: () => !pressed && performance.now() - lastInput > 250 && !d.current.toolHoldsPixels && !d.current.isBusy() && !canvasBusyLock.isLocked()
        && !lm.isActivelyDrawing(700) && !lm.isHydrating() && !d.current.animEngineRef.current?.getIsPlaying() && !document.hidden,
      onionFilter: (color) => lm.getOnionFilter(color, d.current.animEngineRef.current?.getOnionSkinConfig().mode === 'shade' ? true : 'ink'),
      changed: () => d.current.requestRenderRef.current(),
    });
    // Right above the picture itself, under the selection and the tools' marks
    const layersAt = viewport.canvasContainer.getChildIndex(lm.rootContainer);
    viewport.canvasContainer.addChildAt(pictures.container, layersAt + 1);
    picturesRef.current = pictures;
    return () => {
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', up, true);
      picturesRef.current = null;
      pictures.destroy();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deps.isEngineReady, hasPages, canvas?.id, canvas?.width, canvas?.height]);
  const onion = deps.animEngineRef.current?.getOnionSkinConfig();
  useEffect(() => {
    const pictures = picturesRef.current;
    if (!pictures) return;
    pictures.show(at < 0 ? null : {
      side: facing && facingId ? { id: facingId, at: facing.side } : null,
      prev: prevId,
      next: nextId,
      look: {
        prevColor: onion?.prevColor ?? '#ef4444', nextColor: onion?.nextColor ?? '#10b981',
        opacity: onion?.opacity ?? 0.35, plain: onion?.mode === 'original',
      },
      paper: deps.paper,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deps.isEngineReady, hasPages, at, facingId, facing?.side, prevId, nextId, deps.paper, canvas?.id, canvas?.width, canvas?.height, onion?.prevColor, onion?.nextColor, onion?.opacity, onion?.mode]);

  // An open book stays where it is when the other page is picked: only the page being worked on changes
  const side = facing?.side ?? null;
  const spreadRef = useRef(view.spread);
  useLayoutEffect(() => {
    const viewport = deps.viewportRef.current;
    const box = deps.containerRef.current?.getBoundingClientRect();
    if (!viewport || !deps.isEngineReady || !canvas || !box || viewport.facing === side) { spreadRef.current = view.spread; return; }
    const fold = () => (viewport.facing === 'right' ? canvas.width : viewport.facing === 'left' ? 0 : canvas.width / 2);
    const fitted = viewport.isFitTo(box.width, box.height);
    const before = viewport.canvasToScreen(fold(), 0);
    viewport.facing = side;
    if (fitted || spreadRef.current !== view.spread) deps.fitView();
    else {
      const after = viewport.canvasToScreen(fold(), 0);
      viewport.panBy(before.x - after.x, before.y - after.y);
    }
    spreadRef.current = view.spread;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [side, view.spread, deps.isEngineReady, canvas?.id]);

  // ---------- what is done to pages ----------
  const blocked = () => !canvas || !d.current.canEdit || d.current.isBusy() || canvasBusyLock.isLocked();
  const pageName = (n: number) => tr.page.replace('{n}', String(n));
  const lowestOf = (list: readonly LayerModel[]) => list.reduce<LayerModel | null>((low, l) => (l.layerType !== 'mask' && (!low || l.sortOrder < low.sortOrder) ? l : low), null);
  const go = (id: string) => {
    const from = d.current.currentId;
    if (id === from) return;
    if (from) picturesRef.current?.capture(from);
    d.current.go(id);
  };
  const setPage = (page: LayerModel, meta: PageMeta) => d.current.updateLayer(page.id, { meta: { ...(page.meta ?? {}), page: meta } });

  const start = deps.asOneStep(async () => {
    if (blocked()) return;
    const all = d.current.layersRef.current;
    if (soloFoldersOf(all).length) {
      if (shotFoldersOf(all).length) d.current.warn(tr.notWithShots, 4000);
      return;
    }
    const top = all.filter((l) => !l.parentId && l.layerType !== 'mask').map((l) => l.id);
    const active = d.current.activeLayerRef.current?.id;
    const page = top.length ? await d.current.groupLayers(top, { name: pageName(1), meta: { page: {} } })
      : await d.current.createLayer(pageName(1), 'normal', 'group', undefined, null, { meta: { page: {} }, select: false });
    if (!page) return;
    d.current.go(page.id);
    if (active) d.current.selectLayer(active);
    d.current.warn(tr.started, 4000);
  });
  const add = deps.asOneStep(async () => {
    if (blocked()) return;
    const all = d.current.layersRef.current;
    const list = pageFoldersOf(all);
    const here = list.find((p) => p.id === d.current.currentId) ?? list[list.length - 1];
    if (!here) return;
    // Below everything this page holds: right after it
    const under = lowestOf(all.filter((l) => shotOfLayer(all, l.id) === here.id));
    const page = await d.current.createLayer(pageName(list.length + 1), 'normal', 'group', undefined, null,
      { meta: { page: { ...here.meta?.page } }, select: false, ...(under ? { belowLayerId: under.id } : {}) });
    if (!page) return;
    const paper = await d.current.createLayer(tr.layerName, 'normal', 'raster', undefined, page.id, { select: false, belowLayerId: page.id });
    go(page.id);
    if (paper) d.current.selectLayer(paper.id);
  });
  const remove = async (id: string) => {
    const list = pageFoldersOf(d.current.layersRef.current);
    const index = list.findIndex((p) => p.id === id);
    const near = list[index + 1] ?? list[index - 1];
    if (blocked() || index < 0 || !near) return;
    if (id === d.current.currentId) d.current.go(near.id);
    if (await d.current.deleteLayer(id)) d.current.warn(tr.removed.replace('{n}', String(index + 1)), 3000);
    else d.current.go(id);
  };
  const toggleShared = (id: string) => {
    const page = d.current.layersRef.current.find((l) => l.id === id);
    if (!page || blocked()) return;
    const { hideShared, ...rest }: PageMeta = page.meta?.page ?? {};
    setPage(page, hideShared ? rest : { ...rest, hideShared: true });
    const active = d.current.activeLayerRef.current;
    if (!hideShared && active && shotOfLayer(d.current.layersRef.current, active.id) === null) d.current.go(id);
  };
  const addShared = deps.asOneStep(async () => {
    if (blocked()) return;
    const all = d.current.layersRef.current;
    const under = lowestOf(all);
    const shared = await d.current.createLayer(tr.sharedName, 'normal', 'raster', undefined, null, { select: false, ...(under ? { belowLayerId: under.id } : {}) });
    if (!shared) return;
    const page = all.find((l) => l.id === d.current.currentId);
    if (page?.meta?.page?.hideShared) setPage(page, { ...page.meta.page, hideShared: undefined });
    d.current.selectLayer(shared.id);
    d.current.warn(tr.sharedAdded, 4000);
  });
  const setBinding = deps.asOneStep(async (next: PageBinding) => {
    if (blocked()) return;
    for (const page of pageFoldersOf(d.current.layersRef.current)) {
      setPage(page, { ...(page.meta?.page?.hideShared ? { hideShared: true } : {}), ...(next.rtl ? { rtl: true } : {}), ...(next.noCover ? { noCover: true } : {}) });
    }
  });
  const leaveNow = deps.asOneStep(async () => {
    for (const page of pageFoldersOf(d.current.layersRef.current)) {
      const { page: _page, ...meta } = page.meta ?? {};
      d.current.updateLayer(page.id, { meta });
    }
  });
  const leave = async () => {
    if (blocked() || !(await atelierConfirm(tr.leaveAsk, { title: tr.leaveTitle }))) return;
    if (!blocked()) await leaveNow();
  };
  const exportPages = async (request: PageExportRequest): Promise<boolean> => {
    const lm = d.current.layerManagerRef.current;
    if (!lm || !canvas) return false;
    const [{ exportPagesPdf, exportPagesZip }, { ExportEngine }] = await Promise.all([import('../../engine/pageExport'), import('../../engine/ExportEngine')]);
    const list = pageFoldersOf(d.current.layersRef.current).map((p) => p.id);
    const stem = sanitizeFileNameSegment(canvas.title || 'lumina') || 'lumina';
    const renderPage = async (n: number) => {
      const id = list[n - 1];
      // Its pixels are decoded away from the screen first
      for (let i = 0; i < 100; i += 1) {
        const cold = layersInShot(d.current.layersRef.current, id).filter((l) => l.isVisible && lm.isColdLayer(l.id)).map((l) => l.id);
        if (!cold.length) break;
        lm.prefetch(cold);
        await new Promise((resolve) => setTimeout(resolve, 30));
      }
      const now = d.current;
      await now.showExactly(now.displayLayersFor(hideReferenceOnly3D(now.layersRef.current), { personal: false, time: 0, shot: id }));
      try {
        return lm.renderCompositeCanvas({ transparent: request.format !== 'pdf' && request.transparent });
      } finally {
        lm.syncLayers(now.displayLayersRef.current);
      }
    };
    if (request.format === 'pdf') {
      const pdfBlob = await exportPagesPdf({
        pages: request.pages,
        title: canvas.title || 'Lumina Drift',
        dpi: request.dpi ?? (canvas.dpi || 300),
        bleedMm: request.bleedMm ?? 0,
        cropMarks: Boolean(request.cropMarks),
        includePageNumbers: Boolean(request.includePageNumbers),
        layout: request.pdfLayout ?? 'single',
        binding,
        render: renderPage,
        onProgress: (done) => request.onProgress(done),
        signal: request.signal,
      });
      const saved = await ExportEngine.saveExportBlob(pdfBlob, `${stem}.pdf`, { extension: 'pdf', filterName: 'PDF', title: tr.exportTitle });
      return saved.saved;
    }
    const blob = await exportPagesZip({
      pages: request.pages, count: list.length, stem, format: request.format, dpi: canvas.dpi || 300, signal: request.signal, onProgress: request.onProgress,
      render: renderPage,
    });
    const saved = await ExportEngine.saveExportBlob(blob, `${stem}.zip`, { extension: 'zip', filterName: 'ZIP', title: tr.exportTitle });
    return saved.saved;
  };

  const startRef = useRef(start);
  startRef.current = start;
  useEffect(() => {
    const onStart = () => { void startRef.current(); };
    window.addEventListener(EVENT_START_PAGES, onStart);
    return () => window.removeEventListener(EVENT_START_PAGES, onStart);
  }, []);

  const shown = canvas && at >= 0;
  return {
    go,
    bar: shown ? (
      <PageStripBar pages={pages} currentId={currentId} binding={binding} canEdit={deps.canEdit} aspect={canvas.width / canvas.height} selfId={deps.selfId}
        thumbSource={deps.thumbSource} onGo={go} onStep={(dir) => { const next = pages[at + dir]; if (next) go(next.id); }} onAdd={() => void add()}
        onDuplicate={(id) => { if (!blocked()) void deps.duplicate(id); }} onDelete={(id) => void remove(id)} onReorder={(id, to) => { if (!blocked()) void deps.reorder(id, to); }}
        onToggleShared={toggleShared} onAddShared={() => void addShared()} onBinding={(next) => void setBinding(next)} onExport={() => setExporting(true)} onLeave={() => void leave()} />
    ) : null,
    /** The way to the page lying beside this one, on that page itself */
    facingButton: (toScreen: (x: number, y: number) => { x: number; y: number }) => {
      if (!canvas || !facing || !facingId) return null;
      const p = toScreen(facing.side === 'left' ? -canvas.width / 2 : canvas.width * 1.5, canvas.height / 2);
      return (
        <button type="button" data-testid="page-facing" onClick={() => go(facingId)}
          className="atelier-popover absolute z-20 -translate-x-1/2 -translate-y-1/2 whitespace-nowrap rounded-full px-3 py-1.5 text-xs text-neutral-200 opacity-60 transition hover:opacity-100 focus-visible:opacity-100"
          style={{ left: p.x, top: p.y }}>{tr.editPage.replace('{n}', String(facing.index + 1))}</button>
      );
    },
    dialog: exporting && shown ? (
      <Suspense fallback={null}><PageExportModal count={pages.length} current={at + 1} onClose={() => setExporting(false)} onExport={exportPages} /></Suspense>
    ) : null,
  };
}
