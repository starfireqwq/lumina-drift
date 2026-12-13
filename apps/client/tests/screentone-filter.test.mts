import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Matrix, type Container, type FilterSystem, type RenderSurface, type Sprite, type Texture } from 'pixi.js';
import {
  createScreentoneFilter,
  resolveCanvasWorldTransform,
  ScreentoneFilter,
} from '../src/engine/layerManager/blendFilters.ts';

let hadDocument = false;
before(() => {
  hadDocument = 'document' in globalThis;
  if (!hadDocument) {
    (globalThis as Record<string, unknown>).document = {
      createElement: () => ({ getContext: () => null }),
    };
  }
});
after(() => {
  if (!hadDocument) {
    delete (globalThis as Record<string, unknown>).document;
  }
});

function makeMockFilterManager(
  inputWidth: number,
  inputHeight: number,
  boundsMinX: number,
  boundsMinY: number,
  globalWorldTransform?: Matrix,
) {
  let applied = 0;
  const manager = {
    renderer: globalWorldTransform
      ? { globalUniforms: { globalUniformData: { worldTransformMatrix: globalWorldTransform } } }
      : {},
    calculateSpriteMatrix(outputMatrix: Matrix, sprite: Sprite) {
      outputMatrix.set(inputWidth, 0, 0, inputHeight, boundsMinX, boundsMinY);
      const wt = sprite.worldTransform.clone();
      wt.invert();
      outputMatrix.prepend(wt);
      outputMatrix.scale(1 / sprite.texture.orig.width, 1 / sprite.texture.orig.height);
      outputMatrix.translate(sprite.anchor.x, sprite.anchor.y);
      return outputMatrix;
    },
    applyFilter() {
      applied++;
    },
  };
  return {
    manager: manager as unknown as FilterSystem,
    get applied() {
      return applied;
    },
  };
}

function assertNear(actual: number, expected: number, eps = 1e-3, msg?: string) {
  assert.ok(
    Math.abs(actual - expected) <= eps,
    `${msg ?? 'expected near'}: got ${actual}, expected ${expected} (diff ${Math.abs(actual - expected)})`,
  );
}

test('ScreentoneFilter maps filter UV to exact isotropic canvas coordinates across zoom, pan, rotation, flip, and pool sizes', () => {
  const canvasW = 6000;
  const canvasH = 8500;
  const worldTransform = new Matrix();
  const rootGroup = { worldTransform: new Matrix(), renderGroupParent: null };
  const refContainer = {
    worldTransform,
    renderGroup: null,
    parentRenderGroup: rootGroup,
  } as unknown as Container;

  const filter = createScreentoneFilter(40, Math.PI / 4, 1.0, canvasW, canvasH, refContainer);
  assert.ok(filter instanceof ScreentoneFilter);
  assert.equal(filter.resolution, 'inherit');

  const scenarios = [
    { name: 'zoomed-out portrait in landscape pool', zoom: 0.12, tx: 240, ty: 18, rot: 0, flipX: 1, poolW: 2048, poolH: 1024, minX: 240, minY: 18 },
    { name: 'zoomed-in 250% panned with 1024x1024 pool', zoom: 2.5, tx: -3120, ty: -4890, rot: 0, flipX: 1, poolW: 1024, poolH: 1024, minX: 0, minY: 0 },
    { name: 'rotated 37deg + flipped horizontally', zoom: 0.85, tx: 710, ty: -420, rot: (37 * Math.PI) / 180, flipX: -1, poolW: 2048, poolH: 2048, minX: 64, minY: 32 },
  ];

  const sampleCanvasPoints = [
    { x: 1200, y: 2400 },
    { x: 3000, y: 4250 },
    { x: 4850, y: 7100 },
  ];

  for (const s of scenarios) {
    worldTransform.identity().scale(s.flipX * s.zoom, s.zoom).rotate(s.rot).translate(s.tx, s.ty);
    const mock = makeMockFilterManager(s.poolW, s.poolH, s.minX, s.minY, rootGroup.worldTransform);
    const input = { source: { width: s.poolW, height: s.poolH } } as unknown as Texture;

    filter.apply(mock.manager, input, {} as RenderSurface, false);
    assert.equal(mock.applied, 1, s.name);

    const canvasMatrix = filter.resources.screentoneUniforms.uniforms.uCanvasMatrix as Matrix;

    // Each canvas point projected to screen -> filter UV must map back to the exact same canvas pixel
    for (const pt of sampleCanvasPoints) {
      const screen = worldTransform.apply(pt);
      const u = (screen.x - s.minX) / s.poolW;
      const v = (screen.y - s.minY) / s.poolH;
      const mapped = canvasMatrix.apply({ x: u, y: v });
      assertNear(mapped.x, pt.x, 1e-2, `${s.name} x for (${pt.x},${pt.y})`);
      assertNear(mapped.y, pt.y, 1e-2, `${s.name} y for (${pt.x},${pt.y})`);
    }

    // Verify circularity: a 10-screen-pixel step along +X and +Y must span identical distances in canvas pixels
    const originUv = { x: 0.3, y: 0.4 };
    const p0 = canvasMatrix.apply(originUv);
    const px = canvasMatrix.apply({ x: originUv.x + 10 / s.poolW, y: originUv.y });
    const py = canvasMatrix.apply({ x: originUv.x, y: originUv.y + 10 / s.poolH });
    const dx = Math.hypot(px.x - p0.x, px.y - p0.y);
    const dy = Math.hypot(py.x - p0.x, py.y - p0.y);
    assertNear(dx / dy, 1.0, 1e-4, `${s.name} circularity ratio`);
    assertNear(dx, 10 / s.zoom, 1e-3, `${s.name} screen-to-canvas step matches 1/zoom`);
  }

  filter.destroy();
});

