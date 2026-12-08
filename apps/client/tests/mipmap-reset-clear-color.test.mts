import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MipmapView } from '../src/engine/MipmapView.ts';

/**
 * Pixi's renderer.resetState() marks its clear-color cache as transparent without calling
 * gl.clearColor. A later transparent clear (the stack cache bake) then skipped gl.clearColor and
 * cleared with whatever GL still held: the workspace gray of the last screen clear, which covered
 * the paper while zooming. MipmapView must leave GL agreeing with that cache.
 */
function fixture(boundFramebuffer: object | null) {
  const GRAY = [0.33, 0.33, 0.35, 1];
  const state = { clearColor: [...GRAY], pixiCache: [...GRAY], resets: 0 };
  const noop = () => {};
  const object = () => ({});
  const gl = {
    NO_ERROR: 0,
    TEXTURE_2D: 0x0de1,
    TEXTURE_MAX_LEVEL: 0x813d,
    FRAMEBUFFER: 0x8d40,
    READ_FRAMEBUFFER: 0x8ca8,
    FRAMEBUFFER_BINDING: 0x8ca6,
    READ_FRAMEBUFFER_BINDING: 0x8caa,
    FRAMEBUFFER_COMPLETE: 0x8cd5,
    getError: () => 0,
    generateMipmap: noop,
    drawArrays: noop,
    texParameteri: noop,
    getParameter: (name: number) =>
      name === gl.FRAMEBUFFER_BINDING || name === gl.READ_FRAMEBUFFER_BINDING ? boundFramebuffer : null,
    getTexParameter: () => 0,
    isEnabled: () => false,
    checkFramebufferStatus: (): number => gl.FRAMEBUFFER_COMPLETE,
    clearColor: (r: number, g: number, b: number, a: number) => { state.clearColor = [r, g, b, a]; },
    bindFramebuffer: noop,
    framebufferTexture2D: noop,
    activeTexture: noop,
    bindTexture: noop,
    texImage2D: noop,
    copyTexSubImage2D: noop,
    createTexture: object,
    createProgram: object,
    createShader: object,
    createVertexArray: object,
    createFramebuffer: object,
    shaderSource: noop,
    compileShader: noop,
    getShaderParameter: () => true,
    deleteShader: noop,
    attachShader: noop,
    linkProgram: noop,
    getProgramParameter: () => true,
    getUniformLocation: () => null,
    useProgram: noop,
    bindVertexArray: noop,
    uniform1i: noop,
    uniform2i: noop,
    uniform4f: noop,
    viewport: noop,
    colorMask: noop,
  };
  const renderer = {
    gl,
    context: { webGLVersion: 2 },
    renderTarget: { bind: noop },
    render: noop,
    // Same as Pixi 8.22 GlRenderTargetAdaptor.resetState: the cache now claims "transparent"
    resetState: () => { state.resets++; state.pixiCache = [0, 0, 0, 0]; },
    texture: {
      bindSource: noop,
      getGlSource: ({ texture, internalFormat }: { texture: object; internalFormat: number }) => ({
        texture, target: gl.TEXTURE_2D, internalFormat, format: 0x1908, type: 0x1401,
      }),
    },
  };
  const tile = {
    internalFormat: 0x8058, texture: {}, destroyed: false, pixelWidth: 64, pixelHeight: 64, mipLevelCount: 1,
    style: { update() {} }, once() {}, off() {},
  };
  return { renderer, state, tile };
}

test('hardware mips with a framebuffer bound leave GL clear color matching Pixi after resetState', () => {
  const { renderer, state, tile } = fixture({});
  new MipmapView(renderer as never).ensure(tile as never, 2, 0, true);
  assert.ok(state.resets > 0, 'resetState ran');
  assert.deepEqual(state.clearColor, state.pixiCache);
});

test('sharp mips leave GL clear color matching Pixi after resetState', () => {
  const { renderer, state, tile } = fixture(null);
  new MipmapView(renderer as never).ensure(tile as never, 2);
  assert.ok(state.resets > 0, 'resetState ran');
  assert.deepEqual(state.clearColor, state.pixiCache);
});
