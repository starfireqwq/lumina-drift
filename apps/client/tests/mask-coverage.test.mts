import test from 'node:test';
import assert from 'node:assert/strict';
import { showFilterMaskCoverage } from '@atelier/shared';

const mask = {width:3,height:1,data:Uint8Array.of(0,128,255)};
test('coverage follows invert and document coordinates, including transparent canvas',()=>{
  const pixels = new Uint8Array(12);
  showFilterMaskCoverage(pixels,3,1,mask,false,'gray',0.5,false);
  assert.deepEqual([...pixels],[0,0,0,255,128,128,128,255,255,255,255,255]);
  const part = new Uint8Array(4);
  showFilterMaskCoverage(part,1,1,mask,true,'gray',1,false,{documentWidth:3,documentHeight:1,x:1,y:0});
  assert.deepEqual([...part],[127,127,127,255]);
});
test('overlay only affects the preview and fades with brush coverage',()=>{
  const pixels = new Uint8Array(12);
  showFilterMaskCoverage(pixels,3,1,mask,false,'overlay',0.6,false);
  assert.deepEqual([...pixels.slice(0,4)],[255,45,76,153]);
  assert.ok(pixels[7]>0 && pixels[7]<pixels[3]);
  assert.equal(pixels[11],0);
  assert.deepEqual([...mask.data],[0,128,255]);
});
