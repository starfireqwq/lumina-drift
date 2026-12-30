import test from 'node:test';
import { inBrowser } from './mobile-browser.mts';
import { packCleanupTiles } from '../src/components/workspace/cleanupBatchAdapter';
import { decodeTiles } from '../src/engine/commitWorkers';
import assert from 'node:assert/strict';
import { computeStrokeBounds, type LayerModel, type VectorStroke } from '@atelier/shared';
import { celEntriesOf, entryStart } from '../src/engine/AnimationEngine';
import { LayerEditHistory } from '../src/engine/layerEditHistory';
import { ScopedUndoManager } from '../src/engine/ScopedUndoManager';
import { layoutOf } from '../src/engine/snapshotRestore';
import { planCleanupBatch,runCleanupBatch,type CleanupRecord } from '../src/engine/sketchCleanupBatch';
import { SketchCleanupPipeline } from '../src/engine/sketchCleanup';
import { consolidateSketchStrokes,temporalStabilize,type CleanupMark } from '../src/engine/sketchCleanupGuides';
import type { Centerline } from '../src/engine/cleanLineCore';

function layer(id:string,sortOrder:number,parentId:string|null,layerType:LayerModel['layerType']='raster'):LayerModel {
  return {id,sortOrder,parentId,layerType,name:id,ownerId:'me',canvasId:'c',opacity:1,
    blendMode:'normal',isVisible:true,isLocked:false} as LayerModel;
}
function fixture() {
  const folder=layer('track',0,null,'group');
  folder.meta={animation:{fps:12,length:100,holdLast:true}};
  const layers=[folder];
  for(let i=0;i<96;i++) {
    const original=i>=1 && i<=6;
    const l=layer('e'+i,i+1,folder.id,original && i!==3?'raster':'group');
    l.meta={cel:{hold:i===2?3:1,gapBefore:i===2?2:0,clipBreak:i===4,
      ...(original?{}:{ref:i===7?'':'e'+(1+i%6)})}};
    layers.push(l);
  }
  const unassigned=layer('spare',97,folder.id);
  unassigned.meta={cel:{unassigned:true}};
  layers.push(unassigned,layer('child',98,'e3'));
  const hidden=layer('hidden',99,'e3'); hidden.isVisible=false; layers.push(hidden);
  return {folder,layers};
}

function harness(fault?:'abort'|'create'|'write'|'stale'|'publish'|'misplaced',picked?:Set<string>) {
  const {folder,layers}=fixture(), before=structuredClone(layers);
  const plan=planCleanupBatch(layers,folder,picked);
  const control=new AbortController(), log:string[]=[], counts:number[]=[], live:LayerModel[]=[];
  const undo=new ScopedUndoManager();
  const history=new LayerEditHistory({undo:()=>undo,userId:()=>'me',layers:()=>layers,layoutOf,onChange:()=>{}});
  let creates=0,records:CleanupRecord[]=[];
  const run=()=>runCleanupBatch(plan,'清稿',{
    signal:control.signal,valid:()=>fault!=='stale' || log.length<6,
    async compute(l) {
      log.push(l.id);
      if(fault==='abort' && log.length===3) control.abort();
      const rgba=new Uint8Array(40*20*4);
      const visible=l.layerType==='group'?layers.filter(c=>c.parentId===l.id && c.isVisible):[l];
      if(l.id==='e3') assert.deepEqual(visible.map(c=>c.id),['child']);
      for(let x=3;x<36;x++) rgba[(40*10+x)*4+3]=255;
      const result=new SketchCleanupPipeline().run({width:40,height:20,rgba,sourceFingerprint:l.id});
      assert.ok(result.strokes.length);
      return {strokes:result.strokes};
    },
    progress:(done,total)=>{assert.equal(total,plan.originals.length); counts.push(done);},
    transaction:commit=>history.asOneStep(commit),
    async create(spec) {
      if(++creates===14 && fault==='create') throw new Error('Create failed');
      const l={...layer('new'+creates,0,spec.parentId,spec.layerType),meta:spec.meta,name:spec.name};
      if(fault==='misplaced' && creates===10) l.parentId=null;
      live.splice(live.findIndex(c=>c.id===spec.above)+1,0,l);
      live.forEach((c,i)=>c.sortOrder=i);
      return l;
    },
    async write(l,data) {
      if(fault==='write' && creates===4) throw new Error('Write failed');
      assert.ok('strokes' in data);
      return {tiles:[],strokes:data.strokes.map((s,i)=>({...s,layerId:l.id,id:l.id+i,createdAt:1}))};
    },
    async remove(id) {
      for(let i=live.length-1;i>=0;i--) if(live[i].id===id || live[i].parentId===id) live.splice(i,1);
    },
    publish(made) {
      records=made;
      for(const {model,tiles,strokes} of made) {
        undo.push({opId:model.id,userId:'me',layerId:model.id,
          opType:'LAYER_CREATE',timestamp:1,beforeTiles:[],afterTiles:tiles,vectorAddedStrokes:strokes,layerCreated:{model}});
        if(fault==='publish' && model.id==='new4') throw new Error('History failed');
      }
    },
    discard:ids=>undo.discardCreations(ids),
  });
  return {run,log,counts,live,undo,plan,folder,layers,before,get creates(){return creates;},get records(){return records;}};
}

