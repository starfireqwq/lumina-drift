import type { Centerline } from './cleanLineCore';

/** Match faint animation pencils without promoting a handful of stray pixels. */
export function sketchInkScale(pixels: Uint8Array, boost: number) {
  if (!boost) return 1;
  const hist = new Uint32Array(256);
  let n = 0;
  for (let i=3;i<pixels.length;i+=4) {
    const a=pixels[i];
    if (a>=10) { hist[a]++; n++; }
  }
  if(n<96 || n>pixels.length/12) return 1;
  let level=255, sum=0;
  while(level>10 && (sum+=hist[level])<n*.25) level--;
  const target = level>=130 ? 1 : Math.max(.16,(level/146)**2.2);
  return 1-(1-target)*Math.min(1,boost/20);
}

// Follow the empty lane between two independently inked edges. Look along
// the tangent in both directions so the guard also covers the ends.
function separateBanks(src: Uint8Array, w: number, h: number, i: number, normal: number, gap: number) {
  const tangent = normal === 1 ? w : 1;
  const cross = normal === 1 ? w : h;
  const offset = normal === 1 ? i % w : Math.floor(i / w);
  const along = normal === 1 ? Math.floor(i / w) : i % w;
  const alpha = (k: number) => src[4*k+3];
  for (let k=1; k<gap; k++) if (alpha(i+k*normal)>20) return false;
  let run=1;
  for (const dir of [-1,1]) {
    let l=offset, r=offset+gap;
    for(let step=1; step<=22; step++) {
      const row=along+dir*step;
      if (row<0 || row>=(normal===1?h:w)) break;
      const base=row*tangent;
      let a=l+1, b=r-1;
      if (a===b && alpha(base+a*normal)>=64) {
        if(l>0 && alpha(base+(l-1)*normal)>=64 && alpha(base+l*normal)<=20) a-=2;
        else if(r+1<cross && alpha(base+(r+1)*normal)>=64 && alpha(base+r*normal)<=20) b+=2;
      }
      while(a>=Math.max(0,l-1) && alpha(base+a*normal)<64) a--;
      while(b<=Math.min(cross-1,r+1) && alpha(base+b*normal)<64) b++;
      if(a<0 || b>=cross || a<l-1 || b>r+1 || b-a<2 || Math.abs(b-a-gap)>1) break;
      let blank=true;
      for(let k=a+1;k<b;k++) if(alpha(base+k*normal)>20) {blank=false;break;}
      if (!blank) break;
      l=a; r=b;
      if (++run>=22) return true;
    }
  }
  return false;
}

// Close narrow ribbons only where ink continues along the local tangent.
export function closeSketchRibbons(src:Uint8Array,w:number,h:number,radius:number){
  const out=src.slice(), reach=Math.min(10,Math.round(2*radius+2));
  const ink=(i:number)=>src[4*i+3]>=64;
  for(let y=1;y<h-1;y++)for(let x=1;x<w-1;x++){
    const i=y*w+x;
    if(!ink(i))continue;
    for(const normal of [1,w]){
      const tangent=normal===1?w:1;
      if(ink(i+normal)||(!ink(i-tangent)&&!ink(i+tangent)))continue;
      // On low-pressure ink, a wide closure swallows narrow open wedges and eyelashes.
      const end=Math.min(src[4*i+3]<150 ? Math.ceil(reach*.65) : reach,normal===1?w-1-x:h-1-y);
      for(let d=2;d<=end;d++){
        const j=i+d*normal;
        if(!ink(j))continue;
        if(!ink(i-normal)&&!ink(j+normal)&&src[i*4+3]===255&&src[j*4+3]===255)break;
        if((ink(j-tangent)||ink(j+tangent)) && Math.abs(src[i*4]-src[j*4])<45){
          if(separateBanks(src,w,h,i,normal,d))break;
          for(let k=1;k<d;k++)out.set(src.subarray(i*4,i*4+4),(i+k*normal)*4);
        }
        break;
      }
    }
  }
  return out;
}

