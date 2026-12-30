import { packCenterlines, type Centerline, type CenterPoint } from './cleanLineCore';
import { computeTurningSignature, turningDistance } from './inbetweenV2';

type XY = { x: number; y: number };
export interface CleanupMark {
  kind: 'guide' | 'protect' | 'exclude';
  radius: number;
  points: XY[];
}
const distance = (a: XY,b: XY) => Math.hypot(a.x-b.x,a.y-b.y);
const mix = <T extends XY>(a:T,b:T,t:number): T => ({...a,x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t});

export function scaleMarks(marks: readonly CleanupMark[], scale: number) {
  return marks.map(m => ({...m,radius:m.radius*scale,points:m.points.map(p=>({x:p.x*scale,y:p.y*scale}))}));
}

// Segment distance and tangent at the nearest point in a brush corridor.
function nearest(p: XY, m: CleanupMark) {
  let d = Infinity, dx = 0, dy = 0;
  for (let i=0;i<m.points.length;i++) {
    const a=m.points[i], b=m.points[i+1] ?? a;
    const x=b.x-a.x, y=b.y-a.y, len=Math.hypot(x,y);
    const u=len ? Math.max(0,Math.min(1,((p.x-a.x)*x+(p.y-a.y)*y)/(len*len))) : 0;
    const r=Math.hypot(p.x-a.x-u*x,p.y-a.y-u*y);
    if (r<d) { d=r; dx=len?x/len:0; dy=len?y/len:0; }
  }
  return {d,dx,dy};
}

export function brushMask(marks: readonly CleanupMark[], w:number,h:number) {
  if (!marks.length) return undefined;
  const mask=new Uint8Array(w*h);
  for (const m of marks) {
    const value=m.kind==='protect'?3:m.kind==='exclude'?2:1;
    for (let i=0;i<m.points.length;i++) {
      const a=m.points[i], b=m.points[i+1] ?? a, r=m.radius;
      const n=Math.max(1,Math.ceil(distance(a,b)/Math.max(.5,r/3)));
      for (let k=0;k<=n;k++) {
        const c=mix(a,b,k/n);
        for(let y=Math.max(0,Math.ceil(c.y-r));y<=Math.min(h-1,c.y+r);y++) {
          const span=Math.sqrt(Math.max(0,r*r-(y-c.y)**2));
          for(let x=Math.max(0,Math.ceil(c.x-span));x<=Math.min(w-1,c.x+span);x++)
            mask[y*w+x]=Math.max(mask[y*w+x],value);
        }
      }
    }
  }
  return mask;
}

function lengths(points: XY[]) {
  const a=[0];
  for(let i=1;i<points.length;i++) a.push(a[i-1]+distance(points[i-1],points[i]));
  return a;
}
function sample(points:CenterPoint[], arc:number[], t:number) {
  const s=t*arc[arc.length-1];
  let lo=0,hi=arc.length-1;
  while(hi-lo>1) {
    const mid=(hi+lo)>>1;
    if(arc[mid]<s) lo=mid; else hi=mid;
  }
  return mix(points[lo],points[hi],(s-arc[lo])/(arc[hi]-arc[lo] || 1));
}
function path(line:Centerline) {
  const pts=line.points, arc=lengths(pts), length=arc[arc.length-1];
  const at=(t:number)=>sample(pts,arc,t);
  return {line,pts,arc,length,at,start:pts[0],end:pts[pts.length-1]};
}
type Path=ReturnType<typeof path>;

function split(line:Centerline, drop:(p:CenterPoint)=>boolean) {
  const parts:Centerline[]=[], pts=line.points;
  let run:CenterPoint[]=[];
  const flush=()=>{ if(run.length>1) parts.push({points:run,closed:false}); run=[]; };
  let changed=false,prev:CenterPoint|undefined,wasDropped=false;
  for(const p of pts) {
    const erase=drop(p);
    if(prev && wasDropped!==erase) {
      let outside=erase?prev:p, inside=erase?p:prev;
      for(let k=0;k<9;k++) {
        const middle=mix(outside,inside,.5);
        if(drop(middle)) inside=middle; else outside=middle;
      }
      run.push({...outside,corner:true,joint:0});
    }
    if(erase) { changed=true; flush(); } else run.push(p);
    prev=p; wasDropped=erase;
  }
  if(!changed) return [line];
  if(line.closed && parts.length && run.length && !drop(pts[0])) run.push(...parts.shift()!.points);
  flush();
  return parts;
}