test('100 frames preserve timing, forward reuses, group, blank and unassigned with a single reversible step',async t=>{
  const h=harness();
  await h.run();
  const source=celEntriesOf(h.layers,h.folder.id), output=celEntriesOf(h.live,h.live[0].id);
  assert.equal(entryStart(source,95)+source[95].hold,100);
  assert.equal(h.plan.references,89);
  assert.deepEqual(h.log,['e1','e2','e3','e4','e5','e6']);
  assert.deepEqual(h.counts,[0,1,2,3,4,5,6]);
  assert.deepEqual(h.live[0].meta,h.folder.meta);
  assert.equal(h.live[0].name,'track (清稿)');
  assert.equal(h.live.at(-1)?.meta?.cel?.unassigned,true);
  assert.equal(output.length,source.length);
  output.forEach((e,i)=>{
    assert.equal(entryStart(output,i),entryStart(source,i));
    assert.equal(e.hold,source[i].hold); assert.equal(e.clipBreak,source[i].clipBreak);
    assert.equal(e.blank,source[i].blank);
    const ref=source[i].ref;
    assert.equal(e.ref,ref?output[source.findIndex(x=>x.id===ref)].id:ref);
  });
  assert.equal(h.live.filter(l=>l.layerType==='vector').length,6);
  assert.equal(h.records.filter(r=>r.strokes?.length).length,6);
  assert.deepEqual(h.layers,h.before);
  const saved=structuredClone(h.live);
  for(const op of h.undo.undoGroup('me')) h.live.splice(h.live.findIndex(l=>l.id===op.layerId),1);
  assert.equal(h.live.length,0); assert.equal(h.undo.canUndo('me'),false);
  for(const op of h.undo.redoGroup('me')) {
    const model=op.layerCreated!.model;
    if(model.meta?.cel?.ref) assert.ok(h.live.some(l=>l.id===model.meta!.cel!.ref));
    h.live.push(model);
  }
  assert.deepEqual(h.live.sort((a,b)=>a.sortOrder-b.sortOrder),saved);
  const redoRoot=h.live[0].id;
  const old=h.live.find(l=>l.name==='e1')!.id;
  h.undo.remapLayer(redoRoot,'restored-folder');
  h.undo.remapLayer(old,'restored-drawing');
  const remapped=h.undo.latestStep().ops.map(o=>o.layerCreated!.model);
  assert.ok(remapped.slice(1).every(l=>l.parentId==='restored-folder'));
  assert.equal(remapped.find(l=>l.name==='e0')!.meta?.cel?.ref,'restored-drawing');
  t.diagnostic('span=100 drawings='+h.log.length+' refs='+h.plan.references+' undo=0 redo='+h.live.length);
});

test('raster cache stores only occupied compressed tiles and restores their exact pixels',async t=>{
  const rgba=new Uint8Array(1024*1024*4);
  for(let x=300;x<400;x++) rgba[(700*1024+x)*4+3]=255;
  const tiles=await packCleanupTiles(rgba,{x:0,y:0,w:1024,h:1024},256,()=>false);
  assert.equal(tiles.length,1);
  const [tile]=tiles;
  assert.deepEqual([tile.col,tile.row],[1,2]);
  assert.ok(tile.data.byteLength<256*256*4);
  const [restored]=await decodeTiles([{data:tile.data,compression:tile.compression,w:256,h:256}]);
  assert.equal(restored!.filter(Boolean).length,100);
  assert.equal(restored![((700-512)*256+300-256)*4+3],255);
  t.diagnostic('raster '+rgba.byteLength+' -> '+tile.data.byteLength+' bytes');
});

