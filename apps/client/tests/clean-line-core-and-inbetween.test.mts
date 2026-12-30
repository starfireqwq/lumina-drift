import test from 'node:test';
import assert from 'node:assert/strict';
import { computeStrokeBounds, renderVectorStrokeToCanvas, distancePointToStroke, moveVectorAnchor, type VectorStroke, type VectorAnchor } from '@atelier/shared';
import { closeDirectionalGaps, detectCornersMultiScale, extractPreservedCenterlines, fitCornerPreservingStrokes,
  rasterizeCleanStrokes, withLineWidth, type Centerline } from '../src/engine/cleanLineCore';
import { linesToStrokes, strokeLines, TweenSession } from '../src/engine/inbetweenJob';
import { traceLines } from '../src/engine/lineTrace';

type XY = { x: number; y: number };
const dist = (p: XY, q: XY) => Math.hypot(p.x - q.x, p.y - q.y);
const point = (x: number, y: number) => ({ x, y, halfWidth: 0.5, baseRelWidth: 1, corner: false });
const line = (...pairs: number[][]): Centerline => ({ points: pairs.map(([x,y]) => point(x,y)), closed: false });
function stroke(pairs: number[][], width = 1, closed = false): VectorStroke {
  const anchors = pairs.map(([x,y,w = width]) => ({ x,y,width: w,pressure: w / width }));
  return { anchors, bounds: computeStrokeBounds(anchors), color: '#224466', opacity: 1, baseWidth: width, closed, id:'s', layerId:'l', createdAt:0 };
}

// Independent ink generator, pixel centers at integer coordinates.
function sheet(w = 320, h = 256) {
  const px = new Uint8Array(w * h * 4);
  function path(pairs: number[][], radius = 1.5) {
    for (let i = 1; i < pairs.length; i++) {
      const [x,y] = pairs[i-1], [u,v] = pairs[i], dx = u-x, dy = v-y;
      for (let b = Math.max(0, Math.floor(Math.min(y,v)-radius)); b <= Math.min(h-1, Math.max(y,v)+radius); b++)
        for (let a = Math.max(0, Math.floor(Math.min(x,u)-radius)); a <= Math.min(w-1, Math.max(x,u)+radius); a++) {
          const t = Math.min(1, Math.max(0, ((a-x)*dx+(b-y)*dy)/(dx*dx+dy*dy)));
          if (Math.hypot(a-x-t*dx,b-y-t*dy) <= radius) px[(b*w+a)*4+3] = 255;
        }
    }
  }
  const read = () => extractPreservedCenterlines(px,w,h,{ smoothStrength:1 });
  return { w,h,px,path,read };
}
const hair = (dx = 0) => [[36+dx,30],[80+dx,194],[124+dx,30]];
const square = (dx = 0) => [[180+dx,60],[230+dx,60],[230+dx,110],[180+dx,110],[180+dx,60]];
const circle = Array.from({length: 97}, (_, i) => [190+9*Math.cos(i*Math.PI/48),170+9*Math.sin(i*Math.PI/48)]);
function sharp(anchors: VectorAnchor[], x: number, y: number, expected: number) {
  const p = anchors.reduce((a,b) => dist(a,{x,y}) < dist(b,{x,y}) ? a : b);
  const offset = dist(p,{x,y});
  const l = Math.atan2(p.cp1y! - p.y,p.cp1x! - p.x), r = Math.atan2(p.cp2y! - p.y,p.cp2x! - p.x);
  const angle = Math.acos(Math.cos(l-r))*180/Math.PI;
  console.log('corner', expected, offset, angle);
  assert.ok(offset <= 1, String(offset));
  assert.ok(Math.abs(angle-expected) <= 6, String(angle));
}

