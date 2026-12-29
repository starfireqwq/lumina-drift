import assert from 'node:assert/strict';
import test from 'node:test';
import { computeStrokeBounds } from '@atelier/shared';
import { matchLines, tweenLines, type LineMatch } from '../src/engine/inbetween';
import { TweenWorker } from '../src/engine/inbetweenJob';
import { drawLines, type TracedLines } from '../src/engine/lineTrace';
import {
  applyMotionGuides, computeTurningSignature, detectCurveIntersections, detectSelfIntersectionAndFoldZones,
  interpolateCurveArcRotation, regularizeArapFrame, turningDistance,
} from '../src/engine/inbetweenV2';

type Point = [number, number];
function lines(...curves: Point[][]): TracedLines {
  const p = curves.flat(), n = p.length;
  let to = 0;
  return {
    x: Float32Array.from(p, v => v[0]), y: Float32Array.from(p, v => v[1]),
    r: new Float32Array(n).fill(1.5), opacity: new Float32Array(n).fill(1),
    color: new Uint32Array(n), joint: new Int32Array(n), step: 2,
    curves: curves.map(c => ({ from: to, to: to += c.length, closed: false })),
  };
}
function identity(p: TracedLines): LineMatch {
  const n = p.x.length;
  return { x: p.x, y: p.y, a: new Float32Array(n).fill(1), b: new Float32Array(n),
    whole: [1,0], on: Int32Array.from(p.x, (_,i) => i),
    links: { from: new Int32Array(0), to: new Int32Array(0), weight: new Float32Array(0) } };
}

test('rotating arm retains its length through matching and reconstruction', ctx => {
  const arm = (angle: number) => lines(Array.from({ length: 51 }, (_,i) =>
    [64+2*i*Math.cos(angle),64+2*i*Math.sin(angle)] as Point));
  const a = arm(0);
  for (const degrees of [45,60,90]) {
    const angle = degrees*Math.PI/180, b = arm(angle);
    const match = matchLines(a,b)!;
    const mid = tweenLines(a,b,match,0.5);
    let length = 0;
    for (let i = 1; i < mid.x.length; i++) {
      const dx = mid.x[i]-mid.x[i-1], dy = mid.y[i]-mid.y[i-1];
      length += Math.hypot(dx,dy);
      assert.ok(dx*Math.cos(angle/2)+dy*Math.sin(angle/2) > 0);
    }
    ctx.diagnostic(degrees+'° length '+length.toFixed(3)+'%, found '+match.found);
    assert.ok(length >= 96 && length <= 104);
    assert.ok(Math.min(...match.found) > 0.95);
    assert.equal(detectSelfIntersectionAndFoldZones(a,mid,match.ab,100).length,0);
  }
});

test('turns ignore translation, uniform scale and rotation, and distinguish curvature', () => {
  const p: Point[] = [[0,0],[5,0],[6,1],[6,5]];
  const a = computeTurningSignature(lines(p),0);
  const b = computeTurningSignature(lines(p.map(([x,y]) => [40-y*2,31+x*2])),0);
  const straight = computeTurningSignature(lines([[0,0],[10,0]]),0);
  assert.ok(turningDistance(a,b) < 1e-5 && turningDistance(a,straight) > 0.5);
  const graph = detectCurveIntersections(lines([[0,0],[10,0]],[[2,-2],[2,2]],[[7,0],[7,4]],[[20,0],[40,0]]));
  assert.deepEqual(graph,[new Set([1,2]),new Set([0]),new Set([0]),new Set()]);
});

test('ARAP restores both oriented triangles after a vertex crosses the diagonal', ctx => {
  const x = [0,10,10,0], y = [0,0,10,10];
  const p = regularizeArapFrame(x,y,x,[0,0,-4,10],{ from:[0,1,2,3,0], to:[1,2,3,0,2], weight:[1,1,1,1,1] });
  const det = (j: number,k: number) => ((p.x[j]-p.x[0])*(p.y[k]-p.y[0])-(p.y[j]-p.y[0])*(p.x[k]-p.x[0]))/100;
  ctx.diagnostic('det J '+det(1,2)+' '+det(2,3));
  assert.ok(det(1,2) > 0.05 && det(2,3) > 0.05);
});

