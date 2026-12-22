import { Container, Graphics, Sprite, type Filter, type RenderTexture } from 'pixi.js';

export interface PageOnionLook { prevColor: string; nextColor: string; opacity: number; plain: boolean }

/** What lies around the current page: the facing page beside it, its neighbours shining through it */
export interface PageSurroundings {
  side: { id: string; at: 'left' | 'right' } | null;
  prev: string | null;
  next: string | null;
  look: PageOnionLook;
  paper: string | null;
}

export interface PagePictureHost {
  width: number;
  height: number;
  /** Longest side a picture may have on this device */
  maxSide: number;
  /** Screen pixels one canvas pixel covers now */
  scale(): number;
  /** Changes whenever the page would look different (null = no such page) */
  signature(pageId: string, withShared: boolean): string | null;
  /** Gets the page's pixels ready away from the screen; true when they are */
  prepare(pageId: string): boolean;
  render(pageId: string, withShared: boolean, width: number, height: number): RenderTexture | null;
  /** Nobody is drawing, moving or playing anything */
  idle(): boolean;
  onionFilter(color: number): Filter;
  changed(): void;
}

interface Picture { texture: RenderTexture; signature: string; usedAt: number }

const KEEP = 5;
const CHECK_MS = 300;

/** Picture size for the current zoom: steps of two, so zooming does not redraw it all the time */
export function pagePictureSize(width: number, height: number, scale: number, maxSide: number): { width: number; height: number } {
  const longest = Math.max(width, height);
  const limit = Math.min(longest, maxSide);
  let side = 256;
  while (side < longest * scale && side < limit) side *= 2;
  const k = Math.min(side, limit) / longest;
  return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)) };
}

/** Small pictures of the pages around the current one, redrawn while nobody is working */
export class PagePictures {
  public readonly container = new Container();
  private readonly pictures = new Map<string, Picture>();
  private readonly paper = new Graphics();
  private readonly side = new Sprite();
  private readonly prev = new Sprite();
  private readonly next = new Sprite();
  private around: PageSurroundings | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly host: PagePictureHost) {
    this.container.label = 'atelier-page-pictures';
    this.container.eventMode = 'none';
    this.container.addChild(this.paper, this.side, this.prev, this.next);
    this.container.visible = false;
  }

  public show(around: PageSurroundings | null): void {
    this.around = around && (around.side || around.prev || around.next) ? around : null;
    if (this.around && this.timer === null) this.timer = setInterval(() => this.refresh(), CHECK_MS);
    if (!this.around && this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
      this.clear();
    }
    this.place();
  }

  /** Draws the page now (the one being left is still loaded, so the next view has it at once) */
  public capture(pageId: string): void {
    if (this.around) for (const withShared of [true, false]) this.draw(pageId, withShared);
  }

  public destroy(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    this.around = null;
    this.container.destroy({ children: true });
    for (const picture of this.pictures.values()) picture.texture.destroy(true);
    this.pictures.clear();
  }

  private clear() {
    for (const sprite of [this.side, this.prev, this.next]) sprite.visible = false;
    for (const picture of this.pictures.values()) picture.texture.destroy(true);
    this.pictures.clear();
  }

  private wanted(): Array<{ id: string; withShared: boolean }> {
    const a = this.around;
    if (!a) return [];
    return [
      ...(a.side ? [{ id: a.side.id, withShared: true }] : []),
      ...(a.prev ? [{ id: a.prev, withShared: false }] : []),
      ...(a.next ? [{ id: a.next, withShared: false }] : []),
    ];
  }

  private wantedSignature(id: string, withShared: boolean): string | null {
    const signature = this.host.signature(id, withShared);
    if (signature === null) return null;
    const size = pagePictureSize(this.host.width, this.host.height, this.host.scale(), this.host.maxSide);
    return `${size.width}x${size.height}|${signature}`;
  }

  /** One out-of-date picture at a time, so a pause never adds up */
  private refresh() {
    for (const { id, withShared } of this.wanted()) {
      const signature = this.wantedSignature(id, withShared);
      if (signature === null || this.pictures.get(`${withShared}:${id}`)?.signature === signature) continue;
      if (!this.host.idle() || !this.host.prepare(id)) return;
      if (this.draw(id, withShared)) this.place();
      return;
    }
  }

  private draw(id: string, withShared: boolean): boolean {
    const key = `${withShared}:${id}`;
    const signature = this.wantedSignature(id, withShared);
    if (signature === null) return false;
    const old = this.pictures.get(key);
    if (old?.signature === signature) return true;
    const size = pagePictureSize(this.host.width, this.host.height, this.host.scale(), this.host.maxSide);
    const texture = this.host.render(id, withShared, size.width, size.height);
    if (!texture) return false;
    this.pictures.set(key, { texture, signature, usedAt: performance.now() });
    if (old) {
      for (const sprite of [this.side, this.prev, this.next]) if (sprite.texture === old.texture) sprite.texture = texture;
      old.texture.destroy(true);
    }
    return true;
  }

  private place() {
    const a = this.around;
    this.container.visible = Boolean(a);
    this.paper.visible = false;
    const put = (sprite: Sprite, id: string | null, withShared: boolean, x: number) => {
      const picture = id ? this.pictures.get(`${withShared}:${id}`) : undefined;
      sprite.visible = Boolean(picture);
      if (!picture) return;
      picture.usedAt = performance.now();
      sprite.texture = picture.texture;
      sprite.position.set(x, 0);
      sprite.setSize(this.host.width, this.host.height);
    };
    if (a) {
      const x = a.side?.at === 'left' ? -this.host.width : this.host.width;
      if (a.side && a.paper) {
        this.paper.clear().rect(x, 0, this.host.width, this.host.height).fill(a.paper);
        // The fold between the two pages
        const fold = this.host.width / 400;
        this.paper.rect(x < 0 ? -fold : x, 0, fold, this.host.height).fill({ color: 0x000000, alpha: 0.18 });
        this.paper.visible = true;
      }
      put(this.side, a.side?.id ?? null, true, x);
      put(this.prev, a.prev, false, 0);
      put(this.next, a.next, false, 0);
      for (const [sprite, color] of [[this.prev, a.look.prevColor], [this.next, a.look.nextColor]] as const) {
        sprite.alpha = a.look.opacity;
        const filter = a.look.plain ? null : this.host.onionFilter(Number.parseInt(color.replace('#', ''), 16) || 0);
        if (!filter) sprite.filters = [];
        else if (sprite.filters?.[0] !== filter) sprite.filters = [filter];
      }
    }
    this.trim();
    this.host.changed();
  }

  private trim() {
    const keep = new Set(this.wanted().map(({ id, withShared }) => `${withShared}:${id}`));
    const spare = [...this.pictures].filter(([key]) => !keep.has(key)).sort((x, y) => x[1].usedAt - y[1].usedAt);
    for (const [key, picture] of spare.slice(0, Math.max(0, this.pictures.size - KEEP))) {
      picture.texture.destroy(true);
      this.pictures.delete(key);
    }
  }
}