test('picked reuses keep timing without exposing their unpicked original',async()=>{
  const h=harness(undefined,new Set(['e0','e12']));
  await h.run();
  assert.deepEqual(h.log,['e1']);
  const entries=celEntriesOf(h.live,h.live[0].id);
  assert.equal(entries[0].ref,entries[12].ref);
  assert.equal(entries[1].blank,true);
  assert.ok(h.live.find(l=>l.id===entries[0].ref)?.meta?.cel?.unassigned);
});
for(const fault of ['abort','stale','create','write','publish','misplaced'] as const) test('no orphan layer or history on '+fault,async()=>{
  const h=harness(fault);
  await assert.rejects(h.run);
  if(fault==='abort' || fault==='stale') assert.equal(h.creates,0);
  else assert.ok(h.creates>1);
  assert.equal(h.live.length,0); assert.equal(h.undo.canUndo('me'),false); assert.deepEqual(h.layers,h.before);
});

const mark=(kind:CleanupMark['kind'],y:number,radius=5,x=6,end=84):CleanupMark=>({kind,radius,points:[{x,y},{x:end,y}]});
function line(y:number,x=6,n=27):Centerline {
  return {closed:false,points:Array.from({length:n},(_,i)=>({x:x+i*3,y,corner:i===0 || i===n-1,halfWidth:.5,baseRelWidth:1}))};
}
function vector(y:number):VectorStroke {
  const anchors=[6,84].map(x=>({x,y,width:1,pressure:1}));
  return {id:'v'+y,layerId:'l',createdAt:0,baseWidth:1,opacity:1,color:'#222222',anchors,bounds:computeStrokeBounds(anchors)};
}

test('protected small lash survives maximum denoise, exclusion removes only the marked hair',()=>{
  const rgba=new Uint8Array(96*64*4);
  const paint=(x:number,y:number)=>rgba[(y*96+x)*4+3]=255;
  for(const x of [10,11,12]) paint(x,10);
  for(let x=6;x<=84;x++) {paint(x,30); paint(x,50);}
  const src={rgba,width:96,height:64,sourceFingerprint:'lash'};
  const pipe=new SketchCleanupPipeline();
  const params={mode:'preserve',multiStrokeCleanup:'conservative',denoiseLevel:100} as const;
  const before=pipe.run(src,params);
  const alpha=(p:Uint8Array,y:number)=>p.slice(y*96*4,(y+1)*96*4).filter((_,i)=>i%4===3).reduce((a,b)=>a+b,0);
  assert.equal(alpha(before.rgba,10),0);
  const after=pipe.run(src,{...params,marks:[mark('protect',10),mark('exclude',30)]});
  assert.equal(alpha(after.rgba,10),3*255);
  assert.equal(alpha(after.rgba,30),0);
  assert.equal(alpha(after.rgba,50),alpha(rgba,50));
  const traced=pipe.run(src,{...params,mode:'retrace',marks:[mark('protect',10),mark('exclude',30)]});
  const lash=traced.strokes.find(s=>s.anchors[0].y===10);
  assert.deepEqual(lash?.anchors.map(p=>p.x),[10,12]);
  assert.ok(!traced.strokes.some(s=>s.anchors[0].y===30));
});

test('guide prefers central contour, keeps outside ink and splits only inside local corridor',()=>{
  const src={width:96,height:64,sourceFingerprint:'guide',strokes:[18,20,22,50].map(vector)};
  const pipe=new SketchCleanupPipeline();
  const original=pipe.run(src);
  assert.equal(original.strokes.length,4);
  const guided=pipe.run(src,{marks:[mark('guide',20)]});
  assert.deepEqual(guided.strokes.map(s=>s.anchors[0].y),[20,50]);
  assert.deepEqual(guided.strokes[1],original.strokes[3]);
  const partial=pipe.run(src,{marks:[mark('guide',20,5,32,58)]});
  assert.equal(partial.strokes.length,6);
  for(const s of partial.strokes.filter(s=>[18,22].includes(s.anchors[0].y)))
    assert.ok(s.anchors.every(p=>p.x<=28 || p.x>=62));
  const excluded=pipe.run(src,{marks:[mark('exclude',50)]});
  assert.deepEqual(excluded.strokes,original.strokes.slice(0,3));
});

