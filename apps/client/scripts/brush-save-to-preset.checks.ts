import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AtelierBrushPreset } from '@atelier/shared';
import type { BrushProperties } from '../src/engine/BrushRenderer';
import { brushPresetFromProps } from '../src/utils/brushPresetSnapshot';

export function runBrushSaveToPresetChecks(): void {
  const base = { id: 'brush-1', name: 'Ink', category: 'Custom', createdAt: 123 };
  const props: BrushProperties = {
    size: 28, minSize: 2, color: '#123456', secondaryColor: '#abcdef',
    opacity: 0.9, flow: 0.57, hardness: 0.41, spacing: 0.23, isEraser: false,
    stabilizerLevel: 4, antiAlias: 'strong', scatter: 0.12, pressureCurve: 'linear',
    customBrushUrl: 'data:image/png;base64,dGlw',
    customTextureUrl: 'data:image/png;base64,dGV4dHVyZQ==',
    dualTipUrl: 'data:image/png;base64,ZHVhbA==',
    tipUrls: ['data:image/png;base64,dGlwMg=='],
    colorDynamics: { scope: 'perStroke', hueJitter: 0.25 },
  };
  const properties = {
    size: 28, minSize: 2, color: '#123456', opacity: 0.9, flow: 0.57, hardness: 0.41,
    spacing: 0.23, isEraser: false, stabilizerLevel: 4, scatter: 0.12, pressureCurve: 'linear',
    customTextureUrl: props.customTextureUrl, dualTipUrl: props.dualTipUrl,
    tipUrls: props.tipUrls, colorDynamics: props.colorDynamics, antiAlias: 'strong',
  };
  const expected: AtelierBrushPreset = {
    ...base,
    version: '2.0',
    properties,
    tipDataUrl: props.customBrushUrl,
    textureDataUrl: props.customTextureUrl,
    dualTipDataUrl: props.dualTipUrl,
    tipUrls: props.tipUrls,
  };

  const created = brushPresetFromProps(props, base);
  assert.deepEqual(created, expected);
  assert.notStrictEqual(created.tipUrls, props.tipUrls);
  assert.notStrictEqual(created.properties.tipUrls, props.tipUrls);
  assert.notStrictEqual(created.properties.colorDynamics, props.colorDynamics);

  const metadata = { author: 'Studio', description: 'Ink brush', tags: ['Ink'], version: '1.0' };
  const original: AtelierBrushPreset = {
    ...expected,
    ...metadata,
    properties: { ...expected.properties, flow: 0.1, spacing: 0.4, hardness: 0.87 },
    tipDataUrl: 'old-tip', textureDataUrl: 'old-texture', dualTipDataUrl: 'old-dual-tip', tipUrls: ['old-tip'],
  };
  const updated = brushPresetFromProps(props, original);
  assert.deepEqual(updated, { ...expected, ...metadata });
  assert.equal(original.properties.flow, 0.1);
  assert.equal(original.tipDataUrl, 'old-tip');

  const cleared = brushPresetFromProps({
    ...props, customBrushUrl: null, customTextureUrl: null, dualTipUrl: null,
    tipUrls: undefined, colorDynamics: undefined,
  }, original);
  assert.equal(cleared.tipDataUrl, null);
  assert.equal(cleared.textureDataUrl, null);
  assert.equal(cleared.dualTipDataUrl, null);
  assert.equal(cleared.tipUrls, undefined);
  assert.equal(cleared.properties.tipUrls, undefined);
  assert.equal(cleared.properties.colorDynamics, undefined);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runBrushSaveToPresetChecks();
  console.log('ok');
}
