/**
 * Glass on 3D objects. Light is bent where it enters the object and again where it leaves: before the object
 * is drawn, the scene behind it and its own far side are drawn into textures (`GlassPass`), and the ray is
 * followed through both. Where a ray meets nothing, the canvas under the 3D layer shows through; rays bent far
 * to the side see a studio with windows, which gives glass its dark and bright edges.
 */
import * as THREE from 'three';
import { dummyCubeTexture, extendMaterial, releaseMaterial, sharedStudioMaps, surroundConeGLSL } from './foilMaterial3d';

const ROOM_W = 512, ROOM_H = 256;
let room: THREE.DataTexture | null = null;
const step = (a: number, b: number, v: number) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };

/** A studio seen from the inside: grey walls, a pale floor, a tall window with bars and two lamps */
function roomTexture(): THREE.DataTexture {
  if (room) return room;
  const data = new Uint16Array(ROOM_W * ROOM_H * 4);
  const box = (az: number, el: number, at: number, half: number, low: number, high: number, soft: number) => {
    const off = Math.abs(((az - at + 540) % 360) - 180);
    return (1 - step(half - soft, half + soft, off)) * step(low - soft, low + soft, el) * (1 - step(high - soft, high + soft, el));
  };
  for (let y = 0; y < ROOM_H; y++) {
    const el = ((y + 0.5) / ROOM_H) * 180 - 90;
    for (let x = 0; x < ROOM_W; x++) {
      const az = ((x + 0.5) / ROOM_W) * 360 - 180;
      const wall = el >= 0 ? 0.05 + 0.3 * step(4, 75, el) : 0.05 + 0.3 * step(-2, -60, el);
      const bars = (1 - step(0.7, 1.5, Math.abs(((az + 540) % 360) - 180))) + (1 - step(0.7, 1.5, Math.abs(el - 44)));
      const window = box(az, el, 0, 25, 22, 66, 0.9) * Math.max(0.03, 1 - bars);
      const lamp = box(az, el, 148, 15, 12, 44, 3), strip = box(az, el, -98, 4, 4, 68, 1.5);
      const i = (y * ROOM_W + x) * 4;
      data[i] = THREE.DataUtils.toHalfFloat(wall + window * 8.6 + lamp * 2.9 + strip * 3.4);
      data[i + 1] = THREE.DataUtils.toHalfFloat(wall * 1.02 + window * 9 + lamp * 2.6 + strip * 3.5);
      data[i + 2] = THREE.DataUtils.toHalfFloat(wall * 1.07 + window * 9.6 + lamp * 2.2 + strip * 3.8);
      data[i + 3] = THREE.DataUtils.toHalfFloat(1);
    }
  }
  room = new THREE.DataTexture(data, ROOM_W, ROOM_H, THREE.RGBAFormat, THREE.HalfFloatType);
  room.wrapS = THREE.RepeatWrapping;
  room.magFilter = THREE.LinearFilter;
  room.minFilter = THREE.LinearMipmapLinearFilter;
  room.generateMipmaps = true;
  room.needsUpdate = true;
  return room;
}

const DRAW = 0, BEHIND = 1, NO_PASS = 2;

