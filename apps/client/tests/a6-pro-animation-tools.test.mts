import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeArcSpacing, computeFlipSequence, nextBookmarkFrame, normalizeArcTracks,
  prevBookmarkFrame, sampleArcCurve, scrubFlipFrame } from '../src/engine/flippingAndArcs';
import { renderSquiggleFillLayer, propagateSquiggleStrokesToNextFrame } from '../src/engine/squiggleFill';
import { cleanScannedLineArt } from '../src/engine/scanCleaner';
import { createEmptyStoryboard, createStoryboardCut, planAnimaticPlayback,
  planStoryboardToMultiShotProject } from '../../../packages/shared/src/animation/storyboard';

test('flip cycles clip to the reel and turn without repeated endpoints', () => {
  const opts = { backCount: 3, forwardCount: 5, mode: 'loop' } as const;
  assert.deepEqual(computeFlipSequence(4, 12, opts), [1,2,3,4,5,6,7,8,9]);
  assert.deepEqual(computeFlipSequence(2, 5, { ...opts, mode: 'pingpong' }), [0,1,2,3,4,3,2,1]);
  assert.deepEqual(computeFlipSequence(2, 0, opts), []);
  assert.deepEqual(computeFlipSequence(4, 12, { ...opts, mode: 'bookmarked',
    bookmarks: [10,2,7,7,14,-1] }), [2,7,10]);
});

test('pen scrubbing and bookmark jumps respect direction and boundaries', () => {
  const marks = [2,5,8].map(frame => ({ frame, color: '#aabbcc' }));
  assert.equal(nextBookmarkFrame(5, marks), 8);
  assert.equal(prevBookmarkFrame(5, marks), 2);
  assert.equal(nextBookmarkFrame(8, marks), 8);
  assert.equal(scrubFlipFrame(4, 10, 10, 10, marks), 5);
  assert.equal(scrubFlipFrame(4, -20, 10, 10, marks), 2);
  assert.equal(scrubFlipFrame(3, -100, 10, 10), 0);
  assert.equal(scrubFlipFrame(3, 100, 10, 10), 9);
  assert.equal(scrubFlipFrame(3, 100, 0, 10), 3);
});

test('arc samples interpolate keys, handle sparse exposures and flag timing and direction changes', () => {
  const points = [[0,0,0],[2,4,0],[3,4,0],[4,12,0],[5,12,5]].map(([frame,x,y]) => ({frame,x,y}));
  const samples = sampleArcCurve(points);
  assert.equal(samples.length, 33);
  points.forEach((p,i) => assert.deepEqual(samples[8*i], p));
  assert.ok(samples[20].y < 0);
  const rows = analyzeArcSpacing(points);
  assert.equal(rows[1].speed, 2);
  assert.ok(rows[2].flags.includes('stall'));
  assert.ok(rows[3].flags.includes('acceleration'));
  assert.ok(rows[3].flags.includes('corner'));
  assert.deepEqual(normalizeArcTracks(undefined), []);
  const tracks = normalizeArcTracks([null, { id: 'a', points: [...points.reverse(), null, {frame:0,x:9,y:0}] }]);
  assert.equal(tracks[0].points.length, 5);
  assert.equal(tracks[0].points[0].x, 9);
  assert.deepEqual(normalizeArcTracks(JSON.parse(JSON.stringify(tracks))), tracks);
});

const w = 64, h = 40;
const offset = (x: number, y: number) => 4*(y*w+x);
const pixel = (rgba: Uint8Array, x: number, y: number) => [...rgba.slice(offset(x,y),offset(x,y)+4)];
const red = [255,0,0,255], blue = [0,0,255,255], clear = [0,0,0,0];
function drawing(divider = 30, shift = 0) {
  const rgba = new Uint8Array(w*h*4);
  for (let y = 5; y <= 34; y++) for (let x = 5; x <= 55; x++) {
    if (x === 5 || x === 55 || x === divider || y === 5 || y === 34) rgba[offset(x+shift,y)+3] = 255;
  }
  return rgba;
}
const stroke = (color: string, x: number) => ({ id: color, color, points: [{x,y:15}] });
const strokes = [stroke('#f00',16), stroke('#0000ff',42)];
function checkFill(out: Uint8Array, divider: number, shift = 0) {
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const u = x-shift;
    if (u < 5 || u > 55 || y < 5 || y > 34) assert.deepEqual(pixel(out,x,y), clear);
    else if (u !== 5 && u !== 55 && u !== divider && y !== 5 && y !== 34)
      assert.deepEqual(pixel(out,x,y), u < divider ? red : blue, 'pixel ' + x + ',' + y);
  }
}

