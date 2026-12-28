import { BufferImageSource, Container, Matrix, Rectangle, type Renderer, RenderTexture, Sprite, Texture } from 'pixi.js';
import { uint16ToHalf, ditherRgba16ToRgba8 } from './color/highColorDepth';
import { DEFAULT_TILE_SIZE, rgba8ToRgba16, bytesLEToRgba16 } from '@atelier/shared';
import type { MipmapView } from './MipmapView';
import type { GutterRect, GutterWrite } from './layerManager/gutterPlan';

const TS = DEFAULT_TILE_SIZE;
/**
 * A slot is the 256 px tile plus a 4 px gutter all round. Writes initialize the gutter and
 * LayerManager synchronizes it with adjacent canvas tiles before bilinear or mip sampling.
 */
export const GUTTER = 4;
export const PITCH = TS + 2 * GUTTER;

export interface AtlasWaterStats {
  activePages: number;
  activeTiles: number;
  slotsPerPage: number;
  poolHits: number;
  poolMisses: number;
  recentPoolHits?: number;
  recentPoolMisses?: number;
}

function atlasFragmentation(pages: number, tiles: number, slotsPerPage: number) {
  return pages > 0 && slotsPerPage > 0 ? 1 - tiles / (pages * slotsPerPage) : 0;
}

export function computeAtlasLowWaterRatio(stats: AtlasWaterStats): number {
  const { activePages, activeTiles, slotsPerPage } = stats;
  if (activePages === 0) return 0.85;
  const fragmentation = atlasFragmentation(activePages, activeTiles, slotsPerPage);
  const hits = stats.recentPoolHits ?? stats.poolHits;
  const misses = stats.recentPoolMisses ?? stats.poolMisses;
  const fragmented = activePages >= 3 && fragmentation >= 0.35;
  const thrashing = misses > 2 * hits;
  if (!fragmented && !thrashing) return 0.85;
  const pressure = Math.max(
    fragmented ? (fragmentation - 0.35) / 0.65 : 0,
    thrashing ? (misses - 2 * hits) / (misses + hits) : 0,
  );
  return Math.max(0.75, Math.min(0.85, 0.78 - 0.03 * pressure));
}
const SLOTS_PER_ROW = 8;
/** 8 × 8 = 64 tiles per page (2112 px square: fits every GPU's texture limit) */
export const ATLAS_PAGE_SIZE = PITCH * SLOTS_PER_ROW;
export const ATLAS_PAGE_BYTES = ATLAS_PAGE_SIZE * ATLAS_PAGE_SIZE * 4;
/**
 * Mip levels of a page shown zoomed out: while the pitch divides by 2^level, a texel of that
 * level averages one slot only (264 = 8 × 33: levels 1–3, so 2112 → 264 px, 1/8 zoom)
 */
export const ATLAS_MIP_LEVELS = (() => {
  let levels = 1;
  while (levels < 4 && PITCH % (1 << levels) === 0) levels++;
  return levels;
})();

/** Where a tile lives: (x, y) is its top-left texel in the page (its gutter starts at x − GUTTER, y − GUTTER) */
export interface Slot {
  page: number;
  index: number;
  x: number;
  y: number;
}

interface Page {
  rt: RenderTexture;
  free: number[];
  used: number;
}

interface GutterBlit {
  dst: GutterRect;
  from: { texture: RenderTexture; rect: GutterRect } | null;
}

export type MagFilter = 'linear' | 'nearest';

/** How a texture is sampled when shown larger than 1:1 ('nearest' = each canvas pixel a sharp square) */
export function applyMagFilter(tex: Texture, mode: MagFilter) {
  const source = tex.source;
  if (source.magFilter === mode) return;
  source.magFilter = mode;
  source.style.update(); // pushes the sampler change to the GPU texture
}

/** The nine shifts that write a rectangle plus a copy of its edge pixels one texel outwards (centre last) */
const AROUND: Array<[number, number]> = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1], [0, 0]];

