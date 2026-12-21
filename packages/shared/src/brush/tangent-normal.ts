/**
 * Tangent-Space Normal Map Brush Engine (M9.1)
 *
 * Pure deterministic math for:
 *  - Encoding / decoding standard tangent-space normal maps (OpenGL +Y & DirectX -Y)
 *  - Reoriented Normal Mapping (RNM) detail blending
 *  - Generating tangent-space normal brush tip stamps driven by stroke tangent,
 *    stylus Tilt X/Y, and height profile curves (dome / ridge / bevel / tilt_follow)
 *  - CPU 2.5D directional + ambient + specular + cel lighting evaluation
 */

export type TangentNormalProfileV3 = 'dome' | 'ridge' | 'bevel' | 'tilt_follow';

export interface TangentNormalConfigV3 {
  /** Height surface profile across the brush tip */
  profile: TangentNormalProfileV3;
  /** Normal slope intensity 0.1..2.0 */
  strength: number;
  /** Stylus Tilt X/Y influence 0..1 */
  tiltInfluence: number;
  /** Stroke tangent direction alignment weight 0..1 */
  tangentFollow: number;
  /** False = OpenGL (+Y up, Three.js default), True = DirectX (-Y green channel) */
  invertY: boolean;
  /** Edge softness / hardness falloff 0..1 (1 = sharp dome/bevel, 0 = soft) */
  hardness: number;
}

export const DEFAULT_TANGENT_NORMAL_V3: TangentNormalConfigV3 = {
  profile: 'dome',
  strength: 1.0,
  tiltInfluence: 0.75,
  tangentFollow: 0.8,
  invertY: false,
  hardness: 0.65,
};

export interface TangentNormalStampInput {
  /** Stroke travel tangent angle in radians */
  tangentAngleRad: number;
  /** Normalized stylus tilt X in [-1, 1] */
  tiltX: number;
  /** Normalized stylus tilt Y in [-1, 1] */
  tiltY: number;
  /** Pen pressure 0..1 */
  pressure: number;
}

export interface NormalVec3 {
  x: number;
  y: number;
  z: number;
}

export interface NormalLight25D {
  /** Azimuth degrees (-180..180) matching LightSphereControl */
  azimuth: number;
  /** Elevation degrees (-89..89) matching LightSphereControl */
  elevation: number;
  /** Direct light hex color */
  color: string;
  /** Direct light intensity 0..2 */
  intensity: number;
  /** Ambient fill hex color */
  ambientColor: string;
  /** Ambient intensity 0..1 */
  ambientIntensity: number;
  /** Specular highlight weight 0..1 */
  specular: number;
  /** Base surface albedo hex color */
  albedoColor?: string;
  /** Invert green channel when decoding normal map */
  invertY?: boolean;
}

const clamp = (v: number, lo: number, hi: number): number =>
  Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : lo;

export function normalizeTangentNormalV3(raw?: Partial<TangentNormalConfigV3> | null): TangentNormalConfigV3 {
  const r = raw ?? {};
  const validProfile: TangentNormalProfileV3 =
    r.profile === 'ridge' || r.profile === 'bevel' || r.profile === 'tilt_follow' ? r.profile : 'dome';
  return {
    profile: validProfile,
    strength: clamp(r.strength ?? DEFAULT_TANGENT_NORMAL_V3.strength, 0.1, 2.0),
    tiltInfluence: clamp(r.tiltInfluence ?? DEFAULT_TANGENT_NORMAL_V3.tiltInfluence, 0, 1),
    tangentFollow: clamp(r.tangentFollow ?? DEFAULT_TANGENT_NORMAL_V3.tangentFollow, 0, 1),
    invertY: Boolean(r.invertY),
    hardness: clamp(r.hardness ?? DEFAULT_TANGENT_NORMAL_V3.hardness, 0.05, 1),
  };
}

export function normalizeVec3(x: number, y: number, z: number): NormalVec3 {
  const len = Math.hypot(x, y, z);
  if (len <= 1e-6) return { x: 0, y: 0, z: 1 };
  return { x: x / len, y: y / len, z: z / len };
}

/**
 * Encodes a unit tangent-space normal vector (nx, ny, nz) to 8-bit RGB [0..255].
 * Neutral flat normal (0, 0, 1) encodes to (128, 128, 255).
 */
