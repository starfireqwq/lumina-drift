/**
 * Foil on 3D objects: the same creases, light bands and rainbow as the foil brush on the canvas
 * (shadeFoil in foilEnvReflection.ts), except that the light follows the reflected view, so turning the
 * object or the camera makes the bands run across it.
 */
import * as THREE from 'three';
import { ENV_H, ENV_W, FOIL_ENV_PRESETS, FOIL_DENT_SCALE, NOISE_SIZE, getFoilEnvMap, getFoilNoiseField, FOIL_BLUR, type FoilEnvPresetId } from '../foilEnvReflection';

export interface FoilLook { envPreset: FoilEnvPresetId; bands: number; surround?: number; iridescenceBlur?: number }

let emptyCube: THREE.CubeTexture | null = null;
/** 1x1 transparent black CubeTexture so samplerCube uniforms are always bound even when surround === 0 */
export function dummyCubeTexture(): THREE.CubeTexture {
  if (!emptyCube) {
    const face = new Uint8Array([0, 0, 0, 0]);
    const makeFace = () => {
      const t = new THREE.DataTexture(face, 1, 1, THREE.RGBAFormat);
      t.needsUpdate = true;
      return t;
    };
    emptyCube = new THREE.CubeTexture([makeFace(), makeFace(), makeFace(), makeFace(), makeFace(), makeFace()]);
    emptyCube.minFilter = THREE.LinearFilter;
    emptyCube.magFilter = THREE.LinearFilter;
    emptyCube.generateMipmaps = false;
    emptyCube.needsUpdate = true;
  }
  return emptyCube;
}

function halfTexture(width: number, height: number, at: (i: number, c: number) => number): THREE.DataTexture {
  const data = new Uint16Array(width * height * 4);
  for (let i = 0; i < width * height; i++) for (let c = 0; c < 4; c++) data[i * 4 + c] = THREE.DataUtils.toHalfFloat(c < 3 ? at(i, c) : 1);
  const tex = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, THREE.HalfFloatType);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

let creases: THREE.DataTexture | null = null;
const rooms = new Map<FoilEnvPresetId, THREE.DataTexture>();

function creaseTexture() {
  if (!creases) {
    const f = getFoilNoiseField();
    creases = halfTexture(NOISE_SIZE, NOISE_SIZE, (i, c) => (c === 0 ? f.nx[i] : c === 1 ? f.ny[i] : f.sparkle[i]));
  }
  return creases;
}

function roomTexture(preset: FoilEnvPresetId) {
  let tex = rooms.get(preset);
  if (!tex) {
    const env = getFoilEnvMap(preset);
    tex = halfTexture(ENV_W, ENV_H, (i, c) => env[i * 3 + c]);
    tex.wrapT = THREE.ClampToEdgeWrapping;
    rooms.set(preset, tex);
  }
  return tex;
}

// One sampler for all static maps. Tile at native resolution, mirroring
// room rows at the poles to preserve clamped filtering through the mip chain.
let studioMaps: THREE.DataArrayTexture | undefined;
export function sharedStudioMaps(glass: THREE.DataTexture) {
  if (studioMaps) return studioMaps;
  const size = NOISE_SIZE;
  const layers = [creaseTexture(), glass, ...FOIL_ENV_PRESETS.map(roomTexture)];
  const pixels = new Uint16Array(size * size * 4 * layers.length);
  layers.forEach(({ image: { data, width, height } }, layer) => {
    for (let y = 0; y < size; y++) {
      const row = Math.floor(y / height) % 2 ? height - 1 - y % height : y % height;
      const src = (data as Uint16Array).subarray(row * width * 4, (row + 1) * width * 4);
      for (let x = 0; x < size; x += width) pixels.set(src, ((layer * size + y) * size + x) * 4);
    }
  });
  const tex = new THREE.DataArrayTexture(pixels, size, size, layers.length);
  tex.type = THREE.HalfFloatType;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  studioMaps = tex;
  return tex;
}