const PARS = (hasFoil: boolean) => /* glsl */`
uniform sampler2D glassMap;
uniform sampler2D glassScene;
uniform highp sampler2D glassDepth;
uniform highp sampler2D glassBack;
${hasFoil ? `uniform highp sampler2DArray studioMaps;
// Glass is inserted immediately after <common>, ahead of the foil definitions.
vec4 foilSurroundCone(vec3 dir, float rough, vec2 grain);` : `uniform sampler2D glassRoom;
uniform samplerCube glassSurround;`}
uniform float glassSurroundMix;
uniform mat4 glassView;
uniform vec4 glassInfo; // radius, near, far, width of the textures
uniform int glassMode;
uniform float glassSteps;
uniform float glassTurn;
uniform vec4 glassBackdrop;
const float GLASS_IOR = 1.5;

vec3 glassRoomAt(vec3 d, float rough) {
  vec3 w = fwidth(d);
  float lod = log2(1.0 + max(rough * rough * 90.0, max(w.x, max(w.y, w.z)) * ${(ROOM_W / 6.2832).toFixed(1)}));
  vec2 uv = vec2(atan(d.x, d.z) / 6.2831853 + 0.5 - glassTurn, asin(clamp(d.y, -1.0, 1.0)) / 3.14159265 + 0.5);
  return ${hasFoil ? 'textureLod(studioMaps, vec3(uv.x, uv.y * 0.5, 1.0), lod)' : 'textureLod(glassRoom, uv, lod)'}.rgb;
}
vec3 glassSpot(vec3 at) { vec4 c = glassView * vec4(at, 1.0); return vec3(c.xy / c.w * 0.5 + 0.5, c.w); }
bool glassOut(vec3 s) { return s.z < glassInfo.y || any(lessThan(s.xy, vec2(0.0))) || any(greaterThan(s.xy, vec2(1.0))); }
float glassSceneZ(vec2 uv) { return glassInfo.y * glassInfo.z / (glassInfo.z - textureLod(glassDepth, uv, 0.0).r * (glassInfo.z - glassInfo.y)); }

// What a ray sees after the glass, colour times cover: other objects, else the canvas (clear) or the studio
vec4 glassBehind(vec3 from, vec3 dir, vec3 view, float rough) {
  float r = glassInfo.x, last = 0.0, t = 0.03 * r;
  vec4 found = vec4(0.0);
  float grow = pow(600.0, 1.0 / glassSteps);
  vec3 s = glassSpot(from - dir * 0.03 * r);
  bool hidden = s.z - glassSceneZ(s.xy) > 0.04 * r;
  for (float i = 0.0; i < glassSteps; i++) {
    s = glassSpot(from + dir * t);
    bool leaves = glassOut(s);
    if (leaves) {
      // Look once more right where the picture ends
      float lo = last, hi = t;
      for (int k = 0; k < 7; k++) {
        float mid = (lo + hi) * 0.5;
        if (glassOut(glassSpot(from + dir * mid))) hi = mid; else lo = mid;
      }
      t = lo;
      s = glassSpot(from + dir * t);
    }
    bool under = s.z > glassSceneZ(s.xy);
    if (under && !hidden) {
      float lo = last, hi = t;
      for (int k = 0; k < 9; k++) {
        float mid = (lo + hi) * 0.5;
        vec3 m = glassSpot(from + dir * mid);
        if (m.z > glassSceneZ(m.xy)) hi = mid; else lo = mid;
      }
      vec3 h = glassSpot(from + dir * hi);
      // A surface, or the outline of something the ray only passes behind; that thing is taken to be this deep
      if (h.z - glassSceneZ(h.xy) < r * 3.2) {
        // The very edge is half background: take the colour a little further in
        vec2 way = glassSpot(from + dir * hi * 1.05).xy - h.xy;
        h.xy += way / max(length(way), 0.004) * 0.008;
        if (glassSceneZ(h.xy) > h.z + r) { hidden = under; last = t; t *= grow; if (leaves) break; continue; } // only brushed a corner
        vec2 edge = smoothstep(vec2(0.0), vec2(0.04), h.xy) * smoothstep(vec2(0.0), vec2(0.04), 1.0 - h.xy);
        found = textureLod(glassScene, h.xy, log2(1.0 + rough * rough * glassInfo.w * 0.3 * min(1.0, hi / r))) * edge.x * edge.y;
        break;
      }
    }
    if (leaves) break;
    hidden = under;
    last = t;
    t *= grow;
  }
  float side = 1.0 - smoothstep(0.5, 0.92, dot(dir, view));
  return vec4(found.rgb + (1.0 - found.a) * side * glassRoomAt(dir, rough), found.a + (1.0 - found.a) * side);
}

vec4 glassLeave(vec3 at, vec3 inside, vec3 back, vec3 view, float rough, float ior) {
  vec3 away = refract(inside, back, ior);
  if (dot(away, away) < 0.5) away = reflect(inside, back); // cannot get out here: thrown back inside
  return glassBehind(at, away, view, rough);
}

${hasFoil ? '' : surroundConeGLSL('glassSurround')}
vec4 sampleGlassSurround(vec3 dir, float rough) {
  return ${hasFoil ? 'foilSurroundCone' : 'glassSurroundCone'}(normalize(dir), rough, vec2(0.0));
}

/** Colour times cover, and cover. film: colour painted on; surf: rainbow, roughness; lit: light it sends back like a dull surface; shine: highlights */
vec4 glassLook(vec3 at, vec3 n, vec3 film, vec3 surf, vec3 lit, vec3 shine, float cel) {
  float r = glassInfo.x, rough = clamp(surf.g - 0.04, 0.0, 1.0);
  vec3 view = normalize(at - cameraPosition);
  float facing = clamp(-dot(view, n), 0.0, 1.0);
  float bounce = 0.04 + 0.96 * pow(1.0 - facing, 5.0) * (1.0 - rough * 0.7);
  float high = max(film.r, max(film.g, film.b)), low = min(film.r, min(film.g, film.b));
  // White and pale greys are clear glass, colours are stained glass, black stays black
  vec3 tint = film / max(mix(1.0, high, low / max(high, 1e-3)), 1e-3) * smoothstep(0.0, 0.3, high);
  vec3 inside = refract(view, n, 1.0 / GLASS_IOR), out1 = at, back = vec3(0.0);
  float deep = 0.0, has = 0.0;
  if (glassMode == ${DRAW}) {
    // Near the rim light crosses most of the object: start from there
    deep = r * 1.3 * (1.0 - facing) * (1.0 - facing);
    for (int i = 0; i < 9; i++) {
      vec3 p = at + inside * deep, s = glassSpot(p);
      vec4 b = textureLod(glassBack, s.xy, 0.0);
      float cover = length(b.xyz);
      if (cover < 0.35 || glassOut(s)) { deep *= 0.6; continue; }
      has = 1.0;
      back = b.xyz / cover;
      deep = clamp(deep + (b.a / cover - distance(p, cameraPosition)) * max(0.35, dot(inside, normalize(p - cameraPosition))), 0.0, r * 2.2);
    }
    out1 = at + inside * deep;
  }
  if (has < 0.5) { inside = view; back = -view; deep = 0.0; } // a thin sheet
  vec4 seen;
  if (glassMode == ${NO_PASS}) seen = vec4(0.0);
  else {
    seen = glassLeave(out1, inside, back, view, rough, GLASS_IOR);
    if (surf.r > 0.01 && has > 0.5) {
      // Rainbow: each colour bends a little differently, like a prism
      float spread = surf.r * 0.08;
      seen.r = glassLeave(out1, inside, back, view, rough, GLASS_IOR - spread).r;
      seen.b = glassLeave(out1, inside, back, view, rough, GLASS_IOR + spread).b;
    }
    // The very rim, where front and back meet: light goes round the side
    float brink = has < 0.5 ? step(facing, 0.35) : max(1.0 - smoothstep(0.03, 0.14, facing), smoothstep(-0.12, -0.02, dot(inside, back)));
    if (brink > 0.0) seen = mix(seen, glassBehind(at, normalize(view * 0.4 - n), view, rough), brink);
  }
  vec3 through = pow(tint, vec3(0.5 + 0.5 * min(1.0, deep / (r * 1.6)))) * (1.0 - bounce);
  vec3 reflDir = reflect(view, n);
  vec3 mirror = glassRoomAt(reflDir, rough);
  vec3 inner = has > 0.5 ? glassRoomAt(reflect(inside, back), rough) * tint * tint * 0.05 : vec3(0.0);
  if (glassSurroundMix > 0.0005) {
    vec4 sr = sampleGlassSurround(reflDir, rough);
    vec3 studioGlow = max(vec3(0.0), mirror - vec3(1.15)) * 0.65;
    mirror = mix(mirror, sr.rgb + studioGlow, glassSurroundMix * sr.a * 0.82);
    if (has > 0.5) {
      vec4 rear = sampleGlassSurround(reflect(inside, back), rough);
      inner = mix(inner, rear.rgb * tint * tint * 0.05, 0.3 * glassSurroundMix * rear.a);
    }
  }
  vec3 light = mirror * bounce + inner + shine;
  if (cel > 0.5) {
    // Flat steps: a crisp window, a darker rim
    float l = dot(light, vec3(0.2126, 0.7152, 0.0722)), soft = fwidth(l) + 0.01;
    light = vec3(1.5) * smoothstep(0.26 - soft, 0.26 + soft, l);
    float rim = 1.0 - smoothstep(0.38, 0.38 + fwidth(facing) + 0.01, facing);
    through = tint * mix(1.0, 0.62, rim);
    seen = mix(seen, vec4(vec3(0.75), 1.0), rim * (1.0 - seen.a) * 0.4);
  }
  // Frosted glass sends some light back
  vec3 milk = lit * rough * 0.4;
  through *= 1.0 - rough * 0.25;
  vec3 colour = seen.rgb * through + light + milk;
  // The canvas is multiplied by the tint: exact on white, close on other colours
  float dim = min(through.r, min(through.g, through.b)), bright = max(through.r, max(through.g, through.b));
  float keep = (1.0 - seen.a) * mix(dim, bright, 0.3);
  colour += max(vec3(0.0), (1.0 - seen.a) * through - keep) * 0.9;
  keep *= 1.0 - clamp(dot(light + milk, vec3(0.2126, 0.7152, 0.0722)), 0.0, 1.0);
  return vec4(colour, 1.0 - keep);
}
`;