test('1px divider contains both colors, rerender tracks a moved divider without residue', () => {
  checkFill(renderSquiggleFillLayer(drawing(),w,h,strokes),30);
  checkFill(renderSquiggleFillLayer(drawing(36),w,h,strokes),36);
});

test('wall and exterior guards, explicit background, premultiplication and last stroke eraser', () => {
  const lines = drawing();
  const swipe = { ...strokes[0], points: [{x:16,y:15},{x:1,y:15}] };
  checkFill(renderSquiggleFillLayer(lines,w,h,[swipe,strokes[1],stroke('#fff',30)]),30);
  const out = renderSquiggleFillLayer(lines,w,h,[...strokes,stroke('transparent',16),
    { ...stroke('#ff008080',1), allowExterior: true }]);
  assert.deepEqual(pixel(out,1,1), [128,0,64,128]);
  assert.deepEqual(pixel(out,16,10), clear);
  assert.deepEqual(pixel(out,41,10), blue);
});

test('matched regions supply interior seeds on the next frame', () => {
  const next = drawing(30,4);
  const seeds = propagateSquiggleStrokesToNextFrame(drawing(),next,w,h,strokes);
  assert.equal(seeds.length, 2);
  checkFill(renderSquiggleFillLayer(next,w,h,seeds),30,4);
});

test('cream paper, pencil gain, isolated dust, and separate chromatic ink planes', () => {
  const scan = new Uint8Array(w*h*4);
  for (let i = 0; i < scan.length; i+=4) scan.set([249,246,233,255],i);
  const ink = [[211,211,211,255],red,blue,[0,255,0,255]];
  ink.forEach((color,j) => {
    for (let y = 5; y < 30; y++) scan.set(color,offset(10+j*10,y));
  });
  for (const x of [1,50,51]) scan.set([90,90,90,255],offset(x,2));
  const {mainLines,redLines,blueLines,greenLines} = cleanScannedLineArt(scan,w,h,
    { separateColorLines: true, denoiseSpecks: true });
  const planes = [mainLines,redLines,blueLines,greenLines];
  planes.forEach((plane,j) => {
    for (const x of [0,1,50,51]) assert.deepEqual(pixel(plane,x,2), clear);
    for (let k = 0; k < 4; k++) {
      if (j !== k) assert.deepEqual(pixel(plane,10+k*10,10), clear);
      else if (j) assert.deepEqual(pixel(plane,10+k*10,10), ink[j]);
    }
  });
  assert.ok(mainLines[offset(10,10)+3] > 60);
  assert.equal(mainLines[offset(10,10)+3], cleanScannedLineArt(scan,w,h).mainLines[offset(10,10)+3]);
});

test('darker paper is detected and explicit levels preserve fractional ink coverage', () => {
  const scan = new Uint8Array(w*h*4);
  for (let i = 0; i < scan.length; i+=4) scan.set([239,234,222,255],i);
  scan.set([120,120,120,128],offset(7,7));
  assert.deepEqual(pixel(cleanScannedLineArt(scan,w,h).mainLines,0,0), clear);
  const levels = cleanScannedLineArt(scan,w,h,{ whitePoint:220, blackPoint:20, thinLineBoost:0 });
  assert.deepEqual(pixel(levels.mainLines,7,7), [0,0,0,64]);
});

test('animatic uses exclusive boundaries, preserves picture timing and holds over longer audio', () => {
  const doc = createEmptyStoryboard(24,'Reel');
  doc.cuts = [createStoryboardCut({id:'a',durationFrames:12}), createStoryboardCut({
    id:'b',title:'Door',durationFrames:24,cameraHint:'PAN',actionNotes:'Open',dialogue:'Hello',
  },1)];
  doc.cuts[1].thumbnailDataUrl = 'data:image/png;base64,AAAA';
  const plan = planAnimaticPlayback(doc,48);
  assert.deepEqual(plan.cuts.map(c => [c.startFrame,c.endFrame,c.startSeconds,c.endSeconds]),
    [[0,12,0,0.5],[12,36,0.5,1.5]]);
  assert.equal(plan.totalSeconds,2);
  assert.equal(planAnimaticPlayback(doc,6).totalFrames,36);
  assert.equal(plan.markers[1].cameraHint,'PAN');
  assert.equal(plan.markers[1].frame,12);
  const project = planStoryboardToMultiShotProject(doc);
  assert.equal(project.totalFrames,36);
  assert.equal(project.shots.length,2);
  const shot = project.shots[1];
  assert.equal(shot.name,'C002 Door');
  assert.equal(shot.durationFrames,24);
  assert.equal(shot.fps,24);
  assert.equal(shot.notes,'Open\nHello');
  assert.equal(shot.shot.storyboardCutId,'b');
  assert.equal(shot.background?.dataUrl,doc.cuts[1].thumbnailDataUrl);
});
