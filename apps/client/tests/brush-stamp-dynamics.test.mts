import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AbrParser, evaluateDynamicChannel, exportPresetsToAbr, normalizeBrushDynamics, type AtelierBrushPreset,
} from '@atelier/shared';

const preset = (properties: Record<string, unknown>) => ({
  id: 'b', name: 'b', createdAt: 1,
  properties: { size: 40, minSize: 0, opacity: 1, flow: 1, hardness: 0.8, spacing: 0.2, stabilizerLevel: 0, scatter: 0, isEraser: false, ...properties },
}) as unknown as AtelierBrushPreset;

/** Out to a brush file and back in, the way other apps' files arrive */
async function throughFile(properties: Record<string, unknown>) {
  const bytes = await exportPresetsToAbr([preset(properties)]);
  return new AbrParser(bytes).parse()[0];
}

test('tip roundness: pressure opens a flat tip, never flatter than its minimum', () => {
  const channel = normalizeBrushDynamics({ roundness: { pressure: true, min: 0.25 } })!.roundness;
  const at = (pressure: number) => evaluateDynamicChannel(channel, { pressure, tilt: 0, velocity: 0, rand: 0 });
  assert.deepEqual([at(0), at(1)], [0.25, 1]);
  assert.ok(at(0.5) > 0.5 && at(0.5) < 1);
});

test('tip roundness survives a brush file, and a brush without it stays without it', async () => {
  const varied = await throughFile({ roundness: 0.8, dynamics: { roundness: { pressure: true, random: 0.4, min: 0.5 } } });
  assert.deepEqual(varied.dynamics?.roundness, { pressure: true, tilt: false, random: 0.4, min: 0.5 });
  assert.equal((await throughFile({ roundness: 0.8 })).dynamics?.roundness, undefined);
});