// Foil stays foil, so gilded glass keeps its gold
const hide = (leaf: string) => /* glsl */`#include <map_fragment>
#ifdef USE_MAP
  float glassy = texture2D(glassMap, vMapUv).r * (1.0 - ${leaf});
  if (glassMode == ${BEHIND} && glassy > 0.5) discard;
#endif`;
const main = (surf: string) => /* glsl */`
float glassCover = 1.0;
#ifdef USE_MAP
if (glassy > 0.004 && glassMode != ${BEHIND}) {
  vec3 at = (vec4(-vViewPosition, 0.0) * viewMatrix).xyz + cameraPosition;
  vec4 glass = glassLook(at, inverseTransformDirection(normal, viewMatrix), diffuseColor.rgb, ${surf}, reflectedLight.directDiffuse + reflectedLight.indirectDiffuse, reflectedLight.directSpecular, GLASS_CEL);
  glass.rgb += totalEmissiveRadiance;
  glassCover = mix(1.0, glass.a, glassy);
  outgoingLight = mix(outgoingLight, glass.rgb, glassy) / max(glassCover, 1e-3);
}
#endif
#include <opaque_fragment>
gl_FragColor.a *= glassCover;`;
const FINISH = /* glsl */`#include <colorspace_fragment>
// Drawn for another glass object: colour times cover, as everything else there
if (glassBackdrop.a < -0.5) gl_FragColor.rgb *= glassCover;
else if (glassBackdrop.a > 0.5) gl_FragColor = vec4(mix(glassBackdrop.rgb, gl_FragColor.rgb, glassCover), 1.0);`;

