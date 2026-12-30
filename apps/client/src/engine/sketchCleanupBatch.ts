import type { LayerModel, LayerMeta, TileData, VectorStroke } from '@atelier/shared';
import { timelineFps } from './video/videoLayer';
import { celEntriesOf, celLayerOf } from './AnimationEngine';
import type { CleanStroke, SketchCleanupParams } from './sketchCleanup';

type Cel = NonNullable<LayerMeta['cel']>;
type Slot = { layer:LayerModel; cel:Cel; drawing?:string };
export interface CleanupBatchPlan {
  folder:LayerModel;
  fps?:number;
  slots:Slot[];
  originals:{layer:LayerModel; reset:boolean}[];
  references:number;
}
export interface CleanupBatchControls {
  folder:CleanupBatchPlan;
  selected?:CleanupBatchPlan;
  current?:CleanupBatchPlan;
  run:(plan:CleanupBatchPlan,params:SketchCleanupParams,foreground:string,signal:AbortSignal,
    progress:(done:number,total:number)=>void,committing:()=>void)=>Promise<void>;
}

export function planCleanupBatch(layers:readonly LayerModel[],folder:LayerModel,picked?:ReadonlySet<string>):CleanupBatchPlan {
  const children=layers.filter(l=>l.parentId===folder.id && l.layerType!=='mask').sort((a,b)=>a.sortOrder-b.sortOrder);
  const byId=new Map(children.map(l=>[l.id,l]));
  const entries=celEntriesOf(layers,folder.id);
  const needed=new Set<string>(), originals:CleanupBatchPlan['originals']=[];
  let reset=true,references=0;
  for(const e of entries) {
    const id=celLayerOf(e);
    if(!id || (picked && !picked.has(e.id))) { reset=true; continue; }
    if(e.ref) references++;
    if(e.clipBreak || e.gapBefore) reset=true;
    if(needed.has(id)) {
      if(originals.at(-1)?.layer.id!==id) reset=true;
      continue;
    }
    needed.add(id);
    originals.push({layer:byId.get(id)!,reset});
    reset=false;
  }
  const slots:Slot[]=[], library:Slot[]=[];
  for(const layer of children) {
    const cel={...layer.meta?.cel};
    const selected=!picked || picked.has(layer.id);
    if(cel.ref!==undefined && !needed.has(cel.ref)) cel.ref='';
    if(!selected && !cel.unassigned) {
      // Preserve absolute timing. A selected reuse can need an unpicked drawing.
      slots.push({layer,cel:{...cel,ref:''}});
      if(needed.has(layer.id)) library.push({layer,cel:{unassigned:true},drawing:layer.id});
    } else {
      slots.push({layer,cel,drawing:needed.has(layer.id)?layer.id:undefined});
    }
  }
  return {folder,fps:timelineFps(layers,folder.id),slots:slots.concat(library),originals,references};
}

export type PackedCleanup = {strokes:CleanStroke[]} | {tiles:TileData[]};
export type CleanupCreation = {
  name:string; layerType:LayerModel['layerType']; above:string; parentId:string|null; meta:LayerMeta;
};
export type CleanupRecord = {model:LayerModel; tiles:TileData[]; strokes?:VectorStroke[]};
interface BatchPort {
  signal:AbortSignal;
  valid:()=>boolean;
  compute:(source:LayerModel,reset:boolean)=>Promise<PackedCleanup>;
  progress:(done:number,total:number)=>void;
  transaction:(commit:()=>Promise<void>)=>Promise<void>;
  create:(spec:CleanupCreation)=>Promise<LayerModel|null|void>;
  write:(layer:LayerModel,data:PackedCleanup)=>Promise<Omit<CleanupRecord,'model'>>;
  remove:(id:string)=>Promise<void>;
  publish:(records:CleanupRecord[])=>void;
  discard?:(ids:ReadonlySet<string>)=>void;
}

// No layer operations during calculation. History is published synchronously only
// after every write succeeds. The host's group deletion cascades to its children.
export async function runCleanupBatch(plan:CleanupBatchPlan,suffix:string,port:BatchPort) {
  const {originals,folder,slots}=plan;
  const check=()=>{
    port.signal.throwIfAborted();
    if(!port.valid()) throw new Error('Cleanup source changed');
  };
  check();
  if(!originals.length) throw new Error('No drawings');
  const packed=new Map<string,PackedCleanup>();
  port.progress(0,originals.length);
  for(const {layer,reset} of originals) {
    check();
    packed.set(layer.id,await port.compute(layer,reset));
    check();
    port.progress(packed.size,originals.length);
  }
  check();
  await port.transaction(async()=>{
    check();
    const records:CleanupRecord[]=[];
    const make=async(spec:CleanupCreation,data?:PackedCleanup)=>{
      const model=await port.create(spec);
      if(!model) throw new Error('Layer creation failed');
      const record:CleanupRecord={model,tiles:[]};
      records.push(record);
      if(model.parentId!==spec.parentId) throw new Error('Unexpected parent');
      port.signal.throwIfAborted();
      if(data) Object.assign(record,await port.write(model,data));
      return model.id;
    };
    try {
      const parentId=await make({name:folder.name+' ('+suffix+')',layerType:'group',above:folder.id,
        parentId:folder.parentId,meta:{animation:{...structuredClone(folder.meta!.animation),fps:plan.fps ?? folder.meta!.animation!.fps}}});
      const ids=new Map<string,string>(), placed=new Map<Slot,string>();
      // Create drawings before references, including forward references. In
      // the second pass insert each placeholder immediately after its predecessor.
      for(const drawings of [true,false]) {
        let above=parentId;
        for(const slot of slots) {
          if(!!slot.drawing!==drawings) { above=placed.get(slot) ?? above; continue; }
          const data=slot.drawing?packed.get(slot.drawing):undefined;
          const cel={...slot.cel};
          if(cel.ref) {
            const ref=ids.get(cel.ref);
            if(!ref) throw new Error('Missing drawing');
            cel.ref=ref;
          }
          above=await make({name:slot.layer.name,above,parentId,meta:{cel},
            layerType:data?('strokes' in data?'vector':'raster'):cel.ref!==undefined?'group':'raster'},data);
          placed.set(slot,above);
          if(slot.drawing) { ids.set(slot.drawing,above); packed.delete(slot.drawing); }
        }
      }
      check();
      port.publish(records);
    } catch(error) {
      const root=records[0]?.model;
      if(root) {
        const failures:unknown[]=[];
        const pending=records.slice(1).reverse();
        try {
          await port.remove(root.id);
          // A rejected placement may have left a layer outside the new folder.
          for(const {model} of pending) if(model.parentId!==root.id) await port.remove(model.id);
        } catch {
          for(const {model} of [...pending,records[0]]) {
            try { await port.remove(model.id); } catch(reason) { failures.push(reason); }
          }
        }
        port.discard?.(new Set(records.map(r=>r.model.id)));
        if(failures.length) throw new AggregateError([error,...failures],'Cleanup rollback failed');
      }
      throw error;
    }
  });
}
