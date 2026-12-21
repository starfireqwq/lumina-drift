import { Filter, GlProgram, UniformGroup } from 'pixi.js';
import type { NormalPreviewState } from '../normalPreviewStore';

const normalPreviewVert = `
in vec2 aPosition;
out vec2 vTextureCoord;

uniform vec4 uInputSize;
uniform vec4 uOutputFrame;
uniform vec4 uOutputTexture;

vec4 filterVertexPosition(void) {
  vec2 position = aPosition * uOutputFrame.zw + uOutputFrame.xy;
  position.x = position.x * (2.0 / uOutputTexture.x) - 1.0;
  position.y = position.y * (2.0 * uOutputTexture.z / uOutputTexture.y) - uOutputTexture.z;
  return vec4(position, 0.0, 1.0);
}

vec2 filterTextureCoord(void) {
  return aPosition * (uOutputFrame.zw * uInputSize.zw);
}

void main(void) {
  gl_Position = filterVertexPosition();
  vTextureCoord = filterTextureCoord();
}
`;

const normalPreviewFrag = `
precision highp float;

in vec2 vTextureCoord;
out vec4 finalColor;

uniform sampler2D uTexture;
uniform vec3 uLightDir;
uniform vec3 uDirectColor;
uniform vec3 uAmbientColor;
uniform vec3 uAlbedoColor;
uniform vec4 uParams; // x = directIntensity, y = ambientIntensity, z = specular, w = invertY

void main(void) {
  vec4 src = texture(uTexture, vTextureCoord);
  if (src.a <= 0.001) {
    finalColor = vec4(0.0);
    return;
  }
  vec3 straight = clamp(src.rgb / src.a, 0.0, 1.0);
  vec3 n = straight * 2.0 - 1.0;
  if (uParams.w > 0.5) n.y = -n.y;
  n.z = max(0.02, n.z);
  n = normalize(n);

  vec3 L = normalize(uLightDir);
  float ndotl = max(0.0, dot(n, L));
  vec3 H = normalize(L + vec3(0.0, 0.0, 1.0));
  float spec = pow(max(0.0, dot(n, H)), 28.0) * uParams.z * 0.65;

  vec3 lit = uAlbedoColor * (uAmbientColor * (uParams.y * 0.55) + uDirectColor * (uParams.x * ndotl))
           + uDirectColor * spec;
  lit = clamp(lit, 0.0, 1.0);
  finalColor = vec4(lit * src.a, src.a);
}
`;

function hexToRgb3(hex: string): [number, number, number] {
  const clean = hex.trim().replace(/^#/, '');
  const full = clean.length === 3 ? clean.replace(/(.)/g, '$1$1') : clean.slice(0, 6).padEnd(6, '0');
  const n = parseInt(full, 16) || 0;
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export class TangentNormal25DFilter extends Filter {
  private readonly normalUniforms: UniformGroup;

  constructor(state: NormalPreviewState) {
    const normalUniforms = new UniformGroup({
      uLightDir: { value: new Float32Array([0, 0, 1]), type: 'vec3<f32>' },
      uDirectColor: { value: new Float32Array([1, 1, 1]), type: 'vec3<f32>' },
      uAmbientColor: { value: new Float32Array([0.6, 0.7, 0.85]), type: 'vec3<f32>' },
      uAlbedoColor: { value: new Float32Array([0.85, 0.87, 0.91]), type: 'vec3<f32>' },
      uParams: { value: new Float32Array([1.1, 0.65, 0.55, 0]), type: 'vec4<f32>' },
    });
    super({
      glProgram: GlProgram.from({
        vertex: normalPreviewVert,
        fragment: normalPreviewFrag,
        name: 'lumina-tangent-normal-25d-preview',
      }),
      resolution: 'inherit',
      resources: { normalUniforms },
    });
    this.normalUniforms = normalUniforms;
    this.syncFromState(state);
  }

  public syncFromState(state: NormalPreviewState): void {
    const deg = Math.PI / 180;
    const az = state.light.azimuth * deg;
    const el = state.light.elevation * deg;
    const u = this.normalUniforms.uniforms;
    const dir = u.uLightDir as Float32Array;
    dir[0] = Math.cos(el) * Math.sin(az);
    dir[1] = Math.sin(el);
    dir[2] = Math.cos(el) * Math.cos(az);

    const [dr, dg, db] = hexToRgb3(state.light.color);
    const dc = u.uDirectColor as Float32Array;
    dc[0] = dr; dc[1] = dg; dc[2] = db;

    const [ar, ag, ab] = hexToRgb3(state.light.ambient.color);
    const ac = u.uAmbientColor as Float32Array;
    ac[0] = ar; ac[1] = ag; ac[2] = ab;

    const [br, bg, bb] = hexToRgb3(state.albedoColor);
    const bc = u.uAlbedoColor as Float32Array;
    bc[0] = br; bc[1] = bg; bc[2] = bb;

    const p = u.uParams as Float32Array;
    p[0] = state.light.intensity;
    p[1] = state.light.ambient.intensity;
    p[2] = state.specular;
    p[3] = state.invertY ? 1 : 0;
    this.normalUniforms.update();
  }
}
