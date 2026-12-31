import { useEffect, useRef, useState } from 'react';
import { PenTool } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { filterSplit, useFilterSplit } from '../engine/filterSplit';
import { buildCleanupDiffOverlay, defaultCleanupParams, type CleanupResult, type CleanupSource,
  type SketchCleanupParams } from '../engine/sketchCleanup';
import type { CleanupJob } from '../workers/sketch-cleanup.worker';
import { ToolWindow } from './workspace/ToolWindow';
import type { CleanupBatchControls } from '../engine/sketchCleanupBatch';
import { brushMask, scaleMarks, type CleanupMark } from '../engine/sketchCleanupGuides';
import { overlayTouchTools } from '../engine/canvasTouchGuards';

const initial = {x:-24,y:80,w:356,h:636};
type Params = SketchCleanupParams;
interface Props {
  batch?:CleanupBatchControls;
  sampleSource?:import('../engine/sketchLineSample').LineSampleSource;
  startFolder:boolean;
  surface:HTMLElement|null;
  toCanvas:(x:number,y:number)=>{x:number;y:number}|undefined;
  name: string;
  foreground: string;
  hasSelection: boolean;
  read: (final: boolean, params: Params) => Promise<CleanupSource>;
  preview: (source: CleanupSource, pixels: Uint8Array) => void;
  apply: (result: CleanupResult, params: Params) => Promise<void>;
  clear: () => void;
  onClose: () => void;
}

function displayPixels(source: CleanupSource, output: CleanupResult, ghost: boolean, diff: boolean, gaps: boolean) {
  const {width:w,height:h,rgba:original,mask} = source;
  if (!mask && !ghost && !gaps && !diff) return output.rgba;
  const pixels = output.rgba.slice();
  const overlay = diff ? buildCleanupDiffOverlay(original!,pixels,w,h) : null;
  for (let i=0;i<pixels.length;i+=4) {
    if (mask && !mask[i/4]) {
      for (let k=i;k<i+4;k++) pixels[k]=original![k];
    } else if (overlay?.[i+3]) pixels.set(overlay.subarray(i,i+4),i);
    else if (ghost) {
      const mix = 0.25*(1-pixels[i+3]/255);
      for (let k=i;k<i+4;k++) pixels[k]+=Math.round(original![k]*mix);
    }
  }
  if (gaps) for (const m of output.markers) {
    const x = Math.round(m.x), y = Math.round(m.y);
    for (let v=Math.max(0,y-5);v<=Math.min(h-1,y+5);v++)
      for (let u=Math.max(0,x-5);u<=Math.min(w-1,x+5);u++) {
        const d = (v-y)**2+(u-x)**2;
        if (d>=10 && d<=25) pixels.set([255,174,0,255],(v*w+u)*4);
      }
  }
  return pixels;
}