export function mergeSketchPaths(lines:Centerline[],radius:number){
  const length=(l:Centerline)=>l.points.reduce((d,p,i,a)=>i?d+Math.hypot(p.x-a[i-1].x,p.y-a[i-1].y):0,0);
  const sizes=new Map(lines.map(l=>[l,length(l)]));
  const sorted=lines.filter(l=>!l.closed && sizes.get(l)!>8 && !l.points.some(p=>p.joint)).sort((a,b)=>sizes.get(b)!-sizes.get(a)!);
  const bounds=sorted.map(l=>l.points.reduce((b,p)=>[Math.min(b[0],p.x),Math.min(b[1],p.y),Math.max(b[2],p.x),Math.max(b[3],p.y)],[Infinity,Infinity,-Infinity,-Infinity]));
  const gone=new Set<Centerline>(), changed=new Map<Centerline,Centerline>();
  for(let i=0;i<sorted.length;i++){
    const main=sorted[i];
    if(gone.has(main))continue;
    const a=main.points;
    const sums=a.map(()=>({x:0,y:0,n:0}));
    for(let j=i+1;j<sorted.length;j++){
      const other=sorted[j];
      const box=bounds[i],otherBox=bounds[j],pad=radius*1.7;
      if(otherBox[0]>box[2]+pad||otherBox[1]>box[3]+pad||otherBox[2]<box[0]-pad||otherBox[3]<box[1]-pad)continue;
      if(gone.has(other)||other.points.some((p,k)=>k>0 && k<other.points.length-1 && p.corner))continue;
      const b=other.points;
      if(Math.abs((a[0].r??0)-(b[0].r??0))+Math.abs((a[0].g??0)-(b[0].g??0))+Math.abs((a[0].b??0)-(b[0].b??0))>42) continue;
      const hits:{m:number;x:number;y:number;side:number}[]=[];
      for(let k=0;k<b.length;k++){
        const p=b[k],u=b[Math.max(0,k-1)],v=b[Math.min(k+1,b.length-1)];
        let best=radius*1.7,hit;
        for(let m=1;m<a.length;m++){
          const q=a[m-1],dx=a[m].x-q.x,dy=a[m].y-q.y,l2=dx*dx+dy*dy;
          if(!l2||Math.abs(dx*(v.x-u.x)+dy*(v.y-u.y))<.88*Math.sqrt(l2)*Math.hypot(v.x-u.x,v.y-u.y))continue;
          const t=Math.min(1,Math.max(0,((p.x-q.x)*dx+(p.y-q.y)*dy)/l2));
          const x=p.x-q.x-t*dx,y=p.y-q.y-t*dy,d=Math.hypot(x,y);
          if(d<best){best=d;hit={m:t<.5?m-1:m,x,y,side:Math.sign(dx*y-dy*x)};}
        }
        if(hit)hits.push(hit);
        if(k+1-hits.length>b.length*.15)break;
      }
      if(hits.length<b.length*.85)continue;
      // Uniformly separated parallel paths are intentional contours.
      const mean=hits.reduce((s,p)=>s+Math.hypot(p.x,p.y),0)/hits.length;
      if(mean>.25 && hits.every(p=>Math.abs(Math.hypot(p.x,p.y)-mean)<.3))continue;
      if(mean>=2.2 && hits.every(p=>p.side===hits[0].side && Math.abs(Math.hypot(p.x,p.y)-mean)<1.1)) continue;
      gone.add(other);
      for(const {m,x,y} of hits){sums[m].x+=x;sums[m].y+=y;sums[m].n++;}
    }
    if(sums.some(s=>s.n))changed.set(main,{...main,points:a.map((p,m)=>p.corner||!m||m===a.length-1?p:
      {...p,x:p.x+sums[m].x/(1+sums[m].n),y:p.y+sums[m].y/(1+sums[m].n)})});
  }
  return lines.filter(l=>!gone.has(l)).map(l=>changed.get(l)??l);
}
