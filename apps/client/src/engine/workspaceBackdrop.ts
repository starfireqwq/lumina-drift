import { Sprite, Texture } from 'pixi.js';
import { coverView, workspacePicture } from '../theme/workspacePicture';

/** Draws the custom theme's picture behind the canvas, as part of the same frame */
export class WorkspaceBackdrop {
  readonly sprite = new Sprite(Texture.EMPTY);
  private shown: HTMLCanvasElement | null = null;

  constructor() {
    this.sprite.visible = false;
    this.sprite.eventMode = 'none';
  }

  /** Before each frame; cheap when nothing changed */
  update(viewW: number, viewH: number) {
    const picture = document.documentElement.dataset.theme === 'custom' ? workspacePicture.get() : null;
    this.sprite.visible = Boolean(picture);
    if (!picture) return;
    if (this.shown !== picture.shown) {
      this.release();
      this.shown = picture.shown;
      this.sprite.texture = Texture.from(picture.shown, true);
    }
    const at = coverView(viewW, viewH, picture.shown.width, picture.shown.height, picture.placement);
    this.sprite.scale.set(at.scale);
    this.sprite.position.set(at.left, at.top);
    this.sprite.alpha = 1 - picture.placement.fade; // fades into the theme's own background
  }

  private release() {
    if (!this.shown) return;
    const old = this.sprite.texture;
    this.sprite.texture = Texture.EMPTY;
    old.destroy(true);
    this.shown = null;
  }

  destroy() {
    this.release();
    this.sprite.destroy();
  }
}
