import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {decodePngToRgba,encodeRgbaToPng} from '../src/engine/oraCodecCore';
import {runRegionColorJob} from '../src/engine/regionColorJob';
const [dir,film]=process.argv.slice(2);
const video=await decodePngToRgba(readFileSync(film));
const swatches=[[425,177],[429,252],[444,390]].map(([x,y])=>{
 const i=(y*video.width+x)*4;
 return [...video.rgba.slice(i,i+3),255];
});
console.log(swatches);
for(const n of [9,10]){
 const {rgba:line,width,height}=await decodePngToRgba(readFileSync(join(dir,'line'+n+'.png')));
 for(let i=0;i<line.length;i+=4)line[i]=line[i+1]=line[i+2]=0;
 const {map,labels}=runRegionColorJob({line,width,height,gap:3,saved:[],palette:[],paint:null});
 console.log(n,map.regions.filter(r=>!r.edge&&!r.exterior&&r.area>100).map(r=>[r.id,r.area,Math.round(r.cx),Math.round(r.cy)]));
 const paint=line.slice();
 for(let i=0;i<labels.length;i++){
   const r=map.regions[labels[i]-1];
   if(!r||r.edge||r.exterior||line[i*4+3]>80)continue;
   const c=r.cy<910||r.cx<1010 && r.cy<1150||r.cx>1290?0:r.cy<1070||r.cx>1200?1:2;
   paint.set(swatches[c],4*i);
 }
 await writeFileSync(join(dir,'ref'+n+'.png'),await encodeRgbaToPng(paint,width,height));
}