export function protectedLine(line:Centerline, marks:readonly CleanupMark[]) {
  return marks.some(m=>m.kind==='protect' && line.points.some(p=>nearest(p,m).d<=m.radius));
}

export function excludeLines(lines:Centerline[],marks:readonly CleanupMark[]) {
  const erased=marks.filter(m=>m.kind==='exclude');
  if(!erased.length) return lines;
  const keep=marks.filter(m=>m.kind==='protect');
  return lines.flatMap(line=>{
    const pts:CenterPoint[]=[];
    line.points.forEach((a,i)=>{
      pts.push(a);
      const b=line.points[i+1] ?? (line.closed?line.points[0]:undefined);
      if(!b) return;
      const n=Math.ceil(distance(a,b));
      for(let k=1;k<n;k++) pts.push({...mix(a,b,k/n),corner:false,joint:0});
    });
    const parts=split({...line,points:pts},p=>erased.some(m=>nearest(p,m).d<=m.radius+p.halfWidth) &&
      !keep.some(m=>nearest(p,m).d<=m.radius));
    return parts[0]?.points===pts ? [line] : parts;
  });
}

function parallel(a:Path,b:Path,r:number) {
  if(Math.min(a.length,b.length)<.92*Math.max(a.length,b.length)) return false;
  const rev=distance(a.start,b.end)<distance(a.start,b.start);
  if(distance(a.start,rev?b.end:b.start)>r || distance(a.end,rev?b.start:b.end)>r) return false;
  let prev=a.start, other=rev?b.end:b.start, side=0;
  const n=Math.max(8,Math.ceil(a.length/3));
  for(let k=1;k<=n;k++) {
    const p=a.at(k/n), q=b.at(rev?1-k/n:k/n);
    const x=p.x-prev.x,y=p.y-prev.y,u=q.x-other.x,v=q.y-other.y;
    if(distance(p,q)>r || x*u+y*v<.985*Math.hypot(x,y)*Math.hypot(u,v)) return false;
    const offset=(x*(q.y-p.y)-y*(q.x-p.x))/(Math.hypot(x,y)||1);
    if(Math.abs(offset)>.1) {
      if(side && Math.sign(offset)!==side) return false;
      side=Math.sign(offset);
    }
    prev=p; other=q;
  }
  return true;
}

export function consolidateSketchStrokes(lines:Centerline[],mode:'off'|'conservative',radius:number,
  marks:readonly CleanupMark[]=[],scale=1) {
  const guides=marks.filter(m=>m.kind==='guide' && m.points.length>1);
  if(mode==='off' && !guides.length) return lines;
  const paths=lines.filter(l=>!l.closed && l.points.length>=2 &&
    !l.points.some((p,i)=>p.joint || (p.corner && i>0 && i<l.points.length-1)) &&
    !protectedLine(l,marks)).map(path).filter(a=>a.length>=24*scale);
  const removed=new Set<Centerline>(), cuts=new Map<Centerline,CleanupMark[]>();
  for(const guide of guides) {
    const ranked=paths.map(a=>{
      let sum=0,count=0;
      const n=Math.max(8,Math.ceil(a.length/3));
      for(let i=0;i<=n;i++) {
        const p=a.at(i/n), near=nearest(p,guide);
        if(near.d>guide.radius) continue;
        const b=a.at(Math.max(0,(i-1)/n)), c=a.at(Math.min(1,(i+1)/n));
        const dot=Math.abs((c.x-b.x)*near.dx+(c.y-b.y)*near.dy)/(distance(b,c)||1);
        if(dot<.95) continue;
        sum+=near.d+guide.radius*(1-dot); count++;
      }
      return {a,score:count>=3?sum/count:Infinity};
    }).filter(v=>isFinite(v.score)).sort((a,b)=>a.score-b.score);
    const best=ranked[0]?.a;
    if(!best) continue;
    for(const {a} of ranked.slice(1)) if(parallel(best,a,guide.radius)) {
      const list=cuts.get(a.line) ?? [];
      list.push(guide); cuts.set(a.line,list);
    }
  }
  if(mode==='conservative') {
    const candidates=paths.filter(p=>!cuts.has(p.line)).sort((a,b)=>b.length-a.length);
    for(let i=0;i<candidates.length;i++) {
      const a=candidates[i];
      if(removed.has(a.line)) continue;
      for(let j=i+1;j<candidates.length;j++) {
        const b=candidates[j];
        if(b.length<a.length*.92) break;
        if(a.start.r!==b.start.r || a.start.g!==b.start.g || a.start.b!==b.start.b) continue;
        if(parallel(a,b,Math.min(radius,4*scale))) removed.add(b.line);
      }
    }
  }
  return lines.flatMap(l=>{
    if(removed.has(l)) return [];
    const local=cuts.get(l);
    return local?split(l,p=>local.some(m=>nearest(p,m).d<=m.radius)):[l];
  });
}