/**
 * Sparse layer tiles packed into big texture pages, so a layer full of tiles is a handful of
 * textures: its sprites batch into a few draw calls (one texture per tile made ~1300 for a filled
 * 10000×8000 layer). Pages are shared by all layers; a layer prefers pages it already uses.
 */
export class TileAtlas {
  private pages: Array<Page | null> = [];
  /** Phase 6.3: Warm pool of empty atlas pages to eliminate WebGL texture alloc/destroy stalls on 4K–8K+ pan/zoom */
  private pagePool: Array<{ rt: RenderTexture; freedAtMs: number }> = [];
  private maxPooledPages = 2;
  private poolHits = 0;
  private poolMisses = 0;
  private recentPoolHits = 0;
  private recentPoolMisses = 0;
  private zero: Texture | null = null;
  private zeroGutter: Texture | null = null;
  private zeroGutterBytes: Uint8Array | null = null;
  private scratch: RenderTexture | null = null;
  private gutterScratch: RenderTexture | null = null;
  private paddedHalf?: Uint16Array;
  public get bitDepth(): 8 | 16 { return this.colorDepth; }
  private padded: Uint8Array | null = null;
  private padded32: Uint32Array | null = null;
  private paddedSource: BufferImageSource | null = null;
  private paddedTex: Texture | null = null;
  private uploadSprite: Sprite | null = null;
  private uploadHolder: Container | null = null;
  private magFilter: MagFilter = 'linear';
  private contextLost = false;

  constructor(
    private renderer: Renderer,
    private mips?: MipmapView,
    private slotsPerRow = SLOTS_PER_ROW,
    maxPooledPages = 2,
    private readonly colorDepth: 8 | 16 = 8,
  ) {
    this.maxPooledPages = Math.max(0, Math.min(8, Math.round(maxPooledPages)));
  }

  public setMaxPooledPages(maxPages: number) {
    this.maxPooledPages = Math.max(0, Math.min(8, Math.round(maxPages)));
    this.trimPool(0, this.maxPooledPages);
  }

  /** Releases idle pooled atlas RenderTextures back to GPU VRAM */
  public trimPool(maxIdleMs = 0, targetCount = 0): number {
    if (this.isContextLost()) return 0;
    const now = performance.now();
    let freed = 0;
    while (this.pagePool.length > targetCount) {
      const oldest = this.pagePool[0];
      if (maxIdleMs > 0 && now - oldest.freedAtMs < maxIdleMs) break;
      this.pagePool.shift()!.rt.destroy(true);
      freed++;
    }
    return freed;
  }

  /** The pages in use (zoomed out, their mip levels are brought up to date before a frame) */
  *pageTextures(visible?: ReadonlySet<number>): Iterable<RenderTexture> {
    for (let index = 0; index < this.pages.length; index++) {
      const page = this.pages[index];
      if (page && (!visible || visible.has(index))) yield page.rt;
    }
  }

  /** Zoomed in far, pages are sampled 'nearest' (sharp pixels); copies are 1:1 and unaffected */
  setMagFilter(mode: MagFilter) {
    if (this.isContextLost()) return;
    if (this.magFilter === mode) return;
    this.magFilter = mode;
    for (const p of this.pages) if (p) applyMagFilter(p.rt, mode);
    for (const pooled of this.pagePool) applyMagFilter(pooled.rt, mode);
  }

