/**
 * Foil on 3D objects: the same creases, light bands and rainbow as the foil brush on the canvas
 * (shadeFoil in foilEnvReflection.ts), except that the light follows the reflected view, so turning the
 * object or the camera makes the bands run across it.
 */
import * as THREE from 'three';
import { ENV_H, ENV_W, FOIL_DENT_SCALE, NOISE_SIZE, getFoilEnvMap, getFoilNoiseField, FOIL_BLUR, type FoilEnvPresetId } from '../foilEnvReflection';

export interface FoilLook { envPreset: FoilEnvPresetId; bands: number; surround?: number }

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

const PARS = /* glsl */`
uniform sampler2D foilCreases;
uniform sampler2D foilRoom;
uniform samplerCube foilSurround;
uniform float foilSurroundMix;
uniform float foilBands;
uniform vec2 foilLight;
float foldRoom(float v) { float t = mod((v - 0.2) / 0.5, 2.0); return 0.2 + 0.5 * (t > 1.0 ? 2.0 - t : t); }
`;

// Texture parts: look = rainbow, roughness, metal; relief = height, crease strength, foil or not
// (nothing to read while the object has no paint: undo can take it off and put it back)
const FOIL = /* glsl */`
// Fine grain that lies on the surface but keeps its size on the screen, near or far: two neighbouring sizes, blended
vec2 foilGrain(vec2 at) {
  float size = clamp(-log2(max(1e-6, length(fwidth(at))) * ${NOISE_SIZE}.0 * 0.6), 0.0, 5.0);
  float near = exp2(floor(size));
  vec2 a = at * near, b = at * near * 2.0;
  const mat2 turn = mat2(0.8, 0.6, -0.6, 0.8);
  return mix(vec2(textureLod(foilCreases, a + 0.37, 0.0).b, textureLod(foilCreases, turn * a, 0.0).b),
    vec2(textureLod(foilCreases, b + 0.37, 0.0).b, textureLod(foilCreases, turn * b, 0.0).b), fract(size));
}
// seen: the reflected view in the world; surf: rainbow, roughness, metal; cel: flat steps instead of gradients
vec3 foilColour(vec3 leaf, vec3 surf, vec2 at, vec3 tint, vec3 seen, float cel) {
  // Rough leaf (粗糙度): its creases lose their sharp edges and a fine grain takes over
  float frost = cel > 0.5 ? 0.0 : surf.b * smoothstep(0.12, 0.85, surf.g);
  vec3 fine = texture2D(foilCreases, at * 2.0, frost * 3.0).rgb;
  vec2 dents = texture2D(foilCreases, at * ${(2 / FOIL_DENT_SCALE).toFixed(5)}, frost * 3.0).rg;
  vec2 bend = leaf.g * (fine.rg * 0.075 + dents * 0.16) * (1.0 - frost * 0.45);
  float rx = dot(seen, vec3(0.8, 0.35, -0.45)) * foilBands * 2.4;
  float ry = dot(seen, vec3(-0.3, 0.9, 0.3)) * foilBands * 2.4;
  float u = 0.44 + foilLight.x + rx * 0.3 + bend.x + fine.b * 0.024 * leaf.g;
  float v = 0.48 + foilLight.y + ry * 0.12 + bend.y;
  // Countless tiny facets, each catching the light a little differently
  vec2 facet = foilGrain(at) * frost;
  u += facet.x * 0.035;
  v = foldRoom(v + facet.y * 0.035);
  vec3 e = textureLod(foilRoom, vec2(u, v), max(0.0, log2(1.0 + surf.g * ${FOIL_BLUR} * ${ENV_W}.0))).rgb;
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
  vec3 metal = e * tint * (tint + (1.0 - tint) * (0.55 + 0.45 * min(1.0, lum))) * surf.b + lum * coat + matte + max(0.0, lum - 1.2) * 0.16;
  if (foilSurroundMix > 0.0005) {
    vec3 sDir = normalize(seen + vec3(bend.x, bend.y, 0.0) * 0.45 + vec3(facet.x, facet.y, -facet.x) * frost * 0.22);
    float sLod = clamp(surf.g * 7.2, 0.0, 7.5);
    vec4 sr = textureLod(foilSurround, sDir, sLod);
    float sVis = clamp(sr.a, 0.0, 1.0);
    if (sVis > 0.001) {
      vec3 envRgb = sr.rgb / max(sVis, 0.05);
      if (cel > 0.5) {
        float el = dot(envRgb, weigh);
        float stepL = el > 0.55 ? 1.15 : el > 0.2 ? 0.72 : 0.35;
        envRgb = envRgb / max(el, 0.05) * stepL;
      }
      vec3 metalTint = mix(vec3(1.0), mix(vec3(1.0), tint, 0.55), surf.b);
      vec3 envCol = envRgb * metalTint;
      float w = clamp(foilSurroundMix * sVis * (0.35 + 0.65 * surf.b) * (1.0 - surf.g * 0.28), 0.0, 0.92);
      // Preserve existing bright studio bands & highlights while mixing surrounding reflection cleanly
      metal = mix(metal, envCol + max(vec3(0.0), metal - vec3(0.95)) * 0.45, w);
    }
  }
  if (surf.r > 0.0) {
    float turn = rx * 0.8 + ry * 0.35 + (bend.x + bend.y) * 1.6;
    if (cel > 0.5) turn = floor(turn * 6.0) / 6.0;
    vec3 hue = 0.5 + 0.5 * cos((turn + vec3(0.0, 0.667, 0.333)) * 6.2831853);
    vec3 film = (e * 0.9 + 0.03 + 0.24 * tintLum) * (0.16 + hue * 1.1) * (0.4 + 0.6 * tintLum) + matte * (0.55 + hue * 0.65);
    metal += (film - metal) * surf.r * 0.8;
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
    vec3 metal = foilColour(leaf, surf, vMapUv, diffuseColor.rgb, ${SEEN}, 0.0);
    outgoingLight = mix(outgoingLight, metal + reflectedLight.directSpecular * (0.35 + surf.g * 0.5) + totalEmissiveRadiance, leaf.b);
  }
}
#endif
#include <opaque_fragment>`;
const MAIN_CEL = /* glsl */`
#ifdef USE_MAP
{
  vec3 leaf = texture2D(foilLeaf, vMapUv).rgb;
  if (leaf.b > 0.004) outgoingLight = mix(outgoingLight, foilColour(leaf, texture2D(foilSurf, vMapUv).rgb, vMapUv, diffuseColor.rgb, ${SEEN}, 1.0) + totalEmissiveRadiance, leaf.b);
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
  const known = material.userData.foil as Record<string, THREE.IUniform> | undefined;
  if (known) {
    known.foilRoom.value = roomTexture(look.envPreset);
    known.foilBands.value = look.bands / 1.6;
    if (cel) {
      known.foilLeaf.value = cel.leaf;
      known.foilSurf.value = cel.surf;
    }
    return;
  }
  const uniforms: Record<string, THREE.IUniform> = {
    foilCreases: { value: creaseTexture() },
    foilRoom: { value: roomTexture(look.envPreset) },
    foilSurround: { value: dummyCubeTexture() },
    foilSurroundMix: { value: 0 },
    foilBands: { value: look.bands / 1.6 },
    foilLight: { value: new THREE.Vector2() },
    ...(cel ? { foilLeaf: { value: cel.leaf }, foilSurf: { value: cel.surf } } : {}),
  };
  material.userData.foil = uniforms;
  extendMaterial(material, cel ? 'foil-cel' : 'foil', (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${PARS}${cel ? 'uniform sampler2D foilLeaf;\nuniform sampler2D foilSurf;\n' : ''}${FOIL}`)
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
