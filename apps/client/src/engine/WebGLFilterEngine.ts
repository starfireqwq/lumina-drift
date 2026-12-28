import { Renderer, RenderTexture } from 'pixi.js';
import {
  applyChromaticAberration,
  applyColorCurves16, applyGaussianBlur16, applyHsvAdjust16,
  bytesLEToRgba16, rgba16ToBytesLE, compressTileBuffer, getTileBoundsForMode,
  applyColorCurves,
  applyGaussianBlur,
  applyGradientMap,
  applyHalftoneDot,
  applyHsvAdjust,
  applyNoiseGrain,
  applyTwirlDistortion,
  ColorCurvesOptions,
  GradientPresetName,
  GradientStop,
  TileData,
} from '@atelier/shared';
import { TileEngine } from './TileEngine';
import { gpuGaussianBlur16 } from './gpuGaussian';

export interface FilterRunResult {
  dirtyTiles: TileData[];
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
  filterType: string;
}

export class WebGLFilterEngine {
  private renderer: Renderer;
  private tileEngine: TileEngine;
  private canvasWidth: number;
  private canvasHeight: number;

  constructor(
    renderer: Renderer,
    tileEngine: TileEngine,
    canvasWidth: number = 2048,
    canvasHeight: number = 2048
  ) {
    this.renderer = renderer;
    this.tileEngine = tileEngine;
    this.canvasWidth = canvasWidth;
    this.canvasHeight = canvasHeight;
  }

  public setDimensions(width: number, height: number) {
    this.canvasWidth = width;
    this.canvasHeight = height;
  }

  /**
   * Helper to extract full pixel buffer from target RenderTexture
   */
  private extractPixels(targetRT: RenderTexture): Uint8Array {
    return this.tileEngine.readRegion(targetRT, 0, 0, this.canvasWidth, this.canvasHeight);
  }

  private is16BitTarget(targetRT: RenderTexture) {
    return targetRT.source?.format === 'rgba16float';
  }

  private extractPixels16(targetRT: RenderTexture): Uint16Array {
    const bytes = this.tileEngine.readRegion16(targetRT, 0, 0, this.canvasWidth, this.canvasHeight);
    if (bytes.length !== this.canvasWidth * this.canvasHeight * 8) throw new Error('Incomplete RGBA16 readback');
    return bytesLEToRgba16(bytes);
  }

  private writePixels16(targetRT: RenderTexture, pixels: Uint16Array, filterType: string,
    bounds = { minX: 0, minY: 0, maxX: this.canvasWidth, maxY: this.canvasHeight }): FilterRunResult {
    const engine = this.tileEngine;
    const coords = engine.getDirtyTilesForBounds(bounds.minX, bounds.minY, bounds.maxX, bounds.maxY);
    const dirtyTiles = coords.map(({ col, row }): TileData => {
      const { x, y, width, height } = getTileBoundsForMode(col, row, engine.tileSize,
        this.canvasWidth, this.canvasHeight, engine.infiniteMode);
      const tile = new Uint16Array(width * height * 4);
      const start = Math.max(0, x), end = Math.min(this.canvasWidth, x + width);
      for (let sy = Math.max(y, 0); sy < Math.min(y + height, this.canvasHeight) && start < end; sy++) {
        const offset = sy * this.canvasWidth;
        tile.set(pixels.subarray((offset + start) * 4, (offset + end) * 4), ((sy - y) * width + start - x) * 4);
      }
      const packed = compressTileBuffer(rgba16ToBytesLE(tile), 'lz4');
      return { col, row, width, height, bitDepth: 16, ...packed, byteLength: packed.data.byteLength };
    });
    engine.applyTileBatch(targetRT, dirtyTiles);
    return { dirtyTiles, bounds, filterType };
  }

  /**
   * Applies Gaussian Blur to target layer RenderTexture
   * Synchronizes dirty tiles through TileEngine
   */
  public applyGaussianBlur(
    targetRT: RenderTexture,
    radius: number = 8,
    selectionMask?: Uint8Array | null,
    targetBounds?: { minX: number; minY: number; maxX: number; maxY: number }
  ): FilterRunResult {
    if (this.is16BitTarget(targetRT)) {
      const pixels = this.extractPixels16(targetRT);
      const width = this.canvasWidth, height = this.canvasHeight;
      const gpu = selectionMask ? null : gpuGaussianBlur16(pixels, width, height, radius);
      return this.writePixels16(targetRT, gpu ?? applyGaussianBlur16({ pixels, width, height, selectionMask }, radius),
        'GAUSSIAN_BLUR', targetBounds);
    }
    const rawPixels = this.extractPixels(targetRT);

    const filtered = applyGaussianBlur(
      {
        pixels: rawPixels,
        width: this.canvasWidth,
        height: this.canvasHeight,
        selectionMask,
      },
      radius
    );

    // Determine dirty region bounds
    const bounds = targetBounds || {
      minX: 0,
      minY: 0,
      maxX: this.canvasWidth,
      maxY: this.canvasHeight,
    };

    // Calculate dirty tiles touched by the filter
    const coords = this.tileEngine.getDirtyTilesForBounds(
      bounds.minX,
      bounds.minY,
      bounds.maxX,
      bounds.maxY
    );

    // Extract updated tiles with LZ4 compression
    const dirtyTiles = this.tileEngine.extractMultipleTilesFromBuffer(filtered, coords, 'lz4');

    // Apply back into target RenderTexture
    this.tileEngine.applyTileBatch(targetRT, dirtyTiles);

    return {
      dirtyTiles,
      bounds,
      filterType: 'GAUSSIAN_BLUR',
    };
  }