test('full smoothing retains acute and right angle tangents', () => {
  for (const [pairs,x,y,angle] of [[hair(),80,194,30],[[[40,30],[40,190],[150,190]],40,190,90]] as const) {
    const s = sheet();
    s.path(pairs.map(a=>[...a]));
    const strokes = fitCornerPreservingStrokes(s.read());
    assert.equal(strokes.length,1);
    assert.equal(strokes[0].lineJoin,'miter');
    sharp(strokes[0].anchors,x,y,angle);
  }
  const stairs = line(...Array.from({length:120},(_,i)=>[i,Math.floor(i*0.4)]));
  assert.equal(detectCornersMultiScale(stairs).points.filter(p=>p.corner).length,2);
});

test('130 remote strokes do not move any local sample in either input path', () => {
  const s = sheet(800,820);
  s.path(hair());
  const before = s.read()[0];
  const extras = Array.from({length:130}, (_,i)=>[[260,10+i*6],[780,10+i*6]]);
  extras.forEach(p=>s.path(p,0.5));
  const after = s.read();
  assert.equal(after.length,131);
  const local = after.find(c=>c.points[0].x < 200)!;
  assert.equal(local.points.length,before.points.length);
  const delta = Math.max(...local.points.map((p,i)=>dist(p,before.points[i])));
  console.log('remote delta',delta);
  assert.ok(delta <= 0.1);
  assert.deepEqual(local.points.map(p=>p.corner),before.points.map(p=>p.corner));
  const one = strokeLines([stroke(hair())]), all = strokeLines([stroke(hair()),...extras.map(p=>stroke(p))]);
  assert.deepEqual(all.x.slice(0,one.x.length),one.x);
  assert.deepEqual(all.y.slice(0,one.y.length),one.y);
});

function sealed(s: ReturnType<typeof linesToStrokes>[number], x: number, y: number) {
  assert.equal(s.closed,true);
  assert.equal(dist(s.anchors[0],s.anchors.at(-1)!),0);
  assert.deepEqual(s.anchors[0],s.anchors.at(-1));
  const px = rasterizeCleanStrokes([s],320,256,'hard');
  const seen = new Set<number>(), queue = [320*y+x];
  assert.equal(px[queue[0]*4+3],0);
  for (const i of queue) {
    assert.ok(i%320 > 0 && i%320 < 319 && i >= 320 && i < 320*255,'ink leaked');
    for (const j of [i-1,i+1,i-320,i+320]) if (!seen.has(j) && !px[j*4+3]) { seen.add(j); queue.push(j); }
  }
  assert.ok(seen.size > 100);
}
test('both tracing routes enclose a 50 px square and radius 9 circle', () => {
  for (const pairs of [square(),circle]) {
    const s = sheet(); s.path(pairs);
    for (const result of [linesToStrokes(traceLines(s.px,s.w,s.h)),fitCornerPreservingStrokes(s.read())]) {
      assert.equal(result.length,1);
      sealed(result[0],pairs === circle ? 190 : 205,pairs === circle ? 170 : 85);
    }
  }
});

test('directional gaps, ring seam, T contacts and parallel strands', () => {
  const close = (lines: Centerline[], gapCloseRadius = 8) => closeDirectionalGaps(lines,{gapCloseRadius});
  const pair = [line([0,20],[40,20]),line([46,20],[100,20])];
  assert.deepEqual(close(pair,0).lines,pair);
  assert.equal(close(pair).lines.length,1);
  assert.equal(close(pair).openGapMarkers.length,2);
  const run = close([...pair,line([106,20],[155,20])]);
  assert.equal(run.lines.length,1);
  assert.equal(run.openGapMarkers.length,2);
  const almost = close([line([0,10],[30,10]),line([36,13],[70,13])]);
  assert.ok(almost.openGapMarkers.some(m=>m.x===30 && m.candidate?.x===36));
  const ring = line(...Array.from({length:61},(_,k)=>[30+20*Math.cos(0.15+k*(2*Math.PI-0.3)/60),30+20*Math.sin(0.15+k*(2*Math.PI-0.3)/60)]));
  assert.equal(close([ring]).lines[0].closed,true);
  const tee = close([line([0,20],[100,20]),line([50,60],[50,25])]);
  assert.equal(dist(tee.lines[1].points.at(-1)!,{x:50,y:20}),0);
  assert.equal(tee.openGapMarkers.length,3);
  for (const offset of [0,48]) {
    const hairs = [line([0,10],[40,10]),line([offset,14],[offset+40,14])];
    assert.deepEqual(close(hairs,10).lines,hairs);
  }
  const self = close([line([0,20],[70,20],[70,60],[30,60],[30,26])]);
  assert.equal(self.lines[0].points.at(-1)!.y,20);
});

