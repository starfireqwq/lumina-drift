/** Shows one part of the paint on the objects themselves, or where the foil is in plain black and white */
import * as THREE from 'three';
import type { SurfaceChannel } from './surfacePaint3d';
import type { SurfacePaintTextures } from './scene3dThree';

export type ChannelView = SurfaceChannel | 'foil';

const PICK: Record<Exclude<ChannelView, 'color' | 'glow'>, { map: 'mrMap' | 'bumpMap' | 'glassMap'; from: [number, number, number] }> = {
  gloss: { map: 'mrMap', from: [0, 1, 0] },
  metal: { map: 'mrMap', from: [0, 0, 1] },
  rainbow: { map: 'mrMap', from: [1, 0, 0] },
  relief: { map: 'bumpMap', from: [1, 0, 0] },
  glass: { map: 'glassMap', from: [1, 0, 0] },
  foil: { map: 'bumpMap', from: [0, 0, 1] },
};

export function makeChannelMaterial(): THREE.MeshBasicMaterial {
  const material = new THREE.MeshBasicMaterial({ toneMapped: false, side: THREE.DoubleSide });
  const uniforms = { channelFrom: { value: new THREE.Vector3() }, channelMode: { value: 0 } };
  material.userData.channel = uniforms;
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform vec3 channelFrom;\nuniform int channelMode;')
      // 0: the picture as it is; 1: one value as grey; 2: the same turned round; 3: black or white
      .replace('#include <map_fragment>', `#ifdef USE_MAP
  vec4 texel = texture2D(map, vMapUv);
  float value = dot(texel.rgb, channelFrom);
  if (channelMode == 0) diffuseColor *= texel;
  else diffuseColor.rgb = vec3(channelMode == 3 ? smoothstep(0.45, 0.55, value) : pow(channelMode == 2 ? 1.0 - value : value, 2.2));
#endif`);
  };
  material.customProgramCacheKey = () => 'channel';
  return material;
}

/** What `material` shows for an object with this paint (none: how a plain object looks) */
export function showChannel(material: THREE.MeshBasicMaterial, view: ChannelView, paint: SurfacePaintTextures | null, color: string, own: THREE.Texture | null, alphaTest: number) {
  const uniforms = material.userData.channel as { channelFrom: { value: THREE.Vector3 }; channelMode: { value: number } };
  const pick = view === 'color' || view === 'glow' ? null : PICK[view];
  const map = !paint ? (view === 'color' ? own : null) : pick ? paint[pick.map] ?? null : view === 'color' ? paint.albedoMap : paint.glowMap ?? null;
  uniforms.channelMode.value = view === 'foil' ? 3 : view === 'gloss' ? 2 : pick ? 1 : 0;
  if (pick) uniforms.channelFrom.value.set(...pick.from);
  if (view === 'color') material.color.set(paint || own ? '#ffffff' : color);
  else if (map) material.color.set('#ffffff');
  else material.color.setRGB(...(view === 'relief' ? [0.5, 0.5, 0.5] : view === 'gloss' ? [0.13, 0.13, 0.13] : [0, 0, 0]) as [number, number, number], THREE.SRGBColorSpace);
  if (Boolean(material.map) !== Boolean(map) || material.map?.channel !== map?.channel || material.alphaTest !== alphaTest) material.needsUpdate = true;
  material.alphaTest = view === 'color' ? alphaTest : 0;
  material.map = map;
}