export type GlassUniforms = Record<string, THREE.IUniform>;
const makeUniforms = (): GlassUniforms => ({
  glassMap: { value: null }, glassSurf: { value: null }, glassLeaf: { value: null }, glassScene: { value: null }, glassDepth: { value: null }, glassBack: { value: null },
  glassRoom: { value: roomTexture() }, glassSurround: { value: dummyCubeTexture() }, glassSurroundMix: { value: 0 }, glassView: { value: new THREE.Matrix4() }, glassInfo: { value: new THREE.Vector4(1, 0.1, 100, 1024) },
  glassMode: { value: NO_PASS }, glassTurn: { value: 0 }, glassSteps: { value: 48 }, glassBackdrop: { value: new THREE.Vector4() },
});

/** Shares the captured surrounding-scene CubeMap with glass reflections (mix=0 disables cleanly). */
export function setGlassSurround(uniforms: GlassUniforms | undefined, cubeTex: THREE.CubeTexture | null, mix: number) {
  if (!uniforms) return;
  const clamped = Math.max(0, Math.min(1, Number.isFinite(mix) ? mix : 0));
  uniforms.glassSurround.value = clamped > 0.0005 && cubeTex ? cubeTex : dummyCubeTexture();
  uniforms.glassSurroundMix.value = clamped > 0.0005 && cubeTex ? clamped : 0;
}

