import type { LayerModel, TileData, VectorStroke } from '@atelier/shared';
import type { LayerManager, Rect } from '../../engine/LayerManager';
import { readLayerArea } from '../../engine/filterLayerIo';
import { changedFilterTiles } from '../../engine/filterArea';
import { compressTiles } from '../../engine/commitWorkers';
import { rasterizeCleanStrokes } from '../../engine/cleanLineCore';
import { planCleanupBatch, runCleanupBatch, type CleanupBatchControls, type CleanupCreation,
  type CleanupRecord } from '../../engine/sketchCleanupBatch';
import type { CleanupResult, CleanupSource } from '../../engine/sketchCleanup';
import { canvasBusyLock } from '../../services/canvasBusyLock';

interface Host {
  lm:LayerManager; rect:Rect; tileSize:number; suffix:string;
  layers:()=>LayerModel[];
  valid:()=>boolean;
  editable:(l:LayerModel)=>boolean;
  vectors:(id:string)=>VectorStroke[]|undefined;
  clear:()=>void;
  create:(spec:CleanupCreation)=>Promise<LayerModel|null|void>;
  remove:(id:string)=>Promise<void>;
  ready:(id:string)=>Promise<boolean>;
  commit:(id:string,tiles:TileData[],strokes?:VectorStroke[])=>void;
  oneStep:(run:()=>Promise<void>)=>Promise<void>;
  publish:(records:CleanupRecord[])=>void;
  discard:(ids:ReadonlySet<string>)=>void;
}

export async function packCleanupTiles(rgba:Uint8Array,rect:Rect,tileSize:number,stale:()=>boolean) {
  const painted=await changedFilterTiles(null,rgba,rect,tileSize,stale);
  if(!painted) throw new Error('Cancelled');
  return compressTiles(painted.after);
}

export function cleanupBatchAdapter(host:Host,folder:LayerModel,currentId:string,picked?:string[]):CleanupBatchControls {
  const {lm,rect}=host, layers=host.layers();
  const plan=planCleanupBatch(layers,folder);
  const snapshot=()=>{
    const all=host.layers(), children=new Map<string,LayerModel[]>();
    for(const l of all) if(l.parentId) {
      const list=children.get(l.parentId) ?? [];
      list.push(l); children.set(l.parentId,list);
    }
    const seen=new Set<string>();
    const visit=(l:LayerModel):unknown=>{
      if(seen.has(l.id)) throw new Error('Invalid hierarchy');
      seen.add(l.id);
      return [l.id,l.parentId,l.name,l.layerType,l.meta,l.isVisible,l.opacity,l.blendMode,l.isLocked,
        l.ownerId,l.aclMode,lm.getLayerVersion(l.id),
        children.get(l.id)?.sort((a,b)=>a.sortOrder-b.sortOrder).map(visit)];
    };
    const live=all.find(l=>l.id===folder.id);
    return live && JSON.stringify(visit(live));
  };
  const fingerprint=snapshot();
  const current=plan.originals.find(o=>o.layer.id===currentId)?.layer;
  return {
    folder:plan,
    selected:picked && picked.length>1?planCleanupBatch(layers,folder,new Set(picked)):undefined,
    current:current?.layerType==='group'?planCleanupBatch(layers,folder,new Set([currentId])):undefined,
    async run(batch,params,foreground,signal,progress,committing) {
      const worker=new Worker(new URL('../../workers/sketch-cleanup.worker.ts',import.meta.url),{type:'module'});
      const valid=()=>host.valid() && !lm.isContextLost() && snapshot()===fingerprint &&
        batch.originals.every(({layer})=>host.editable(layer));
      const stale=()=>signal.aborted || !host.valid() || lm.isContextLost();
      const pack=(rgba:Uint8Array)=>packCleanupTiles(rgba,rect,host.tileSize,stale);
      try {
        await runCleanupBatch(batch,host.suffix,{
          signal,valid,progress,create:host.create,remove:host.remove,publish:host.publish,discard:host.discard,
          async compute(layer,reset) {
            const strokes=layer.layerType==='vector' && params.mode==='retrace'?host.vectors(layer.id):undefined;
            const rgba=strokes?undefined:layer.layerType==='group'?await lm.readCleanupCel(layer.id,layers,rect,stale):
              await readLayerArea(lm,layer.id,rect,stale);
            if(rgba===null || stale()) throw new Error('Read failed');
            const source:CleanupSource={width:rect.w,height:rect.h,sourceFingerprint:layer.id,rgba,strokes};
            const result=await new Promise<CleanupResult>((resolve,reject)=>{
              const stop=()=>{ worker.terminate(); reject(signal.reason); };
              signal.addEventListener('abort',stop,{once:true});
              worker.onerror=()=>{signal.removeEventListener('abort',stop); reject(new Error('Worker failed'));};
              worker.onmessage=({data})=>{
                signal.removeEventListener('abort',stop);
                if(data.error) reject(new Error('Cleanup failed')); else resolve(data.result);
              };
              worker.postMessage({source,params:{...params,scope:'layer'},foreground,final:true,
                batch:reset?'reset':'continue'},rgba?[rgba.buffer]:[]);
            });
            return result.outputFormat==='vector'?{strokes:result.strokes}:{tiles:await pack(result.rgba)};
          },
          async transaction(commit) {
            if(canvasBusyLock.isLocked() || !valid()) throw new Error('Source changed');
            worker.terminate();
            committing();
            host.clear();
            const busy=canvasBusyLock.acquire({reason:'export-critical',messageKey:'celEdit',timeoutMs:600_000});
            try { await host.oneStep(commit); } finally { busy.release(); }
          },
          async write(layer,data) {
            if(!await host.ready(layer.id) || stale()) throw new Error('Layer unavailable');
            const strokes='strokes' in data ? data.strokes.map(s=>({...s,id:crypto.randomUUID(),layerId:layer.id,createdAt:Date.now()})) : undefined;
            const tiles='tiles' in data?data.tiles:await pack(rasterizeCleanStrokes(data.strokes,rect.w,rect.h,params.edgeMode));
            if(tiles.length) lm.applyTiles(layer.id,tiles);
            host.commit(layer.id,tiles,strokes);
            return {tiles,strokes};
          },
        });
      } finally { worker.terminate(); }
    },
  };
}