export function SketchCleanupWindow(props: Props) {
  const {t} = useI18n(), l = t.sketchCleanup;
  const defaults = (): Params => ({...defaultCleanupParams,scope:props.hasSelection?'selection':'layer'});
  const [p,set] = useState(defaults);
  const [scope,setScope]=useState<'current'|'folder'|'selected'>(props.startFolder?'folder':'current');
  const plan=props.batch?.[scope], batch=scope!=='current' && plan;
  const cancel=useRef<AbortController|null>(null);
  const [done,setDone]=useState(0), [saving,setSaving]=useState(false);
  const [brush,setBrush]=useState<CleanupMark['kind']|null>(null), [radius,setRadius]=useState(10);
  const [draft,setDraft]=useState<CleanupMark>();
  const [hold,setHold] = useState(false), [ghost,setGhost] = useState(false);
  const [diff,setDiff] = useState(false), [gaps,setGaps] = useState(false);
  const [busy,setBusy] = useState(true), [applying,setApplying] = useState(false);
  const [problem,setProblem] = useState<'failed'|'empty'|null>(null);
  const [source,setSource] = useState<CleanupSource>();
  const [output,setOutput] = useState<CleanupResult>();
  const split = useFilterSplit();
  const callbacks = useRef(props);
  callbacks.current = props;
  const sequence = useRef(0), worker = useRef<Worker | null>(null);
  const sending = useRef(false), pending = useRef<CleanupJob | null>(null);
  const locked = useRef(false), committing = useRef(false);
  const retrace = p.mode === 'retrace';
  const change = (patch: Partial<Params>) => {
    if(patch.mode==='preserve' && brush==='guide') setBrush(null);
    set(prev => ({...prev,...patch}));
  };
  const params=plan?{...p,scope:'layer' as const}:p;
  const [sampling,setSampling]=useState(false);
  const [sampleLabel,setSampleLabel]=useState<string|null>(null);
  const [sampleFailed,setSampleFailed]=useState(false);
  const sampleLayer=async (id:string)=>{
    if(!id || !props.sampleSource || sampling || applying)return;
    setSampling(true);
    try{
      const sample=await props.sampleSource.read(id);
      setSampleFailed(!sample);
      if(sample){
        change(sample);
        setSampleLabel(props.sampleSource.choices.find(c=>c.id===id)?.name??null);
      }
    }catch{setSampleFailed(true);}
    finally{setSampling(false);}
  };
  const blocked=sampling || busy || applying || problem==='failed' || (plan?!plan.originals.length:!!problem);
  useEffect(()=>{
    const el=props.surface;
    if(!brush || !el || applying) return;
    let active:number|undefined, mark:CleanupMark|undefined;
    const touches=new Set<number>();
    const discard=()=>{active=undefined; mark=undefined; setDraft(undefined);};
    const move=(e:PointerEvent)=>{
      if(e.pointerId!==active || !mark) return;
      const point=callbacks.current.toCanvas(e.clientX,e.clientY);
      const last=mark.points[mark.points.length-1];
      if(point && (!last || Math.hypot(point.x-last.x,point.y-last.y)>=.5)) {
        mark.points.push({x:point.x,y:point.y});
        setDraft({...mark});
      }
      if(e.type==='pointerup') {
        const finished=mark;
        if(finished.points.length) set(prev=>({...prev,marks:[...prev.marks,finished]}));
        discard();
      }
    };
    const down=(e:PointerEvent)=>{
      if((e.target as HTMLElement)?.closest?.('button,input,select,[role=dialog],[role=menu]')) return;
      const touch=e.pointerType==='touch';
      if(touch) touches.add(e.pointerId);
      if(touches.size>1) { discard(); return; }
      if(e.button!==0 || active!==undefined || !brush) return;
      if(touch) overlayTouchTools.set(e,move);
      else {
        e.stopPropagation();
        try { el.setPointerCapture(e.pointerId); } catch { return; }
      }
      active=e.pointerId; mark={kind:brush,radius,points:[]}; move(e);
    };
    const pointer=(e:PointerEvent)=>{
      if(e.type!=='pointermove') touches.delete(e.pointerId);
      if(active!==e.pointerId) return;
      if(e.type==='pointercancel' || e.type==='lostpointercapture') { discard(); return; }
      if(e.pointerType!=='touch') { e.stopPropagation(); move(e); }
    };
    const events=['pointermove','pointerup','pointercancel','lostpointercapture'] as const;
    el.addEventListener('pointerdown',down,true);
    for(const event of events) el.addEventListener(event,pointer,true);
    return ()=>{
      discard(); el.removeEventListener('pointerdown',down,true);
      for(const event of events) el.removeEventListener(event,pointer,true);
    };
  },[brush,radius,props.surface,applying]);
  const fail = () => {
    setProblem('failed'); setBusy(false); setApplying(false); locked.current=false; committing.current=false;
    callbacks.current.clear();
  };
  function send(job: CleanupJob) {
    if (sending.current) { pending.current = job; return; }
    sending.current = true;
    const fullPixels = job.final && job.source?.rgba;
    worker.current!.postMessage(job,fullPixels ? [fullPixels.buffer] : []);
  }

  useEffect(() => {
    let live = true;
    const saved = filterSplit.get();
    const task = new Worker(new URL('../workers/sketch-cleanup.worker.ts',import.meta.url),{type:'module'});
    worker.current = task;
    task.onerror = () => { if (live) fail(); };
    task.onmessage = async ({data}) => {
      if (!live) return;
      sending.current = false;
      if (pending.current) {
        const next = pending.current; pending.current = null;
        send(next);
      }
      if (data.id !== sequence.current) return;
      if (data.error) { fail(); return; }
      const result: CleanupResult = data.result;
      if (locked.current) {
        try {
          committing.current = true;
          await callbacks.current.apply(result,finalParams.current);
          if (live) callbacks.current.onClose();
        } catch { if (live) fail(); }
      } else {
        setOutput(result); setBusy(false);
        setProblem(result.rgba.some((a,i) => i%4===3 && !!a) ? null : 'empty');
      }
    };
    props.read(false,p).then(value => { if (live) setSource(value); },() => { if (live) fail(); });
    return () => {
      if(!committing.current) cancel.current?.abort();
      live=false; sequence.current++; task.terminate(); callbacks.current.clear();
      filterSplit.set(saved);
    };
  },[]);

  const finalParams = useRef(p), loaded = useRef(false);
  const foreground = p.colorMode === 'foreground' ? props.foreground : '#000000';
  useEffect(() => {
    if (!source || locked.current) return;
    const id = ++sequence.current;
    setBusy(true); setProblem(null);
    const timer = setTimeout(() => {
      send({id,params,foreground,final:false,source:loaded.current ? undefined : source});
      loaded.current = true;
    },28);
    return () => clearTimeout(timer);
  },[source,p,foreground,scope]);

  useEffect(() => {
    if (!source || !output || locked.current || problem === 'failed') return;
    try {
      const scoped = params.scope === 'selection' ? source : {...source,mask:null};
      let pixels=hold ? source.rgba! : displayPixels(scoped,output,ghost,diff,gaps && retrace);
      if(!hold && brush) {
        const mask=brushMask(scaleMarks(draft?[...p.marks,draft]:p.marks,source.scale ?? 1),source.width,source.height);
        if(mask) {
          pixels=pixels.slice();
          const palette=[[0,0,0],[50,174,255],[255,85,62],[36,211,134]];
          for(let k=0;k<mask.length;k++) if(mask[k]) {
            for(let c=0;c<4;c++) pixels[k*4+c]=Math.round(.68*pixels[k*4+c]+.32*(palette[mask[k]][c] ?? 255));
          }
        }
      }
      callbacks.current.preview(source,pixels);
    } catch { fail(); }
  },[source,output,hold,ghost,diff,gaps,retrace,params.scope,problem,brush,draft,p.marks,applying]);

  const submit = async () => {
    if (!source || locked.current || blocked) return;
    locked.current = true;
    finalParams.current = p;
    setApplying(true);
    const id = ++sequence.current;
    try {
      if(plan && props.batch) {
        const controller=new AbortController();
        cancel.current=controller;
        setDone(0);
        try {
          await props.batch.run(plan,params,foreground,controller.signal,setDone,()=>{
            committing.current=true; setSaving(true);
          });
          if(id===sequence.current) props.onClose();
        } catch {
          if(id===sequence.current) {
            locked.current=false; committing.current=false; setApplying(false); setSaving(false);
            if(!controller.signal.aborted) fail();
          }
        } finally { cancel.current=null; }
        return;
      }
      const full = source.scale === 1 ? undefined : await props.read(true,p);
      if (id === sequence.current) send({id,params:p,foreground,final:true,source:full});
    } catch { if (id === sequence.current) fail(); }
  };

  const button = (active=false) => 'min-h-8 rounded-md border px-2 py-1 text-xs transition-colors disabled:opacity-40 ' +
    (active?'border-indigo-400/60 bg-indigo-500/25 text-indigo-100':'border-neutral-700 bg-neutral-800 text-neutral-200 hover:bg-neutral-700');
  const choices = (key:'mode'|'scope'|'outputFormat'|'edgeMode', values: readonly (keyof typeof l)[]) =>
    <div className="flex gap-1">{values.map(v => <button key={v} type="button"
      className={button(p[key]===v)+' flex-1'} data-testid={`sketch-cleanup-${key}-${v}`}
      aria-pressed={p[key]===v} onClick={() => change({[key]:v})}>{l[v]}</button>)}</div>;
  const slider = (key:'lineWidth'|'widthDelta'|'smoothStrength'|'denoiseLevel'|'gapCloseRadius'|'cornerSensitivity'|'faintLineBoost'|'mergeRadius',
    max=100,min=0,step=1) => <label className="block">
    <span className="flex justify-between gap-2">{l[key]}<span className="tabular-nums text-indigo-200">{p[key]}{max===100?'%':' px'}</span></span>
    <input type="range" data-testid={`sketch-cleanup-${key}`} className="block h-6 w-full accent-indigo-400"
      min={min} max={max} step={step} value={p[key]} onChange={e => change({[key]:Number(e.target.value)})} />
  </label>;
  const toggle = (id:string,label:string,on:boolean,update:(on:boolean)=>void) =>
    <label className="flex min-h-7 cursor-pointer items-center gap-2"><input type="checkbox" className="accent-indigo-400"
      data-testid={`sketch-cleanup-${id}-toggle`} checked={on} onChange={e => update(e.target.checked)} />{label}</label>;

  return <ToolWindow id="sketch-cleanup" title={l.title} icon={<PenTool />} initial={initial} fitViewport minW={276}
    dataAttributes={{'data-testid':'sketch-cleanup-window'}} minimizeTestId="sketch-cleanup-collapse-btn"
    onClose={() => { if (!committing.current) props.onClose(); }}
    footer={<>
      <div role="status" className={'w-full text-xs '+(problem?'text-amber-300':'text-neutral-400')}>
        {applying?l.applying:problem && (problem!=='empty' || !plan)?l[problem]:busy?l.busy:props.name}
        {applying && plan && <div className="flex items-center gap-2">
          <progress className="min-w-0 flex-1" value={done} max={plan.originals.length} />
          {done} / {plan.originals.length}
        </div>}
      </div>
      <button type="button" className={button()} disabled={applying || sampling} onClick={() => {
        set(defaults()); setSampleLabel(null); setSampleFailed(false); setBrush(null); setRadius(10); setGhost(false); setGaps(false); setDiff(false); filterSplit.set({enabled:false});
      }}>{l.reset}</button>
      <button type="button" className={button()} data-testid={applying && plan?'sketch-cleanup-batch-cancel':undefined}
        disabled={saving} onClick={() => {
          if(committing.current) return;
          if(cancel.current) cancel.current.abort(); else props.onClose();
        }}>{t.common.cancel}</button>
      <button type="button" data-testid="sketch-cleanup-apply-btn" disabled={blocked}
        className="atelier-btn atelier-btn--primary min-h-8 flex-1 disabled:opacity-40" onClick={submit}>{l.apply}</button>
    </>}>
    <fieldset disabled={applying || sampling} className="min-w-0 space-y-3 text-neutral-200">
      {props.batch && <div className="space-y-1">
        <div className="flex flex-wrap gap-1">
          {(['current','folder','selected'] as const).map(key=>key==='selected' && !props.batch?.selected?null:
            <button type="button" key={key} className={button(scope===key)+' flex-auto'} aria-pressed={scope===key}
              data-testid={`sketch-cleanup-scope-${key}`} onClick={()=>setScope(key)}>{l[key]}</button>)}
        </div>
        {batch && <>
          <div className="text-xs text-neutral-400">{l.counts.replaceAll('{n}',String(batch.originals.length)).replace('{r}',String(batch.references))}</div>
          {retrace && toggle('stabilize',l.stabilize,p.temporalStabilize,v=>change({temporalStabilize:v}))}
        </>}
      </div>}
      {choices('mode',['retrace','preserve'])}
      {retrace ? choices('outputFormat',['vector','raster']) : <div className="text-neutral-400">{l.rasterOnly}</div>}
      {props.hasSelection && !plan && choices('scope',['selection','layer'])}
      <div className="space-y-1">
        <div className="flex gap-1">
          {(['guide','protect','exclude'] as const).map(kind=>
            <button type="button" key={kind} className={button(brush===kind)+' flex-1'} aria-pressed={brush===kind}
              data-testid={`sketch-cleanup-brush-${kind}`} onClick={()=>{
                setBrush(brush===kind?null:kind);
                if(kind==='guide') change({mode:'retrace'});
              }}>{l[kind]}</button>)}
        </div>
        {brush && <label className="flex items-center gap-2">{l.radius}
          <input type="range" min={2} max={96} value={radius} className="min-w-0 flex-1" data-testid="sketch-cleanup-brush-radius"
            onChange={e=>setRadius(Number(e.target.value))}/>{radius} px</label>}
        {(brush || !!p.marks.length) && <div className="flex gap-1">
          <button type="button" data-testid="sketch-cleanup-brush-undo" className={button()} disabled={!p.marks.length}
            onClick={()=>change({marks:p.marks.slice(0,-1)})}>{l.undoMark}</button>
          <button type="button" data-testid="sketch-cleanup-brush-clear" className={button()} disabled={!p.marks.length}
            onClick={()=>change({marks:[]})}>{l.clearMarks}</button>
        </div>}
        {retrace && toggle('consolidate',l.consolidate,p.multiStrokeCleanup!=='off',
          v=>change({multiStrokeCleanup:v?'smart':'off'}))}
        {retrace && p.multiStrokeCleanup!=='off' && slider('mergeRadius',4,.5,.5)}
      </div>
      <div className="space-y-1 border-t border-neutral-700 pt-3">
        {retrace ? <>{slider('lineWidth',12,0.5,0.5)}
          {toggle('follow',l.followOriginalWidth,p.followOriginalWidth,v => change({followOriginalWidth:v}))}</> : slider('widthDelta',12,-12,0.5)}
        {choices('edgeMode',['smooth','crisp','hard'])}
      </div>
      {retrace && !!props.sampleSource?.choices.length && <div className="space-y-1 text-xs">
        <select data-testid="sketch-cleanup-sample" aria-label={l.sampleLines} value=""
          onChange={e=>void sampleLayer(e.target.value)}
          className="min-h-8 w-full min-w-0 rounded border border-neutral-700 bg-neutral-800 px-2">
          <option value="" disabled>{sampling?l.busy:l.sampleLines}</option>
          {props.sampleSource.choices.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        {sampleLabel && <div role="status" className="break-words text-neutral-400">{l.sampleUsed.replace('{name}',sampleLabel)}</div>}
        {sampleFailed && <div role="alert" className="text-amber-300">{l.sampleFailed}</div>}
      </div>}
      {retrace && slider('smoothStrength')}
      {slider('denoiseLevel')}
      {retrace && <div>{slider('gapCloseRadius',16)}
        {toggle('gap',l.gap+(gaps?' ('+(output?.markers.length ?? 0)+')':''),gaps,setGaps)}</div>}
      <div className="flex items-center gap-2">
        <label className="flex flex-1 items-center justify-between gap-3">{l.colorMode}
          <select className="min-h-8 flex-1 rounded bg-neutral-800 px-2" value={p.colorMode}
            onChange={e => change({colorMode:e.target.value as Params['colorMode']})}>
            {(['black','foreground','custom','preserve'] as const).map(v => <option key={v} value={v}>{v==='preserve'?l.original:l[v]}</option>)}
          </select>
        </label>
        {p.colorMode==='custom' && <input aria-label={l.custom} type="color" value={p.customColor} onChange={e => change({customColor:e.target.value})} />}
      </div>
      <details className="space-y-2 border-y border-neutral-700 py-2">
        <summary className="cursor-pointer py-1">{l.advanced}</summary>
        {retrace && slider('cornerSensitivity')}
        {slider('faintLineBoost')}
        {toggle('white',l.removeWhiteBg,p.removeWhiteBg,v => change({removeWhiteBg:v}))}
        {toggle('aux',l.aux,p.auxColorMode==='remove',v => change({auxColorMode:v?'remove':'keep'}))}
      </details>
      <div className="grid grid-cols-2 gap-1">
        {toggle('split',l.split,split.enabled,v => filterSplit.set({enabled:v}))}
        <button type="button" className={button(hold)+' touch-none select-none'} data-testid="sketch-cleanup-compare-hold"
          onPointerDown={() => setHold(true)} onPointerUp={() => setHold(false)} onPointerLeave={() => setHold(false)}
          onPointerCancel={() => setHold(false)} onBlur={() => setHold(false)}
          onKeyDown={e => { if (e.key===' ') setHold(true); }} onKeyUp={() => setHold(false)}>{l.hold}</button>
        {toggle('ghost',l.ghost,ghost,setGhost)}
        {toggle('diff',l.diff,diff,setDiff)}
      </div>
      {diff && <div className="flex gap-4"><span className="text-teal-300">● {l.added}</span><span className="text-orange-400">● {l.removed}</span></div>}
    </fieldset>
  </ToolWindow>;
}