  /** A free slot, from one of `prefer` (the layer's pages) if any has room */
  alloc(prefer?: Iterable<number>): Slot | null {
    if (this.isContextLost()) return null;
    let pageIndex = -1;
    for (const p of prefer ?? []) {
      if (this.pages[p]?.free.length) {
        pageIndex = p;
        break;
      }
    }
    if (pageIndex < 0) pageIndex = this.pages.findIndex((p) => p !== null && p.free.length > 0);
    if (pageIndex < 0) {
      pageIndex = this.pages.indexOf(null);
      if (pageIndex < 0) pageIndex = this.pages.length;
      const size = PITCH * this.slotsPerRow;
      const slots = this.slotsPerRow ** 2;
      let rt: RenderTexture;
      const pooled = this.pagePool.pop();
      // Exponentially weight recent page requests without changing lifetime diagnostics.
      this.recentPoolHits *= 15 / 16;
      this.recentPoolMisses *= 15 / 16;
      if (pooled && !pooled.rt.destroyed) {
        rt = pooled.rt;
        this.poolHits++;
        this.recentPoolHits++;
      } else {
        rt = RenderTexture.create({ width: size, height: size, resolution: 1, format: this.colorDepth === 16 ? 'rgba16float' : 'rgba8unorm' });
        this.poolMisses++;
        this.recentPoolMisses++;
      }
      if (this.magFilter !== 'linear') applyMagFilter(rt, this.magFilter);
      this.pages[pageIndex] = { rt, free: Array.from({ length: slots }, (_, i) => slots - 1 - i), used: 0 };
    }
    const page = this.pages[pageIndex]!;
    const index = page.free.pop()!;
    page.used++;
    return { page: pageIndex, index, x: (index % this.slotsPerRow) * PITCH + GUTTER, y: Math.floor(index / this.slotsPerRow) * PITCH + GUTTER };
  }

  /** The slot goes back to its page; an empty page is returned to the warm reuse pool or freed */
  free(slot: Slot) {
    if (this.isContextLost()) return;
    const page = this.pages[slot.page];
    if (!page) return;
    page.free.push(slot.index);
    page.used--;
    if (page.used <= 0) {
      this.pages[slot.page] = null;
      if (this.maxPooledPages > 0 && this.pagePool.length < this.maxPooledPages && !page.rt.destroyed) {
        this.pagePool.push({ rt: page.rt, freedAtMs: performance.now() });
      } else {
        page.rt.destroy(true);
      }
    }
  }

  texture(slot: Slot): RenderTexture {
    return this.pages[slot.page]!.rt;
  }

  /** The slot's w × h pixels as a texture (display sprites, copies) */
  view(slot: Slot, w = TS, h = TS): Texture {
    return new Texture({ source: this.texture(slot).source, frame: new Rectangle(slot.x, slot.y, w, h) });
  }

  /** Render target confined to the slot and its gutter (drawing is clipped to it, coordinates start at the gutter) */
  private target(slot: Slot, x = -GUTTER, y = -GUTTER, w = PITCH, h = PITCH): Texture {
    return new Texture({ source: this.texture(slot).source, frame: new Rectangle(slot.x + x, slot.y + y, w, h) });
  }

  /**
   * Draws `container` (in canvas coordinates) into the slot holding the tile whose top-left canvas
   * pixel is (tx, ty). The gutter receives what falls just outside the tile, as a neighbour would.
   */
  draw(slot: Slot, container: Container, tx: number, ty: number) {
    if (this.isContextLost()) return;
    const target = this.target(slot);
    this.renderer.render({ container, target, clear: false, transform: new Matrix().translate(GUTTER - tx, GUTTER - ty) });
    target.destroy(false);
  }