/** Glass as painted in `map` (red), on the smooth and the cel material of one object. Null: no glass any more */
export function showGlass(materials: { smooth: THREE.MeshStandardMaterial; cel: THREE.MeshToonMaterial }, map: THREE.Texture | null, paint: { mrMap: THREE.Texture; bumpMap: THREE.Texture } | null, known?: GlassUniforms): GlassUniforms | undefined {
  if (!map) {
    if (known) for (const m of [materials.smooth, materials.cel]) releaseMaterial(m, 'glass');
    return undefined;
  }
  const uniforms = known ?? makeUniforms();
  uniforms.glassMap.value = map;
  uniforms.glassSurf.value = paint?.mrMap ?? null;
  uniforms.glassLeaf.value = paint?.bumpMap ?? null;
  if (known) return uniforms;
  for (const material of [materials.smooth, materials.cel]) {
    const cel = material === materials.cel;
    extendMaterial(material, 'glass', (shader) => {
      const hasFoil = shader.fragmentShader.includes('uniform samplerCube foilSurround;');
      const hasFoilCel = shader.fragmentShader.includes('uniform sampler2D foilLeaf;');
      const ownCel = cel && !hasFoilCel;
      const paintPrefix = ownCel ? 'glass' : 'foil';
      const { glassRoom, glassSurround, glassLeaf, glassSurf, ...common } = uniforms;
      Object.assign(shader.uniforms, common, hasFoil
        ? { studioMaps: { value: sharedStudioMaps(glassRoom.value) } }
        : { glassRoom, glassSurround });
      if (ownCel) Object.assign(shader.uniforms, { glassLeaf, glassSurf });
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>\n#define GLASS_CEL ${cel ? '1.0' : '0.0'}\n${ownCel ? 'uniform sampler2D glassSurf;\nuniform sampler2D glassLeaf;' : ''}${PARS(hasFoil)}`)
        .replace('#include <map_fragment>', hide(cel ? `texture2D(${paintPrefix}Leaf, vMapUv).b` : 'texture2D(bumpMap, vBumpMapUv).b'))
        .replace('#include <metalnessmap_fragment>', cel ? '' : 'float metalnessFactor = metalness * texture2D(roughnessMap, vRoughnessMapUv).b;')
        .replace('#include <opaque_fragment>', main(cel ? `texture2D(${paintPrefix}Surf, vMapUv).rgb` : 'vec3(texture2D(roughnessMap, vRoughnessMapUv).r, roughnessFactor, 0.0)'))
        .replace('#include <colorspace_fragment>', FINISH);
    });
  }
  return uniforms;
}

/** The far side of an object: which way it faces, and how far it is from the eye */
const backMaterial = () => {
  const m = new THREE.MeshNormalMaterial({ side: THREE.BackSide, blending: THREE.NoBlending });
  m.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vFromEye;').replace('#include <project_vertex>', '#include <project_vertex>\nvFromEye = mvPosition.xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <uv_pars_fragment>', '#include <common>\nvarying vec3 vFromEye;\n#include <uv_pars_fragment>')
      .replace(/gl_FragColor = vec4[^;]+;/, 'gl_FragColor = vec4(inverseTransformDirection(normal, viewMatrix), length(vFromEye));');
  };
  return m;
};

/** How much of the light glass takes away in the middle of its shadow */
export const GLASS_VEIL = 0.26;