export function encodeTangentNormal(
  nx: number,
  ny: number,
  nz: number,
  invertY = false,
): { r: number; g: number; b: number } {
  const n = normalizeVec3(nx, ny, Math.max(0.001, nz));
  const gy = invertY ? -n.y : n.y;
  return {
    r: Math.max(0, Math.min(255, Math.round((n.x * 0.5 + 0.5) * 255))),
    g: Math.max(0, Math.min(255, Math.round((gy * 0.5 + 0.5) * 255))),
    b: Math.max(128, Math.min(255, Math.round((n.z * 0.5 + 0.5) * 255))),
  };
}

/**
 * Decodes an 8-bit tangent-space normal pixel back to a unit vector.
 */
export function decodeTangentNormal(r: number, g: number, b: number, invertY = false): NormalVec3 {
  const nx = (r / 255) * 2 - 1;
  const rawNy = (g / 255) * 2 - 1;
  const ny = invertY ? -rawNy : rawNy;
  const nz = Math.max(0.01, (b / 255) * 2 - 1);
  return normalizeVec3(nx, ny, nz);
}

/**
 * Reoriented Normal Mapping (RNM) — blends detail normal onto a base normal without flattening curvature.
 */
export function blendReorientedNormal(base: NormalVec3, detail: NormalVec3): NormalVec3 {
  const t = { x: base.x, y: base.y, z: base.z + 1 };
  const u = { x: -detail.x, y: -detail.y, z: detail.z };
  const dot = t.x * u.x + t.y * u.y + t.z * u.z;
  const tz = Math.max(1e-4, t.z);
  return normalizeVec3(
    t.x * (dot / tz) - u.x,
    t.y * (dot / tz) - u.y,
    Math.max(0.01, t.z * (dot / tz) - u.z),
  );
}

/**
 * Evaluates the tangent-space normal and alpha at normalized brush tip coordinates (u, v) in [-1, 1].
 * Note: +u is screen right, +v is screen down (canvas space), while OpenGL +Y normal points up (-v).
 */
export function evaluateTangentNormalAtOffset(
  u: number,
  v: number,
  cfg: TangentNormalConfigV3,
  input: TangentNormalStampInput,
): { nx: number; ny: number; nz: number; alpha: number } {
  const r = Math.hypot(u, v);
  if (r >= 1) return { nx: 0, ny: 0, nz: 1, alpha: 0 };

  const softBand = Math.max(0.04, 1 - cfg.hardness * 0.88);
  const edgeT = r <= 1 - softBand ? 1 : clamp((1 - r) / softBand, 0, 1);
  const alpha = edgeT * edgeT * (3 - 2 * edgeT);

  const cosA = Math.cos(input.tangentAngleRad);
  const sinA = Math.sin(input.tangentAngleRad);
  // Local coordinates aligned with stroke travel direction (along = tangent, across = perpendicular)
  const along = u * cosA + v * sinA;
  const across = -u * sinA + v * cosA;

  const strength = cfg.strength * (0.45 + 0.55 * clamp(input.pressure, 0.1, 1));
  let gx = 0;
  let gy = 0;

  if (cfg.profile === 'dome') {
    // Spherical dome slope: normal tilts outward from center
    gx = u * strength;
    gy = -v * strength;
  } else if (cfg.profile === 'ridge') {
    // Cylindrical ridge along stroke tangent: slopes steep perpendicularly across stroke
    const ridgeSlope = clamp(across * 1.45, -1, 1) * strength;
    const tipCap = along * 0.32 * strength;
    // Transform local gradient (tipCap along, ridgeSlope across) back to screen (x, -y)
    const sx = tipCap * cosA - ridgeSlope * sinA;
    const sy = tipCap * sinA + ridgeSlope * cosA;
    gx = sx;
    gy = -sy;
  } else if (cfg.profile === 'bevel') {
    // Flat plateau in center (r < 0.52), sharp angled bevel near edge
    if (r > 0.48) {
      const bevelFactor = clamp((r - 0.48) / 0.48, 0, 1) * strength * 1.35;
      gx = (u / r) * bevelFactor;
      gy = (-v / r) * bevelFactor;
    }
  } else {
    // tilt_follow: primarily tilted plane steered by stylus tilt & stroke tangent
    gx = u * 0.25 * strength;
    gy = -v * 0.25 * strength;
  }

  // Blend in directional tangent bias (subtle forward push along stroke direction)
  if (cfg.tangentFollow > 0.001) {
    const tWeight = (cfg.profile === 'tilt_follow' ? 0.55 : 0.22) * cfg.tangentFollow * strength;
    gx += cosA * tWeight;
    gy += -sinA * tWeight;
  }

  // Blend in stylus Tilt X / Y directly into tangent normal slope
  if (cfg.tiltInfluence > 0.001) {
    const tiltScale = (cfg.profile === 'tilt_follow' ? 1.15 : 0.7) * cfg.tiltInfluence * strength;
    gx += clamp(input.tiltX, -1, 1) * tiltScale;
    gy += -clamp(input.tiltY, -1, 1) * tiltScale;
  }

  // Soften slope near outer alpha boundary toward flat normal (0, 0, 1)
  gx *= alpha;
  gy *= alpha;

  const xySq = gx * gx + gy * gy;
  const nz = xySq < 0.96 ? Math.sqrt(1 - xySq) : 0.2;
  const unit = normalizeVec3(gx, gy, nz);
  return { nx: unit.x, ny: unit.y, nz: unit.z, alpha };
}