  /**
   * Replaces a w × h rectangle at (ox, oy) inside the slot's tile (tileW × tileH) with `source`
   * (premultiplied, drawn without blending). Sides of the rectangle that touch the tile's edge
   * are also copied into the gutter: exactly one texel out, the edge row or column stretched beyond.
   */
  write(slot: Slot, source: Texture, ox: number, oy: number, w: number, h: number, tileW = TS, tileH = TS): void {
    if (this.isContextLost()) return;
    const holder = new Container();
    const views: Texture[] = [];
    const add = (tex: Texture, x: number, y: number, sw: number, sh: number) => {
      const s = new Sprite(tex);
      s.position.set(x, y);
      s.width = sw;
      s.height = sh;
      s.blendMode = 'none'; // only honoured below a root container
      holder.addChild(s);
    };
    const left = ox <= 0;
    const top = oy <= 0;
    const right = ox + w >= tileW;
    const bottom = oy + h >= tileH;
    // A canvas-edge tile written whole: the rest of its slot is cleared, so no pixels of the slot's
    // previous tile sit next to its edge (mip levels average them in when zoomed out)
    if (left && top && right && bottom && (tileW < TS || tileH < TS)) add(this.zeroTexture(), 0, 0, PITCH, PITCH);
    if (GUTTER > 1) {
      const f = source.frame;
      const sx = f.width / w;
      const sy = f.height / h;
      const edge = (fx: number, fy: number, fw: number, fh: number, x: number, y: number, sw: number, sh: number) => {
        const view = new Texture({ source: source.source, frame: new Rectangle(fx, fy, fw, fh) });
        views.push(view);
        add(view, x, y, sw, sh);
      };
      const x0 = GUTTER + ox;
      const y0 = GUTTER + oy;
      const outer = GUTTER - 1;
      const fr = f.x + f.width - sx;
      const fb = f.y + f.height - sy;
      // Corners first (the whole corner square: the one-texel ring below overwrites its inner part)
      if (left && top) edge(f.x, f.y, sx, sy, x0 - GUTTER, y0 - GUTTER, GUTTER, GUTTER);
      if (right && top) edge(fr, f.y, sx, sy, x0 + w, y0 - GUTTER, GUTTER, GUTTER);
      if (left && bottom) edge(f.x, fb, sx, sy, x0 - GUTTER, y0 + h, GUTTER, GUTTER);
      if (right && bottom) edge(fr, fb, sx, sy, x0 + w, y0 + h, GUTTER, GUTTER);
      if (left) edge(f.x, f.y, sx, f.height, x0 - GUTTER, y0, outer, h);
      if (right) edge(fr, f.y, sx, f.height, x0 + w + 1, y0, outer, h);
      if (top) edge(f.x, f.y, f.width, sy, x0, y0 - GUTTER, w, outer);
      if (bottom) edge(f.x, fb, f.width, sy, x0, y0 + h + 1, w, outer);
    }
    for (const [dx, dy] of AROUND) {
      if ((dx < 0 && !left) || (dx > 0 && !right) || (dy < 0 && !top) || (dy > 0 && !bottom)) continue;
      add(source, GUTTER + ox + dx, GUTTER + oy + dy, w, h);
    }
    const target = this.target(slot);
    this.renderer.render({ container: holder, target, clear: false });
    target.destroy(false);
    holder.destroy({ children: true });
    for (const v of views) v.destroy(false);
  }

  /** Replaces gutters with neighbor texels or transparent pixels, one render per destination page. */
  syncGutters(writes: readonly GutterWrite[]) {
    if (!writes.length || this.isContextLost()) return;
    const pages = new Map<number, GutterWrite[]>();
    const samePage: GutterWrite[] = [];
    for (const write of writes) {
      const page = write.target.page;
      const group = pages.get(page);
      if (group) group.push(write);
      else pages.set(page, [write]);
      if (write.source?.slot.page === page) samePage.push(write);
    }

    // WebGL disallows sampling an attached texture even if its source and destination rects
    // do not overlap. Stage all same-page strips together before writing to any atlas page.
    const staged = new Map<GutterWrite, GutterRect>();
    if (samePage.length) {
      const width = TS * 2;
      const blits: GutterBlit[] = [];
      let x = 0;
      let y = 0;
      let shelfHeight = 0;
      samePage.sort((a, b) => b.rect.height - a.rect.height);
      for (const write of samePage) {
        const { slot, rect } = write.source!;
        if (x + rect.width > width) {
          x = 0;
          y += shelfHeight;
          shelfHeight = 0;
        }
        const dst = { x, y, width: rect.width, height: rect.height };
        blits.push({ dst, from: { texture: this.texture(slot), rect } });
        staged.set(write, dst);
        x += rect.width;
        shelfHeight = Math.max(shelfHeight, rect.height);
      }
      const height = Math.ceil((y + shelfHeight) / 64) * 64;
      const scratch = this.gutterScratch ??= RenderTexture.create({ width, height, resolution: 1, format: this.colorDepth === 16 ? 'rgba16float' : 'rgba8unorm' });
      if (scratch.height < height) scratch.resize(width, height);
      this.renderGutterBlits(scratch, blits);
    }

    for (const group of pages.values()) {
      const target = this.texture(group[0].target);
      const blits = group.map((write): GutterBlit => {
        const { rect: dst, source } = write;
        const stagedRect = staged.get(write);
        if (stagedRect) return { dst, from: { texture: this.gutterScratch!, rect: stagedRect } };
        return { dst, from: source ? { texture: this.texture(source.slot), rect: source.rect } : null };
      });
      this.renderGutterBlits(target, blits);
      this.mips?.markDirty(target.source);
    }
  }