  /**
   * Applies Twirl / Vortex Distortion
   */
  public applyTwirl(
    targetRT: RenderTexture,
    centerX: number,
    centerY: number,
    radius: number,
    angleRad: number,
    selectionMask?: Uint8Array | null
  ): FilterRunResult {
    const rawPixels = this.extractPixels(targetRT);

    const filtered = applyTwirlDistortion(
      {
        pixels: rawPixels,
        width: this.canvasWidth,
        height: this.canvasHeight,
        selectionMask,
      },
      centerX,
      centerY,
      radius,
      angleRad
    );

    const bounds = {
      minX: Math.max(0, Math.floor(centerX - radius)),
      minY: Math.max(0, Math.floor(centerY - radius)),
      maxX: Math.min(this.canvasWidth, Math.ceil(centerX + radius)),
      maxY: Math.min(this.canvasHeight, Math.ceil(centerY + radius)),
    };

    const coords = this.tileEngine.getDirtyTilesForBounds(
      bounds.minX,
      bounds.minY,
      bounds.maxX,
      bounds.maxY
    );

    const dirtyTiles = this.tileEngine.extractMultipleTilesFromBuffer(filtered, coords, 'lz4');

    this.tileEngine.applyTileBatch(targetRT, dirtyTiles);

    return {
      dirtyTiles,
      bounds,
      filterType: 'TWIRL',
    };
  }

  /**
   * Applies Manga Halftone Screen Tone Dot Filter
   */
  public applyHalftone(
    targetRT: RenderTexture,
    density: number = 40,
    angleRad: number = Math.PI / 4,
    dotScale: number = 1.0,
    selectionMask?: Uint8Array | null
  ): FilterRunResult {
    const rawPixels = this.extractPixels(targetRT);

    const filtered = applyHalftoneDot(
      {
        pixels: rawPixels,
        width: this.canvasWidth,
        height: this.canvasHeight,
        selectionMask,
      },
      density,
      angleRad,
      dotScale
    );

    const bounds = { minX: 0, minY: 0, maxX: this.canvasWidth, maxY: this.canvasHeight };
    const coords = this.tileEngine.getDirtyTilesForBounds(
      bounds.minX,
      bounds.minY,
      bounds.maxX,
      bounds.maxY
    );

    const dirtyTiles = this.tileEngine.extractMultipleTilesFromBuffer(filtered, coords, 'lz4');

    this.tileEngine.applyTileBatch(targetRT, dirtyTiles);

    return {
      dirtyTiles,
      bounds,
      filterType: 'HALFTONE_DOT',
    };
  }

  /**
   * Applies Chromatic Aberration / RGB Split
   */
  public applyChromaticAberration(
    targetRT: RenderTexture,
    offsetX: number = 4,
    offsetY: number = 0,
    selectionMask?: Uint8Array | null
  ): FilterRunResult {
    const rawPixels = this.extractPixels(targetRT);

    const filtered = applyChromaticAberration(
      {
        pixels: rawPixels,
        width: this.canvasWidth,
        height: this.canvasHeight,
        selectionMask,
      },
      offsetX,
      offsetY
    );

    const bounds = { minX: 0, minY: 0, maxX: this.canvasWidth, maxY: this.canvasHeight };
    const coords = this.tileEngine.getDirtyTilesForBounds(
      bounds.minX,
      bounds.minY,
      bounds.maxX,
      bounds.maxY
    );

    const dirtyTiles = this.tileEngine.extractMultipleTilesFromBuffer(filtered, coords, 'lz4');

    this.tileEngine.applyTileBatch(targetRT, dirtyTiles);

    return {
      dirtyTiles,
      bounds,
      filterType: 'CHROMATIC_ABERRATION',
    };
  }

