import assert from 'node:assert/strict';
import test from 'node:test';
import { captureShape, shapeTrack, sampleShape, putShapeKey, computeStrokeBounds, type VectorStroke } from '@atelier/shared';
import { animationDisplay, exportSegments, frameSignature, keyedDrawingEnd } from '../src/engine/AnimationEngine';

function path(x: number): VectorStroke {
  const anchors = [0,1,2].map(i => ({ x:x+i*20, y:10+i*20, width:2+x/10, pressure:0.5+x/200 }));
  return { id: 'line', layerId: 'v', anchors, color:'#000000', createdAt:0, opacity:1, baseWidth:2,
    bounds: computeStrokeBounds(anchors,2) };
}
const base = path(0);
const keys = captureShape(captureShape(captureShape([],base,0),path(80),10),path(0),20);
test('per-segment timing, exact keys, independent strokes and no writes to source', () => {
  const original = JSON.stringify(keys);
  const track = putShapeKey(keys,{ ...keys[0],easing:'easeIn' });
  const mid = sampleShape(base,track,5);
  assert.equal(mid.anchors[0].x,10);
  assert.equal(mid.anchors[0].width,3);
  assert.equal(mid.anchors[0].pressure,0.55);
  assert.equal(sampleShape(base,track,15).anchors[0].x,40);
  assert.deepEqual(sampleShape(base,track,10).anchors,path(80).anchors);
  assert.equal(sampleShape(base,track,30).anchors[0].x,0);
  assert.equal(sampleShape({...base,id:'other'},track,5).anchors[0].x,0);
  assert.equal(JSON.stringify(keys),original);
  assert.deepEqual(base,path(0));
  assert.equal(shapeTrack(captureShape(track,mid,0),'line')[0].easing,'easeIn');
});
test('custom speed curve, stepped segments and incompatible poses', () => {
  const track = putShapeKey(keys,{...keys[0],easing:'cubicBezier',bezier:[1/3,0,2/3,0]});
  assert.ok(Math.abs(sampleShape(base,track,5).anchors[0].x-10)<0.001);
  for (const patch of [{easing:'step' as const},{anchors:[]},{closed:true}]) {
    const index = 'easing' in patch ? 0 : 1;
    assert.deepEqual(sampleShape(base,putShapeKey(keys,{...keys[index],...patch}),9).anchors,base.anchors);
  }
});
test('smooth tangents with unequal handle lengths stay aligned during rotation', () => {
  const a = path(0), b = path(20);
  Object.assign(a.anchors[0],{cp1x:-2,cp1y:10,cp2x:5,cp2y:10});
  Object.assign(b.anchors[0],{cp1x:20,cp1y:2,cp2x:20,cp2y:13});
  const p = sampleShape(a,captureShape(captureShape([],a,0),b,10),5).anchors[0];
  assert.ok(Math.abs((p.cp1x!-p.x)*(p.cp2y!-p.y)-(p.cp1y!-p.y)*(p.cp2x!-p.x))<1e-6);
  assert.equal(p.x,10);
});
test('shape-only timeline survives the static shortcut and exports every sampled frame', () => {
  const layer = { id:'v', layerType:'vector', parentId:null, isVisible:true, opacity:1, sortOrder:0, meta:{vectorShapeKeys:keys} };
  const at = (time:number) => animationDisplay([layer],{time,activeFolderId:null,onion:null},200,100);
  assert.notEqual(frameSignature(at(1)),frameSignature(at(2)));
  assert.equal(keyedDrawingEnd([layer]),21);
  assert.equal(exportSegments([layer],0,20,null,200,100).length,21);
  assert.ok(!('renderShapeFrame' in layer));
});