// Only mutually unique, near-stationary curves can share sampling phase.
export function temporalStabilize(previous:Centerline[], current:Centerline[],marks:readonly CleanupMark[]=[]) {
  if(!previous.length || !current.length || previous.some(l=>!l.points.length) || current.some(l=>!l.points.length)) return current;
  const before=packCenterlines(previous), now=packCenterlines(current);
  const paths=previous.map(path), next=current.map(path);
  const grid=new Map<string,number[]>();
  paths.forEach((a,j)=>{
    for(const p of [a.start,a.end]) {
      const key=Math.floor(p.x/4)+','+Math.floor(p.y/4);
      const bucket=grid.get(key) ?? [];
      bucket.push(j); grid.set(key,bucket);
    }
  });
  const oldTurns=paths.map((_,i)=>computeTurningSignature(before,i));
  const matches=new Map<number,{a:Path;rev:boolean}>(), used=new Set<Path>(), ambiguous=new Set<Path>();
  next.forEach((b,i)=>{
    if(b.length<10 || b.pts.some(p=>p.joint) || protectedLine(b.line,marks)) return;
    const turns=computeTurningSignature(now,i);
    const candidates:{a:Path;rev:boolean}[]=[];
    const near=new Set<number>();
    const x=Math.floor(b.start.x/4),y=Math.floor(b.start.y/4);
    for(let u=x-1;u<=x+1;u++) for(let v=y-1;v<=y+1;v++)
      for(const j of grid.get(u+','+v) ?? []) near.add(j);
    near.forEach(j=>{
      const a=paths[j];
      if(a.line.closed!==b.line.closed || Math.abs(a.length-b.length)>Math.max(2,b.length*.06)) return;
      const rev=!a.line.closed && distance(b.start,a.end)<distance(b.start,a.start);
      if(distance(b.start,rev?a.end:a.start)>4 || distance(b.end,rev?a.start:a.end)>4 ||
         turningDistance(turns,oldTurns[j],rev)>.18) return;
      const n=Math.max(8,Math.ceil(b.length/3));
      for(let k=0;k<=n;k++) if(distance(b.at(k/n),a.at(rev?1-k/n:k/n))>4) return;
      candidates.push({a,rev});
    });
    for(const {a} of candidates) {
      if(used.has(a) || candidates.length>1) ambiguous.add(a);
      used.add(a);
    }
    if(candidates.length===1) matches.set(i,candidates[0]);
  });
  for(const [i,{a}] of matches) if(ambiguous.has(a)) matches.delete(i);
  if(matches.size<.55*Math.max(previous.length,current.length)) return current;
  return current.map((line,i)=>{
    const m=matches.get(i);
    if(!m) return line;
    const {a,rev}=m,b=next[i];
    const corners=a.pts.filter(p=>p.corner);
    const points=b.pts.map((p,k)=>{
      const phase=b.arc[k]/b.length;
      let q=a.at(rev?1-phase:phase);
      if(p.corner) {
        const hit=corners.filter(c=>distance(c,p)<=4);
        if(hit.length!==1) return p;
        q=hit[0];
      } else if(a.pts.length===b.pts.length) {
        const aligned=a.pts[rev?a.pts.length-1-k:k];
        if(!aligned.corner && distance(aligned,q)<1.5) q=aligned;
      }
      return distance(p,q)<=4 ? mix(p,q,p.corner ? .48 : .42) : p;
    });
    return {...line,points};
  });
}