const PARS = (shared: boolean) => /* glsl */`
${shared ? `
uniform float foilRoomLayer;
vec3 foilNoise(vec2 uv, float bias) { return texture(studioMaps, vec3(uv, 0.0), bias).rgb; }
float foilSpark(vec2 uv) { return textureLod(studioMaps, vec3(uv, 0.0), 0.0).b; }
vec3 foilRoomAt(vec2 uv, float lod) {
  return textureLod(studioMaps, vec3(uv * vec2(0.5, 0.25), foilRoomLayer), lod).rgb;
}` : `
uniform sampler2D foilCreases;
uniform sampler2D foilRoom;
vec3 foilNoise(vec2 uv, float bias) { return texture2D(foilCreases, uv, bias).rgb; }
float foilSpark(vec2 uv) { return textureLod(foilCreases, uv, 0.0).b; }
vec3 foilRoomAt(vec2 uv, float lod) { return textureLod(foilRoom, uv, lod).rgb; }`}
uniform samplerCube foilSurround;
uniform float foilSurroundMix;
uniform float foilIridescenceBlur;
uniform float foilBands;
uniform vec2 foilLight;
float foldRoom(float v) { float t = mod((v - 0.2) / 0.5, 2.0); return 0.2 + 0.5 * (t > 1.0 ? 2.0 - t : t); }
`;

// Emit distinct names because glass and foil may share a fragment shader.
export function surroundConeGLSL(name: 'foilSurround' | 'glassSurround') {
  return /* glsl */`
vec4 ${name}Cone(vec3 dir, float rough, vec2 grain) {
  float width = rough * rough;
  float sLod = log2(1.0 + 48.0 * width);
  // Capture over transparent black is already premultiplied. Filter before dividing.
  vec4 avg = textureLod(${name}, dir, sLod);
  if (rough >= 0.03) {
    vec3 axis = abs(dir.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
    vec3 t = normalize(cross(axis, dir)), b = cross(dir, t);
    vec2 offset = normalize(vec2(1.0, 0.0) + grain * 0.09);
    const mat2 golden = mat2(-0.737369, 0.675490, -0.675490, -0.737369);
    avg *= 0.28;
    for (int i = 0; i < 4; ++i) {
      offset = golden * offset;
      float radius = width * 0.42 * sqrt((float(i) + 1.0) * 0.25);
      vec3 tap = dir + radius * (t * offset.x + b * offset.y);
      avg += textureLod(${name}, tap, sLod) * 0.18;
    }
  }
  float avgA = clamp(avg.a, 0.0, 1.0);
  float cov = smoothstep(0.03, 0.88, avgA);
  return vec4(avg.rgb / max(avgA, 0.03), cov);
}
`;
}

