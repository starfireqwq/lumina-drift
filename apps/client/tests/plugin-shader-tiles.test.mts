import assert from 'node:assert/strict';
import test from 'node:test';
import { parsePlugin } from '../src/plugins/pluginApi';
import { buildPluginFragmentShader, planFilterTiles, windowAround } from '../src/plugins/pluginShaderRunner';

test('tiles cover the picture once and read as far as the shader does', () => {
  const [width, height, pad, side] = [6000, 4500, 49, 4096];
  const seen = new Uint8Array(width * height);
  for (const { core, read } of planFilterTiles(width, height, { x: 0, y: 0, w: width, h: height }, pad, side)) {
    assert.ok(read.w <= side && read.h <= side);
    assert.equal(read.x, Math.max(0, core.x - pad));
    assert.equal(read.y + read.h, Math.min(height, core.y + core.h + pad));
    for (let y = core.y; y < core.y + core.h; y++) for (let x = core.x; x < core.x + core.w; x++) seen[y * width + x]++;
  }
  assert.ok(seen.every((count) => count === 1));
});

test('a selection that fits gets a window around it; a bigger one does not', () => {
  assert.deepEqual(windowAround({ minX: 5900, minY: 10, maxX: 5999, maxY: 60 }, 6000, 4500, 4096), { x: 1904, y: 0, w: 4096, h: 4096 });
  assert.equal(windowAround({ minX: 0, minY: 0, maxX: 5000, maxY: 60 }, 6000, 4500, 4096), null);
});

test('a shader that reads the picture without saying how far needs all of it, also after being stored', () => {
  const plugin = (filter: object) => parsePlugin({
    id: 'glsl-test', name: 'Test', author: 'Test', description: 'Test', version: '1.0.0', apiVersion: 2, permissions: ['filters'], commands: [], panels: [], tools: [], script: '',
    filters: [{ id: 'f', label: 'F', group: 'effect', engine: 'glsl', params: [], ...filter }],
  });
  const reads = 'vec4 luminaFilter(vec2 uv, vec4 color) { return texture2D(u_image, uv + u_texelSize); }';
  const own = 'vec4 luminaFilter(vec2 uv, vec4 color) { return color.bgra; }';
  const first = plugin({ fragmentShader: reads });
  assert.equal(first.filters[0].wholeImage, true);
  assert.equal(parsePlugin(JSON.parse(JSON.stringify(first))).filters[0].wholeImage, true);
  assert.equal(plugin({ fragmentShader: reads, tilePadding: 200 }).filters[0].wholeImage, undefined);
  assert.equal(plugin({ fragmentShader: own }).filters[0].wholeImage, undefined);
  assert.throws(() => plugin({ fragmentShader: reads, tilePadding: 513 }));
});

test("the plugin's reads and position are routed through the tile helpers", () => {
  const shader = buildPluginFragmentShader('void main() { gl_FragColor = texture2D(u_image, gl_FragCoord.xy / u_resolution); }', []);
  assert.match(shader, /void lumina_pluginMain\(\) \{ gl_FragColor = lumina_texture2D\(u_image, lumina_fragCoord\.xy/);
});
