import type { Renderer, Texture } from 'pixi.js';

type CopyToTexture = (source: unknown, destination: Texture, ...rest: unknown[]) => Texture;

/**
 * Blend filters (a folder set to Multiply, overlay…) copy what is underneath into a back texture.
 * Pixi's WebGL copy binds the destination with texture.bind(dest, 0), which returns early when its
 * cache already lists that texture on unit 0 and then never makes unit 0 active. If another unit is
 * active the copy goes to whatever texture sits there: GL reports INVALID_VALUE, the back texture
 * stays empty, and the folder shows its raw colours over part of the screen, shifting as the view
 * moves (放大時色偏、位置偏移). Dropping the destination from the cache first makes bind() do the
 * full activate + bind before the copy.
 */
export function installBackTextureCopyFix(renderer: Renderer): void {
  if (!('gl' in renderer)) return;
  const adaptor = (renderer.renderTarget as unknown as { adaptor?: { copyToTexture?: CopyToTexture; __backCopyFix?: true } }).adaptor;
  if (!adaptor?.copyToTexture || adaptor.__backCopyFix) return;
  const copy = adaptor.copyToTexture.bind(adaptor);
  adaptor.copyToTexture = (source, destination, ...rest) => {
    renderer.texture.unbind(destination);
    return copy(source, destination, ...rest);
  };
  adaptor.__backCopyFix = true;
}
