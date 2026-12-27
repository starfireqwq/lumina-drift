import { BufferImageSource, type UniformGroup } from 'pixi.js';
import {
  ENV_H, ENV_W, FOIL_BLUR, FOIL_DENT_SCALE, FOIL_RELIEF, FOIL_TAPS, getFoilEnvMap, getFoilNoiseField, layerFoilShading, NOISE_SIZE,
  type FoilEnvPresetId, type LayerFoilEffect,
} from '@atelier/shared';

/** 燙金圖層樣式 on the GPU: the same steps as foilLight and layerFoilSampler in @atelier/shared (change both) */

/** Environment light goes up to this; the texture keeps its square root so the dark side stays smooth */
const ENV_MAX = 4;
const f = (v: number) => v.toFixed(4);

export const layerFoilGlsl = `
uniform sampler2D uFoilNoise;
uniform sampler2D uFoilRoom;
uniform sampler2D uFoilHeights;
uniform vec4 uFoilRange;   // xyz: crinkle field range, w: rainbow blur
uniform vec4 uFoilBase;    // rgb linear, metallic
uniform vec4 uFoilGloss;   // coat, base luminance, rainbow, blur
uniform vec4 uFoilFrame;   // cos, sin, scale, canvas pixels per field pixel
uniform vec4 uFoilOrigin;  // centre, tilt
uniform vec4 uFoilRelief;  // crease, dent, fleck, frost
uniform vec4 uFoilLight;   // towards the light, has a relief(0/1), takes the layer's own colours(0/1)
uniform float uFoilOpacity;

vec3 foilField(vec2 p, float texel) {
  float lod = floor(log2(max(1.0, 1.0 / texel)) + 0.5) + log2(max(1.0, uStride));
  return (textureLod(uFoilNoise, p / ${NOISE_SIZE}.0, lod).xyz * 2.0 - 1.0) * uFoilRange.xyz;
}
vec3 foilRoom(float u, float v) {
  float t = mod((v - 0.2) / 0.5, 2.0);
  float folded = 0.2 + 0.5 * (t > 1.0 ? 2.0 - t : t);
  vec3 e = textureLod(uFoilRoom, vec2(fract(u) + 0.5 / ${ENV_W}.0, (folded * ${ENV_H - 1}.0 + 0.5) / ${ENV_H}.0), 0.0).rgb;
  return e * e * ${ENV_MAX}.0;
}
vec3 foilLinear(vec3 c) {
  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c));
}
vec3 foiled(vec3 color, vec2 slope) {
  vec2 at = vCanvas / uFoilFrame.w;
  float broad = uFoilFrame.w * ${f(FOIL_DENT_SCALE)};
  vec3 fine = foilField(at, uFoilFrame.w);
  vec2 n = fine.xy * uFoilRelief.x + foilField(at / ${f(FOIL_DENT_SCALE)}, broad).xy * uFoilRelief.y;
  vec2 grain = uFoilRelief.w <= 0.0 ? vec2(0.0) : uFoilRelief.w * vec2(foilField(at + vec2(189.0, 71.0), uFoilFrame.w).z,
    foilField(vec2(at.x * 0.8 + at.y * 0.6, at.y * 0.8 - at.x * 0.6), uFoilFrame.w).z);
  float lean = clamp(-dot(slope, uFoilLight.xy), -1.0, 1.0);
  n.x += lean * ${f(FOIL_RELIEF.bend)};
  vec3 base = uFoilBase.rgb;
  float baseLum = uFoilGloss.y, coat = uFoilGloss.x;
  if (uFoilLight.w > 0.5) {
    base = foilLinear(color);
    baseLum = dot(base, vec3(0.2126, 0.7152, 0.0722));
    coat = 0.015 + 0.095 * pow(1.0 - baseLum, 6.0);
  }
  vec2 p = (vCanvas - uFoilOrigin.xy) * uFoilFrame.z;
  float rx = p.x * uFoilFrame.x - p.y * uFoilFrame.y;
  float ry = p.x * uFoilFrame.y + p.y * uFoilFrame.x;
  float u = uFoilOrigin.z + rx * 0.3 + n.x + fine.z * uFoilRelief.z + grain.x * 0.035;
  float v = uFoilOrigin.w + ry * 0.12 + n.y + grain.y * 0.035;
  vec3 e = foilRoom(u, v);
  float blur = uFoilGloss.w;
  if (blur > 0.004) {
    ${FOIL_TAPS.map(([x, y]) => `e += foilRoom(u + ${f(x)} * blur, v + ${f(y)} * blur);`).join('\n    ')}
    e /= ${FOIL_TAPS.length + 1}.0;
  }
  e *= (1.0 + (grain.x + grain.y) * 0.3) * (1.0 + lean * ${f(FOIL_RELIEF.facing)});
  float lum = dot(e, vec3(0.2126, 0.7152, 0.0722));
  vec3 diffuse = base * (1.0 - uFoilBase.a) * (0.45 + lum * 0.4);
  float glow = max(0.0, lum - 1.2) * 0.16;
  float depth = 0.55 + 0.45 * min(1.0, lum);
  vec3 metal = e * base * (base + (1.0 - base) * depth) * uFoilBase.a + lum * coat + diffuse + glow;
  vec3 x = metal;
  if (uFoilGloss.z > 0.0) {
    float roughness = clamp(uFoilGloss.w / ${f(FOIL_BLUR)}, 0.0, 1.0);
    float iriBlur = clamp(uFoilRange.w + roughness * 0.35, 0.0, 1.0);
    float litLow = mix(0.26, 0.14, iriBlur);
    float litHigh = mix(1.02, 1.55, iriBlur);
    float litMask = smoothstep(litLow, litHigh, lum);
    float phaseScale = mix(1.0, 0.36, iriBlur);
    float creaseScale = mix(1.0, 0.18, iriBlur);
    float phase = (rx * 1.35 + ry * 0.6 + lum * 0.22) * phaseScale + (n.x + n.y) * 1.6 * creaseScale;
    vec3 rawHue = 0.5 + 0.5 * cos((phase + vec3(0.0, 0.667, 0.333)) * 6.2831853);
    vec3 hue = mix(rawHue, vec3(0.5), 0.52 * iriBlur);
    float baseGain = 0.38 + 0.62 * baseLum;
    vec3 foilTint = mix(vec3(baseGain), max(base, vec3(0.18)), 0.32);
    vec3 eFilm = e / (1.0 + 0.42 * lum);
    vec3 film = eFilm * (0.05 + hue * 1.45) * foilTint + metal * 0.12 + glow * (0.4 + hue * 0.7);
    float mixAmt = clamp(uFoilGloss.z * litMask * 0.92, 0.0, 0.92);
    x = mix(metal, film, mixAmt);
  }
  x = (x * (1.0 + x / 4.5)) / (1.0 + x * 0.72) + max(0.0, lean) * ${f(FOIL_RELIEF.edge)} * (0.35 + 0.65 * base);
  x = clamp(x, 0.0, 1.0);
  return mix(color, mix(x * 12.92, 1.055 * pow(x, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, x)), uFoilOpacity);
}
`;

