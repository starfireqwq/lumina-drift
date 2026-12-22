/**
 * Foil on 3D objects: the same creases, light bands and rainbow as the foil brush on the canvas
 * (shadeFoil in foilEnvReflection.ts), except that the light follows the reflected view, so turning the
 * object or the camera makes the bands run across it.
 */
import * as THREE from 'three';
import { ENV_H, ENV_W, FOIL_DENT_SCALE, NOISE_SIZE, getFoilEnvMap, getFoilNoiseField, type FoilEnvPresetId } from '../foilEnvReflection';

export interface FoilLook { envPreset: FoilEnvPresetId; bands: number }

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
uniform float foilBands;
uniform vec2 foilLight;
float foldRoom(float v) { float t = mod((v - 0.2) / 0.5, 2.0); return 0.2 + 0.5 * (t > 1.0 ? 2.0 - t : t); }
`;

// Texture parts: look = rainbow, roughness, metal; relief = height, crease strength, foil or not
// (nothing to read while the object has no paint: undo can take it off and put it back)
const MAIN = /* glsl */`
#if defined( USE_BUMPMAP ) && defined( USE_ROUGHNESSMAP ) && defined( USE_MAP )
{
  vec3 leaf = texture2D(bumpMap, vBumpMapUv).rgb;
  if (leaf.b > 0.004) {
    vec3 foilSeen = inverseTransformDirection(reflect(-normalize(vViewPosition), normal), viewMatrix);
    vec3 fine = texture2D(foilCreases, vMapUv * 2.0).rgb;
    vec2 dents = texture2D(foilCreases, vMapUv * ${(2 / FOIL_DENT_SCALE).toFixed(5)}).rg;
    vec2 bend = leaf.g * (fine.rg * 0.075 + dents * 0.16);
    float rx = dot(foilSeen, vec3(0.8, 0.35, -0.45)) * foilBands * 2.4;
    float ry = dot(foilSeen, vec3(-0.3, 0.9, 0.3)) * foilBands * 2.4;
    float u = 0.44 + foilLight.x + rx * 0.3 + bend.x + fine.b * 0.024 * leaf.g;
    float v = foldRoom(0.48 + foilLight.y + ry * 0.12 + bend.y);
    vec3 e = textureLod(foilRoom, vec2(u, v), max(0.0, log2(1.0 + roughnessFactor * 0.11 * ${ENV_W}.0))).rgb;
    float lum = dot(e, vec3(0.2126, 0.7152, 0.0722));
    vec3 tint = diffuseColor.rgb;
    float tintLum = dot(tint, vec3(0.2126, 0.7152, 0.0722));
    float coat = 0.015 + 0.095 * pow(1.0 - min(1.0, tintLum), 6.0);
    vec3 matte = tint * (1.0 - metalnessFactor) * (0.45 + lum * 0.4);
    vec3 metal = e * tint * (tint + (1.0 - tint) * (0.55 + 0.45 * min(1.0, lum))) * metalnessFactor + lum * coat + matte + max(0.0, lum - 1.2) * 0.16;
    float shine = texture2D(roughnessMap, vRoughnessMapUv).r;
    if (shine > 0.0) {
      vec3 hue = 0.5 + 0.5 * cos((rx * 0.8 + ry * 0.35 + (bend.x + bend.y) * 1.6 + vec3(0.0, 0.667, 0.333)) * 6.2831853);
      vec3 film = (e * 0.9 + 0.03 + 0.24 * tintLum) * (0.16 + hue * 1.1) * (0.4 + 0.6 * tintLum) + matte * (0.55 + hue * 0.65);
      metal += (film - metal) * shine * 0.8;
    }
    metal = metal * (1.0 + metal / 4.5) / (1.0 + metal * 0.72);
    outgoingLight = mix(outgoingLight, metal + reflectedLight.directSpecular * 0.35, leaf.b);
  }
}
#endif
#include <opaque_fragment>`;

/** Teaches a painted object's material to show foil */
export function showFoil(material: THREE.MeshStandardMaterial, look: FoilLook) {
  const known = material.userData.foil as Record<string, THREE.IUniform> | undefined;
  if (known) {
    known.foilRoom.value = roomTexture(look.envPreset);
    known.foilBands.value = look.bands / 1.6;
    return;
  }
  const uniforms: Record<string, THREE.IUniform> = {
    foilCreases: { value: creaseTexture() },
    foilRoom: { value: roomTexture(look.envPreset) },
    foilBands: { value: look.bands / 1.6 },
    foilLight: { value: new THREE.Vector2() },
  };
  material.userData.foil = uniforms;
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${PARS}`)
      .replace('#include <opaque_fragment>', MAIN);
  };
  material.customProgramCacheKey = () => 'foil';
  material.needsUpdate = true;
}

/** The bands move with the scene's light */
export function lightFoil(material: THREE.MeshStandardMaterial, azimuth: number, elevation: number) {
  const foil = material.userData.foil as Record<string, THREE.IUniform> | undefined;
  (foil?.foilLight.value as THREE.Vector2 | undefined)?.set(azimuth / 180, (elevation - 45) / 180);
}