export type GlassShadow = THREE.MeshDepthMaterial & { glass: { value: THREE.Texture | null }; onBeforeShadow: THREE.Object3D['onBeforeShadow'] };
/** What glass blocks: only the rim for the sun behind `sun`, everything for the second one (see fitVeil) */
export function glassShadow(sun: THREE.Camera): GlassShadow {
  const m = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, side: THREE.DoubleSide });
  const rim = { value: 0 };
  const glass = { value: null as THREE.Texture | null }; // not `map`: the renderer puts the colours there
  m.onBeforeCompile = (shader) => {
    shader.uniforms.glassRim = rim;
    shader.uniforms.glassMap = glass;
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vSeen;').replace('#include <skinbase_vertex>', '#include <skinbase_vertex>\n#include <beginnormal_vertex>\n#include <skinnormal_vertex>\nvSeen = mat3(modelViewMatrix) * objectNormal;');
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vSeen;\nuniform float glassRim;\nuniform sampler2D glassMap;').replace('#include <map_fragment>', /* glsl */`
#ifdef USE_MAP
  if (glassRim > 0.5 && texture2D(glassMap, vMapUv).r > 0.5 && abs(normalize(vSeen).z) > 0.42) discard;
#endif`);
  };
  m.customProgramCacheKey = () => 'glass-shadow';
  const before: THREE.Object3D['onBeforeShadow'] = (_renderer, _object, _camera, shadowCamera) => { rim.value = shadowCamera === sun ? 1 : 0; };
  return Object.assign(m, { onBeforeShadow: before, glass });
}

/** The floor shows both shadows, each as strong as its light */
export function mixGlassShadow(m: THREE.ShadowMaterial): THREE.ShadowMaterial {
  m.onBeforeCompile = (shader) => {
    const mask = (i: number) => `getShadow(directionalShadowMap[${i}], directionalLightShadows[${i}].shadowMapSize, directionalLightShadows[${i}].shadowIntensity, directionalLightShadows[${i}].shadowBias, directionalLightShadows[${i}].shadowRadius, vDirectionalShadowCoord[${i}])`;
    shader.fragmentShader = shader.fragmentShader.replace('void main() {', `float floorShadow() {
#if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 1
  return receiveShadow ? mix(${mask(0)}, ${mask(1)}, ${GLASS_VEIL}) : 1.0;
#else
  return getShadowMask();
#endif
}
void main() {`).replace('( 1.0 - getShadowMask() )', '( 1.0 - floorShadow() )');
  };
  return m;
}

/** One glass object as the pass needs it */
export interface GlassObject { root: THREE.Object3D; uniforms: GlassUniforms }

interface Slot { scene: THREE.WebGLRenderTarget; back: THREE.WebGLRenderTarget }

export class GlassPass {
  private slots: Slot[] = [];
  private camera = new THREE.PerspectiveCamera();
  private back = backMaterial();
  private size = 0;

  private slot(i: number, size: number, phone: boolean): Slot {
    if (this.size !== size) { this.dispose(); this.size = size; }
    return (this.slots[i] ??= {
      scene: new THREE.WebGLRenderTarget(size, size, { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, samples: phone ? 0 : 4, depthTexture: new THREE.DepthTexture(size, size, THREE.UnsignedIntType) }),
      back: new THREE.WebGLRenderTarget(size, size, { type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: true }),
    });
  }

