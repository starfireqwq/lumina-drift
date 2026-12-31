import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  heightToNormalEffect, renderFilterMasks, defaultFilterMaskParams, normalizeLayerFilterMasks,
  filterMaskReach, type LayerFilterMask,
} from '@atelier/shared';

const mask = (params = {}): LayerFilterMask => ({
  id:'height',kind:'heightToNormal',enabled:true,opacity:1,inverted:false,
  params:{...defaultFilterMaskParams('heightToNormal'), ...params},
});
function ramp(w: number, h: number, pixel:(x:number,y:number)=>number[]) {
  const data=new Uint8Array(w*h*4);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++)data.set(pixel(x,y),(y*w+x)*4);
  return data;
}
test('flat normal is neutral and height uses one alpha factor',()=>{
  const flat=ramp(5,5,()=>[10,10,10,255]);
  assert.deepEqual([...renderFilterMasks(flat,5,5,[mask()]).slice(0,4)],[128,128,255,255]);
  const src=ramp(5,5,x=>[x*30,x*30,x*30,128]);
  const straight=ramp(5,5,x=>[x*60,x*60,x*60,128]);
  const old=heightToNormalEffect(straight,5,5,60,false);
  const result=renderFilterMasks(src,5,5,[mask()]);
  assert.ok(result[48]<50);
  for(let i=0;i<result.length;i++)assert.ok(Math.abs(result[i]-(i%4===3?old[i]:old[i]*128/255))<=1);
});

test('alpha slope, Y convention, reverse relief and transparent margins',()=>{
  const src=ramp(5,5,(_,y)=>[0,0,0,y*60]);
  const byAlpha=(params={})=>renderFilterMasks(src,5,5,[mask({fromAlpha:true,...params})]);
  assert.equal(renderFilterMasks(src,5,5,[mask()])[49],60);
  assert.ok(byAlpha()[49]<30);
  assert.ok(byAlpha({invertY:true})[49]>90);
  assert.ok(byAlpha({reverseHeight:true})[49]>90);
  assert.deepEqual([...byAlpha().slice(0,4)],[0,0,0,0]);
});
test('smoothed region matches whole image, masked areas stay untouched after reopening',()=>{
  const src=ramp(20,5,(x,y)=>[x%3*110,(x*y)%255,0,255]);
  const m=mask({reverseHeight:true,normalSmoothing:2});
  const saved=normalizeLayerFilterMasks(JSON.parse(JSON.stringify([m])));
  assert.equal(saved[0].kind,m.kind);
  assert.equal(filterMaskReach(saved[0]),3);
  const full=renderFilterMasks(src,20,5,saved);
  const part=ramp(12,5,(x,y)=>[...src.slice((y*20+x+5)*4,(y*20+x+6)*4)]);
  const cut=renderFilterMasks(part,12,5,saved);
  for(let y=0;y<5;y++)assert.deepEqual(full.slice((y*20+8)*4,(y*20+14)*4),cut.slice((y*12+3)*4,(y*12+9)*4));
  const images=new Map([['height',{width:1,height:1,data:new Uint8Array([0])}]]);
  assert.deepEqual(renderFilterMasks(src,20,5,saved,{images}),src);
  assert.deepEqual(renderFilterMasks(src,20,5,[{...m,inverted:true}],{images}),full);
});