  private renderGutterBlits(target: RenderTexture, blits: readonly GutterBlit[]) {
    const holder = new Container();
    const views: Texture[] = [];
    try {
      for (const { dst, from } of blits) {
        let texture: Texture;
        if (from) {
          const { x, y, width, height } = from.rect;
          texture = new Texture({ source: from.texture.source, frame: new Rectangle(x, y, width, height) });
          views.push(texture);
        } else {
          texture = this.zeroTexture();
        }
        const sprite = new Sprite(texture);
        sprite.position.set(dst.x, dst.y);
        sprite.width = dst.width;
        sprite.height = dst.height;
        sprite.blendMode = 'none';
        holder.addChild(sprite);
      }
      this.renderer.render({ container: holder, target, clear: false });
    } finally {
      holder.destroy({ children: true });
      for (const view of views) view.destroy(false);
    }
  }

  /** write() for premultiplied RGBA bytes; null clears to transparent */
  writePixels16(slot: Slot, px16: Uint16Array | null, ox: number, oy: number, w: number, h: number, tileW = TS, tileH = TS): void {
    if (this.isContextLost() || w <= 0 || h <= 0) return;
    if (this.colorDepth === 8) {
      this.writePixels(slot, px16 && ditherRgba16ToRgba8(px16, w, h), ox, oy, w, h, tileW, tileH);
      return;
    }
    const page = this.pages[slot.page];
    const renderer = this.renderer as any;
    const gl = (renderer.gl ?? renderer.context?.gl) as WebGL2RenderingContext;
    const tex = renderer.texture;
    if (page && !ox && !oy && w === tileW && h === tileH && w <= TS && h <= TS &&
        gl?.HALF_FLOAT && tex?.bindSource) {
      const buf = this.paddedHalf ??= new Uint16Array(PITCH * PITCH * 4);
      if (!px16 || w !== TS || h !== TS) buf.fill(0);
      if (px16) {
        for (let row = 0; row < h; row++) {
          const start = (row + GUTTER) * PITCH * 4;
          const left = start + GUTTER * 4;
          for (let i = 0; i < w * 4; i++) buf[left + i] = uint16ToHalf(px16[row * w * 4 + i]);
          const right = left + w * 4;
          for (let i = 0; i < GUTTER * 4; i++) {
            buf[start + i] = buf[left + (i & 3)];
            buf[right + i] = buf[right - 4 + (i & 3)];
          }
        }
        const stride = PITCH * 4;
        for (let i = 0; i < GUTTER; i++) {
          buf.copyWithin(i * stride, GUTTER * stride, (GUTTER + 1) * stride);
          buf.copyWithin((GUTTER + h + i) * stride, (GUTTER + h - 1) * stride, (GUTTER + h) * stride);
        }
      }
      tex.bindSource(page.rt.source, 0);
      gl.activeTexture(gl.TEXTURE0);
      tex._activeTextureLocation = 0;
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
      tex._premultiplyAlpha = false;
      gl.texSubImage2D(gl.TEXTURE_2D, 0, slot.x - GUTTER, slot.y - GUTTER, PITCH, PITCH, gl.RGBA, gl.HALF_FLOAT, buf);
      this.mips?.markDirty(page.rt.source);
      return;
    }
    if (!px16) return this.write(slot, this.zeroTexture(), ox, oy, w, h, tileW, tileH);
    const floats = Float32Array.from(px16, v => v / 65535);
    const texture = new Texture({ source: new BufferImageSource({ resource: floats, width: w, height: h,
      format: 'rgba32float', scaleMode: 'nearest', alphaMode: 'premultiplied-alpha' }) });
    try { this.write(slot, texture, ox, oy, w, h, tileW, tileH); }
    finally { texture.destroy(true); }
  }

