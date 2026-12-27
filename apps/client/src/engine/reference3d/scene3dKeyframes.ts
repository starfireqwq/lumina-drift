/**
 * 3D Scene Keyframe Animation Evaluator:
 * Captures & interpolates 3D object transforms, mannequin joint poses, 3D camera, and 3D light direction/color
 * along the animation timeline using shared cubic-bezier / hold / linear easing curves.
 */
import { evaluateEasing } from '@atelier/shared';
import {
  MANNEQUIN_FINGER_JOINTS,
  MANNEQUIN_JOINTS,
  cloneScene,
  getPropParamDefs,
  normalizePropParams,
  type MannequinFingerPose,
  type MannequinPose,
  type Obj3D,
  type Scene3D,
  type Scene3DKeyframe,
  type Scene3DObjectPoseSnapshot,
  type Vec3,
} from './scene3d';

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

const lerpVec3 = (a: Vec3, b: Vec3, t: number): Vec3 => [
  lerp(a[0], b[0], t),
  lerp(a[1], b[1], t),
  lerp(a[2], b[2], t),
];

/** Shortest angular path interpolation in degrees (e.g. 350° -> 10° travels +20°, not -340°). */
export function lerpAngleDeg(a: number, b: number, t: number): number {
  const diff = ((((b - a) % 360) + 540) % 360) - 180;
  return a + diff * t;
}

