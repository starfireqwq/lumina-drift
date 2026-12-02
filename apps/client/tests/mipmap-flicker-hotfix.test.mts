import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MipmapView } from '../src/engine/MipmapView.ts';
import { ATLAS_MIP_LEVELS, PITCH } from '../src/engine/TileAtlas.ts';
import { LayerManager } from '../src/engine/LayerManager.ts';
import { LayerContextRecovery } from '../src/engine/LayerContextRecovery.ts';

interface MockSource {
  id: string;
  destroyed: boolean;
  pixelWidth: number;
  pixelHeight: number;
  mipLevelCount: number;
  style: { update: () => void };
  once: () => void;
  off: () => void;
}

function makeSource(id: string, side = PITCH * 4): MockSource {
  return {
    id,
    destroyed: false,
    pixelWidth: side,
    pixelHeight: side,
    mipLevelCount: 1,
    style: { update: () => {} },
    once: () => {},
    off: () => {},
  };
}

function createMipHarness(opts: { genMipCostMs: number; sharpDrawCostMs: number }) {
  let fakeNow = 10_000;
  const origNow = performance.now.bind(performance);
  performance.now = () => fakeNow;

  const texMaxLevel = new Map<string, number>();
  const glTexBySource = new Map<MockSource, { id: string }>();
  let boundSourceId = '';
  let generateMipmapCalls = 0;
  let sharpDrawCalls = 0;

  const mockGl = {
    NO_ERROR: 0,
    TEXTURE_2D: 0x0de1,
    RGBA8: 0x8058,
    RGBA: 0x1908,
    UNSIGNED_BYTE: 0x1401,
    TEXTURE0: 0x84c0,
    TEXTURE_BASE_LEVEL: 0x813c,
    TEXTURE_MAX_LEVEL: 0x813d,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    NEAREST: 0x2600,
    NEAREST_MIPMAP_NEAREST: 0x2700,
    CLAMP_TO_EDGE: 0x812f,
    LINEAR_MIPMAP_LINEAR: 0x2703,
    LINEAR: 0x2601,
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    FRAMEBUFFER: 0x8d40,
    READ_FRAMEBUFFER: 0x8ca8,
    FRAMEBUFFER_BINDING: 0x8ca6,
    READ_FRAMEBUFFER_BINDING: 0x8caa,
    SAMPLER_BINDING: 0x8919,
    COLOR_ATTACHMENT0: 0x8ce0,
    FRAMEBUFFER_COMPLETE: 0x8cd5,
    VIEWPORT: 0x0ba2,
    COLOR_WRITEMASK: 0x0c23,
    SCISSOR_TEST: 0x0c11,
    BLEND: 0x0be2,
    DEPTH_TEST: 0x0b71,
    STENCIL_TEST: 0x0b90,
    CULL_FACE: 0x0b44,
    TRIANGLES: 0x0004,
    getError: () => 0,
    isContextLost: () => false,
    activeTexture: () => {},
    createTexture: () => ({ id: 'scratch' }),
    bindTexture: (_target: number, tex: { id: string } | null) => {
      if (tex?.id && tex.id !== 'scratch') boundSourceId = tex.id;
    },
    deleteTexture: () => {},
    texImage2D: () => {},
    copyTexSubImage2D: () => {},
    texParameteri: (_target: number, pname: number, param: number) => {
      if (pname === 0x813d && boundSourceId) texMaxLevel.set(boundSourceId, param);
    },
    getTexParameter: () => 0x2601,
    generateMipmap: () => {
      generateMipmapCalls++;
      fakeNow += opts.genMipCostMs;
    },
    createShader: () => ({}),
    shaderSource: () => {},
    compileShader: () => {},
    getShaderParameter: () => true,
    deleteShader: () => {},
    createProgram: () => ({}),
    attachShader: () => {},
    linkProgram: () => {},
    getProgramParameter: () => true,
    deleteProgram: () => {},
    createVertexArray: () => ({}),
    deleteVertexArray: () => {},
    bindVertexArray: () => {},
    createFramebuffer: () => ({}),
    deleteFramebuffer: () => {},
    bindFramebuffer: () => {},
    framebufferTexture2D: () => {},
    checkFramebufferStatus: () => 0x8cd5,
    getParameter: (pname: number) => {
      if (pname === 0x0ba2) return [0, 0, 800, 600];
      if (pname === 0x0c23) return [true, true, true, true];
      return null;
    },
    isEnabled: () => false,
    enable: () => {},
    disable: () => {},
    colorMask: () => {},
    useProgram: () => {},
    getUniformLocation: () => ({}),
    uniform1i: () => {},
    uniform2i: () => {},
    uniform4f: () => {},
    viewport: () => {},
    drawArrays: () => {
      sharpDrawCalls++;
      fakeNow += opts.sharpDrawCostMs;
    },
  };

  const mockRenderer = {
    gl: mockGl,
    context: { webGLVersion: 2 },
    renderTarget: { bind: (_t: unknown) => {} },
    render: () => {},
    resetState: () => {},
    texture: {
      bindSource: (src: MockSource) => {
        boundSourceId = src.id;
      },
      getGlSource: (src: MockSource) => {
        let tex = glTexBySource.get(src);
        if (!tex) {
          tex = { id: src.id };
          glTexBySource.set(src, tex);
        }
        return {
          target: 0x0de1,
          internalFormat: 0x8058,
          format: 0x1908,
          type: 0x1401,
          texture: tex,
        };
      },
    },
  };

  const mips = new MipmapView(mockRenderer as never);
  const pages = [makeSource('page-0'), makeSource('page-1'), makeSource('page-2')];
  let stageChanges = 0;

  const manager = Object.assign(Object.create(LayerManager.prototype) as LayerManager, {
    mips,
    atlas: {
      pageTextures: () => pages.map((source) => ({ source })),
    },
    layersMap: new Map(),
    previewContainer: { visible: false },
    magFilter: 'linear',
    lastInteractionAt: -Infinity,
    lastLocalDrawAt: -Infinity,
    visiblePages: new Set<number>(),
    refreshSparsePreviews: () => {},
    refreshSparseMaskSamples: () => {},
    refreshViewGroupSamples: () => {},
    updateAdjustmentScopes: () => false,
    syncStackCache: () => {},
    deactivateStackCache: () => {},
    onStageChange: () => { stageChanges++; },
    contextRecovery: new LayerContextRecovery(),
    sandwichCache: {
      isNavigationDraftActiveRaw: () => false,
      isNavigationDraftActive: () => false,
    },
    renderer: mockRenderer,
    sharpMipTimer: null,
  });

  const cleanup = () => {
    const timer = (manager as unknown as { sharpMipTimer?: ReturnType<typeof setTimeout> | null }).sharpMipTimer;
    if (timer) clearTimeout(timer);
    mips.destroy();
    performance.now = origNow;
  };

  return {
    manager,
    mips,
    pages,
    mockRenderer,
    texMaxLevel,
    getNow: () => fakeNow,
    advanceNow: (ms: number) => { fakeNow += ms; },
    getStats: () => ({ generateMipmapCalls, sharpDrawCalls, stageChanges }),
    cleanup,
  };
}