  /**
   * Applies Digital Noise & Paper Grain
   */
  public applyNoiseGrain(
    targetRT: RenderTexture,
    intensity: number = 0.25,
    grainSize: number = 1.0,
    selectionMask?: Uint8Array | null
  ): FilterRunResult {
    const rawPixels = this.extractPixels(targetRT);

    const filtered = applyNoiseGrain(
      {
        pixels: rawPixels,
        width: this.canvasWidth,
        height: this.canvasHeight,
        selectionMask,
      },
      intensity,
      grainSize
    );

    const bounds = { minX: 0, minY: 0, maxX: this.canvasWidth, maxY: this.canvasHeight };
    const coords = this.tileEngine.getDirtyTilesForBounds(
      bounds.minX,
      bounds.minY,
      bounds.maxX,
      bounds.maxY
    );

    const dirtyTiles = this.tileEngine.extractMultipleTilesFromBuffer(filtered, coords, 'lz4');

    this.tileEngine.applyTileBatch(targetRT, dirtyTiles);

    return {
      dirtyTiles,
      bounds,
      filterType: 'NOISE_GRAIN',
    };
  }

  /**
   * Applies HSV Adjustment & Color Invert
   */
  public applyHsvAdjust(
    targetRT: RenderTexture,
    hueShift: number = 0,
    saturation: number = 1.0,
    brightness: number = 0,
    invert: boolean = false,
    selectionMask?: Uint8Array | null
  ): FilterRunResult {
    if (this.is16BitTarget(targetRT)) {
      const ctx = { pixels: this.extractPixels16(targetRT), width: this.canvasWidth, height: this.canvasHeight, selectionMask };
      return this.writePixels16(targetRT, applyHsvAdjust16(ctx, hueShift, saturation - 1, brightness, false, { invert }), 'HSV_ADJUST');
    }
    const rawPixels = this.extractPixels(targetRT);

    const filtered = applyHsvAdjust(
      {
        pixels: rawPixels,
        width: this.canvasWidth,
        height: this.canvasHeight,
        selectionMask,
      },
      hueShift,
      saturation,
      brightness,
      invert
    );

    const bounds = { minX: 0, minY: 0, maxX: this.canvasWidth, maxY: this.canvasHeight };
    const coords = this.tileEngine.getDirtyTilesForBounds(
      bounds.minX,
      bounds.minY,
      bounds.maxX,
      bounds.maxY
    );

    const dirtyTiles = this.tileEngine.extractMultipleTilesFromBuffer(filtered, coords, 'lz4');
    this.tileEngine.applyTileBatch(targetRT, dirtyTiles);

    return {
      dirtyTiles,
      bounds,
      filterType: 'HSV_ADJUST',
    };
  }

  /**
   * Applies Color Curves (Bézier Tone Curves & Individual RGB Channels)
   */
  public applyColorCurves(
    targetRT: RenderTexture,
    options: ColorCurvesOptions,
    selectionMask?: Uint8Array | null
  ): FilterRunResult {
    if (this.is16BitTarget(targetRT)) {
      const ctx = { pixels: this.extractPixels16(targetRT), width: this.canvasWidth, height: this.canvasHeight, selectionMask };
      return this.writePixels16(targetRT, applyColorCurves16(ctx, options), 'COLOR_CURVES');
    }
    const rawPixels = this.extractPixels(targetRT);

    const filtered = applyColorCurves(
      {
        pixels: rawPixels,
        width: this.canvasWidth,
        height: this.canvasHeight,
        selectionMask,
      },
      options
    );

    const bounds = { minX: 0, minY: 0, maxX: this.canvasWidth, maxY: this.canvasHeight };
    const coords = this.tileEngine.getDirtyTilesForBounds(
      bounds.minX,
      bounds.minY,
      bounds.maxX,
      bounds.maxY
    );

    const dirtyTiles = this.tileEngine.extractMultipleTilesFromBuffer(filtered, coords, 'lz4');
    this.tileEngine.applyTileBatch(targetRT, dirtyTiles);

    return {
      dirtyTiles,
      bounds,
      filterType: 'COLOR_CURVES',
    };
  }

  /**
   * Applies Gradient Map (Maps perceptual luminance to Sunset, Cyberpunk, Monochrome Ink ramps)
   */
  public applyGradientMap(
    targetRT: RenderTexture,
    stopsOrPreset: GradientStop[] | GradientPresetName = 'sunset',
    opacity: number = 1.0,
    selectionMask?: Uint8Array | null
  ): FilterRunResult {
    const rawPixels = this.extractPixels(targetRT);

    const filtered = applyGradientMap(
      {
        pixels: rawPixels,
        width: this.canvasWidth,
        height: this.canvasHeight,
        selectionMask,
      },
      stopsOrPreset,
      opacity
    );

    const bounds = { minX: 0, minY: 0, maxX: this.canvasWidth, maxY: this.canvasHeight };
    const coords = this.tileEngine.getDirtyTilesForBounds(
      bounds.minX,
      bounds.minY,
      bounds.maxX,
      bounds.maxY
    );

    const dirtyTiles = this.tileEngine.extractMultipleTilesFromBuffer(filtered, coords, 'lz4');
    this.tileEngine.applyTileBatch(targetRT, dirtyTiles);

    return {
      dirtyTiles,
      bounds,
      filterType: 'GRADIENT_MAP',
    };
  }
}
