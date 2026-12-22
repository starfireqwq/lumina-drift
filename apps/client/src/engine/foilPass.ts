import { BufferImageSource, GlProgram, Mesh, MeshGeometry, Shader, Texture, UniformGroup } from 'pixi.js';
import {
  FOIL_DENT_SCALE, FOIL_TAPS, foilShading, getFoilEnvMap, getFoilNoiseField, type FoilEnvPresetId, type FoilRenderParams,
} from './foilEnvReflection';

/**
 * 燙金 on the GPU: the same shading as foilEnvReflection.ts (change both), so a big brush does not
 * have to work out every pixel on the main thread.
 */
const NOISE = 512;
const ENV_W = 256;
const ENV_H = 128;
/** Environment light goes up to this; the texture keeps its square root so the dark side stays smooth */
const ENV_MAX = 4;

const vertex = /* glsl */ `
in vec2 aPosition;
in vec2 aUV;
out vec2 vCanvas;
uniform mat3 uProjectionMatrix;
uniform mat3 uWorldTransformMatrix;
uniform mat3 uTransformMatrix;
uniform vec4 uBox;
void main() {
  gl_Position = vec4((uProjectionMatrix * uWorldTransformMatrix * uTransformMatrix * vec3(aPosition * uBox.zw, 1.0)).xy, 0.0, 1.0);
  vCanvas = uBox.xy + aUV * uBox.zw;
}`;

const fragment = /* glsl */ `
in vec2 vCanvas;
out vec4 finalColor;
uniform sampler2D uNoise;
uniform sampler2D uEnv;
uniform vec4 uNoiseRange;
uniform vec4 uBase;    // rgb linear, metallic
uniform vec4 uGloss;   // coat, base luminance, rainbow, blur
uniform vec4 uFrame;   // cos, sin, scale, -
uniform vec4 uOrigin;  // centre, tilt
uniform vec4 uRelief;  // crease, dent, fleck, frost

vec3 field(vec2 p) {
  return (texture(uNoise, (p + 0.5) / ${NOISE}.0).xyz * 2.0 - 1.0) * uNoiseRange.xyz;
}
float foldV(float v) {
  float t = mod((v - 0.2) / 0.5, 2.0);
  return 0.2 + 0.5 * (t > 1.0 ? 2.0 - t : t);
}
vec3 room(float u, float v) {
  vec3 e = texture(uEnv, vec2(fract(u) + 0.5 / ${ENV_W}.0, (foldV(v) * ${ENV_H - 1}.0 + 0.5) / ${ENV_H}.0)).rgb;
  return e * e * ${ENV_MAX}.0;
}
void main() {
  vec3 fine = field(vCanvas);
  vec2 n = fine.xy * uRelief.x + field(vCanvas / ${FOIL_DENT_SCALE}).xy * uRelief.y;
  vec2 p = (vCanvas - uOrigin.xy) * uFrame.z;
  float rx = p.x * uFrame.x - p.y * uFrame.y;
  float ry = p.x * uFrame.y + p.y * uFrame.x;
  vec2 grain = uRelief.w <= 0.0 ? vec2(0.0) : uRelief.w * vec2(field(vCanvas + vec2(189.0, 71.0)).z,
    field(vec2(vCanvas.x * 0.8 + vCanvas.y * 0.6, vCanvas.y * 0.8 - vCanvas.x * 0.6)).z);
  float u = uOrigin.z + rx * 0.3 + n.x + fine.z * uRelief.z + grain.x * 0.035;
  float v = uOrigin.w + ry * 0.12 + n.y + grain.y * 0.035;
  vec3 e = room(u, v);
  float blur = uGloss.w;
  if (blur > 0.004) {
    ${FOIL_TAPS.map(([x, y]) => `e += room(u + ${x.toFixed(2)} * blur, v + ${y.toFixed(2)} * blur);`).join('\n    ')}
    e /= ${FOIL_TAPS.length + 1}.0;
  }
  e *= 1.0 + (grain.x + grain.y) * 0.3;
  float lum = dot(e, vec3(0.2126, 0.7152, 0.0722));
  vec3 base = uBase.rgb;
  vec3 diffuse = base * (1.0 - uBase.a) * (0.45 + lum * 0.4);
  float glow = max(0.0, lum - 1.2) * 0.16;
  float depth = 0.55 + 0.45 * min(1.0, lum);
  vec3 metal = e * base * (base + (1.0 - base) * depth) * uBase.a + lum * uGloss.x + diffuse + glow;
  vec3 hue = 0.5 + 0.5 * cos((rx * 0.8 + ry * 0.35 + (n.x + n.y) * 1.6 + vec3(0.0, 0.667, 0.333)) * 6.2831853);
  vec3 film = (e * 0.9 + 0.03 + 0.24 * uGloss.y) * (0.16 + hue * 1.1) * (0.4 + 0.6 * uGloss.y) + diffuse * (0.55 + hue * 0.65);
  vec3 x = mix(metal, film, uGloss.z * 0.8);
  x = clamp((x * (1.0 + x / 4.5)) / (1.0 + x * 0.72), 0.0, 1.0);
  finalColor = vec4(mix(x * 12.92, 1.055 * pow(x, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, x)), 1.0);
}`;

