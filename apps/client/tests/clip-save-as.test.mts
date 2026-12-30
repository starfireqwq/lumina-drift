import {test} from 'node:test';
import assert from 'node:assert/strict';
import {projectIoWorkerClient as client} from '../src/engine/projectIoWorkerClient';
import {unpackClipProject} from '../src/engine/clipProjectImporter';
import {readFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {homedir} from 'node:os';
import JSZip from 'jszip';
const file=process.env.CLIP_FOLDER_CHILDREN_FIXTURE??join(homedir(),'Downloads','動畫檔案.clip');
test('a rejected archive clone retries locally with every imported tile intact',{skip:!existsSync(file)},async t=>{
  const project=await unpackClipProject(readFileSync(file),'sample.clip');
  const layersTiles=[];
  for(const layer of project.layers){
    const tiles=await project.layerTileProviders?.[layer.id]?.();
    if(tiles?.length)layersTiles.push({layerId:layer.id,tiles});
  }
  assert.ok(layersTiles.length>=5);
  let rejected=0;
  t.mock.method(client as any,'canUseWorker',()=>true);
  t.mock.method(client as any,'ensureWorker',async()=>({postMessage(){
    rejected++;throw new DOMException('An object could not be cloned','DataCloneError');
  }}));
  const data=await client.packLuminaZip({mimetype:'application/x-lumina-drift-project',layersTiles,
    hierarchyJson:JSON.stringify(project.layers),vectorsJson:'{}',animationJson:'{"tracks":[]}',
    projectJson:JSON.stringify({...project.meta,pixelEncoding:'ltiles-v2'})});
  const zip=await JSZip.loadAsync(data,{checkCRC32:true});
  assert.equal(rejected,1);assert.equal((client as any).pending.size,0);
  for(const l of layersTiles)assert.ok(zip.file('tiles/layer_'+l.layerId+'.ltiles'));
});