const vec4 = () => ({ value: new Float32Array(4), type: 'vec4<f32>' as const });
export const layerFoilUniforms = () => ({
  uFoilRange: vec4(), uFoilBase: vec4(), uFoilGloss: vec4(), uFoilFrame: vec4(), uFoilOrigin: vec4(), uFoilRelief: vec4(), uFoilLight: vec4(),
  uFoilOpacity: { value: 0, type: 'f32' as const },
});

const peak = (values: Float32Array) => values.reduce((most, v) => Math.max(most, Math.abs(v)), 1e-6);
let noise: { source: BufferImageSource; range: number[] } | null = null;
const rooms = new Map<FoilEnvPresetId, BufferImageSource>();

/** The crinkle field and the rooms it mirrors, made once and shared by all layers */
export function layerFoilTextures(env: FoilEnvPresetId): { noise: BufferImageSource; room: BufferImageSource } {
  if (!noise) {
    const field = getFoilNoiseField(), range = [peak(field.nx), peak(field.ny), peak(field.sparkle)];
    const bytes = new Uint8Array(NOISE_SIZE * NOISE_SIZE * 4).fill(255);
    [field.nx, field.ny, field.sparkle].forEach((values, c) => {
      for (let i = 0; i < values.length; i++) bytes[i * 4 + c] = Math.round((values[i] / range[c]) * 127.5 + 127.5);
    });
    noise = {
      range,
      source: new BufferImageSource({
        resource: bytes, width: NOISE_SIZE, height: NOISE_SIZE, format: 'rgba8unorm', alphaMode: 'no-premultiply-alpha',
        addressMode: 'repeat', scaleMode: 'linear', mipmapFilter: 'linear', autoGenerateMipmaps: true,
      }),
    };
  }
  let room = rooms.get(env);
  if (!room) {
    const light = getFoilEnvMap(env), bytes = new Uint8Array(ENV_W * ENV_H * 4).fill(255);
    for (let i = 0; i < ENV_W * ENV_H; i++) {
      for (let c = 0; c < 3; c++) bytes[i * 4 + c] = Math.round(Math.sqrt(Math.min(1, light[i * 3 + c] / ENV_MAX)) * 255);
    }
    room = new BufferImageSource({
      resource: bytes, width: ENV_W, height: ENV_H, format: 'rgba8unorm', alphaMode: 'no-premultiply-alpha',
      addressModeU: 'repeat', addressModeV: 'clamp-to-edge', scaleMode: 'linear',
    });
    rooms.set(env, room);
  }
  return { noise: noise.source, room };
}

export function setLayerFoilUniforms(group: UniformGroup, foil: LayerFoilEffect | null, canvasWidth: number, canvasHeight: number): void {
  const u = group.uniforms as Record<string, Float32Array | number>;
  u.uFoilOpacity = foil?.opacity ?? 0;
  if (!foil) return;
  const s = layerFoilShading(foil, canvasWidth, canvasHeight), set = (name: string, values: number[]) => (u[name] as Float32Array).set(values);
  layerFoilTextures(foil.env);
  set('uFoilRange', [...noise!.range, s.iridescenceBlur]);
  set('uFoilBase', [...s.base, s.metallic]);
  set('uFoilGloss', [s.coat, s.baseLum, s.iridescence, s.blur]);
  set('uFoilFrame', [s.cos, s.sin, s.scale, s.texel]);
  set('uFoilOrigin', [s.centerX, s.centerY, s.tiltU, s.tiltV]);
  set('uFoilRelief', [s.crease, s.dent, s.fleck, s.frost]);
  set('uFoilLight', [s.lightX, s.lightY, foil.relief === 'flat' ? 0 : 1, foil.ownColor ? 1 : 0]);
}
