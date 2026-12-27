/**
 * Captures a surrounding-scene CubeMap from each reflective object's world center so metallic,
 * foil, and glass surfaces reflect nearby objects and the floor.
 *
 * Design guarantees (X1):
 * - Strength 0 (default for legacy files & foil presets) skips capture completely and leaves
 *   pixels bit-identical to the pre-X1 shader.
 * - During interactive drags (`interactive: true`), reuses the last captured CubeMap without
 *   re-shooting; re-captures once when dragging stops and the surrounding scene changed.
 * - Glass materials on the same object share the exact same CubeMap texture.
 * - Mobile uses a smaller cubemap resolution (128 vs 256) and fewer simultaneous reflective slots.
 */
import * as THREE from 'three';
import { setFoilSurround } from './foilMaterial3d';
import { setGlassSurround, type GlassUniforms } from './glassMaterial3d';

export interface ReflectiveObjectTarget {
  id: string;
  root: THREE.Object3D;
  materials: THREE.Material[];
  glassUniforms?: GlassUniforms;
  /** 0..1 surrounding reflection strength */
  strength: number;
}

export interface SurroundCaptureOptions {
  /** Cubemap edge size (e.g. 256 desktop, 128 mobile) */
  size: number;
  phone?: boolean;
  /** True while dragging objects/camera: reuse cached cubemap until pointer release */
  interactive?: boolean;
  /** Force immediate re-capture even if interactive */
  force?: boolean;
  /** Ambient ground color for subtle floor reflection disk */
  groundColor?: string;
  /** World signature covering all scene objects and light state */
  sceneSignature: string;
}

/** Pure helper: resolves effective surround reflection strength (0 when globally disabled). */
export function resolveSurroundStrength(surround: number | undefined, globalEnabled: boolean): number {
  if (!globalEnabled) return 0;
  if (typeof surround !== 'number' || !Number.isFinite(surround)) return 0;
  return Math.max(0, Math.min(1, surround));
}

/** Match the cone sampler's mip footprint, within even a 64px face's six mip levels. */
export function computeSurroundLod(roughness: number): number {
  const r = Math.max(0, Math.min(1, Number.isFinite(roughness) ? roughness : 0));
  return Math.log2(1 + 48 * r * r);
}

/** Pure helper: decides whether a slot must capture now vs reuse its cached cubemap. */
export function shouldCaptureSurround(params: {
  hasCached: boolean;
  lastSignature: string;
  nextSignature: string;
  interactive: boolean;
  force: boolean;
}): boolean {
  if (params.force) return true;
  if (!params.hasCached) return true;
  if (params.interactive) return false;
  return params.lastSignature !== params.nextSignature;
}

/** Pure helper: computes a deterministic signature for surrounding scene state excluding self. */
export function buildSurroundSceneSignature(
  items: ReadonlyArray<{
    id: string;
    visible: boolean;
    position: readonly [number, number, number];
    rotation: readonly [number, number, number];
    scale: readonly [number, number, number];
    color: string;
    paintRevision: number;
    poseKey?: string;
  }>,
  lightKey: string,
): string {
  const parts: string[] = [lightKey];
  for (const it of items) {
    if (!it.visible) continue;
    const p = `${it.position[0].toFixed(3)},${it.position[1].toFixed(3)},${it.position[2].toFixed(3)}`;
    const r = `${it.rotation[0].toFixed(2)},${it.rotation[1].toFixed(2)},${it.rotation[2].toFixed(2)}`;
    const s = `${it.scale[0].toFixed(3)},${it.scale[1].toFixed(3)},${it.scale[2].toFixed(3)}`;
    parts.push(`${it.id}:${p}|${r}|${s}|${it.color}|${it.paintRevision}|${it.poseKey ?? ''}`);
  }
  return parts.join(';');
}

interface CaptureSlot {
  rt: THREE.WebGLCubeRenderTarget;
  camera: THREE.CubeCamera;
  ownerId: string;
  signature: string;
  centerKey: string;
  captured: boolean;
}