// Texture parts: look = rainbow, roughness, metal; relief = height, crease strength, foil or not
// (nothing to read while the object has no paint: undo can take it off and put it back)
const FOIL = /* glsl */`
// Fine grain that lies on the surface but keeps its size on the screen, near or far: two neighbouring sizes, blended
vec2 foilGrain(vec2 at) {
  float size = clamp(-log2(max(1e-6, length(fwidth(at))) * ${NOISE_SIZE}.0 * 0.6), 0.0, 5.0);
  float near = exp2(floor(size));
  vec2 a = at * near, b = at * near * 2.0;
  const mat2 turn = mat2(0.8, 0.6, -0.6, 0.8);
  return mix(vec2(foilSpark(a + 0.37), foilSpark(turn * a)),
    vec2(foilSpark(b + 0.37), foilSpark(turn * b)), fract(size));
}
// seen: the reflected view in the world; surf: rainbow, roughness, metal; cel: flat steps instead of gradients
${surroundConeGLSL('foilSurround')}
vec4 sampleFoilSurround(vec3 dir, float rough, vec2 grain) {
  return foilSurroundCone(dir, rough, grain);
}

vec3 foilStudioDome(vec3 dir, float rough) {
  float blur = rough * rough;
  float horizon = 0.16 + 0.32 * blur;
  vec3 floorLight = vec3(0.44, 0.405, 0.37) * (0.72 + 0.28 * abs(dir.y));
  vec3 sky = mix(vec3(0.20, 0.23, 0.27), vec3(0.74, 0.79, 0.85), smoothstep(0.0, 0.95, dir.y));
  vec3 room = mix(floorLight, sky, smoothstep(-horizon, horizon, dir.y));
  float key = dot(dir, normalize(vec3(-0.48, 0.82, 0.31)));
  float fill = dot(dir, normalize(vec3(0.86, 0.38, -0.34)));
  return room + vec3(2.6, 2.49, 2.28) * smoothstep(0.78 - 0.38 * blur, 0.98, key) / (1.0 + 2.4 * blur)
              + vec3(0.60, 0.69, 0.82) * smoothstep(0.82 - 0.36 * blur, 1.0, fill) / (1.0 + 2.0 * blur);
}

vec3 foilColour(vec3 leaf, vec3 surf, vec2 at, vec3 tint, vec3 seen, float facing, float cel) {
  // Rough leaf (粗糙度): its creases lose their sharp edges and a fine grain takes over
  float frost = cel > 0.5 ? 0.0 : surf.b * smoothstep(0.12, 0.85, surf.g);
  vec3 fine = foilNoise(at * 2.0, frost * 3.0).rgb;
  vec2 dents = foilNoise(at * ${(2 / FOIL_DENT_SCALE).toFixed(5)}, frost * 3.0).rg;
  vec2 bend = leaf.g * (fine.rg * 0.075 + dents * 0.16) * (1.0 - frost * 0.45);
  float rx = dot(seen, vec3(0.8, 0.35, -0.45)) * foilBands * 2.4;
  float ry = dot(seen, vec3(-0.3, 0.9, 0.3)) * foilBands * 2.4;
  float u = 0.44 + foilLight.x + rx * 0.3 + bend.x + fine.b * 0.024 * leaf.g;
  float v = 0.48 + foilLight.y + ry * 0.12 + bend.y;
  // Countless tiny facets, each catching the light a little differently
  vec2 facet = foilGrain(at) * frost;
  u += facet.x * 0.035;
  v = foldRoom(v + facet.y * 0.035);
  vec3 e = foilRoomAt(vec2(u, v), max(0.0, log2(1.0 + surf.g * ${FOIL_BLUR} * ${ENV_W}.0))).rgb;
  vec3 sDir;
  if (foilSurroundMix > 0.0005) {
    sDir = normalize(seen + vec3(bend.x, bend.y, 0.0) * 0.45 + vec3(facet.x, facet.y, -facet.x) * frost * 0.22);
    float domeBlend = foilSurroundMix * (0.68 - 0.12 * surf.g);
    e = mix(e, foilStudioDome(sDir, surf.g), domeBlend);
  }
  e *= 1.0 + (facet.x + facet.y) * 0.3;
  const vec3 weigh = vec3(0.2126, 0.7152, 0.0722);
  if (cel > 0.5) {
    // Three flat tones, like the light on everything else in this style
    float was = dot(e, weigh), soft = fwidth(was) + 0.01;
    e = mix(vec3(0.12), vec3(0.62), smoothstep(0.3 - soft, 0.3 + soft, was));
    e = mix(e, vec3(1.9), smoothstep(1.0 - soft, 1.0 + soft, was));
  }
  float lum = dot(e, weigh);
  float tintLum = dot(tint, weigh);
  float coat = 0.015 + 0.095 * pow(1.0 - min(1.0, tintLum), 6.0);
  vec3 matte = tint * (1.0 - surf.b) * (0.45 + lum * 0.4);
  float glow = max(0.0, lum - 1.2) * 0.16;
  vec3 metal = e * tint * (tint + (1.0 - tint) * (0.55 + 0.45 * min(1.0, lum))) * surf.b + lum * coat + matte + glow;
  if (foilSurroundMix > 0.0005) {
    vec4 sr = sampleFoilSurround(sDir, surf.g, facet);
    vec3 f0 = mix(vec3(0.04), max(tint, vec3(0.06)), surf.b);
    float fresPow = pow(1.0 - facing, 5.0) * (1.0 - surf.g * 0.65);
    vec3 fres = f0 + (vec3(1.0) - f0) * fresPow;
    vec3 envRgb = sr.rgb * (1.0 + 0.16 / (1.0 + dot(sr.rgb, weigh)));
    float envWeight = foilSurroundMix * sr.a * (0.82 - 0.18 * surf.g);
    vec3 bands = max(vec3(0.0), e - vec3(1.05)) * tint * surf.b;
    vec3 replaceable = max(vec3(0.0), metal - matte - bands);
    metal += envWeight * (envRgb * fres - replaceable);
    metal += foilSurroundMix * fresPow * (1.0 - f0) * e * surf.b * (1.0 - envWeight);
    if (cel > 0.5) {
      float l = dot(metal, weigh);
      float level = 0.12 + 0.5 * smoothstep(0.26, 0.32, l) + 1.28 * smoothstep(0.92, 1.08, l);
      metal = mix(metal, metal * (level / max(l, 0.12)), envWeight);
    }
  }
  if (surf.r > 0.0) {
    float iriBlur = clamp(foilIridescenceBlur + surf.g * 0.35, 0.0, 1.0);
    float litLow = mix(0.26, 0.14, iriBlur);
    float litHigh = mix(1.02, 1.55, iriBlur);
    float litMask = smoothstep(litLow, litHigh, lum);
    float phaseScale = mix(1.0, 0.36, iriBlur);
    float creaseScale = mix(1.0, 0.18, iriBlur);
    float turn = (rx * 1.35 + ry * 0.6 + lum * 0.22) * phaseScale + (bend.x + bend.y) * 1.6 * creaseScale;
    if (cel > 0.5) turn = floor(turn * 6.0) / 6.0;
    vec3 rawHue = 0.5 + 0.5 * cos((turn + vec3(0.0, 0.667, 0.333)) * 6.2831853);
    vec3 hue = mix(rawHue, vec3(0.5), 0.52 * iriBlur);
    float baseGain = 0.38 + 0.62 * tintLum;
    vec3 foilTint = mix(vec3(baseGain), max(tint, vec3(0.18)), 0.32);
    vec3 eFilm = e / (1.0 + 0.42 * lum);
    vec3 film = eFilm * (0.05 + hue * 1.45) * foilTint + metal * 0.12 + glow * (0.4 + hue * 0.7);
    float mixAmt = clamp(surf.r * litMask * 0.92, 0.0, 0.92);
    metal = mix(metal, film, mixAmt);
  }
  return metal * (1.0 + metal / 4.5) / (1.0 + metal * 0.72);
}
`;
const SEEN = 'inverseTransformDirection(reflect(-normalize(vViewPosition), normal), viewMatrix)';
const MAIN = /* glsl */`
#if defined( USE_BUMPMAP ) && defined( USE_ROUGHNESSMAP ) && defined( USE_MAP )
{
  vec3 leaf = texture2D(bumpMap, vBumpMapUv).rgb;
  if (leaf.b > 0.004) {
    vec3 surf = vec3(texture2D(roughnessMap, vRoughnessMapUv).r, roughnessFactor, metalnessFactor);
    vec3 metal = foilColour(leaf, surf, vMapUv, diffuseColor.rgb, ${SEEN}, clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0), 0.0);
    outgoingLight = mix(outgoingLight, metal + reflectedLight.directSpecular * (0.35 + surf.g * 0.5) + totalEmissiveRadiance, leaf.b);
  }
}
#endif
#include <opaque_fragment>`;
const MAIN_CEL = /* glsl */`
#ifdef USE_MAP
{
  vec3 leaf = texture2D(foilLeaf, vMapUv).rgb;
  if (leaf.b > 0.004) outgoingLight = mix(outgoingLight, foilColour(leaf, texture2D(foilSurf, vMapUv).rgb, vMapUv, diffuseColor.rgb, ${SEEN}, clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0), 1.0) + totalEmissiveRadiance, leaf.b);
}
#endif
#include <opaque_fragment>`;
// A normal map laid on the object does not switch the painted relief off
const BOTH = /* glsl */`#include <normal_fragment_maps>
#if defined( USE_NORMALMAP_TANGENTSPACE ) && defined( USE_BUMPMAP )
  normal = perturbNormalArb(-vViewPosition, normal, dHdxy_fwd(), faceDirection);
#endif`;