test('35 degree crossing yields two uninterrupted paths and an accurate T', () => {
  const s = sheet();
  s.path([[30,125],[290,125]]); s.path([[30,34],[290,216]]);
  const lines = s.read();
  console.log('crossing',lines.map(l=>[l.points.length,Math.min(...l.points.map(p=>dist(p,{x:160,y:125})))]));
  assert.equal(lines.length,2);
  for (const l of lines) {
    assert.ok(Math.min(...l.points.map(p=>dist(p,{x:160,y:125}))) <= 1);
    assert.ok(Math.abs(l.points[0].x-l.points.at(-1)!.x) >= 255);
  }
  for (const angle of [25,35,45,53]) for (const radius of [0.55,1.5,3]) {
    const x = sheet(), slope = 120 * Math.tan(angle * Math.PI / 360);
    for (const sign of [-1,1]) x.path([[40,125-sign*slope],[280,125+sign*slope]],radius);
    const pair = x.read();
    assert.equal(pair.length,2);
    for (const path of pair) {
      assert.ok(Math.min(...path.points.map(p=>dist(p,{x:160,y:125}))) <= 1);
      assert.ok(Math.abs(path.points[0].x-path.points.at(-1)!.x) > 230);
      assert.ok((path.points[0].y-125)*(path.points.at(-1)!.y-125) < 0);
    }
  }
  const t = sheet(); t.path([[30,125],[290,125]]); t.path([[160,30],[160,125]]);
  const tee = t.read();
  assert.equal(tee.length,3);
  for (const l of tee) assert.ok(Math.min(...l.points.map(p=>dist(p,{x:160,y:125}))) <= 1);
});

test('uniform width is reversible and a half-pixel miter uses one connected canvas path', () => {
  const source = extractPreservedCenterlines([stroke([[10,20,1],[30,20,4],[60,20,2]],4)]);
  const flat = withLineWidth(source,3,false), restored = withLineWidth(flat,4,true);
  assert.ok(flat[0].points.every(p=>p.halfWidth === 1.5));
  assert.deepEqual(restored[0].points.map(p=>p.halfWidth),source[0].points.map(p=>p.halfWidth));
  assert.equal(Math.max(...restored[0].points.map(p=>p.halfWidth)),2);
  assert.equal(restored[0].points[0].halfWidth,0.5);
  const s = stroke([[15,20],[30,80],[45,20]],0.5);
  const calls: string[] = [];
  const ctx = { save(){},restore(){}, beginPath(){calls.push('start')},moveTo(){calls.push('move')},
    bezierCurveTo(){calls.push('curve')},stroke(){calls.push('stroke')},closePath(){calls.push('close')} } as unknown as CanvasRenderingContext2D;
  renderVectorStrokeToCanvas(ctx,{...s,lineJoin:'miter',lineCap:'butt',opacity:0.65});
  assert.equal(ctx.lineWidth,0.5); assert.equal(ctx.lineJoin,'miter');
  assert.equal(ctx.lineCap,'butt'); assert.equal(ctx.miterLimit,4);
  assert.deepEqual(calls,['start','move','curve','curve','stroke']);
  const polygon: number[][] = [];
  const tapered = { ...stroke([[10,10,2],[20,10,4],[20,20,2]],4), lineJoin:'miter' as const };
  const outline = Object.assign({},ctx,{ fill(){}, arc(){}, lineTo(x:number,y:number){polygon.push([x,y])} });
  renderVectorStrokeToCanvas(outline,tapered);
  assert.ok(polygon.some(([x,y]) => Math.hypot(x-22,y-8)<1e-6));
  polygon.length = 0;
  renderVectorStrokeToCanvas(outline,{...tapered,miterLimit:1});
  assert.ok(!polygon.some(([x,y]) => Math.hypot(x-22,y-8)<1e-6));
  const ring = stroke(square().slice(0,-1),0.5,true);
  assert.equal(distancePointToStroke(180,85,ring).minDistance,0);
  const moved = moveVectorAnchor(stroke(square(),0.5,true),0,{x:179,y:60});
  assert.equal(dist(moved.anchors[0],moved.anchors.at(-1)!),0);
  calls.length = 0;
  renderVectorStrokeToCanvas(ctx,ring);
  assert.equal(ctx.lineJoin,'round'); assert.equal(ctx.lineCap,'round');
  assert.equal(calls.filter(k=>k==='curve').length,4);
  assert.equal(calls.at(-2),'close');
});