function parseHex(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return [255, 255, 255];
  const n = parseInt(clean, 16);
  if (!Number.isFinite(n)) return [255, 255, 255];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function lerpHex(a: string, b: string, t: number): string {
  const [ar, ag, ab] = parseHex(a);
  const [br, bg, bb] = parseHex(b);
  const c = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${c(lerp(ar, br, t))}${c(lerp(ag, bg, t))}${c(lerp(ab, bb, t))}`;
}

/** Snapshot the entire 3D scene (all objects, poses, camera, light) into a keyframe at `frame`. */
export function captureScene3DKeyframe(
  scene: Scene3D,
  frame: number,
  easing: Scene3DKeyframe['easing'] = 'easeInOut',
  bezier?: [number, number, number, number],
): Scene3DKeyframe {
  const objects: Record<string, Scene3DObjectPoseSnapshot> = {};
  for (const o of scene.objects) {
    const snap: Scene3DObjectPoseSnapshot = {
      position: [...o.position],
      rotation: [...o.rotation],
      scale: [...o.scale],
    };
    if (o.kind === 'mannequin' && o.pose) {
      const poseCopy: MannequinPose = {};
      for (const j of MANNEQUIN_JOINTS) {
        if (o.pose[j]) poseCopy[j] = [...o.pose[j]!];
      }
      snap.pose = poseCopy;
    }
    if (o.kind === 'prop' && o.propParams) {
      const params = normalizePropParams(o.prop, o.propParams);
      if (params) snap.propParams = params;
    }
    if (o.kind === 'prop' && o.subPose) {
      const joints: Record<string, Vec3> = {};
      for (const [key, rotation] of Object.entries(o.subPose)) {
        if (rotation.some(Boolean)) joints[key] = [...rotation];
      }
      if (Object.keys(joints).length) snap.subPose = joints;
    }
    if (o.kind === 'mannequin' && o.fingerPose) {
      const fpCopy: MannequinFingerPose = {};
      for (const j of MANNEQUIN_FINGER_JOINTS) {
        if (o.fingerPose[j]) fpCopy[j] = [...o.fingerPose[j]!];
      }
      if (Object.keys(fpCopy).length > 0) snap.fingerPose = fpCopy;
    }
    objects[o.id] = snap;
  }
  return {
    frame: Math.max(0, Math.round(frame)),
    easing,
    ...(bezier ? { bezier } : {}),
    objects,
    camera: {
      x: scene.camera.x,
      z: scene.camera.z,
      height: scene.camera.height,
      quarter: scene.camera.quarter,
      yaw: scene.camera.lens.yaw,
      pitch: scene.camera.lens.pitch,
      fov: scene.camera.lens.fov,
      roll: scene.camera.lens.roll,
      projection: scene.camera.lens.projection ?? 'rectilinear',
    },
    light: {
      azimuth: scene.light.azimuth,
      elevation: scene.light.elevation,
      intensity: scene.light.intensity,
      color: scene.light.color,
    },
  };
}

export function upsertScene3DKeyframe(
  list: readonly Scene3DKeyframe[] | undefined,
  kf: Scene3DKeyframe,
): Scene3DKeyframe[] {
  const f = Math.max(0, Math.round(kf.frame));
  const next = (list ?? []).filter((item) => Math.round(item.frame) !== f);
  next.push({ ...kf, frame: f });
  next.sort((a, b) => a.frame - b.frame);
  return next;
}

export function removeScene3DKeyframe(
  list: readonly Scene3DKeyframe[] | undefined,
  frame: number,
): Scene3DKeyframe[] {
  const f = Math.round(frame);
  return (list ?? []).filter((item) => Math.round(item.frame) !== f);
}

function applyObjectSnapshot(obj: Obj3D, snap: Scene3DObjectPoseSnapshot): void {
  obj.position = [...snap.position];
  obj.rotation = [...snap.rotation];
  obj.scale = [...snap.scale];
  if (obj.kind === 'mannequin' && snap.pose) {
    obj.pose = JSON.parse(JSON.stringify(snap.pose));
  }
  if (obj.kind === 'mannequin') {
    if (snap.fingerPose) obj.fingerPose = JSON.parse(JSON.stringify(snap.fingerPose));
    else delete obj.fingerPose;
  }
  if (obj.kind === 'prop') {
    const params = normalizePropParams(obj.prop, snap.propParams);
    if (params) obj.propParams = params;
    else delete obj.propParams;
    if (snap.subPose) obj.subPose = JSON.parse(JSON.stringify(snap.subPose));
    else delete obj.subPose;
  }
}

function applySnapshot(scene: Scene3D, kf: Scene3DKeyframe): Scene3D {
  const out = cloneScene(scene);
  for (const obj of out.objects) {
    const snap = kf.objects[obj.id];
    if (!snap) continue;
    applyObjectSnapshot(obj, snap);
  }
  if (kf.camera) {
    out.camera.x = kf.camera.x;
    out.camera.z = kf.camera.z;
    out.camera.height = kf.camera.height;
    out.camera.quarter = kf.camera.quarter;
    if (typeof kf.camera.yaw === 'number') out.camera.lens.yaw = kf.camera.yaw;
    if (typeof kf.camera.pitch === 'number') out.camera.lens.pitch = kf.camera.pitch;
    if (typeof kf.camera.fov === 'number') out.camera.lens.fov = kf.camera.fov;
    if (typeof kf.camera.roll === 'number') out.camera.lens.roll = kf.camera.roll;
    if (kf.camera.projection) out.camera.lens.projection = kf.camera.projection;
  }
  if (kf.light) {
    out.light.azimuth = kf.light.azimuth;
    out.light.elevation = kf.light.elevation;
    out.light.intensity = kf.light.intensity;
    if (kf.light.color) out.light.color = kf.light.color;
  }
  return out;
}

/**
 * Evaluate the 3D scene at timeline `frame`.
 * Returns `scene` unchanged if there are no 3D keyframes.
 */
export function evaluateScene3DAtFrame(scene: Scene3D, frame: number): Scene3D {
  const kfs = scene.keyframes;
  if (!kfs || kfs.length === 0) return scene;
  const sorted = [...kfs].sort((a, b) => a.frame - b.frame);
  if (frame <= sorted[0].frame) return applySnapshot(scene, sorted[0]);
  const last = sorted[sorted.length - 1];
  if (frame >= last.frame) return applySnapshot(scene, last);

  let prev = sorted[0];
  let next = last;
  for (let i = 0; i < sorted.length - 1; i++) {
    if (frame >= sorted[i].frame && frame <= sorted[i + 1].frame) {
      prev = sorted[i];
      next = sorted[i + 1];
      break;
    }
  }
  if (frame === next.frame) return applySnapshot(scene, next);
  if (prev.frame === next.frame || prev.easing === 'hold') {
    return applySnapshot(scene, prev);
  }
  const rawU = (frame - prev.frame) / (next.frame - prev.frame);
  const t = evaluateEasing(rawU, prev.easing, prev.bezier);

  const out = cloneScene(scene);
  for (const obj of out.objects) {
    const a = prev.objects[obj.id];
    const b = next.objects[obj.id];
    if (!a && !b) continue;
    if (!a || !b) {
      applyObjectSnapshot(obj, (a ?? b)!);
      continue;
    }
    if (obj.kind === 'prop') {
      delete obj.propParams;
      if (a.propParams || b.propParams) {
        const values: Record<string, number> = {};
        for (const def of getPropParamDefs(obj.prop)) {
          const va = a.propParams?.[def.key];
          const vb = b.propParams?.[def.key];
          if (va === undefined && vb === undefined) continue;
          const start = va ?? def.default;
          values[def.key] = def.discrete ? start : lerp(start, vb ?? def.default, t);
        }
        const params = normalizePropParams(obj.prop, values);
        if (params) obj.propParams = params;
      }
      delete obj.subPose;
      if (a.subPose || b.subPose) {
        const keys = new Set([...Object.keys(a.subPose ?? {}), ...Object.keys(b.subPose ?? {})]);
        for (const key of keys) {
          // Preserve full wheel revolutions instead of taking the shortest angular path.
          const rotation = lerpVec3(a.subPose?.[key] ?? [0, 0, 0], b.subPose?.[key] ?? [0, 0, 0], t);
          if (rotation.some(Boolean)) (obj.subPose ??= {})[key] = rotation;
        }
      }
    }
    obj.position = lerpVec3(a!.position, b!.position, t);
    obj.rotation = lerpVec3(a!.rotation, b!.rotation, t);
    obj.scale = lerpVec3(a!.scale, b!.scale, t);
    if (obj.kind === 'mannequin' && (a!.pose || b!.pose)) {
      const nextPose: MannequinPose = {};
      for (const j of MANNEQUIN_JOINTS) {
        const ja = a!.pose?.[j];
        const jb = b!.pose?.[j];
        if (!ja && !jb) continue;
        nextPose[j] = lerpVec3(ja ?? [0, 0, 0], jb ?? [0, 0, 0], t);
      }
      obj.pose = nextPose;
    }
    if (obj.kind === 'mannequin' && (a!.fingerPose || b!.fingerPose)) {
      const nextFp: MannequinFingerPose = {};
      for (const j of MANNEQUIN_FINGER_JOINTS) {
        const ja = a!.fingerPose?.[j];
        const jb = b!.fingerPose?.[j];
        if (!ja && !jb) continue;
        const v = lerpVec3(ja ?? [0, 0, 0], jb ?? [0, 0, 0], t);
        if (Math.abs(v[0]) > 1e-4 || Math.abs(v[1]) > 1e-4 || Math.abs(v[2]) > 1e-4) nextFp[j] = v;
      }
      if (Object.keys(nextFp).length > 0) obj.fingerPose = nextFp;
      else delete obj.fingerPose;
    }
  }

  if (prev.camera && next.camera) {
    out.camera.x = lerp(prev.camera.x, next.camera.x, t);
    out.camera.z = lerp(prev.camera.z, next.camera.z, t);
    out.camera.height = lerp(prev.camera.height, next.camera.height, t);
    const own = scene.camera.lens;
    const yawA = prev.camera.yaw ?? own.yaw;
    const yawB = next.camera.yaw ?? own.yaw;
    if (prev.camera.quarter === next.camera.quarter) {
      out.camera.quarter = prev.camera.quarter;
      out.camera.lens.yaw = lerp(yawA, yawB, t);
    } else {
      // Quarter turns and the turn within one are a single direction: go the short way round
      const heading = lerpAngleDeg(yawA + prev.camera.quarter * 90, yawB + next.camera.quarter * 90, t);
      const quarter = Math.round(heading / 90);
      out.camera.quarter = ((quarter % 4) + 4) % 4;
      out.camera.lens.yaw = heading - quarter * 90;
    }
    out.camera.lens.roll = lerpAngleDeg(prev.camera.roll ?? own.roll, next.camera.roll ?? own.roll, t);
    // A lens type has no in-between: it changes at the keyframe
    out.camera.lens.projection = prev.camera.projection ?? own.projection;
    if (typeof prev.camera.pitch === 'number' && typeof next.camera.pitch === 'number') {
      out.camera.lens.pitch = lerp(prev.camera.pitch, next.camera.pitch, t);
    }
    if (typeof prev.camera.fov === 'number' && typeof next.camera.fov === 'number') {
      out.camera.lens.fov = lerp(prev.camera.fov, next.camera.fov, t);
    }
  } else if (prev.camera) {
    out.camera.x = prev.camera.x;
    out.camera.z = prev.camera.z;
    out.camera.height = prev.camera.height;
    out.camera.quarter = prev.camera.quarter;
  }

  if (prev.light && next.light) {
    out.light.azimuth = lerpAngleDeg(prev.light.azimuth, next.light.azimuth, t);
    out.light.elevation = lerp(prev.light.elevation, next.light.elevation, t);
    out.light.intensity = lerp(prev.light.intensity, next.light.intensity, t);
    if (prev.light.color && next.light.color) {
      out.light.color = lerpHex(prev.light.color, next.light.color, t);
    }
  } else if (prev.light) {
    out.light.azimuth = prev.light.azimuth;
    out.light.elevation = prev.light.elevation;
    out.light.intensity = prev.light.intensity;
    if (prev.light.color) out.light.color = prev.light.color;
  }

  return out;
}