type Patch = (shader: THREE.WebGLProgramParametersWithUniforms) => void;
/** Adds a part to a material's shader; several parts live side by side, each under its own `key` */
export function extendMaterial(material: THREE.Material, key: string, patch: Patch) {
  const parts = ((material.userData.parts as Map<string, Patch> | undefined) ?? (material.userData.parts = new Map<string, Patch>())) as Map<string, Patch>;
  parts.set(key, patch);
  // Foil first: glass is laid over what it made
  material.onBeforeCompile = (shader) => { for (const k of [...parts.keys()].sort()) parts.get(k)!(shader); };
  material.customProgramCacheKey = () => [...parts.keys()].sort().join('+');
  material.needsUpdate = true;
}
export function releaseMaterial(material: THREE.Material, key: string) {
  if ((material.userData.parts as Map<string, Patch> | undefined)?.delete(key)) material.needsUpdate = true;
}

/** Teaches a painted object's material to show foil: smooth, or in the flat steps of cel shading with the paint's own textures */
export function showFoil(material: THREE.MeshStandardMaterial | THREE.MeshToonMaterial, look: FoilLook, cel?: { leaf: THREE.Texture; surf: THREE.Texture }) {
  const iridescenceBlur = Math.max(0, Math.min(1, look.iridescenceBlur ?? 0));
  const known = material.userData.foil as Record<string, THREE.IUniform> | undefined;
  if (known) {
    known.foilRoom.value = roomTexture(look.envPreset);
    known.foilRoomLayer.value = 2 + FOIL_ENV_PRESETS.indexOf(look.envPreset);
    known.foilBands.value = look.bands / 1.6;
    known.foilIridescenceBlur.value = iridescenceBlur;
    if (cel) {
      known.foilLeaf.value = cel.leaf;
      known.foilSurf.value = cel.surf;
    }
    return;
  }
  const uniforms: Record<string, THREE.IUniform> = {
    foilCreases: { value: creaseTexture() },
    foilRoom: { value: roomTexture(look.envPreset) },
    foilRoomLayer: { value: 2 + FOIL_ENV_PRESETS.indexOf(look.envPreset) },
    foilSurround: { value: dummyCubeTexture() },
    foilSurroundMix: { value: 0 },
    foilIridescenceBlur: { value: iridescenceBlur },
    foilBands: { value: look.bands / 1.6 },
    foilLight: { value: new THREE.Vector2() },
    ...(cel ? { foilLeaf: { value: cel.leaf }, foilSurf: { value: cel.surf } } : {}),
  };
  material.userData.foil = uniforms;
  extendMaterial(material, cel ? 'foil-cel' : 'foil', (shader) => {
    const shared = material.userData.parts.has('glass');
    const { foilCreases, foilRoom, foilRoomLayer, ...common } = uniforms;
    Object.assign(shader.uniforms, common, shared ? { foilRoomLayer } : { foilCreases, foilRoom });
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${PARS(shared)}${cel ? 'uniform sampler2D foilLeaf;\nuniform sampler2D foilSurf;\n' : ''}${FOIL}`)
      .replace('#include <normal_fragment_maps>', BOTH)
      .replace('#include <opaque_fragment>', cel ? MAIN_CEL : MAIN);
  });
}

/** The bands move with the scene's light */
export function lightFoil(material: THREE.Material, azimuth: number, elevation: number) {
  const foil = material.userData.foil as Record<string, THREE.IUniform> | undefined;
  (foil?.foilLight.value as THREE.Vector2 | undefined)?.set(azimuth / 180, (elevation - 45) / 180);
}

/** Updates the surrounding-scene CubeMap reflection on a foil/metal material (mix=0 disables cleanly). */
export function setFoilSurround(material: THREE.Material, cubeTex: THREE.CubeTexture | null, mix: number) {
  const foil = material.userData.foil as Record<string, THREE.IUniform> | undefined;
  if (!foil) return;
  const clamped = Math.max(0, Math.min(1, Number.isFinite(mix) ? mix : 0));
  foil.foilSurround.value = clamped > 0.0005 && cubeTex ? cubeTex : dummyCubeTexture();
  foil.foilSurroundMix.value = clamped > 0.0005 && cubeTex ? clamped : 0;
}