const vec4 = () => ({ value: new Float32Array(4), type: 'vec4<f32>' as const });
const peak = (values: Float32Array) => values.reduce((m, v) => Math.max(m, Math.abs(v)), 1e-6);

export class FoilPass {
  private readonly uniforms = new UniformGroup({
    uBox: vec4(), uNoiseRange: vec4(), uBase: vec4(), uGloss: vec4(), uFrame: vec4(), uOrigin: vec4(), uRelief: vec4(),
  });
  private readonly noise: BufferImageSource;
  private readonly rooms = new Map<FoilEnvPresetId, BufferImageSource>();
  private readonly shader: Shader;
  readonly mesh: Mesh<MeshGeometry, Shader>;

  constructor() {
    const field = getFoilNoiseField();
    const range = [peak(field.nx), peak(field.ny), peak(field.sparkle)];
    const bytes = new Uint8Array(NOISE * NOISE * 4);
    for (let i = 0; i < NOISE * NOISE; i++) {
      bytes[i * 4] = Math.round((field.nx[i] / range[0]) * 127.5 + 127.5);
      bytes[i * 4 + 1] = Math.round((field.ny[i] / range[1]) * 127.5 + 127.5);
      bytes[i * 4 + 2] = Math.round((field.sparkle[i] / range[2]) * 127.5 + 127.5);
      bytes[i * 4 + 3] = 255;
    }
    this.noise = new BufferImageSource({
      resource: bytes, width: NOISE, height: NOISE, format: 'rgba8unorm', alphaMode: 'no-premultiply-alpha',
      addressMode: 'repeat', scaleMode: 'linear',
    });
    this.uniforms.uniforms.uNoiseRange.set(range);
    this.shader = new Shader({
      glProgram: GlProgram.from({ vertex, fragment, name: 'lumina-foil', preferredFragmentPrecision: 'highp' }),
      resources: {
        foil: this.uniforms,
        uNoise: this.noise, uNoiseSampler: this.noise.style,
        uEnv: this.noise, uEnvSampler: this.noise.style,
      },
    });
    this.mesh = new Mesh({
      geometry: new MeshGeometry({
        positions: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
        uvs: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
        indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      }),
      shader: this.shader,
      texture: Texture.WHITE,
    });
    this.mesh.blendMode = 'source-atop' as never;
  }

  private room(preset: FoilEnvPresetId): BufferImageSource {
    let source = this.rooms.get(preset);
    if (!source) {
      const env = getFoilEnvMap(preset);
      const bytes = new Uint8Array(ENV_W * ENV_H * 4);
      for (let i = 0; i < ENV_W * ENV_H; i++) {
        for (let c = 0; c < 3; c++) bytes[i * 4 + c] = Math.round(Math.sqrt(Math.min(1, env[i * 3 + c] / ENV_MAX)) * 255);
        bytes[i * 4 + 3] = 255;
      }
      source = new BufferImageSource({
        resource: bytes, width: ENV_W, height: ENV_H, format: 'rgba8unorm', alphaMode: 'no-premultiply-alpha',
        addressModeU: 'repeat', addressModeV: 'clamp-to-edge', scaleMode: 'linear',
      });
      this.rooms.set(preset, source);
    }
    return source;
  }

  /** Sets the mesh to shade a canvas-aligned box; it draws at 0,0 of the target, over what is painted there */
  prepare(x: number, y: number, w: number, h: number, canvasWidth: number, canvasHeight: number, params: FoilRenderParams): Mesh<MeshGeometry, Shader> {
    const s = foilShading(canvasWidth, canvasHeight, params);
    const u = this.uniforms.uniforms;
    u.uBox.set([x, y, w, h]);
    u.uBase.set([...s.base, s.metallic]);
    u.uGloss.set([s.coat, s.baseLum, s.iridescence, s.blur]);
    u.uFrame.set([s.cos, s.sin, s.scale, 0]);
    u.uOrigin.set([s.centerX, s.centerY, s.tiltU, s.tiltV]);
    u.uRelief.set([s.crease, s.dent, s.fleck, s.frost]);
    this.uniforms.update();
    const room = this.room(params.envPreset);
    this.shader.resources.uEnv = room;
    this.shader.resources.uEnvSampler = room.style;
    return this.mesh;
  }

  destroy(): void {
    this.mesh.destroy();
    this.shader.destroy();
    this.noise.destroy();
    for (const room of this.rooms.values()) room.destroy();
    this.rooms.clear();
  }
}