function makeFloorReflectDisk(colorHex: string): THREE.Mesh {
  const geo = new THREE.CircleGeometry(22, 64);
  geo.rotateX(-Math.PI / 2);
  const c = new THREE.Color(colorHex || '#64748b');
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uColor: { value: c },
    },
    vertexShader: /* glsl */`
      varying vec2 vLocal;
      void main() {
        vLocal = position.xz;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */`
      uniform vec3 uColor;
      varying vec2 vLocal;
      void main() {
        float dist = length(vLocal);
        float fade = 1.0 - smoothstep(1.0, 21.9, dist);
        vec3 col = uColor * mix(0.94, 0.76, exp(-0.35 * dist));
        gl_FragColor = vec4(col, fade * 0.72);
      }
    `,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(0, -0.003, 0);
  mesh.name = '__surround_floor_disk';
  return mesh;
}

export class SurroundingReflectionPass {
  private slots: CaptureSlot[] = [];
  private size = 0;
  private floorDisk: THREE.Mesh | null = null;
  private floorColor = '';

  private ensureFloorDisk(groundColor: string): THREE.Mesh {
    if (!this.floorDisk || this.floorColor !== groundColor) {
      if (this.floorDisk) {
        this.floorDisk.geometry.dispose();
        (this.floorDisk.material as THREE.Material).dispose();
      }
      this.floorDisk = makeFloorReflectDisk(groundColor);
      this.floorColor = groundColor;
    }
    return this.floorDisk;
  }

  private ensureSlot(renderer: THREE.WebGLRenderer, index: number, size: number): CaptureSlot {
    if (this.size !== size) {
      this.disposeSlots();
      this.size = size;
    }
    let slot = this.slots[index];
    if (!slot) {
      const hdr = renderer.capabilities.isWebGL2 &&
        (renderer.extensions.has('EXT_color_buffer_float') || renderer.extensions.has('EXT_color_buffer_half_float'));
      const rt = new THREE.WebGLCubeRenderTarget(size, {
        generateMipmaps: true,
        minFilter: THREE.LinearMipmapLinearFilter,
        magFilter: THREE.LinearFilter,
        format: THREE.RGBAFormat,
        type: hdr ? THREE.HalfFloatType : THREE.UnsignedByteType,
        colorSpace: THREE.LinearSRGBColorSpace,
      });
      const camera = new THREE.CubeCamera(0.05, 160, rt);
      slot = { rt, camera, ownerId: '', signature: '', centerKey: '', captured: false };
      this.slots[index] = slot;
    }
    return slot;
  }

  /**
   * Prepares surrounding cubemap reflections for all active reflective targets.
   * Targets with strength <= 0 have their surround uniform cleanly set to 0 without any capture.
   */
  prepare(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    eye: THREE.Vector3,
    allTargets: ReflectiveObjectTarget[],
    opts: SurroundCaptureOptions,
  ) {
    // Reset all targets first so non-reflective or culled ones are guaranteed clean (mix = 0)
    for (const t of allTargets) {
      for (const m of t.materials) setFoilSurround(m, null, 0);
      setGlassSurround(t.glassUniforms, null, 0);
    }

    const active = allTargets
      .filter((t) => t.strength > 0.0005 && t.root.visible)
      .map((t) => {
        t.root.updateWorldMatrix(true, true);
        const box = new THREE.Box3();
        t.root.traverse((n) => {
          const m = n as THREE.Mesh;
          if (m.isMesh && m.visible && !m.userData.outlineOf && !m.userData.edgeOf) box.expandByObject(m, false);
        });
        const center = box.isEmpty() ? t.root.getWorldPosition(new THREE.Vector3()) : box.getCenter(new THREE.Vector3());
        const radius = box.isEmpty() ? 0 : box.getBoundingSphere(new THREE.Sphere()).radius;
        const near = Math.max(0.06, Math.min(0.45, radius * 0.22));
        return { target: t, center, near, dist: center.distanceTo(eye) };
      })
      .sort((a, b) => a.dist - b.dist);

    const maxSlots = opts.phone ? 2 : 4;
    const chosen = active.slice(0, maxSlots);
    if (!chosen.length) return;

    const cubeSize = Math.max(64, Math.min(512, opts.size));
    const interactive = Boolean(opts.interactive);
    const force = Boolean(opts.force);

    // Match each chosen object to an existing slot (prefer stable ownerId to preserve drag cache)
    const assigned = new Map<string, CaptureSlot>();
    const usedSlots = new Set<number>();
    for (const item of chosen) {
      const idx = this.slots.findIndex((s, i) => !usedSlots.has(i) && s.ownerId === item.target.id);
      if (idx >= 0 && this.size === cubeSize) {
        usedSlots.add(idx);
        assigned.set(item.target.id, this.slots[idx]);
      }
    }
    let nextFree = 0;
    for (const item of chosen) {
      if (assigned.has(item.target.id)) continue;
      while (usedSlots.has(nextFree)) nextFree += 1;
      const slot = this.ensureSlot(renderer, nextFree, cubeSize);
      usedSlots.add(nextFree);
      if (slot.ownerId !== item.target.id) {
        slot.ownerId = item.target.id;
        slot.captured = false;
        slot.signature = '';
      }
      assigned.set(item.target.id, slot);
    }

    // Decide which slots need re-capture right now
    const needsCapture: Array<{ item: (typeof chosen)[number]; slot: CaptureSlot; nextSig: string }> = [];
    for (const item of chosen) {
      const slot = assigned.get(item.target.id)!;
      const centerKey = `${item.center.x.toFixed(3)},${item.center.y.toFixed(3)},${item.center.z.toFixed(3)}`;
      const nextSig = `${opts.sceneSignature}#${centerKey}#${item.near.toFixed(4)}`;
      if (shouldCaptureSurround({
        hasCached: slot.captured,
        lastSignature: slot.signature,
        nextSignature: nextSig,
        interactive,
        force,
      })) {
        needsCapture.push({ item, slot, nextSig });
      }
    }

    if (needsCapture.length > 0) {
      const prevTarget = renderer.getRenderTarget();
      const prevClear = renderer.getClearColor(new THREE.Color());
      const prevAlpha = renderer.getClearAlpha();
      const prevAutoClear = renderer.autoClear;
      const prevBg = scene.background;

      // Hide helper outlines / edge overlays during reflection capture
      const hiddenHelpers: THREE.Object3D[] = [];
      scene.traverse((n) => {
        if ((n.userData.outlineOf || n.userData.edgeOf) && n.visible) {
          n.visible = false;
          hiddenHelpers.push(n);
        }
      });

      const floorDisk = this.ensureFloorDisk(opts.groundColor ?? '#64748b');
      scene.add(floorDisk);

      renderer.autoClear = true;
      scene.background = null;
      renderer.setClearColor(0x000000, 0);

      try {
        for (const { item, slot, nextSig } of needsCapture) {
          floorDisk.position.set(item.center.x, -0.003, item.center.z);
          slot.camera.position.copy(item.center);
          for (const face of slot.camera.children) {
            if (face instanceof THREE.PerspectiveCamera && face.near !== item.near) {
              face.near = item.near;
              face.updateProjectionMatrix();
            }
          }
          const wasVisible = item.target.root.visible;
          const toneMapping = renderer.toneMapping;
          item.target.root.visible = false;
          renderer.toneMapping = THREE.NoToneMapping;
          try {
            slot.camera.update(renderer, scene);
          } finally {
            renderer.toneMapping = toneMapping;
            item.target.root.visible = wasVisible;
          }
          slot.signature = nextSig;
          slot.captured = true;
        }
      } finally {
        scene.remove(floorDisk);
        for (const h of hiddenHelpers) h.visible = true;
        scene.background = prevBg;
        renderer.setRenderTarget(prevTarget);
        renderer.setClearColor(prevClear, prevAlpha);
        renderer.autoClear = prevAutoClear;
      }
    }

    // Bind captured CubeMaps to both metallic/foil and glass shaders on each chosen object
    for (const item of chosen) {
      const slot = assigned.get(item.target.id)!;
      if (!slot.captured) continue;
      for (const m of item.target.materials) setFoilSurround(m, slot.rt.texture, item.target.strength);
      setGlassSurround(item.target.glassUniforms, slot.rt.texture, item.target.strength);
    }
  }

  private disposeSlots() {
    for (const s of this.slots) s.rt.dispose();
    this.slots = [];
  }

  dispose() {
    this.disposeSlots();
    this.size = 0;
    if (this.floorDisk) {
      this.floorDisk.geometry.dispose();
      (this.floorDisk.material as THREE.Material).dispose();
      this.floorDisk = null;
    }
  }
}
