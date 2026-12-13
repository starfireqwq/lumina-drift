import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MipmapView } from '../src/engine/MipmapView.ts';

function source(internalFormat = 0x8058) {
  return {
    internalFormat,
    texture: {},
    destroyed: false,
    pixelWidth: 64,
    pixelHeight: 64,
    mipLevelCount: 1,
    style: { update() {} },
    once() {},
    off() {},
  };
}

function fixture() {
  const calls = { getError: 0, hardware: 0, sharp: 0, fboCheck: 0, getTexParam: 0 };
  let failHardware = false;
  let pendingError = 0;
  let maxLevel: number | undefined;
  const noop = () => {};
  const object = () => ({});
  const gl = {
    NO_ERROR: 0,
    TEXTURE_2D: 0x0de1,
    TEXTURE_MAX_LEVEL: 0x813d,
    FRAMEBUFFER_COMPLETE: 0x8cd5,
    getError() {
      calls.getError++;
      const error = pendingError;
      pendingError = 0;
      return error;
    },
    generateMipmap() {
      calls.hardware++;
      if (failHardware) pendingError = 0x0502;
    },
    drawArrays() { calls.sharp++; },
    texParameteri(_target: number, name: number, value: number) {
      if (name === gl.TEXTURE_MAX_LEVEL) maxLevel = value;
    },
    getParameter: () => null,
    getTexParameter: () => { calls.getTexParam++; return 0; },
    isEnabled: () => false,
    checkFramebufferStatus: (): number => { calls.fboCheck++; return gl.FRAMEBUFFER_COMPLETE; },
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
    texture: {
      bindSource: noop,
      getGlSource: ({ texture, internalFormat }: ReturnType<typeof source>) => ({
        texture, target: gl.TEXTURE_2D, internalFormat, format: 0x1908, type: 0x1401,
      }),
    },
  };
  return {
    renderer,
    calls,
    maxLevel: () => maxLevel,
    failHardware: (fail: boolean) => { failHardware = fail; },
  };
}

test('hardware and sharp mips verify each format once per GL context lifetime', () => {
  const { renderer, calls } = fixture();
  const view = new MipmapView(renderer as never);
  const tile = source() as never;

  view.ensure(tile, 2, 0, true);
  assert.equal(calls.getError, 2);
  view.markDirty(tile);
  view.ensure(tile, 2, 0, true);
  assert.equal(calls.hardware, 2);
  assert.equal(calls.getError, 2);

  view.ensure(tile, 2);
  const sharpValidationCalls = calls.getError;
  assert.ok(sharpValidationCalls > 2);
  view.markDirty(tile);
  view.ensure(tile, 2);
  assert.equal(calls.sharp, 2);
  assert.equal(calls.hardware, 2);
  assert.equal(calls.getError, sharpValidationCalls);

  view.ensure(source(0x8c43) as never, 2, 0, true);
  assert.equal(calls.getError, sharpValidationCalls + 2);
  const beforeRestore = calls.getError;

  view.handleContextLost();
  // Recovery constructs a fresh view, even if the restored renderer reuses the GL object.
  const restoredView = new MipmapView(renderer as never);
  restoredView.ensure(source() as never, 2, 0, true);
  assert.equal(calls.getError, beforeRestore + 2);
  restoredView.ensure(source() as never, 2);
  assert.ok(calls.getError > beforeRestore + 2);
});

test('a failed initial hardware build clamps to level 0 and is validated again', () => {
  const { renderer, calls, failHardware, maxLevel } = fixture();
  const view = new MipmapView(renderer as never);
  const tile = source() as never;

  failHardware(true);
  view.ensure(tile, 2, 0, true);
  assert.equal(maxLevel(), 0);
  assert.equal(view.hasReadyMips(tile), false);

  failHardware(false);
  view.ensure(tile, 2, 0, true);
  assert.equal(maxLevel(), 1);
  assert.equal(view.hasReadyMips(tile), true);
  assert.equal(calls.getError, 4);
});

test('sharp mips cache scratch FBO completeness and avoid gl.getTexParameter round-trips', () => {
  const { renderer, calls } = fixture();
  const view = new MipmapView(renderer as never);
  const tile = source() as never;

  view.ensure(tile, 2);
  assert.equal(calls.sharp, 1);
  assert.equal(calls.fboCheck, 1);
  assert.equal(calls.getTexParam, 0);

  view.markDirty(tile);
  view.ensure(tile, 2);
  assert.equal(calls.sharp, 2);
  assert.equal(calls.fboCheck, 1, 'unchanged scratch FBO should not re-run checkFramebufferStatus');
  assert.equal(calls.getTexParam, 0, 'filters should be restored from source.style without GPU readback');
});
