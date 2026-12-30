import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_TILE_SIZE, decompressTileBuffer } from '@atelier/shared';
import { unpackClipProject } from '../src/engine/clipProjectImporter';
import { encodeRgbaToPng } from '../src/engine/oraCodecCore';

const [file,out,kind] = process.argv.slice(2);
const project = await unpackClipProject(readFileSync(file), 'sample.clip');
const { layers, meta: {canvas: {width,height}} } = project;
mkdirSync(out,{recursive:true});
const children = (id:string) => layers.filter(l=>l.parentId===id).sort((a,b)=>a.sortOrder-b.sortOrder);
console.log(width,height,layers.filter(l=>!l.parentId).map(l=>[l.name,l.isVisible]));
// Whitelist only cel descendants. Keep the tracing video, paper and layout out of the samples.
for(const track of layers.filter(l=>!l.parentId && /^資料夾 1( 的複製)?$/.test(l.name))){
  const copy=track.name.includes('複製');
  if(copy && kind==='line') continue;
  const frames=children(track.id);
  console.log(track.name,frames.map(l=>[l.name,l.meta?.cel?.hold]));
  for (const frame of frames){
    if(!(kind==='line'?[8,9,10,12,13,14,16,17,18,20,21]:[1,2,10,20,30]).includes(+frame.name)) continue;
    const rgba=new Uint8Array(width*height*4);
    async function paint(id:string,opacity:number){
      for(const layer of children(id)){
        if(!layer.isVisible) continue;
        const alpha=opacity*layer.opacity;
        if(layer.layerType==='group'){await paint(layer.id,alpha); continue;}
        for(const tile of await project.layerTileProviders?.[layer.id]?.() ?? []){
          const pixels=decompressTileBuffer(tile.data,tile.compression,tile.width*tile.height*4);
          for(let y=0;y<tile.height;y++)for(let x=0;x<tile.width;x++){
            const i=(y*tile.width+x)*4;
            if(!pixels[i+3]) continue;
            const u=tile.col*DEFAULT_TILE_SIZE+x,v=tile.row*DEFAULT_TILE_SIZE+y;
            if(u<0||v<0||u>=width||v>=height)continue;
            const j=(v*width+u)*4,a=pixels[i+3]*alpha/255,b=rgba[j+3]*(1-a)/255;
            for(let k=0;k<3;k++)rgba[j+k]=Math.round((pixels[i+k]*a+rgba[j+k]*b)/(a+b));
            rgba[j+3]=Math.round(255*(a+b));
          }
        }
      }
    }
    await paint(frame.id,1);
    let count=0;
    for(let j=3;j<rgba.length;j+=4)if(rgba[j])count++;
    const name=(copy?'clean':kind)+frame.name;
    console.log(name,count);
    if(count)writeFileSync(join(out,name+'.png'),await encodeRgbaToPng(rgba,width,height));
  }
}