test('automatic merging rejects details, crossing strokes, corners, outlines and protected pairs',()=>{
  const short=line(10,6,4), sharp=line(10), loop=line(10), crossing=line(9);
  sharp.points[9].corner=true; loop.closed=true;
  crossing.points.forEach((p,i)=>p.y+=i/13);
  const a=line(10),b=line(11);
  assert.equal(consolidateSketchStrokes([a,b],'conservative',2).length,1);
  for(const l of [short,sharp,loop,crossing,line(15)]) assert.equal(consolidateSketchStrokes([a,l],'conservative',2).length,2);
  assert.equal(consolidateSketchStrokes([a,b],'conservative',2,[mark('protect',10)]).length,2);
});

test('soft phase and corner alignment reduce RMS while cuts and local fast action stay exact',t=>{
  const frames=[20,22,19,115].map(y=>[line(y)]);
  const stable=[frames[0]];
  for(const frame of frames.slice(1)) stable.push(temporalStabilize(stable.at(-1)!,frame));
  const rms=(seq:Centerline[][])=>Math.sqrt(seq.slice(1,3).flatMap((frame,i)=>frame[0].points.map((p,k)=>
    (p.y-seq[i][0].points[k].y)**2)).reduce((s,v)=>s+v,0)/(2*seq[0][0].points.length));
  assert.ok(rms(stable)<rms(frames)*.65);
  assert.deepEqual(stable[3],frames[3]);
  const old=[line(10),line(30),line(50)], changed=[line(11),line(31),line(150)];
  const moved=temporalStabilize(old,changed);
  assert.ok(moved[0].points[0].y<11); assert.deepEqual(moved[2],changed[2]);
  const cut=[line(11),line(120),line(150)];
  assert.deepEqual(temporalStabilize(old,cut),cut);
  const first=new SketchCleanupPipeline();
  first.run({width:96,height:64,strokes:[vector(20)],sourceFingerprint:'old'});
  const next={width:96,height:64,strokes:[vector(22)],sourceFingerprint:'next'};
  const pipe=new SketchCleanupPipeline(first.contours);
  assert.equal(pipe.run(next,{temporalStabilize:false}).strokes[0].anchors[0].y,22);
  assert.ok(pipe.run(next,{temporalStabilize:true}).strokes[0].anchors[0].y<22);
  t.diagnostic('RMS '+rms(frames).toFixed(3)+' -> '+rms(stable).toFixed(3)+' px, cut=96 px correction=0');
});