/**
 * Generates an RGBA pixel buffer (size × size) representing a tangent-space normal brush stamp.
 */
export function renderTangentNormalStampRgba(
  size: number,
  cfg: TangentNormalConfigV3,
  input: TangentNormalStampInput,
): Uint8ClampedArray {
  const s = Math.max(4, Math.min(256, Math.round(size)));
  const out = new Uint8ClampedArray(s * s * 4);
  const half = (s - 1) * 0.5;
  const invHalf = half > 0 ? 1 / half : 1;

  for (let y = 0; y < s; y++) {
    const v = (y - half) * invHalf;
    for (let x = 0; x < s; x++) {
      const u = (x - half) * invHalf;
      const sample = evaluateTangentNormalAtOffset(u, v, cfg, input);
      if (sample.alpha <= 0.001) continue;
      const rgb = encodeTangentNormal(sample.nx, sample.ny, sample.nz, cfg.invertY);
      const idx = (y * s + x) * 4;
      out[idx] = rgb.r;
      out[idx + 1] = rgb.g;
      out[idx + 2] = rgb.b;
      out[idx + 3] = Math.max(0, Math.min(255, Math.round(sample.alpha * 255)));
    }
  }
  return out;
}

function parseHexNorm(hex: string): [number, number, number] {
  const clean = hex.trim().replace(/^#/, '');
  const full = clean.length === 3 ? clean.replace(/(.)/g, '$1$1') : clean.slice(0, 6).padEnd(6, '0');
  const num = parseInt(full, 16) || 0;
  return [((num >> 16) & 255) / 255, ((num >> 8) & 255) / 255, (num & 255) / 255];
}

/**
 * Computes 2.5D Blinn-Phong lit preview RGBA from a tangent-space normal map RGBA buffer
 * using the exact spherical light direction convention of LightSphereControl.
 */
export function shadeNormalMap25D(
  normalRgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  light: NormalLight25D,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height * 4);
  const deg = Math.PI / 180;
  const az = light.azimuth * deg;
  const el = light.elevation * deg;
  const lx = Math.cos(el) * Math.sin(az);
  const ly = Math.sin(el);
  const lz = Math.cos(el) * Math.cos(az);
  const hx = lx;
  const hy = ly;
  const hz = lz + 1;
  const hLen = Math.hypot(hx, hy, hz) || 1;
  const nhx = hx / hLen;
  const nhy = hy / hLen;
  const nhz = hz / hLen;

  const [dr, dg, db] = parseHexNorm(light.color);
  const [ar, ag, ab] = parseHexNorm(light.ambientColor);
  const [br, bg, bb] = parseHexNorm(light.albedoColor ?? '#d6dbe5');
  const dirW = clamp(light.intensity, 0, 2);
  const ambW = clamp(light.ambientIntensity, 0, 1) * 0.55;
  const specW = clamp(light.specular, 0, 1);

  for (let i = 0; i < normalRgba.length; i += 4) {
    const a = normalRgba[i + 3];
    if (a === 0) continue;
    const n = decodeTangentNormal(normalRgba[i], normalRgba[i + 1], normalRgba[i + 2], Boolean(light.invertY));
    const ndotl = Math.max(0, n.x * lx + n.y * ly + n.z * lz);
    const ndoth = Math.max(0, n.x * nhx + n.y * nhy + n.z * nhz);
    const spec = Math.pow(ndoth, 28) * specW * 0.65;
    const r = clamp(br * (ar * ambW + dr * dirW * ndotl) + dr * spec, 0, 1);
    const g = clamp(bg * (ag * ambW + dg * dirW * ndotl) + dg * spec, 0, 1);
    const b = clamp(bb * (ab * ambW + db * dirW * ndotl) + db * spec, 0, 1);
    out[i] = Math.round(r * 255);
    out[i + 1] = Math.round(g * 255);
    out[i + 2] = Math.round(b * 255);
    out[i + 3] = a;
  }
  return out;
}