  /**
   * Draws what each glass object needs. `eye` is where the picture is taken from, whatever its lens.
   * Far objects first, so that glass shows through glass.
   */
  prepare(renderer: THREE.WebGLRenderer, scene: THREE.Scene, eye: THREE.Vector3, objects: GlassObject[], o: { size: number; phone?: boolean; turn: number; steps: number; backdrop?: THREE.Color | null }) {
    const list = objects.map((g) => {
      const ball = new THREE.Box3();
      g.root.updateWorldMatrix(true, true);
      g.root.traverse((n) => { const m = n as THREE.Mesh; if (m.isMesh && m.visible && !m.userData.outlineOf && !m.userData.edgeOf) ball.expandByObject(m, false); });
      const sphere = ball.getBoundingSphere(new THREE.Sphere());
      return { ...g, sphere, away: sphere.center.distanceTo(eye) };
    }).filter((g) => g.sphere.radius > 0 && Number.isFinite(g.sphere.radius)).sort((a, b) => b.away - a.away);
    const target = renderer.getRenderTarget(), clear = renderer.getClearColor(new THREE.Color()), alpha = renderer.getClearAlpha();
    const max = o.phone ? 2 : 4, auto = renderer.autoClear;
    renderer.autoClear = true;
    const shown = list.map((g) => g.root.visible);
    // Last time's pictures are drawn over now: nothing may read them meanwhile
    for (const { uniforms: u } of list) u.glassScene.value = u.glassDepth.value = u.glassBack.value = null;
    for (const [i, g] of list.entries()) {
      const u = g.uniforms;
      u.glassTurn.value = o.turn;
      u.glassSteps.value = o.steps;
      (u.glassBackdrop.value as THREE.Vector4).set(0, 0, 0, -1);
      // Only the nearest few bend light; the others are plain clear glass
      const index = i - Math.max(0, list.length - max);
      if (index < 0) { u.glassMode.value = NO_PASS; continue; }
      const { scene: behind, back } = this.slot(index, o.size, Boolean(o.phone));
      const cam = this.camera, r = g.sphere.radius;
      cam.position.copy(eye);
      cam.up.set(0, 1, 0);
      cam.lookAt(g.sphere.center);
      if (Math.abs(cam.getWorldDirection(new THREE.Vector3()).y) > 0.999) { cam.up.set(0, 0, 1); cam.lookAt(g.sphere.center); }
      cam.fov = g.away <= r * 1.02 ? 120 : Math.min(120, Math.max(8, THREE.MathUtils.radToDeg(Math.asin(r / g.away)) * 2 * 2.8));
      cam.aspect = 1;
      cam.near = Math.max(0.02, (g.away - r) * 0.5);
      cam.far = Math.max(200, g.away * 10);
      cam.updateProjectionMatrix();
      cam.updateMatrixWorld(true);
      const lines: THREE.Object3D[] = [];
      const own: Array<[THREE.Mesh, THREE.Material | THREE.Material[]]> = [];
      g.root.traverse((n) => {
        if ((n.userData.outlineOf || n.userData.edgeOf) && n.visible) { n.visible = false; lines.push(n); }
        else if ((n as THREE.Mesh).isMesh && n.visible) own.push([n as THREE.Mesh, (n as THREE.Mesh).material]);
      });
      list.forEach((other, k) => { other.root.visible = shown[k] && k <= i; });
      u.glassMode.value = BEHIND;
      renderer.setClearColor(0x000000, 0);
      renderer.setRenderTarget(behind);
      renderer.render(scene, cam);
      for (const [mesh] of own) mesh.material = this.back;
      renderer.setRenderTarget(back);
      renderer.render(g.root, cam);
      for (const [mesh, material] of own) mesh.material = material;
      for (const line of lines) line.visible = true;
      u.glassMode.value = DRAW;
      u.glassScene.value = behind.texture;
      u.glassDepth.value = behind.depthTexture;
      u.glassBack.value = back.texture;
      (u.glassView.value as THREE.Matrix4).multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
      (u.glassInfo.value as THREE.Vector4).set(r, cam.near, cam.far, o.size);
    }
    const shade = o.backdrop?.getRGB({ r: 0, g: 0, b: 0 }, THREE.SRGBColorSpace);
    list.forEach((g, k) => {
      g.root.visible = shown[k];
      (g.uniforms.glassBackdrop.value as THREE.Vector4).set(shade?.r ?? 0, shade?.g ?? 0, shade?.b ?? 0, shade ? 1 : 0);
    });
    renderer.setRenderTarget(target);
    renderer.setClearColor(clear, alpha);
    renderer.autoClear = auto;
  }

  dispose() {
    for (const s of this.slots) { s.scene.depthTexture?.dispose(); s.scene.dispose(); s.back.dispose(); }
    this.slots = [];
    this.size = 0;
  }
}
