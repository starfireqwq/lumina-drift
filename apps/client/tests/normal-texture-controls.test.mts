import test from 'node:test';
import assert from 'node:assert/strict';
import { createDefaultScene, createProp, normalizeScene3D } from '../src/engine/reference3d/scene3d.ts';
import { normalizeNormalTexture, normalXY } from '../src/engine/reference3d/normalTexture.ts';

test('normal orientation and strength survive scene round trips without changing old objects',()=>{
  const s=createDefaultScene();
  const o=createProp('sphere');
  assert.deepEqual(normalXY(o),[1,1]);
  s.objects=[{...o,normalDisabled:true,normalFlipY:true,normalStrength:8}];
  s.light.grayModel=true;
  const restored=normalizeScene3D(JSON.parse(JSON.stringify(s)));
  assert.equal(restored.light.grayModel,true);
  assert.equal(restored.objects[0].normalDisabled,true);
  assert.deepEqual(normalXY(restored.objects[0]),[3,-3]);
});

test('resampled tangent normals stay normalized and flipping Y preserves neutral texels',()=>{
  const source=new Uint8ClampedArray([128,128,255,255,195,206,255,255]);
  const out=normalizeNormalTexture(source,2,-2);
  assert.deepEqual([...out.slice(0,4)],[128,128,255,255]);
  assert.ok(out[4]>128 && out[5]<128);
  assert.ok(Math.abs(Math.hypot(out[4]-128,out[5]-128,out[6]-127.5)-127.5)<1);
});