  writePixels(slot: Slot, px: Uint8Array | null, ox: number, oy: number, w: number, h: number, tileW = TS, tileH = TS): void {
    if (this.isContextLost()) return;
    if (px && px.length === w * h * 8) {
      return this.writePixels16(slot, bytesLEToRgba16(px), ox, oy, w, h, tileW, tileH);
    }
    if (this.colorDepth === 16) {
      return this.writePixels16(slot, px && rgba8ToRgba16(px), ox, oy, w, h, tileW, tileH);
    }
    // Fast zero-alloc path for full-tile uploads (including clamped edge/corner tiles <= TS): packs
    // the whole slot on CPU (tile, clamped gutter, the rest of a canvas-edge tile's slot cleared)
    // and streams it directly via gl.texSubImage2D (no FBO switch or shader draw).
    if (ox === 0 && oy === 0 && w === tileW && h === tileH && w > 0 && h > 0 && w <= TS && h <= TS) {
      const page = this.pages[slot.page];
      if (page) {
        const gl = (this.renderer as any).gl as WebGLRenderingContext | undefined;
        const texSys = (this.renderer as any).texture as {
          bindSource?: (s: any, loc?: number) => void;
          _activateLocation?: (loc: number) => void;
          _activeTextureLocation?: number;
          _premultiplyAlpha?: boolean;
        } | undefined;
        if (gl && texSys?.bindSource) {
          let bytes: Uint8Array;
          if (!px) {
            bytes = this.zeroGutterBytes ??= new Uint8Array(PITCH * PITCH * 4);
          } else {
            this.ensurePaddedBuffers();
            this.packRectWithGutter(px, w, h);
            bytes = this.padded!;
          }
          texSys.bindSource(page.rt.source, 0);
          // bindSource does nothing when Pixi believes the page already sits on unit 0, yet the
          // ACTIVE unit may be another one: unbinding a destroyed texture (an atlas page freed
          // mid-batch) or the batcher's multi-texture binds activate other units. texSubImage2D
          // then wrote into whatever that unit held — lost writes, or pixels landing in another
          // page (an 8K gradient's undo left 9 tiles untouched). Always upload through unit 0.
          if (texSys._activateLocation) texSys._activateLocation(0);
          else {
            gl.activeTexture(gl.TEXTURE0);
            if (texSys._activeTextureLocation !== undefined) texSys._activeTextureLocation = 0;
          }
          if (texSys._premultiplyAlpha) {
            gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
            texSys._premultiplyAlpha = false;
          }
          gl.texSubImage2D(gl.TEXTURE_2D, 0, slot.x - GUTTER, slot.y - GUTTER, PITCH, PITCH, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
          this.mips?.markDirty(page.rt.source);
          return;
        }
        if (w === TS && h === TS) {
          this.ensureUploadRig();
          if (!px) {
            this.uploadSprite!.texture = this.zeroGutterTexture();
          } else {
            this.packRectWithGutter(px, TS, TS);
            this.paddedSource!.update();
            this.uploadSprite!.texture = this.paddedTex!;
          }
          this.uploadSprite!.position.set(slot.x - GUTTER, slot.y - GUTTER);
          this.renderer.render({ container: this.uploadHolder!, target: page.rt, clear: false });
          return;
        }
      }
    }
    if (!px) {
      this.write(slot, this.zeroTexture(), ox, oy, w, h, tileW, tileH);
      return;
    }
    const tex = new Texture({ source: new BufferImageSource({ resource: px, width: w, height: h, format: 'rgba8unorm', alphaMode: 'premultiplied-alpha' }) });
    this.write(slot, tex, ox, oy, w, h, tileW, tileH);
    tex.destroy(true);
  }

  private ensurePaddedBuffers() {
    if (!this.padded) {
      this.padded = new Uint8Array(PITCH * PITCH * 4);
      this.padded32 = new Uint32Array(this.padded.buffer);
    }
  }

  private ensureUploadRig() {
    if (this.uploadHolder) return;
    this.ensurePaddedBuffers();
    this.paddedSource = new BufferImageSource({ resource: this.padded!, width: PITCH, height: PITCH, format: 'rgba8unorm', alphaMode: 'premultiplied-alpha' });
    this.paddedTex = new Texture({ source: this.paddedSource });
    this.uploadSprite = new Sprite(this.paddedTex);
    this.uploadSprite.blendMode = 'none';
    this.uploadHolder = new Container();
    this.uploadHolder.addChild(this.uploadSprite);
  }

  /** The whole slot (PITCH × PITCH) into `padded`: the tile, its edges repeated over the gutter, zeros beyond a smaller tile */
  private packRectWithGutter(px: Uint8Array, w: number, h: number) {
    const dst32 = this.padded32!;
    if (w < TS || h < TS) dst32.fill(0);
    // 32-bit copies need an aligned view (a subarray at an odd offset is copied once)
    const aligned = (px.byteOffset & 3) === 0 ? px : px.slice(0, w * h * 4);
    const src32 = new Uint32Array(aligned.buffer, aligned.byteOffset, w * h);
    for (let y = 0; y < h; y++) {
      const s = y * w;
      const d = (y + GUTTER) * PITCH;
      dst32.fill(src32[s], d, d + GUTTER);
      dst32.set(src32.subarray(s, s + w), d + GUTTER);
      dst32.fill(src32[s + w - 1], d + GUTTER + w, d + 2 * GUTTER + w);
    }
    const rowLen = w + 2 * GUTTER;
    const first = GUTTER * PITCH;
    const last = (GUTTER + h - 1) * PITCH;
    for (let k = 0; k < GUTTER; k++) {
      dst32.copyWithin(k * PITCH, first, first + rowLen);
      dst32.copyWithin((GUTTER + h + k) * PITCH, last, last + rowLen);
    }
  }

  private zeroGutterTexture(): Texture {
    this.zeroGutter ??= new Texture({
      source: new BufferImageSource({ resource: new Uint8Array(PITCH * PITCH * 4), width: PITCH, height: PITCH, format: 'rgba8unorm', alphaMode: 'premultiplied-alpha' }),
    });
    return this.zeroGutter;
  }

  /** dst becomes a copy of src, gutter included (through a scratch texture: both may share a page) */
  copy(src: Slot, dst: Slot) {
    if (this.isContextLost()) return;
    if (!this.scratch) {
      this.scratch = RenderTexture.create({ width: PITCH, height: PITCH, resolution: 1, format: this.colorDepth === 16 ? 'rgba16float' : 'rgba8unorm' });
      this.scratch.source.magFilter = 'nearest';
      this.scratch.source.minFilter = 'nearest';
      this.scratch.source.mipmapFilter = 'nearest';
      this.scratch.source.style.update();
    }
    const srcSource = this.texture(src).source;
    const prevMag = srcSource.magFilter;
    const prevMin = srcSource.minFilter;
    const prevMip = srcSource.mipmapFilter;
    const changedFilter = prevMag !== 'nearest' || prevMin !== 'nearest' || prevMip !== 'nearest';
    if (changedFilter) {
      srcSource.magFilter = 'nearest';
      srcSource.minFilter = 'nearest';
      srcSource.mipmapFilter = 'nearest';
      srcSource.style.update();
    }
    const from = this.target(src);
    const s = new Sprite(from);
    try {
      this.renderer.render({ container: s, target: this.scratch, clear: true, clearColor: [0, 0, 0, 0] }); // over transparent = exact copy
    } finally {
      s.destroy();
      from.destroy(false);
      if (changedFilter) {
        srcSource.magFilter = prevMag;
        srcSource.minFilter = prevMin;
        srcSource.mipmapFilter = prevMip;
        srcSource.style.update();
      }
    }
    const holder = new Container();
    const back = new Sprite(this.scratch);
    back.blendMode = 'none';
    holder.addChild(back);
    const to = this.target(dst);
    this.renderer.render({ container: holder, target: to, clear: false });
    to.destroy(false);
    holder.destroy({ children: true });
  }

  private zeroTexture(): Texture {
    this.zero ??= new Texture({
      source: new BufferImageSource({ resource: new Uint8Array(TS * TS * 4), width: TS, height: TS, format: 'rgba8unorm', alphaMode: 'premultiplied-alpha' }),
    });
    return this.zero;
  }

  /** Pages allocated / slots in use / warm pool metrics, for getTextureStats */
  stats() {
    let pages = 0;
    let slots = 0;
    for (const p of this.pages) {
      if (!p) continue;
      pages++;
      slots += p.used;
    }
    const slotsPerPage = this.slotsPerRow ** 2;
    const pageBytes = (PITCH * this.slotsPerRow) ** 2 * (this.colorDepth === 16 ? 8 : 4);
    const pooledPages = this.pagePool.length;
    const pooledBytes = pooledPages * pageBytes;
    const capacitySlots = pages * slotsPerPage;
    const fragmentationRatio =
      capacitySlots > 0 ? Math.round((1 - slots / capacitySlots) * 1000) / 1000 : 0;
    return {
      pages,
      slots,
      capacitySlots,
      activePages: pages,
      activeTiles: slots,
      slotsPerPage,
      fragmentation: atlasFragmentation(pages, slots, slotsPerPage),
      recentPoolHits: this.recentPoolHits,
      recentPoolMisses: this.recentPoolMisses,
      pageBytes,
      bytes: pages * pageBytes + pooledBytes,
      activeBytes: pages * pageBytes,
      pooledPages,
      pooledBytes,
      poolHits: this.poolHits,
      poolMisses: this.poolMisses,
      fragmentationRatio,
    };
  }

  public isContextLost(): boolean {
    return this.contextLost || Boolean((this.renderer as { gl?: WebGLRenderingContext }).gl?.isContextLost());
  }

  public handleContextLost(): void {
    this.contextLost = true;
    this.destroy();
  }

  destroy() {
    if (!this.isContextLost()) {
      for (const page of this.pages) page?.rt.destroy(true);
      for (const pooled of this.pagePool) pooled.rt.destroy(true);
      this.zero?.destroy(true);
      this.zeroGutter?.destroy(true);
      this.paddedTex?.destroy(true);
      this.scratch?.destroy(true);
      this.gutterScratch?.destroy(true);
    }
    try { this.uploadHolder?.destroy({ children: true }); } catch {}
    this.pages = [];
    this.pagePool = [];
    this.zero = null;
    this.zeroGutter = null;
    this.zeroGutterBytes = null;
    this.paddedHalf = undefined;
    this.padded = null;
    this.padded32 = null;
    this.paddedSource = null;
    this.paddedTex = null;
    this.uploadSprite = null;
    this.uploadHolder = null;
    this.scratch = null;
    this.gutterScratch = null;
  }
}