test('hard thin ink visits one connected pixel per major coordinate, including subpixel phases', () => {
  for (const phase of [0.49,0.5,0.51]) for (const width of [0.5,1,1.5]) for (const [dx,dy] of [[90,0],[0,90],[90,53],[90,90]]) {
    const s = stroke([[10+phase,10+phase],[10+dx+phase,10+dy+phase]],width);
    const px = rasterizeCleanStrokes([s],120,120,'hard');
    let prev = -1, count = 0;
    for (let k = 0; k < 120; k++) {
      const row: number[] = [];
      for (let j = 0; j < 120; j++) {
        const alpha = px[4*(dx ? j*120+k : k*120+j)+3];
        if (alpha) { assert.equal(alpha,255); row.push(j); }
      }
      if (!row.length) continue;
      assert.equal(row.length,1);
      if (prev >= 0) assert.ok(Math.abs(prev-row[0])<=1);
      prev = row[0]; count++;
    }
    assert.equal(count,91);
  }
  const s = stroke([[10,10.4],[80,10.4]]);
  const smooth = rasterizeCleanStrokes([s],100,40,'smooth'), crisp = rasterizeCleanStrokes([s],100,40,'crisp');
  const i = (10*100+30)*4+3;
  assert.ok(smooth[i]>128 && smooth[i]<crisp[i] && crisp[i]<255);
});

test('midframe retains locked tips and an ink-tight translated loop for both source types', () => {
  for (const vector of [false,true]) {
    const key = (dx: number) => {
      const s = sheet(); s.path(hair(dx)); s.path(square(dx));
      return {pixels:s.px, strokes:vector ? [stroke(hair(dx),3),stroke(square(dx),3,true)] : undefined};
    };
    const session = new TweenSession(320,256);
    assert.equal(session.load(key(0),key(16),0).problem,null);
    const result = session.find([]);
    assert.ok(Math.min(...result.found) > 0.95);
    const mid = session.strokes(0.5,[0,0]);
    assert.equal(mid.length,2);
    const tip = mid.find(s=>!s.closed)!;
    assert.equal(tip.lineJoin,'miter');
    sharp(tip.anchors,88,194,30);
    sealed(mid.find(s=>s.closed)!,213,85);
  }
});

test('smooth hair bends share a tangent at every fitted subdivision', () => {
  const strand = line(...Array.from({length:161}, (_,x)=>[x, 35+23*Math.sin(x/16)]));
  const [{anchors}] = fitCornerPreservingStrokes([strand], .7);
  assert.ok(anchors.length > 2);
  for (const p of anchors.slice(1,-1)) {
    const ax=p.x-p.cp1x!, ay=p.y-p.cp1y!, bx=p.cp2x!-p.x, by=p.cp2y!-p.y;
    assert.ok((ax*bx+ay*by) / (Math.hypot(ax,ay)*Math.hypot(bx,by)) > .99999);
  }
});
