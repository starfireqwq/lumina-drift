import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeBoundsSignatureFromAlpha } from '@atelier/shared';
import { croppedSignature, probeDeformShape } from '../src/engine/deformShapeProbe.ts';

test('cropped deformation checks match padded alpha including a clipped edge and faint marks', () => {
  const w = 53, h = 33;
  for (const [left,top] of [[16,8],[-4,0],[48,29],[70,16]]) {
    for (const a of [11,12,255]) {
      const data = new Uint8ClampedArray(13*17*4);
      const canvas = new Uint8ClampedArray(w*h*4);
      for (let y=0;y<17;y++) for (let x=0;x<13;x++) {
        if ((x+y)%3===1) continue;
        data[(y*13+x)*4+3]=a;
        const u=x+left,v=y+top;
        if (u>=0 && u<w && v>=0 && v<h) canvas[(v*w+u)*4+3]=a;
      }
      assert.deepEqual(croppedSignature({left,top,right:left+13,bottom:top+17,width:13,height:17,data},w,h),
        computeBoundsSignatureFromAlpha(canvas,w,h));
    }
  }
});

test('background reader retries a changed layer once, drops a stale result and reports real errors', async () => {
  let version=0, reads=0;
  const item = {} as NonNullable<ReturnType<Parameters<typeof probeDeformShape>[0]['getLayerItem']>>;
  const lm = {getLayerItem:()=>item,getLayerVersion:()=>version,readLayerCroppedPixelsAsync:async()=>{
    if (++reads===1) {version++;throw new Error('changed during read');}
    return null;
  }};
  const run = (current=()=>true)=>probeDeformShape(lm,'layer',256,256,current);
  assert.equal((await run())?.occupiedRatio,0);
  assert.equal(reads,2);
  assert.equal(await run(()=>reads===2),null);
  lm.readLayerCroppedPixelsAsync=async()=>{reads++;version++;return null};
  assert.equal(await run(),null);
  assert.equal(reads,5);
  lm.readLayerCroppedPixelsAsync=async()=>{throw new Error('invalid pixels')};
  await assert.rejects(run(),/invalid pixels/);
});