test('Phase 5.5: fast-mip drawing never leaves dirty atlas pages clamped at TEXTURE_MAX_LEVEL=0 after >4ms', () => {
  // Simulates Android 4x4 multi-page atlas where generating mipmaps on page-0 takes 6ms (> 4ms budget).
  const h = createMipHarness({ genMipCostMs: 6, sharpDrawCostMs: 12 });
  try {
    // Initial zoomed-out frame initializes mip chains on all 3 pages.
    h.manager.markInteractive();
    h.manager.prepareView(0.23);
    for (const p of h.pages) {
      assert.equal(h.texMaxLevel.get(p.id), ATLAS_MIP_LEVELS - 1, `${p.id} should have mipmaps enabled initially`);
    }

    // Stroke touches all 3 atlas pages; flush() clamps dirty pages to TEXTURE_MAX_LEVEL = 0.
    for (const p of h.pages) h.mips.markDirty(p as never);
    h.mockRenderer.render();
    for (const p of h.pages) {
      assert.equal(h.texMaxLevel.get(p.id), 0, `${p.id} is clamped to level 0 after flush`);
    }

    // Next active drawing frame: prepareView() must restore mipmaps on ALL dirty visible pages
    // so none render with level-0 thin-line aliasing flicker.
    h.manager.markInteractive();
    h.manager.prepareView(0.23);
    for (const p of h.pages) {
      assert.equal(
        h.texMaxLevel.get(p.id),
        ATLAS_MIP_LEVELS - 1,
        `${p.id} must not stay clamped to TEXTURE_MAX_LEVEL=0 during active drawing`
      );
    }
  } finally {
    h.cleanup();
  }
});

test('Phase 5.5: idle sharp-mip upgrade never starves dirty/disabled atlas pages at TEXTURE_MAX_LEVEL=0', () => {
  // Simulates the 180ms post-stroke sharp-mip pass: page-0 only needs sharp upgrade (already has fast mips),
  // while page-1 and page-2 were dirtied & flushed to TEXTURE_MAX_LEVEL=0.
  const h = createMipHarness({ genMipCostMs: 1, sharpDrawCostMs: 10 });
  try {
    // Warm all 3 pages with fast mipmaps while drawing.
    h.manager.markInteractive();
    h.manager.prepareView(0.23);
    for (const p of h.pages) {
      assert.equal(h.texMaxLevel.get(p.id), ATLAS_MIP_LEVELS - 1);
    }

    // Final dabs dirty page-1 and page-2; flush() clamps them to level 0.
    h.mips.markDirty(h.pages[1] as never);
    h.mips.markDirty(h.pages[2] as never);
    h.mockRenderer.render();
    assert.equal(h.texMaxLevel.get('page-0'), ATLAS_MIP_LEVELS - 1);
    assert.equal(h.texMaxLevel.get('page-1'), 0);
    assert.equal(h.texMaxLevel.get('page-2'), 0);

    // Pause > 180ms so fastMip flips to false (sharp upgrade triggers).
    h.advanceNow(300);
    h.manager.prepareView(0.23);

    // Even though sharp upgrade exceeds the 4ms budget on page-0 and defers remaining sharp upgrades
    // to subsequent frames, page-1 and page-2 MUST already have valid fast mipmaps enabled on this frame!
    for (const p of h.pages) {
      assert.equal(
        h.texMaxLevel.get(p.id),
        ATLAS_MIP_LEVELS - 1,
        `${p.id} must not be starved at TEXTURE_MAX_LEVEL=0 while page-0 upgrades to sharp mips`
      );
    }
    assert.ok(h.getStats().stageChanges >= 1, 'remaining sharp upgrades should still schedule the next frame');

    // Subsequent idle frames finish upgrading every page to sharp mips.
    h.manager.prepareView(0.23);
    h.manager.prepareView(0.23);
    assert.equal(
      h.getStats().sharpDrawCalls,
      h.pages.length * (ATLAS_MIP_LEVELS - 1),
      'all 3 pages should complete sharp mip upgrade across idle frames'
    );
  } finally {
    h.cleanup();
  }
});
