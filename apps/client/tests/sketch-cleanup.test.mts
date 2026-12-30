import assert from 'node:assert/strict';
import test from 'node:test';
import { computeStrokeBounds, type LayerModel, type VectorStroke } from '@atelier/shared';
import { ScopedUndoManager } from '../src/engine/ScopedUndoManager';
import { LayerEditHistory } from '../src/engine/layerEditHistory';
import { layoutOf } from '../src/engine/snapshotRestore';
import { SketchCleanupPipeline, buildCleanupDiffOverlay, computeCleanupPreviewScale, probeFillLeak,
  type SketchCleanupParams } from '../src/engine/sketchCleanup';

const width = 160, height = 120;
const index = (x:number,y:number) => (y*width+x)*4;
const alpha = (px:Uint8Array,x:number,y:number) => px[index(x,y)+3];
function page() {
  const rgba = new Uint8Array(width*height*4);
  const dot = (x:number,y:number,r=0) => rgba.set([r,0,0,255],index(x,y));
  for (let x=3;x<150;x++) dot(x,100);
  return { width,height,rgba,dot,sourceFingerprint:'a' };
}

test('style edits reuse every geometry stage and update visible strokes', t => {
  const pipe = new SketchCleanupPipeline(), src = page();
  pipe.run(src);
  const edits: Partial<SketchCleanupParams>[] = [{lineWidth:0.5},{followOriginalWidth:false},
    {edgeMode:'hard'},{colorMode:'foreground'},{colorMode:'custom',customColor:'#7822aa'}];
  let p = {};
  const start = performance.now();
  for (const edit of edits) {
    p = {...p,...edit};
    const result = pipe.run(src,p,'#00ff00');
    assert.equal(result.strokes[0].baseWidth,0.5);
    if (edit.edgeMode) assert.equal(alpha(result.rgba,40,100),255);
    if (edit.colorMode) assert.equal(result.strokes[0].color,edit.customColor ?? '#00ff00');
  }
  const ms = performance.now()-start;
  t.diagnostic(`5 cached renders in ${ms.toFixed(2)} ms`);
  assert.ok(ms < 1000);
  assert.deepEqual(pipe.stats.runs,[1,1,1,6]);
  assert.deepEqual(pipe.stats.hits,[5,5,5,0]);
  assert.equal(pipe.stats.rasterTraces,1);
  pipe.run(src,{smoothStrength:0});
  assert.deepEqual(pipe.stats.runs,[1,1,2,7]);
  pipe.run(src,{cornerSensitivity:30});
  assert.deepEqual(pipe.stats.runs,[1,2,3,8]);
  pipe.run({...src,sourceFingerprint:'b'});
  assert.deepEqual(pipe.stats.runs,[2,3,4,9]);
  assert.throws(() => pipe.run(src,{},undefined,AbortSignal.abort()),{name:'AbortError'});
});

test('direct vector path preserves miter and reversible pressure without a pixel trace', () => {
  const anchors = [[10,6,1],[35,84,4],[60,6,2]].map(([x,y,width]) => ({x,y,width,pressure:width/4}));
  const stroke: VectorStroke = {id:'s',layerId:'l',createdAt:0,baseWidth:4,opacity:1,color:'#123456',anchors,bounds:computeStrokeBounds(anchors)};
  const src = {width,height,sourceFingerprint:'v',strokes:[stroke]};
  const pipe = new SketchCleanupPipeline();
  const get = (followOriginalWidth:boolean) => pipe.run(src,{lineWidth:4,followOriginalWidth,colorMode:'preserve'}).strokes[0];
  const first = get(true);
  assert.equal(first.lineJoin,'miter');
  assert.equal(first.color,stroke.color);
  assert.deepEqual(anchors.map(a => first.anchors.find(b => a.x === b.x && a.y === b.y)?.width),[1,4,2]);
  assert.ok(get(false).anchors.every(a => a.width === 4));
  assert.deepEqual(get(true),first);
  assert.equal(pipe.stats.rasterTraces,0);
});

test('preserve removes paper, isolated dots and guides independently', () => {
  const src = page();
  src.rgba.fill(255);
  src.dot(4,4);
  for (let x=20;x<140;x++) { src.dot(x,40); src.dot(x,60,255); }
  const pipe = new SketchCleanupPipeline();
  const result = pipe.run(src,{mode:'preserve',auxColorMode:'remove'});
  assert.equal(result.outputFormat,'raster');
  assert.deepEqual([0,4,40,60].map(y => alpha(result.rgba,y===4?4:70,y)),[0,0,255,0]);
  const kept = pipe.run(src,{mode:'preserve',denoiseLevel:0,auxColorMode:'separate'});
  assert.equal(alpha(kept.rgba,4,4),255);
  assert.equal(alpha(kept.auxiliary!,70,60),255);
  assert.equal(alpha(pipe.run(src,{mode:'preserve',widthDelta:2}).rgba,70,41),255);
  const opaque = pipe.run(src,{mode:'preserve',removeWhiteBg:false});
  assert.deepEqual([...opaque.rgba.slice(0,4)],[255,255,255,255]);
  assert.equal(pipe.stats.rasterTraces,0);
});