test('mounted guide yields to a two-finger pinch, undo and batch cancel leave the drawing untouched',async()=>{
  const result=await inBrowser(`
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { flushSync } from 'react-dom';
    import { I18nProvider } from './src/context/I18nContext';
    import { zhTW } from './src/locales/zh-TW';
    import { SketchCleanupWindow } from './src/components/SketchCleanupWindow';
    import { useCanvasPointer } from './src/components/workspace/tools/useCanvasPointer';
    import { CanvasViewport } from './src/engine/Viewport';
    const h=React.createElement, ref=current=>({current}), noop=()=>{};
    const surface=ref(null), viewport=new CanvasViewport(800,600);
    const layer={id:'a',layerType:'raster'};
    const ctx={currentTool:'brush',activeLayer:layer,activeLayerRef:ref(layer),layers:[layer],brushProps:{size:3},
      canEditPixels:()=>true,rejectAdjustmentPixels:()=>false,warn:noop,requestRender:noop,
      viewportRef:ref(viewport),layerManagerRef:ref(null),blockCanvasPaintForOverlayRef:ref(true),
      shapeGraphicRef:ref(null),selectionEngineRef:ref(null),strokePipelineRef:ref({getIsDrawing:()=>false})};
    let paint=0,aborted=false,marks=[];
    const tools={brush:{start:()=>paint++,finish:noop,cancel:noop,isHolding:()=>false},
      transform:{endGroupDrag:noop,moveGroupDrag:noop},
      selection:{cancelMarquee:noop,cancelSelectionMove:noop,isQuickMaskActive:noop,finishQuickMaskStroke:noop,finishSelectBrush:noop},
      fill:{cancelPaintUnfilled:noop,isLassoFill:noop},vector:{isVectorDragTool:noop,finishDrag:noop,cancelDrag:noop},
      liquify:{finish:noop,isActive:noop,move:noop,cancel:noop},shapes:{finish:noop,cancel:noop}};
    const deps={containerRef:surface,filterModalOpenRef:ref(false),radialMenuOpenRef:ref(false),desktopPopupOpenRef:ref(false),
      updateBrushCursor:noop,hideBrushCursor:noop,setEraserHover:noop,emitCursor:noop,undo:noop,redo:noop,onToggleFullscreen:noop};
    const rgba=new Uint8Array(128*128*4).fill(255);
    const props={name:'a',foreground:'#000000',hasSelection:false,toCanvas:(x,y)=>({x,y}),clear:noop,
      preview:noop,apply:noop,onClose:noop,read:async()=>({width:128,height:128,sourceFingerprint:'a',rgba}),
      batch:{folder:{originals:[1,2],references:4},run:(_,params,fg,signal,progress)=>new Promise((resolve,reject)=>{
        progress(1,2);
        signal.addEventListener('abort',()=>{aborted=true;reject(signal.reason);});
      })}};
    function Surface(){
      const handler=useCanvasPointer(ctx,tools,deps);
      const [mounted,setMounted]=React.useState(false);
      React.useLayoutEffect(()=>setMounted(true),[]);
      return h(React.Fragment,null,h('div',{ref:surface,onPointerDown:handler.handlePointerDown,
        onPointerMove:handler.handlePointerMove,onPointerUp:handler.handlePointerUp,
        onPointerCancel:handler.handlePointerUp,onLostPointerCapture:handler.handleLostPointerCapture}),
        mounted && h(SketchCleanupWindow,{...props,surface:surface.current}));
    }
    // Simulate just the worker transport. The geometry and job tests exercise the real pipeline.
    window.URL=class extends URL { constructor(input,base){super(input,base ?? location.href);} };
    window.Worker=class { terminate(){} postMessage(job){
      marks=job.params.marks.map(m=>m.kind);
      queueMicrotask(()=>this.onmessage({data:{id:job.id,result:{rgba,markers:[],strokes:[]}}}));
    }};
    const root=createRoot(document.getElementById('root'));
    flushSync(()=>root.render(h(I18nProvider,{initialLanguage:'zh-TW',initialTranslations:zhTW},h(Surface))));
    const send=(type,id,x)=>surface.current.dispatchEvent(new PointerEvent('pointer'+type,{pointerType:'touch',
      pointerId:id,isPrimary:id===1,bubbles:true,cancelable:true,clientX:x,clientY:50,width:10,height:10,
      button:0,buttons:type==='up'?0:1}));
    const click=id=>flushSync(()=>document.querySelector('[data-testid="sketch-cleanup-'+id+'"]').click());
    const wait=()=>new Promise(r=>setTimeout(r,100));
  `,async()=>{
    await wait();
    click('brush-guide');
    send('down',1,10); send('move',1,70); send('up',1,90);
    await wait();
    const single=marks.join();
    send('down',1,10); send('move',1,25); send('down',2,110); send('move',2,260);
    const zoom=viewport.getState().zoom;
    send('up',2,260); send('up',1,25);
    await wait();
    const afterPinch=marks.join();
    click('brush-undo'); await wait();
    click('scope-folder'); await wait();
    const enabled=document.querySelector('[data-testid="sketch-cleanup-stabilize-toggle"]').checked;
    click('apply-btn'); await wait(); click('batch-cancel'); await wait();
    root.unmount();
    return {single,afterPinch,zoom,paint,enabled,aborted,left:marks.length};
  });
  assert.equal(result.single,'guide'); assert.equal(result.afterPinch,'guide'); assert.ok(result.zoom>1.5);
  assert.equal(result.paint,0); assert.equal(result.left,0); assert.ok(result.enabled && result.aborted);
});