test('resolveCanvasWorldTransform handles offscreen render transform overrides (sandwich cache / navigator / tiled composite)', () => {
  const identityRoot = { worldTransform: new Matrix(), renderGroupParent: null };
  const refContainer = {
    worldTransform: new Matrix(),
    renderGroup: identityRoot,
    parentRenderGroup: null,
  } as unknown as Container;

  // Offscreen render passes an explicit transform that differs from rootGroup.worldTransform
  const offscreenTransform = new Matrix().translate(-1024, -512).scale(0.5, 0.5);
  const resolved = resolveCanvasWorldTransform(refContainer, offscreenTransform);
  const screenPt = offscreenTransform.apply({ x: 2500, y: 1800 });
  const backPt = resolved.clone().invert().apply(screenPt);
  assertNear(backPt.x, 2500, 1e-3);
  assertNear(backPt.y, 1800, 1e-3);

  // Normal viewport render: globalWorldTransform is the same object as rootGroup.worldTransform (must not double-apply)
  const stageWorld = new Matrix().translate(50, 25);
  const stageRoot = { worldTransform: stageWorld, renderGroupParent: null };
  const viewContainer = {
    worldTransform: new Matrix().scale(2, 2).translate(100, 80).prepend(stageWorld),
    renderGroup: null,
    parentRenderGroup: stageRoot,
  } as unknown as Container;
  const normalResolved = resolveCanvasWorldTransform(viewContainer, stageWorld);
  assertNear(normalResolved.a, viewContainer.worldTransform.a, 1e-6);
  assertNear(normalResolved.tx, viewContainer.worldTransform.tx, 1e-6);
  // Nested RenderGroup (like viewport.canvasContainer inside stage): active parentRenderGroup's worldTransform
  // equals globalWorldTransform even though stage.worldTransform is identity — must NOT double-apply zoom/pan!
  const stageIdentity = { worldTransform: new Matrix(), renderGroupParent: null };
  const nestedViewportWorld = new Matrix().scale(0.5, 0.5).translate(-1200, -1800);
  const nestedViewportGroup = { worldTransform: nestedViewportWorld, renderGroupParent: stageIdentity };
  const nestedLayersContainer = {
    worldTransform: nestedViewportWorld.clone(),
    renderGroup: null,
    parentRenderGroup: nestedViewportGroup,
  } as unknown as Container;
  const nestedResolved = resolveCanvasWorldTransform(nestedLayersContainer, nestedViewportWorld.clone());
  assertNear(nestedResolved.a, 0.5, 1e-6);
  assertNear(nestedResolved.d, 0.5, 1e-6);
  assertNear(nestedResolved.tx, -1200, 1e-4);
  assertNear(nestedResolved.ty, -1800, 1e-4);
});

test('ScreentoneFilter.setParams updates uniforms live and shader follows GLSL ES 3.00 & premultiplied invariants', () => {
  const filter = createScreentoneFilter(40, Math.PI / 4, 1.0, 6000, 8500);
  const uniforms = filter.resources.screentoneUniforms.uniforms;
  assert.equal(uniforms.uDensity, 40);
  assertNear(uniforms.uAngle as number, Math.PI / 4, 1e-6);
  assert.equal(uniforms.uDotScale, 1.0);

  filter.setParams(72, Math.PI / 6, 1.3, 4000, 3000);
  assert.equal(uniforms.uDensity, 72);
  assertNear(uniforms.uAngle as number, Math.PI / 6, 1e-6);
  assertNear(uniforms.uDotScale as number, 1.3, 1e-6);
  assert.deepEqual(Array.from(uniforms.uResolution as Float32Array), [4000, 3000]);

  const frag = filter.glProgram.fragment;
  const derivPos = frag.indexOf('dFdx(gridPos)');
  const firstReturnPos = frag.indexOf('return;');
  assert.ok(derivPos > 0 && firstReturnPos > derivPos, 'dFdx/dFdy must run in uniform control flow before early returns');
  assert.ok(frag.includes('1.0 - smoothstep(dotRadius - edgeSmooth, dotRadius + edgeSmooth, dist)'), 'smoothstep edges must be strictly ascending');
  assert.ok(frag.includes('finalColor = sampleCol * dotAlpha;'), 'output must preserve premultiplied alpha');
  assert.ok(frag.includes('vCanvasCoord'), 'fragment shader must evaluate grid in canvas pixel coordinates');

  filter.destroy();
});