test('raster hair tip, broken ring and parallel strands stay independent', () => {
  const src = page();
  for (let y=10;y<=82;y++) {
    const d = Math.round((82-y)/3);
    src.dot(32-d,y); src.dot(32+d,y);
  }
  for (let x=3;x<150;x++) src.dot(x,103);
  for (let i=0;i<2000;i++) {
    const x = Math.round(107+26*Math.cos(i*Math.PI/1000)), y = Math.round(49+26*Math.sin(i*Math.PI/1000));
    if (x < 132 || Math.abs(y-49)>=2) src.dot(x,y);
  }
  const pipe = new SketchCleanupPipeline();
  const options = {lineWidth:1,edgeMode:'hard',followOriginalWidth:false} as const;
  const open = pipe.run(src,{...options,gapCloseRadius:0});
  assert.equal(probeFillLeak(open.rgba,width,height,107,49),true);
  const closed = pipe.run(src,{...options,gapCloseRadius:6});
  assert.ok(closed.strokes.some(s => s.lineJoin === 'miter' && s.anchors.some(a => a.y>=79 && Math.abs(a.x-32)<3)));
  assert.ok(closed.strokes.some(s => s.closed));
  assert.equal(probeFillLeak(closed.rgba,width,height,107,49),false);
  assert.equal(open.markers.length-closed.markers.length,2);
  assert.equal(closed.strokes.filter(s => s.anchors.every(a => a.y >= 99)).length,2);
  for (let x=3;x<150;x++) assert.equal(alpha(closed.rgba,x,101),0);
});

test('selection clips only after tracing and leaves crossing widths intact', () => {
  const src = page(), mask = new Uint8Array(width*height);
  for (let y=0;y<height;y++) mask.fill(255,y*width+40,y*width+100);
  const pipe = new SketchCleanupPipeline();
  const full = pipe.run(src,{lineWidth:4});
  const part = pipe.run({...src,mask},{scope:'selection',lineWidth:4});
  for (let i=0;i<mask.length;i++) assert.equal(part.rgba[4*i+3],mask[i]?full.rgba[4*i+3]:0);
  const size = (x:number) => Array.from({length:height},(_,y) => alpha(part.rgba,x,y)).reduce((a,b)=>a+b,0);
  assert.ok(size(40)>500);
  assert.equal(size(40),size(65));
  assert.equal(size(99),size(65));
});

test('diff distinguishes additions and removals and fill finds an open boundary', () => {
  const a = page(), b = page();
  a.dot(3,3); b.dot(4,4);
  const diff = buildCleanupDiffOverlay(a.rgba,b.rgba,width,height);
  assert.equal(diff[index(3,3)],255);
  assert.equal(diff[index(4,4)+1],230);
  assert.equal(alpha(diff,20,100),0);
  for (let i=10;i<=20;i++) { a.dot(i,10); a.dot(i,20); a.dot(10,i); a.dot(20,i); }
  assert.equal(probeFillLeak(a.rgba,width,height,15,15),false);
  a.rgba[index(15,10)+3]=0;
  assert.equal(probeFillLeak(a.rgba,width,height,15,15),true);
});

test('preview limits obey device memory and texture size', () => {
  const s = computeCleanupPreviewScale(2048,2048,true,4096);
  assert.ok(s*2048<=768 && s*2048>=640);
  assert.ok((s*2048)**2*160<=96*1024**2);
  assert.equal(computeCleanupPreviewScale(2048,2048,false,4096),1);
  assert.equal(computeCleanupPreviewScale(4096,2048,false,1024),0.25);
});

test('one history step removes and restores editable cleanup and its selection mask', async () => {
  const undo = new ScopedUndoManager();
  const model = (id:string, layerType:LayerModel['layerType'],parentId:string|null=null) =>
    ({id,layerType,parentId,ownerId:'me',name:id,canvasId:'c',sortOrder:10,opacity:1,blendMode:'normal',isVisible:true,isLocked:false} as LayerModel);
  const original = model('source','raster');
  const history = new LayerEditHistory({undo:()=>undo,userId:()=>'me',layers:()=>[original],layoutOf,onChange:()=>{}});
  const src = page(), before = src.rgba.slice();
  const result = new SketchCleanupPipeline().run({...src,mask:new Uint8Array(width*height).fill(255)});
  const strokes = result.strokes.map((s,i)=>({...s,id:String(i),layerId:'clean',createdAt:1}));
  await history.asOneStep(async () => {
    for (const layer of [model('clean','vector'),model('mask','mask','clean')]) {
      history.recordCreated(layer);
      undo.push({opId:layer.id,userId:'me',layerId:layer.id,opType:'LAYER_CREATE',timestamp:1,
        beforeTiles:[],afterTiles:[],layerCreated:{model:layer},vectorAddedStrokes:layer.id==='clean'?strokes:undefined});
    }
  });
  assert.deepEqual(undo.undoGroup('me').map(o=>o.layerId),['mask','clean']);
  assert.equal(undo.canUndo('me'),false);
  const redo = undo.redoGroup('me');
  assert.deepEqual(redo.map(o=>o.layerId),['clean','mask']);
  assert.deepEqual(redo[0].vectorAddedStrokes,strokes);
  assert.deepEqual(src.rgba,before);
});
