/**
 * 多頁作品: every page is a top-level group whose meta carries `page`. Only the current page is
 * listed, shown and exported; layers outside every page (paper, guides) are shared by all pages.
 * A version that does not know pages opens them as ordinary folders.
 */
export interface PageMeta {
  /** The shared layers are left out of this page */
  hideShared?: boolean;
  /** Bound on the right: pages run right to left. The same on every page of a book */
  rtl?: boolean;
  /** The first page is half of a spread instead of a cover on its own. The same on every page of a book */
  noCover?: boolean;
}

type PageLayerLike = {
  id: string;
  parentId: string | null;
  layerType: string;
  sortOrder: number;
  meta?: { page?: PageMeta | null } | null;
};

export function normalizePageMeta(raw: unknown): PageMeta | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const out: PageMeta = {};
  if (r.hideShared === true) out.hideShared = true;
  if (r.rtl === true) out.rtl = true;
  if (r.noCover === true) out.noCover = true;
  return out;
}

export function isPageFolder(layer: PageLayerLike): boolean {
  return !layer.parentId && layer.layerType === 'group' && Boolean(layer.meta?.page);
}

/** Pages in reading order (top of the layer list first) */
export function pageFoldersOf<T extends PageLayerLike>(layers: readonly T[]): T[] {
  return layers.filter(isPageFolder).sort((a, b) => b.sortOrder - a.sortOrder);
}

export type PageBinding = Pick<PageMeta, 'rtl' | 'noCover'>;

/** How the book is bound (kept on every page; the first one speaks for all) */
export function pageBindingOf(pages: ReadonlyArray<Pick<PageLayerLike, 'meta'>>): PageBinding {
  const first = pages[0]?.meta?.page;
  return { ...(first?.rtl ? { rtl: true } : {}), ...(first?.noCover ? { noCover: true } : {}) };
}

/** The page that lies open next to page `index`, and on which side of it (null = it stands alone) */
export function facingPage(index: number, count: number, binding: PageBinding): { index: number; side: 'left' | 'right' } | null {
  if (index < 0 || index >= count) return null;
  const firstOfPair = (index + (binding.noCover ? 0 : 1)) % 2 === 0;
  const other = firstOfPair ? index + 1 : index - 1;
  if (other < 0 || other >= count) return null;
  // The earlier page of a pair is on the left, or on the right in a book that runs right to left
  return { index: other, side: firstOfPair !== Boolean(binding.rtl) ? 'right' : 'left' };
}