const guide = { id:'g', startX:20,startY:40,endX:80,endY:40,ctrlX:50,ctrlY:15,radius:20 };
test('guide interpolates the actual handle, leaves keys unchanged and fades with distance', () => {
  const at = (t: number) => applyMotionGuides(20+60*t,40,20,40,80,40,t,[guide]);
  assert.deepEqual(at(0),{x:20,y:40});
  assert.deepEqual(at(1),{x:80,y:40});
  assert.deepEqual(at(0.5),{x:50,y:15});
  assert.equal(at(0.25).y,21.25);
  assert.ok(applyMotionGuides(50,200,20,200,80,200,0.5,[guide]).y > 199.99);
  const arc = interpolateCurveArcRotation([{x:20,y:40},{x:30,y:40}],[{x:80,y:40},{x:80,y:50}],0.5,guide);
  assert.deepEqual(arc[0],at(0.5));
  assert.ok(Math.abs(Math.hypot(arc[1].x-50,arc[1].y-15)-10)<1e-6);
});

test('local inversion and new crossing are flagged away from an unchanged translated stroke', () => {
  const normal: Point[] = [[120,20],[130,20],[130,30]];
  const rest = lines([[0,0],[10,0],[10,10]],[[40,0],[60,0]],[[40,10],[60,10]],normal);
  const moved = lines([[0,0],[10,0],[10,-10]],[[40,0],[60,10]],[[40,10],[60,0]],normal.map(([x,y]) => [x+10,y+5]));
  const gaps = detectSelfIntersectionAndFoldZones(rest,moved,identity(rest),150);
  for (const [x,y] of [[10,0],[50,5]]) assert.ok(gaps.some(g=>g.x<=x && g.x+g.w>=x && g.y<=y && g.y+g.h>=y));
  assert.ok(gaps.every(g=>g.x+g.w < 80));
  assert.deepEqual(detectSelfIntersectionAndFoldZones(rest,rest,identity(rest),150),[]);
});

test('worker desk applies guides to raster preview and output on both halves', async () => {
  const worker = new TweenWorker();
  const source = (x: number) => ({ pixels: drawLines(lines([[x,40],[x,85]]),128,128) });
  await worker.ask({do:'load',a:source(20),b:source(80),width:128,height:128,gap:1});
  await worker.ask({do:'find',pins:[]});
  for (const t of [0.25,0.5,0.75]) {
    const params = {t,shift:[0,0] as [number,number],guides:[guide]};
    const look = await worker.ask({do:'look',...params}), frame = await worker.ask({do:'draw',...params});
    const top = (p: Uint8Array) => Math.floor(p.findIndex((v,i)=>i%4===3 && v>64)/512);
    assert.ok(Math.abs(top(frame)-(40-100*t*(1-t)))<5, String(top(frame)));
    assert.ok(Math.abs(top(look.pixels)-top(frame))<=1);
  }
  worker.stop();
});

test('vector output follows a guide in full canvas coordinates after downsampling', async () => {
  const worker = new TweenWorker();
  const source = (x: number) => {
    const anchors = [40,120].map(y => ({ x, y, width: 2, pressure: 1 }));
    return { pixels: new Uint8Array(2600*160*4), strokes: [{
      id: 's', layerId: 'l', anchors, bounds: computeStrokeBounds(anchors), baseWidth: 2,
      color: '#202020', opacity: 1, createdAt: 0,
    }] };
  };
  await worker.ask({do:'load',a:source(20),b:source(80),width:2600,height:160,gap:1});
  await worker.ask({do:'find',pins:[]});
  const [stroke] = await worker.ask({do:'strokes',t:0.5,shift:[3,4],guides:[guide]});
  assert.ok(Math.hypot(stroke.anchors[0].x-53,stroke.anchors[0].y-19)<0.1);
  worker.stop();
});
