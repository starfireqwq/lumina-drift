// Build the desktop renderer and Electron main first. Run with no arguments for all
// basic scenarios, or pass gallery, track, or bake (space-separated for a subset).
// For a paired project use sample <file> <cel name> <draft track> <finished track> [expected strokes] [folder].
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { pathToFileURL } = require('node:url');

const clientRoot = path.resolve(__dirname, '..');
const requireClient = createRequire(path.join(clientRoot, 'package.json'));
const requireServer = createRequire(path.resolve(clientRoot, '../server/package.json'));
const mainFile = path.join(clientRoot, 'dist-electron', 'main.js');
const rendererFile = path.join(clientRoot, 'dist', 'index.html');
const rendererUrl = pathToFileURL(rendererFile).href;
const timeout = 45_000;

function launchOffline({ appData, userData, downloads, mainFile }) {
  const { app, BrowserWindow, dialog, ipcMain, session } = require('electron');
  const { EventEmitter } = require('node:events');
  const http = require('node:http');
  const path = require('node:path');

  app.setPath('appData', appData);
  for (const key of ['userData', 'sessionData', 'documents']) app.setPath(key, userData);
  app.setPath('downloads', downloads);

  // Desktop main probes the fixed Fastify port even when starting in solo mode.
  const get = http.get;
  http.get = function (url, ...args) {
    if (url !== 'http://127.0.0.1:3000/health') return get.call(this, url, ...args);
    const request = new EventEmitter();
    request.setTimeout = () => request;
    request.destroy = () => request;
    process.nextTick(() => request.emit('error', new Error('Offline smoke session')));
    return request;
  };

  let pendingExport;
  globalThis.armV1107Export = (extension) => {
    pendingExport = { extension, state: 'waiting' };
  };
  globalThis.getV1107Export = () => pendingExport;
  function destination(filename) {
    if (!pendingExport || pendingExport.state !== 'waiting') return null;
    if (path.extname(filename ?? '').toLowerCase() !== pendingExport.extension) {
      pendingExport.state = `unexpected export name ${filename}`;
      return null;
    }
    pendingExport.path = path.join(downloads, `gallery-export${pendingExport.extension}`);
    return pendingExport;
  }

  // Only replace the OS picker. The actual native write or browser download still runs.
  dialog.showSaveDialog = async (_window, options) => {
    const target = destination(options?.defaultPath);
    if (!target) return { canceled: true };
    target.state = 'native';
    return { canceled: false, filePath: target.path };
  };

  app.whenReady().then(() => {
    session.defaultSession.webRequest.onBeforeRequest({
      urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'],
    }, (_details, done) => done({ cancel: true }));
    session.defaultSession.on('will-download', (event, item) => {
      const target = destination(item.getFilename());
      if (!target) {
        event.preventDefault();
        return;
      }
      target.state = 'downloading';
      item.setSavePath(target.path);
      item.once('done', (_event, state) => { target.state = state; });
    });
  });

  const loadFile = BrowserWindow.prototype.loadFile;
  const rendererReady = new Promise((resolve) => { globalThis.startV1107Renderer = resolve; });
  BrowserWindow.prototype.loadFile = async function (file, ...args) {
    await this.loadURL('data:text/html,<title>Isolated v1.10.7 smoke</title>');
    await rendererReady;
    return loadFile.call(this, file, ...args);
  };

  require(mainFile);
  for (const name of ['start-server', 'stop-server', 'start-tunnel']) {
    ipcMain.removeHandler(`atelier:${name}`);
    ipcMain.handle(`atelier:${name}`, () => name === 'start-tunnel' ? { success: false } : false);
  }
  globalThis.exitV1107 = () => setImmediate(() => app.exit(0));
}

async function waitFor(label, read) {
  const end = Date.now() + timeout;
  do {
    const result = await read();
    if (result) return result;
    await delay(100);
  } while (Date.now() < end);
  throw new Error(`Timed out waiting for ${label}`);
}

function readLocalCanvases(page) {
  return page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('LuminaDrift_OfflineStorage');
      request.onupgradeneeded = () => request.transaction.abort();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise((resolve, reject) => {
        const rows = db.transaction('offline_canvases', 'readonly').objectStore('offline_canvases').getAll();
        rows.onsuccess = () => resolve(rows.result.map(({ canvas, layers }) => ({ canvas, layers })));
        rows.onerror = () => reject(rows.error);
      });
    } finally {
      db.close();
    }
  });
}

function readLayers(page) {
  return page.evaluate(() => window.__debugPixi.layerManager.getLayers().map(({ model }) => model));
}

function cardFor(page, title) {
  return page.getByTestId('gallery-stacks-section').locator('button.atelier-gallery-item')
    .filter({ has: page.getByText(title, { exact: true }) });
}

// Scrolling deliberately dismisses the menu and cancels touch holds. Finish
// the test driver's own scroll before either gesture, including after a reorder.
async function settleGalleryCard(card) {
  await card.waitFor({state:'visible'});
  await card.evaluate(async node=>{
    node.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});
    for(let i=0;i<3;i++)await new Promise(resolve=>requestAnimationFrame(resolve));
  });
  await card.click({trial:true});
}

async function openGallery(page) {
  await page.getByTestId('gallery-stacks-section').waitFor({ state: 'visible' });
}

async function waitForCanvas(page, canvasId) {
  await page.locator('[data-canvas-presented="true"] canvas').first().waitFor({ state: 'visible' });
  await page.waitForFunction((id) => window.__debugPixi?.layerManager?.getLayers()
    .some(({ model }) => model.canvasId === id && model.layerType === 'raster'), canvasId, { timeout });
}

async function createCanvas(page, title) {
  await openGallery(page);
  await page.getByRole('textbox', { name: 'Canvas Room Name' }).fill(title);
  await page.getByRole('button', { name: 'Custom Size' }).click();
  await page.getByRole('spinbutton', { name: 'Width (px)' }).fill('256');
  await page.getByRole('spinbutton', { name: 'Height (px)' }).fill('256');
  await page.getByRole('button', { name: 'Start Solo Drawing' }).click();
  await page.locator('[data-canvas-presented="true"] canvas').first().waitFor({ state: 'visible' });
  const record = await waitFor(`offline fixture ${title} in IndexedDB`, async () => {
    const canvases = await readLocalCanvases(page);
    return canvases.find(({ canvas }) => canvas.title === title);
  });
  assert.match(record.canvas.id, /^local_/);
  await waitForCanvas(page, record.canvas.id);
  return record;
}

async function reloadGallery(page) {
  await page.reload({ waitUntil: 'domcontentloaded' });
  await openGallery(page);
}

async function openTimeline(page) {
  const timeline = page.locator('[data-anim-timeline][data-phase="open"]');
  if (!(await timeline.isVisible())) {
    await page.getByRole('button', { name: 'Window', exact: true }).click();
    await page.getByTestId('window-submenu-animation').click();
    await page.getByTestId('window-toggle-timeline').click();
  }
  await timeline.waitFor({ state: 'visible' });
  return timeline;
}

function actionIn(scope, pattern) {
  return scope.locator('button, [role="menuitem"]').and(scope.getByText(pattern, { exact: true }));
}

async function confirmDeletion(page, subject) {
  const confirm = page.locator('[data-atelier-dialog-confirm]').filter({ visible: true });
  await confirm.waitFor({ state: 'visible' });
  const dialog = page.getByRole('alertdialog').or(page.getByRole('dialog')).filter({ has: confirm });
  assert.match(await dialog.innerText(), subject);
  await confirm.click();
  await confirm.waitFor({ state: 'hidden' });
}

async function main(scenario){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'ld107-ui-'));
  const [appData,local,userData,downloads]=['app','local','user','downloads'].map(name=>{
    const dir=path.join(root,name);fs.mkdirSync(dir);return dir;
  });
  const launcher=path.join(root,'launch.cjs');
  fs.writeFileSync(launcher,'('+launchOffline.toString()+')('+JSON.stringify({appData,userData,downloads,mainFile})+')');
  const app=await requireServer('playwright-core')._electron.launch({
    executablePath:requireClient('electron'),args:['--noerrdialogs','--user-data-dir='+userData,launcher],
    env:{...process.env,APPDATA:appData,LOCALAPPDATA:local,PORT:'0'},timeout:60000
  });
  let page;
  try{
    page=await app.firstWindow();
    page.setDefaultTimeout(25000);
    page.on('pageerror',e=>console.log('PAGE',e.message));
    page.on('console',m=>{if(m.type()==='error')console.log(m.text().slice(0,300))});
    await page.addInitScript(()=>{
      if(location.protocol!=='file:')return;
      localStorage.setItem('atelier_language','en-US');
      localStorage.setItem('atelier_session_mode','offline');
      localStorage.setItem('atelier_onboarding_done','1');
      for(const obj of [Worker.prototype,MessagePort.prototype,IDBObjectStore.prototype]){
        const k=obj===IDBObjectStore.prototype?'put':'postMessage',orig=obj[k];
        obj[k]=function(...args){try{return orig.apply(this,args)}catch(e){console.error('clone failure',k,e.stack);throw e}};
      }
    });
    if(scenario==='pick')await page.addInitScript(()=>{
      if(location.protocol==='file:')localStorage.setItem('atelier_touch_gestures_v1',JSON.stringify({longPressAction:'eyedropper',longPressDelayMs:300}));
    });
    await app.evaluate(()=>globalThis.startV1107Renderer());
    await page.waitForURL(rendererUrl+'*',{timeout:60000});
    await page.waitForTimeout(1800);
    if(await page.getByRole('button',{name:/Solo Offline Drawing/}).isVisible())await page.getByRole('button',{name:/Solo Offline Drawing/}).click();
    assert.ok(['gallery','track','bake','save','sample','shape','playmesh','search','mask','pick','outline','tablet','lasso','blend','blendall','nativebrush','normal','model','grain','edge'].includes(scenario));
    if(scenario==='save' || scenario==='sample'){
      await page.locator('input[type=file][accept*="clip"]').first().setInputFiles(path.resolve(process.argv[3]));
      await page.waitForFunction(()=>window.__debugPixi?.layerManager?.getLayers().length>5,null,{timeout:90000});
      await page.waitForTimeout(2500);
      for(let i=0;i<6;i++){
        const skip=page.getByText('Not now',{exact:true}).first();
        const accept=page.locator('[data-atelier-dialog-confirm]:visible').first();
        if(await skip.isVisible())await skip.click();
        else if(await accept.isVisible())await accept.click();
        await delay(400);
      }
      let sampleResult;
      if(scenario==='sample'){
        // Fixture with two tracks containing the same cel name, draft then ink.
        const tour=page.getByText('Never show again',{exact:true}).first();
        if(await tour.isVisible())await tour.click();
        const layers=await readLayers(page);
        const local=await readLocalCanvases(page);
        const models=local.find(c=>c.layers.some(l=>l.id===layers[0].id))?.layers??layers;
        const drawings=models.filter(l=>l.name===process.argv[4] && l.meta?.cel?.ref===undefined);
        const parent=l=>models.find(p=>p.id===l.parentId)?.name;
        const draft=drawings.find(l=>parent(l)===process.argv[5]);
        const finished=drawings.find(l=>parent(l)===process.argv[6]);
        assert.ok(models.length);
        assert.ok(draft && finished);
        const track=models.find(l=>l.id===draft.parentId);
        if(draft.layerType==='group'){
          const canvas=local.find(c=>c.layers===models).canvas;
          const same=await page.evaluate(async({draft,models,canvas})=>{
            const lm=window.__debugPixi.layerManager;
            const read=opacity=>lm.readCleanupCel(draft.id,
              models.map(l=>l.id===draft.parentId?{...l,opacity}:l),
              {x:0,y:0,w:canvas.width,h:canvas.height},()=>false);
            const faded=await read(.45),solid=await read(1);
            return solid.some(v=>v) && solid.every((v,i)=>v===faded[i]);
          },{draft,models,canvas});
          assert.ok(same,'track opacity must not attenuate drawing input');
          console.log('PASS group ink identical at two display opacities');
        }
        await page.evaluate(layerId=>window.dispatchEvent(new CustomEvent('lumina:sketch-cleanup',{detail:{layerId}})),draft.id);
        const panel=page.getByTestId('sketch-cleanup-window');
        await panel.waitFor({state:'visible'});
        const sample=page.getByTestId('sketch-cleanup-sample');
        const width=page.getByTestId('sketch-cleanup-lineWidth');
        const smoothing=page.getByTestId('sketch-cleanup-smoothStrength');
        const before=await smoothing.inputValue();
        assert.equal(await sample.locator('option').evaluateAll((opts,id)=>opts.some(o=>o.value===id),draft.id),false);
        await sample.selectOption(finished.id);
        await panel.getByText(/Sampled “/).waitFor({state:'visible'});
        const after=await smoothing.inputValue();
        assert.notEqual(before,after);
        console.log('PASS reference width',await width.inputValue(),'smoothing',before,after);
        await page.getByTestId('sketch-cleanup-apply-btn').waitFor();
        await page.waitForFunction(()=>!document.querySelector('[data-testid="sketch-cleanup-apply-btn"]').disabled,null,{timeout:90000});
        await panel.getByRole('button',{name:/Reset/i}).click();
        assert.equal(await smoothing.inputValue(),before);
        await panel.getByRole('button',{name:/Cancel/i}).click();
        assert.equal((await readLayers(page)).length,layers.length);
        console.log('PASS reset, cancel and layer count');
        await page.evaluate(layerId=>window.dispatchEvent(new CustomEvent('lumina:sketch-cleanup',{detail:{layerId}})),draft.id);
        await sample.selectOption(finished.id);
        await panel.getByText(/Sampled “/).waitFor({state:'visible'});
        assert.equal(await smoothing.inputValue(),after);
        const wholeTrack=process.argv[8]==='folder';
        if(wholeTrack)await page.getByTestId('sketch-cleanup-scope-folder').click();
        await page.getByTestId('sketch-cleanup-apply-btn').click({timeout:90000});
        await panel.waitFor({state:'hidden',timeout:wholeTrack?420000:90000});
        const newInk=await waitFor('new cleanup drawing',async()=>(await readLayers(page)).find(l=>l.layerType==='vector' && l.name===draft.name && !models.some(m=>m.id===l.id)));
        assert.ok(newInk.id);
        const originals=models.filter(l=>l.parentId===track.id && l.meta?.cel && l.meta.cel.ref===undefined);
        sampleResult={ink:newInk.id,track,expected:wholeTrack?originals.length:1};
        console.log('PASS sample applied to new vector drawing');
      }
      await app.evaluate(()=>globalThis.armV1107Export('.lumina'));
      await page.keyboard.press('Control+Shift+s');
      await waitFor('save',async()=>fs.existsSync(path.join(downloads,'gallery-export.lumina')));
      await delay(1000);
      const saved=path.join(downloads,'gallery-export.lumina');
      if(sampleResult){
        const zip=await requireClient('jszip').loadAsync(fs.readFileSync(saved),{checkCRC32:true});
        const paths=JSON.parse(await zip.file('vectors.json').async('string'));
        const vectors=paths[sampleResult.ink];
        const hierarchy=JSON.parse(await zip.file('layers/hierarchy.json').async('string'));
        assert.ok(vectors?.length);
        const root=hierarchy.find(l=>l.id===sampleResult.ink).parentId;
        const generated=hierarchy.filter(l=>l.parentId===root && l.layerType==='vector');

        assert.equal(generated.length,sampleResult.expected);
        assert.ok(generated.every(l=>paths[l.id]?.length));
        console.log('PASS nonempty vector drawings',generated.length);
        assert.equal(hierarchy.find(l=>l.id===sampleResult.track.id).opacity,sampleResult.track.opacity);
        if(process.argv[7])assert.equal(vectors.length,Number(process.argv[7]));
        console.log('PASS saved vectors',vectors.length,'and original opacity',sampleResult.track.opacity);
      }
      const count=(await readLayers(page)).length;
      await reloadGallery(page);
      await page.locator('input[type=file][accept*="lumina"]').first().setInputFiles(saved);
      await page.waitForFunction(n=>window.__debugPixi?.layerManager?.getLayers().length===n,count,{timeout:90000});
      console.log('SAVED AND REOPENED',count,downloads);return;
    }
    const first=await createCanvas(page,'LD107A');
    if(scenario==='nativebrush'){
      await page.keyboard.press('b');await delay(400);
      const toggle=page.getByTestId('brush-search-toggle').first();
      if(!await toggle.isVisible()){
        await page.getByRole('button',{name:'Window',exact:true}).click();
        await page.getByText('Sub Tools',{exact:true}).last().click();
      }
      await toggle.waitFor();
      const input=page.locator('input[type=file][accept*="asbrush"]').first();
      const ink=path.join(root,'ink.asbrush');
      const name='Test ink 6px';
      fs.writeFileSync(ink,JSON.stringify({id:'ink',name,version:'2.0',category:'Ink',properties:{
        size:6,minSize:6,brushType:'pen',color:'#000000',opacity:1,flow:1,hardness:1,spacing:0.08,
        scatter:0,stabilizerLevel:0,antiAlias:'strong',isEraser:false,pressureCurve:'linear'
      }}));
      await input.setInputFiles(ink);
      const active=page.locator('[data-brush-selected=true] button[title="Test ink 6px"]').first();
      await active.waitFor({timeout:7000});
      const aa=page.locator('[data-workspace-entry=options]:visible').first().getByRole('radio',{name:'Anti-aliasing: None'});
      await aa.click();await delay(150);
      const draw=async y=>{
        const points=await page.evaluate(y=>{
          const {app,viewport}=window.__debugPixi,r=app.canvas.getBoundingClientRect();
          return [80,176].map(x=>{const p=viewport.canvasToScreen(x,y);return [r.left+p.x,r.top+p.y]});
        },y);
        await page.mouse.move(...points[0]);await page.mouse.down();
        await page.mouse.move(...points[1],{steps:24});await page.mouse.up();await delay(350);
        return page.evaluate(y=>{
          const {brushRenderer,layerManager:lm}=window.__debugPixi;
          const id=lm.getLayers().find(v=>v.model.layerType==='raster').model.id;
          const px=lm.layerToCanvas(id).getContext('2d').getImageData(128,y-9,1,18).data;
          const {size,hardness,antiAlias}=brushRenderer.getProperties();
          return {size,hardness,antiAlias,edge:Array.from(px).filter((_,i)=>i%4===3)};
        },y);
      };
      const before=await draw(88);
      assert.equal(before.antiAlias,'none');assert.equal(before.size,6);
      assert.ok(before.edge.filter(x=>x>=128).length>=5);
      const exportBrush=async(label,dest)=>{
        await app.evaluate(()=>globalThis.armV1107Export('.asbrush'));
        await active.click({button:'right'});
        await page.getByRole('menuitem',{name:label+' (.asbrush)',exact:true}).click({timeout:4000});
        await waitFor('native brush',()=>app.evaluate(()=>globalThis.getV1107Export()?.state==='completed'));
        fs.renameSync(path.join(downloads,'gallery-export.asbrush'),dest);
        return JSON.parse(fs.readFileSync(dest,'utf8')).properties;
      };
      const live=path.join(root,'active.asbrush');
      const current=await exportBrush('Export Current Settings',live);
      const stored=await exportBrush('Export Saved Preset',path.join(root,'stored.asbrush'));
      assert.equal(stored.antiAlias,'strong');assert.equal(current.antiAlias,'none');
      assert.equal(current.size,6);assert.equal(current.hardness,1);
      assert.equal(await aa.getAttribute('aria-checked'),'true');
      await page.locator('[data-workspace-entry=options]:visible').first().getByRole('radio',{name:'Anti-aliasing: Weak'}).click();
      await input.setInputFiles(live);
      await page.waitForFunction(()=>window.__debugPixi.brushRenderer.getProperties().antiAlias==='none',null,{timeout:6000});
      const after=await draw(136);
      console.log('before / after',JSON.stringify([before,after]));
      assert.deepEqual(after,before);
      console.log('PASS native preset and live export, reimport and edge equality');return;
    }
    if(scenario==='blend'||scenario==='blendall'){
      await page.keyboard.press('b');await delay(200);
      const id=await page.evaluate(()=>{
        const lm=window.__debugPixi.layerManager;
        const id=lm.getLayers().find(v=>v.model.layerType==='raster').model.id;
        const bg=new Uint8Array(256*256*4);
        for(let i=0;i<bg.length;i+=4){
          const x=(i/4)%256;
          bg.set(x<44?[192,64,128,255]:x<150?[96,160,64,255]:x<180?[48,80,32,128]:[0,0,0,0],i);
        }
        lm.writeRegion(id,0,0,256,256,bg);return id;
      });
      const point=(x,y)=>page.evaluate(([a,b])=>{
        const {app,viewport}=window.__debugPixi,r=app.canvas.getBoundingClientRect(),p=viewport.canvasToScreen(a,b);
        return [r.left+p.x,r.top+p.y];
      },[x,y]);
      const pixel=(x,y)=>page.evaluate(([id,x,y])=>Array.from(window.__debugPixi.layerManager.layerToCanvas(id)
        .getContext('2d').getImageData(x,y,1,1).data),[id,x,y]);
      await page.keyboard.press('i');await delay(100);
      await page.mouse.click(...await point(32,80));await delay(300);
      const modes=page.getByTestId('brush-stroke-blend').first();
      const stroke=async(y,again=false)=>{
        await page.mouse.move(...await point(70,y));await page.mouse.down();
        await page.mouse.move(...await point(211,y),{steps:18});
        if(again)await page.mouse.move(...await point(74,y),{steps:12});
        await page.mouse.up();await delay(350);
      };
      const near=(got,expected)=>assert.ok(expected.every((v,i)=>Math.abs(got[i]-v)<=5),got+' vs '+expected);
      if(scenario==='blendall'){
        const {ADJUSTMENT_BLEND_MODE_IDS,blendAdjustmentRgb}=requireClient('@atelier/shared');
        const names=await modes.locator('option').evaluateAll(opts=>opts.map(o=>o.value));
        assert.equal(await modes.locator('optgroup').count(),6);
        assert.deepEqual([...names].sort(),Object.keys(ADJUSTMENT_BLEND_MODE_IDS).filter(key=>key!=='linear_dodge').sort());
        for(const [index,mode] of names.entries()){
          const y=22+26*(index%9),x=62+32*Math.floor(index/9);
          await modes.selectOption(mode);await delay(85);
          await page.mouse.move(...await point(x-10,y));await page.mouse.down();
          await page.mouse.move(...await point(x+10,y),{steps:8});await page.mouse.up();await delay(180);
          const expected=blendAdjustmentRgb([192/255,64/255,128/255],[96/255,160/255,64/255],mode)
            .map(channel=>Math.round(channel*255));
          const got=await pixel(x,y);
          console.log(mode,got,expected);
          near(got,[...expected,255]);
        }
        console.log('PASS all',names.length,'stroke blend modes');return;
      }
      const results={};
      let y=38;
      for(const [mode,expected] of Object.entries({normal:[192,64,128],multiply:[72,40,32],screen:[216,184,160],overlay:[145,113,64],darken:[96,64,64],lighten:[192,160,128]})){
        await modes.selectOption(mode);await delay(90);
        await stroke(y,mode==='multiply');
        const rgb=await pixel(120,y),half=await pixel(166,y),clear=await pixel(192,y);
        console.log(mode,rgb,half,clear);
        near(rgb,expected);
        near(half,expected.map((v,i)=>(v+[192,64,128][i])/2));
        near(clear,[192,64,128,255]);
        results[mode]=rgb;
        y+=30;
      }
      await modes.selectOption('multiply');await delay(100);
      await stroke(68);
      near(await pixel(120,68),[54,10,16]);
      await page.keyboard.press('Control+z');await delay(550);
      near(await pixel(120,68),results.multiply);
      await page.keyboard.press('e');await delay(200);assert.ok(await modes.isDisabled());
      await page.keyboard.press('b');await delay(200);assert.equal(await modes.inputValue(),'multiply');
      const lock=page.getByRole('button',{name:'Lock Transparent Pixels',exact:true}).first();
      await lock.click({timeout:3500});await delay(200);
      await stroke(216);
      near(await pixel(166,216),[72,40,32,128]);near(await pixel(192,216),[0,0,0,0]);
      console.log('PASS stroke blend, overlapping dabs, second stroke, undo, tool switch and alpha lock');return;
    }
    if(scenario==='outline'||scenario==='lasso'||scenario==='tablet'){
      const point=(x,y)=>page.evaluate(([a,b])=>{
        const {app,viewport}=window.__debugPixi,r=app.canvas.getBoundingClientRect(),p=viewport.canvasToScreen(a,b);
        return [r.left+p.x,r.top+p.y];
      },[x,y]);
      const pixels=(y,h)=>page.evaluate(([y,h])=>{
        const lm=window.__debugPixi.layerManager;
        const id=lm.getLayers().find(v=>v.model.layerType==='raster').model.id;
        const a=lm.layerToCanvas(id).getContext('2d').getImageData(40,y,176,h).data;
        let ring=0,ink=0,partial=0;
        for(let i=0;i<a.length;i+=4){
          if(a[i+3]===0)continue;
          ink++;
          if(a[i+3]!==255)partial++;
          if(a[i+3]>230&&a[i+2]>37&&a[i]<40&&a[i+2]>a[i]+8)ring++;
        }
        return {ink,ring,partial};
      },[y,h]);
      if(scenario!=='lasso'){
        const cdp=await page.context().newCDPSession(page);
        const options=page.getByRole('button',{name:'Tool Options',exact:true}).first();
        if(scenario==='tablet'){
          await cdp.send('Emulation.setDeviceMetricsOverride',{width:1024,height:768,deviceScaleFactor:1.5,mobile:true});
          await cdp.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5});
          await delay(650);
        }
        await page.keyboard.press('b');
        if(scenario==='tablet'){
          const tour=page.getByRole('button',{name:'Never show again',exact:true});
          if(await tour.isVisible())await tour.click();
          assert.ok(await options.isVisible(),'tool options accessible with menus collapsed');
          await options.click({timeout:4000});
        }
        await page.getByTestId('outline-brush-toggle').first().check({timeout:4000});await delay(160);
        if(scenario==='tablet'){await page.mouse.click(512,165);await delay(450);}
        for(const [kind,y] of [['touch',92],['pen',160]]){
          for(let i=0;i<=16;i++){
            const [x,sy]=await point(78+i*6,y);
            if(kind==='touch'){
              await cdp.send('Input.dispatchTouchEvent',{type:i===0?'touchStart':i===16?'touchEnd':'touchMove',touchPoints:i===16?[]:[{x,y:sy}]});
            }else{
              await cdp.send('Input.dispatchMouseEvent',{type:i===0?'mousePressed':i===16?'mouseReleased':'mouseMoved',x,y:sy,pointerType:'pen',button:'left',buttons:i===16?0:1,force:i===16?0:0.8,clickCount:1});
            }
          }
          await delay(800);
          const result=await pixels(y-25,50);
          console.log(kind,result);assert.ok(result.ink>100&&result.ring>80);
        }
        await cdp.detach();console.log('PASS finger and pen outline');return;
      }
      await page.keyboard.press('g');await delay(200);
      const item=page.locator('[data-subtool-id="fill_lasso"]:visible').first();
      if(await item.count())await item.click();
      else for(let i=0;i<5;i++){
        if(await page.getByTestId('tool-title').first().textContent()==='Lasso Fill')break;
        await page.keyboard.press('g');await delay(170);
      }
      const row=page.locator('[data-workspace-entry=options]:visible').first();
      const tools=await row.innerText();
      assert.ok(tools.includes('Anti-aliasing')&&tools.indexOf('Anti-aliasing')<tools.indexOf('Lasso stabilization'));
      const partial=[];
      for(const [i,name] of ['None','Weak','Medium','Strong'].entries()){
        const radio=row.getByRole('radio',{name:'Anti-aliasing: '+name});
        await radio.click({timeout:4000});await delay(100);
        assert.equal(await radio.getAttribute('aria-checked'),'true');
        const y=40+46*i;
        await page.mouse.move(...await point(60,y));await page.mouse.down();
        for(const [dx,dy] of [[130,24],[0,26],[0,0]])await page.mouse.move(...await point(60+dx,y+dy),{steps:16});
        await page.mouse.up();await delay(400);
        const result=await pixels(y-5,38);
        console.log(name,result);assert.ok(result.ink>100);
        partial.push(result.partial);
      }
      assert.equal(partial[0],0);assert.ok(partial[1]>0&&partial[2]>partial[1]&&partial[3]>0);
      console.log('PASS lasso fill edge coverage');return;
    }
    if(scenario==='pick'){
      await page.keyboard.press('b');await delay(250);
      const id=await page.evaluate(()=>{
        const {layerManager:lm,viewport}=window.__debugPixi;
        const id=lm.getLayers().find(v=>v.model.layerType==='raster').model.id;
        for(const [x,rgba] of [[80,[255,0,0,255]],[144,[0,0,255,255]]]){
          const px=new Uint8Array(32*32*4);
          for(let i=0;i<px.length;i+=4)px.set(rgba,i);
          lm.writeRegion(id,x,80,32,32,px);
        }
        const read=lm.readCompositeSampleAsync.bind(lm);
        window.__picked=[];
        lm.readCompositeSampleAsync=async(...args)=>{
          const pixels=await read(...args);
          window.__picked.push([args[0],Array.from(pixels.slice(0,4))]);
          const ms=window.__sampleDelays?.shift();
          if(ms)await new Promise(resolve=>setTimeout(resolve,ms));
          return pixels;
        };
        viewport.setRotation(0.26);
        return id;
      });
      const point=(x,y)=>page.evaluate(([a,b])=>{
        const {app,viewport}=window.__debugPixi,r=app.canvas.getBoundingClientRect(),p=viewport.canvasToScreen(a,b);
        return [r.left+p.x,r.top+p.y];
      },[x,y]);
      const color=()=>page.evaluate(()=>window.__debugPixi.brushRenderer.getProperties().color.toLowerCase());
      await page.keyboard.press('i');await delay(160);
      await page.mouse.click(...await point(96,96));await delay(250);
      const picked=await color();
      console.log('sample',JSON.stringify(await page.evaluate(()=>window.__picked)));
      await page.mouse.move(...await point(104,165));await page.mouse.down();
      await page.mouse.move(...await point(150,165),{steps:10});await page.mouse.up();await delay(350);
      const ink=await page.evaluate(id=>{
        const data=window.__debugPixi.layerManager.layerToCanvas(id).getContext('2d').getImageData(118,156,20,18).data;
        let i=0;for(let j=4;j<data.length;j+=4)if(data[j+3]>data[i+3])i=j;
        return Array.from(data.slice(i,i+4));
      },id);
      console.log('renderer and ink',picked,ink);
      assert.equal(picked,'#ff0000');
      assert.ok(ink[0]>220&&ink[1]<30&&ink[2]<30&&ink[3]>0);
      assert.deepEqual(await page.evaluate(()=>window.__picked[0][1]),[255,0,0,255]);
      const red=await point(96,96),blue=await point(160,96);
      const sample=async pos=>{
        await page.keyboard.press('i');await delay(100);await page.mouse.click(...pos);
      };
      await page.evaluate(()=>{window.__sampleDelays=[550]});
      await sample(blue);
      await page.mouse.move(...await point(104,195));await page.mouse.down();
      await page.mouse.move(...await point(150,195),{steps:4});await page.mouse.up();
      await delay(850);
      const after=await page.evaluate(id=>Array.from(window.__debugPixi.layerManager.layerToCanvas(id)
        .getContext('2d').getImageData(126,195,1,1).data),id);
      assert.ok(after[2]>220&&after[0]<30&&after[1]<30&&after[3]>0,JSON.stringify(after));
      await page.evaluate(()=>{window.__sampleDelays=[680,10]});
      await sample(red);await sample(blue);await delay(800);
      assert.equal(await color(),'#0000ff');
      console.log('PASS rotated pick, immediate stroke and out-of-order samples',after);
      const cdp=await page.context().newCDPSession(page);
      const touch=(type,pos)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:pos?[{x:pos[0],y:pos[1]}]:[]});
      await page.evaluate(()=>{window.__sampleDelays=[500,10]});
      await touch('touchStart',blue);await delay(420);
      await touch('touchMove',red);await touch('touchEnd');await delay(650);
      assert.equal(await color(),'#ff0000');
      await touch('touchStart',blue);await delay(480);
      await touch('touchCancel');await delay(150);
      assert.equal(await color(),'#ff0000');
      await cdp.detach();
      console.log('PASS touch loupe release position and cancel');return;
    }
    if(scenario==='grain'||scenario==='edge'){
      await page.keyboard.press('b');await delay(200);
      const rows=await page.evaluate(async scenario=>{
        const {brushRenderer:br,layerManager:lm}=window.__debugPixi;
        const id=lm.getLayers().find(v=>v.model.layerType==='raster').model.id;
        const props=br.getProperties(),rows=[];
        const draw=(cfg,dabs)=>{
          lm.clearLayer(id);
          br.setProperties({...props,brushType:'pen',color:'#804020',opacity:1,flow:1,hardness:1,spacing:0.05,
            roundness:1,textureDensity:0,antiAlias:'medium',engineV3:undefined,...cfg});
          br.stampDabs(lm.drawTarget(id),new Float32Array(dabs),dabs.length/7);
          return lm.layerToCanvas(id).getContext('2d').getImageData(0,0,256,256).data;
        };
        if(scenario==='grain'){
          const dabs=[64,64,60,1,1,0,0,176,176,60,1,1,0,0];
          const ref=draw({},dabs);
          for(const mode of ['subtract','multiply','overlay']){
            const data=draw({textureDensity:0.85,textureBlendMode:mode},dabs);
            let outside=0,raised=0,changed=0;
            for(let i=3;i<data.length;i+=4){
              if(!ref[i]&&data[i])outside++;
              if(data[i]>ref[i]+1)raised++;
              if(ref[i]&&Math.abs(data[i-3]-ref[i-3])+Math.abs(data[i]-ref[i])>3)changed++;
            }
            rows.push({mode,outside,raised,changed});
          }
        }else{
          for(const kind of ['round','parametric','image'])for(const size of [14,73]){
            if(kind==='image'){
              const tip=document.createElement('canvas');tip.width=tip.height=128;
              const ctx=tip.getContext('2d');ctx.fillStyle='white';ctx.beginPath();ctx.ellipse(64,64,61,39,0,0,2*Math.PI);ctx.fill();
              await br.setCustomBrushImage(tip.toDataURL());
            }
            const engineV3=kind!=='parametric'?undefined:{parametricTip:{enabled:true,shape:'circle',fade:0.02,ratio:1}};
            const dabs=[];
            for(let x=42;x<=214;){
              const d=size*Math.min(1,(215-x)/120);
              dabs.push(x,62+x*0.47,d,d/size,1,0,0);
              x+=Math.max(Math.min(0.8,Math.max(0.25,d*0.2)),d*0.05)/Math.hypot(1,0.47);
            }
            const counts=[];
            for(const antiAlias of ['none','weak','medium','strong']){
              const data=draw({size,antiAlias,engineV3},dabs);
              let partial=0;
              for(let x=56;x<210;x++)for(let y=0;y<256;y++){
                const a=data[4*(256*y+x)+3];
                if(a>=16&&a<=239)partial++;
              }
              counts.push(partial);
            }
            rows.push({kind,size,counts});
            if(kind==='image')br.clearCustomBrush();
          }
        }
        br.setProperties(props);return rows;
      },scenario);
      console.log(JSON.stringify(rows));
      for(const row of rows){
        if(scenario==='grain'){
          assert.equal(row.outside,0);assert.equal(row.raised,0);assert.ok(row.changed>100);
        }else{
          const [off,weak,medium,strong]=row.counts;
          assert.ok(off<weak&&weak<medium&&medium<strong&&medium>200);
        }
      }
      console.log('PASS',scenario);return;
    }
    if(scenario==='model'){
      const errors=[];
      page.on('pageerror',e=>errors.push(e.message));
      await page.getByTestId('layer-add-3d').click();
      const editor=page.getByTestId('reference3d-editor');
      await editor.waitFor({timeout:16000});
      await page.getByTestId('r3d-add-prop').selectOption('sphere');
      await delay(1100);
      const view=editor.locator('canvas').first();
      const snapshots=[];
      for(const style of ['unlit','gray','toon']){
        const button=page.getByTestId('r3d-style-'+style);
        await button.click();await delay(490);
        assert.equal(await button.getAttribute('aria-pressed'),'true');
        snapshots.push(await view.screenshot({timeout:4500}));
      }
      assert.ok(!snapshots[0].equals(snapshots[1])&&!snapshots[1].equals(snapshots[2]));
      await page.getByTestId('r3d-shading-smooth').click();
      await page.getByTestId('r3d-normal-panel').click();
      const data=await page.evaluate(()=>{
        const c=document.createElement('canvas');c.width=c.height=64;
        const ctx=c.getContext('2d');
        ctx.fillStyle='rgb(205,185,208)';ctx.fillRect(0,0,64,64);
        return c.toDataURL().split(',')[1];
      });
      await page.getByTestId('r3d-normal-file').setInputFiles({name:'normal.png',mimeType:'image/png',buffer:Buffer.from(data,'base64')});
      const toggle=page.getByTestId('r3d-normal-enabled');
      await toggle.waitFor({timeout:12000});await delay(650);
      const lit=await view.screenshot({timeout:4500});
      await page.getByTestId('r3d-normal-y').check();await delay(500);
      const flipped=await view.screenshot({timeout:4500});
      await toggle.uncheck();await delay(500);
      const flat=await view.screenshot({timeout:4500});
      assert.ok(!lit.equals(flipped)&&!flipped.equals(flat),'normal must change the visible sphere');
      await toggle.check();await delay(500);
      assert.deepEqual(errors,[]);
      console.log('PASS 3D style preview, normal map import, Y flip, disable and restore');return;
    }
    if(scenario==='normal'){
      const id=await page.evaluate(()=>{
        const lm=window.__debugPixi.layerManager;
        const id=lm.getLayers().find(v=>v.model.layerType==='raster').model.id;
        const pixels=new Uint8Array(256*256*4);
        for(let i=0;i<pixels.length;i+=4){
          const v=i/4%256>=128?220:30;
          pixels.set([v,v,v,255],i);
        }
        lm.writeRegion(id,0,0,256,256,pixels);return id;
      });
      const open=async()=>{
        await page.evaluate(()=>window.dispatchEvent(new CustomEvent('lumina:open-filter-mask')));
        await page.getByTestId('filter-mask-canvas').waitFor();
        await page.getByTestId('mask-view-effect').click();
      };
      const preview=()=>page.getByTestId('filter-mask-canvas').evaluate(el=>
        Array.from(el.getContext('2d').getImageData(el.width/2,el.height/2,1,1).data));
      const kind=page.getByTestId('filter-mask-kind-select');
      await open();
      await kind.selectOption('heightToNormal');await delay(350);
      const edge=await preview();console.log('height slope',edge);
      assert.ok(edge[0]<30&&Math.abs(edge[1]-128)<3);
      await page.getByTestId('filter-mask-param-reverseHeight').check();await delay(300);
      assert.ok((await preview())[0]>225);
      await page.getByTestId('filter-mask-param-fromAlpha').check();await delay(300);
      const flat=await preview();console.log('flat alpha',flat);
      assert.ok(Math.abs(flat[0]-128)<2&&Math.abs(flat[1]-128)<2&&flat[2]===255);
      await page.getByTestId('filter-mask-param-fromAlpha').uncheck();
      await page.getByTestId('filter-mask-save-btn').click();
      await kind.waitFor({state:'detached'});await delay(500);
      const shown=await page.evaluate(async id=>{
        const lm=window.__debugPixi.layerManager, layer=lm.getLayerItem(id);
        const c=await lm.readCompositeSampleAsync({x:128,y:128,w:1,h:1},true,{});
        return [layer.model.meta.filterMasks[0].kind,Array.from(c),layer.filterMaskFilters?.length];
      },id);
      console.log('live normal',shown);
      assert.equal(shown[0],'heightToNormal');assert.ok(shown[1][0]>225&&Math.abs(shown[1][1]-128)<4);
      await open();assert.equal(await kind.inputValue(),'heightToNormal');
      assert.ok(await page.getByTestId('filter-mask-param-reverseHeight').isChecked());
      console.log('PASS height and alpha to normals in preview, live composite and reopened filter');return;
    }
    if(scenario==='mask'){
      await page.keyboard.press('b');
      const [x,y]=await page.evaluate(()=>{
        const {viewport,app}=window.__debugPixi,r=app.canvas.getBoundingClientRect(),p=viewport.canvasToScreen(128,128);
        return [r.left+p.x,r.top+p.y];
      });
      await page.mouse.move(x-5,y-5);await page.mouse.down();
      await page.mouse.move(x+8,y+8,{steps:4});await page.mouse.up();
      await delay(450);
      await page.evaluate(()=>window.dispatchEvent(new CustomEvent('lumina:open-filter-mask')));
      const box=page.getByTestId('filter-mask-canvas');
      await box.waitFor();
      const pixel=()=>box.evaluate(el=>Array.from(el.getContext('2d').getImageData(el.width/2,el.height/2,1,1).data));
      const at=await box.boundingBox();
      await page.mouse.click(at.x+at.width/2,at.y+at.height/2);
      await waitFor('red protection',async()=>{const p=await pixel();return p[0]>p[1]+50});
      await page.getByTestId('mask-view-gray').click();
      await waitFor('protected',async()=>(await pixel())[0]<5);
      await page.getByTestId('filter-mask-invert').check();
      await waitFor('reverse',async()=>(await pixel())[0]>250);
      await page.getByTestId('filter-mask-invert').uncheck();
      await page.getByTestId('mask-fit-content').click();
      await delay(250);
      assert.ok((await pixel())[0]<70);
      await page.getByTestId('filter-mask-save-btn').click();
      await box.waitFor({state:'detached'});
      await page.evaluate(()=>window.dispatchEvent(new CustomEvent('lumina:open-filter-mask')));
      await page.getByTestId('mask-view-gray').click();
      await waitFor('reopened protection',async()=>{const p=await pixel();return p[0]<5 && p[3]===255});
      console.log('PASS mask protection, inversion, fit and reopen');
      return;
    }
    if(scenario==='search'){
      await page.keyboard.press('b');
      const toggle=page.getByTestId('brush-search-toggle').first();
      await delay(500);
      if(!await toggle.isVisible()){
        await page.getByRole('button',{name:'Window',exact:true}).click();
        await page.getByText('Sub Tools',{exact:true}).last().click();
      }
      await toggle.waitFor();
      const input=page.getByTestId('brush-search-input').first();
      assert.equal(await input.count(),0);
      await toggle.click();
      await input.fill('no_such_preset_107');
      await page.getByTestId('brush-search-clear').first().click();
      assert.equal(await input.inputValue(),'');
      await input.fill('中文');
      await input.press('Escape');
      await input.waitFor({state:'detached'});
      await toggle.click();
      assert.equal(await input.inputValue(),'');
      await toggle.click();
      await input.waitFor({state:'detached'});
      console.log('PASS brush search toggle and reset');
      return;
    }
    if(scenario==='playmesh') return await bake(page,first,true);
    if(scenario==='shape') return await shapeKeys(page);
    if(scenario==='gallery'){
      await reloadGallery(page);
      await createCanvas(page,'LD107B');await reloadGallery(page);
      const card=cardFor(page,'LD107A');
      await settleGalleryCard(card);
      await card.click({button:'right'});
      const menu=page.getByRole('menu');
      await menu.waitFor();
      for(const label of ['Export .lumina','Export PNG','Duplicate','Delete','Select'])assert.ok((await menu.innerText()).includes(label));
      await menu.getByText('Duplicate',{exact:true}).click();
      await waitFor('third card',async()=>(await readLocalCanvases(page)).length===3);
      await waitFor('rendered third card',async()=>await page.getByTestId('gallery-stacks-section').locator('button.atelier-gallery-item').count()===3);
      await settleGalleryCard(card);
      const box=await card.boundingBox();
      await card.dispatchEvent('pointerdown',{pointerType:'touch',pointerId:7,clientX:box.x+box.width/2,clientY:box.y+box.height/2,button:0,isPrimary:true});
      await menu.waitFor();

      await app.evaluate(()=>globalThis.armV1107Export('.lumina'));
      await menu.getByText('Export .lumina',{exact:true}).click();
      await waitFor('export',()=>fs.existsSync(path.join(downloads,'gallery-export.lumina')));
      await settleGalleryCard(card);
      await card.click({button:'right'});
      await menu.getByText('Select',{exact:true}).click();
      await cardFor(page,'LD107B').click();
      await page.getByTestId('gallery-stacks-section').getByText(/^Delete/).first().click();
      await confirmDeletion(page,/2/);
      await waitFor('delete',async()=>(await readLocalCanvases(page)).length===1);
      await reloadGallery(page);assert.equal((await readLocalCanvases(page)).length,1);
      console.log('PASS gallery');return;
    }
    if(scenario==='track'){
      await openTimeline(page);
      const count=async()=> (await readLocalCanvases(page)).find(r=>r.canvas.id===first.canvas.id).layers.filter(l=>l.meta?.animation).length;
      const initial=await count();
      for(let n=1;n<=2;n++){
        if(!initial && n===1)await page.getByRole('button',{name:'Create Animation Folder',exact:true}).first().click();
        else await page.getByTestId('timeline-create-folder-btn').click();
        await waitFor('new track',async()=>await count()===initial+n);
      }
      const rates=async()=> (await readLocalCanvases(page)).find(r=>r.canvas.id===first.canvas.id).layers.filter(l=>l.meta?.animation).map(l=>l.meta.animation.fps);
      const previous=await rates();
      const fps=page.getByRole('combobox',{name:'Frames per second'}).first();
      const value=previous[0]===24?12:24;
      await fps.dispatchEvent('pointerdown',{pointerType:'mouse',button:0});
      await fps.selectOption(String(value));
      await waitFor('synchronized FPS',async()=> (await rates()).every(r=>r===value));
      await fps.blur();
      await page.keyboard.press('Control+z');
      await delay(800);
      console.log('undo rates',previous,await rates());
      await waitFor('single FPS undo',async()=>JSON.stringify(await rates())===JSON.stringify(previous));
      console.log('PASS fps');
      await page.getByTestId('timeline-delete-track-btn').click();
      await confirmDeletion(page,/frames/i);
      await waitFor('delete',async()=>await count()===initial+1);
      await page.keyboard.press('Control+z');
      await waitFor('undo',async()=>await count()===initial+2);
      console.log('PASS track');return;
    }
    await bake(page,first);
  }catch(e){
    console.log('ARTIFACTS',root);
    if(page&&!page.isClosed()){
      console.log((await page.locator('body').innerText()).slice(-1100));
      await page.screenshot({path:path.join(root,'failure.png')});
    }
    throw e;
  }finally{await app.evaluate(()=>globalThis.exitV1107()).catch(()=>{});}
}
(async()=>{
  const scenarios=['save','sample'].includes(process.argv[2])?[process.argv[2]]:process.argv.length>2?process.argv.slice(2):['gallery','track','bake'];
  for(const scenario of scenarios)await main(scenario);
})().catch(e=>{console.error(e);process.exitCode=1;});


async function shapeKeys(page) {
  await page.getByRole('button',{name:'New Vector Layer'}).first().click();
  const id = await waitFor('new vector',async()=> (await readLayers(page)).find(m=>m.layerType==='vector')?.id);
  const point = (x,y) => page.evaluate(([a,b])=>{
    const {app,viewport}=window.__debugPixi, r=app.canvas.getBoundingClientRect(), p=viewport.canvasToScreen(a,b);
    return [r.left+p.x,r.top+p.y];
  },[x,y]);
  const blur = () => page.evaluate(()=>document.activeElement?.blur());
  await blur();
  await page.keyboard.press('KeyV');
  await page.getByTestId('vector-auto-connect').waitFor();
  await page.mouse.move(...await point(75,110));
  await page.mouse.down();
  await page.mouse.move(...await point(170,110),{steps:24});
  await page.mouse.up();
  const line = () => page.evaluate(id=>window.__debugPixi.vectorEngine.getStrokes(id)[0],id);
  const original = await waitFor('stroke',line);
  await blur();
  await page.keyboard.press('KeyA');
  await openTimeline(page);
  await delay(500);
  const a=original.anchors[0];
  await page.mouse.click(...await point(a.x,a.y));
  const open = page.getByTestId('shape-keys'), add=page.getByTestId('shape-key-add');
  const keys = async()=> (await readLayers(page)).find(m=>m.id===id)?.meta?.vectorShapeKeys ?? [];
  const seek = async t => {
    await page.evaluate(t=>window.__debugPixi.animationEngine.goTo(t),t);
    await delay(280);
  };
  await open.click();
  await add.click();
  await waitFor('key one',async()=>(await keys()).length===1);
  await page.getByTestId('shape-kf-easing-select').selectOption('easeIn');
  await waitFor('easing',async()=>(await keys())[0]?.easing==='easeIn');
  await seek(10);
  await add.click();
  await waitFor('key two',async()=>(await keys())[1]?.frame===10);
  await page.keyboard.press('Escape');
  await delay(450);
  await page.mouse.move(...await point(a.x,a.y));
  await page.mouse.down();
  await page.mouse.move(...await point(a.x,a.y-40),{steps:12});
  await page.mouse.up();
  await waitFor('moved anchor',async()=>Math.abs((await keys())[1].anchors[0].y-a.y+40)<2);
  assert.deepEqual((await line()).anchors,original.anchors);
  const pose = async t => {
    await seek(t);
    return page.evaluate(id=>{
      const item=window.__debugPixi.layerManager.getLayerItem(id);
      const canvas=item.picture?.sprite.texture.source.resource;
      if(!canvas)return null;
      const data=canvas.getContext('2d').getImageData(0,0,256,256).data;
      for(let i=3;i<data.length;i+=4)if(data[i]>80)return Math.floor(i/1024);
    },id);
  };
  const start=await pose(0), mid=await pose(5), end=await pose(10);
  assert.ok(Number.isFinite(start) && Math.abs(start-mid-5)<3 && Math.abs(start-end-40)<3,JSON.stringify({start,mid,end}));
  await seek(0);
  await open.click();
  await page.getByTestId('shape-kf-preset-btn-decelerate').click();
  await waitFor('curve preset',async()=>(await keys())[0].easing==='cubicBezier');
  await page.keyboard.press('Escape');
  const curved=await pose(5);
  assert.ok(curved < mid-15,JSON.stringify({curved,mid}));
  assert.equal((await keys())[1].easing,'linear');
  if (!await add.isVisible()) await open.click();
  await page.getByRole('button',{name:/Copy to current frame/}).click();
  await waitFor('copied key',async()=>(await keys()).length===3);
  await seek(7);
  await page.getByRole('button',{name:/Move to current frame/}).click();
  await waitFor('moved key',async()=>(await keys())[1].frame===7);
  await page.getByTestId('shape-key-delete').click();
  await waitFor('removed key',async()=>(await keys()).length===2);
  await page.keyboard.press('Escape');
  await blur();
  await page.keyboard.press('Control+z');
  await waitFor('restored key',async()=>(await keys())[1]?.frame===7);
  console.log('PASS shape playback, copy, move, delete and undo', {start,mid,end,curved});
}

async function bake(page,first,play=false){
  const box=await page.locator('[data-canvas-presented="true"] canvas').first().boundingBox();
  const x=box.x+box.width/2,y=box.y+box.height/2;
  await page.keyboard.press('b');
  await page.mouse.move(x-50,y-40);await page.mouse.down();
  await page.mouse.move(x+45,y+45,{steps:20});await page.mouse.up();
  await delay(500);
  await openTimeline(page);
  await page.getByTestId('timeline-deform-btn').click();
  await page.getByTestId('deform-mode-mesh').click();
  await page.getByTestId('deform-enable-btn').click();
  await page.getByTestId('deform-add-key-btn').waitFor();
  if(await page.getByTestId('deform-add-key-btn').isEnabled())await page.getByTestId('deform-add-key-btn').click();
  if(play) {
    await page.evaluate(()=>window.__debugPixi.animationEngine.goTo(10));
    await delay(350);
    const points=page.locator('[data-testid^=deform-grid-pt-]');
    await points.first().waitFor();
    const p=await points.nth(Math.floor((await points.count())/2)).boundingBox();
    await page.mouse.move(p.x+p.width/2,p.y+p.height/2);
    await page.mouse.down();
    await page.mouse.move(p.x+p.width/2+25,p.y+p.height/2-24,{steps:12});
    await page.mouse.up();
    await delay(500);
    const poses=await page.evaluate(async()=>{
      const {animationEngine:engine,layerManager:lm}=window.__debugPixi;
      const item=lm.getLayers().find(v=>v.model.meta?.deformAnim?.enabled);
      const meta=item.model.meta.deformAnim;
      const seen=[];
      const wait=ms=>new Promise(r=>setTimeout(r,ms));
      engine.setRamProxyEnabled(false);
      engine.goTo(0);
      await wait(200);
      engine.setLoop(false);
      engine.setPlaybackOptions({dropFrames:false});
      const off=engine.onFrameChange(t=>{
        if(!engine.getIsPlaying())return;
        const mesh=item.deformMeshGeom;
        seen.push([t,mesh?Array.from(mesh.getBuffer('aPosition').data):null]);
      });
      engine.play();
      for(let n=0;n<80 && engine.getIsPlaying();n++)await wait(50);
      engine.pause();
      off();
      return {frames:meta.keyframes.map(k=>k.frame),duration:engine.getLength(),
        played:seen.length,poses:new Set(seen.filter(v=>v[1]).map(v=>JSON.stringify(v[1]))).size};
    });
    console.log('mesh playback',poses);
    assert.ok(poses.poses>=4 && poses.duration>=11);
    return;
  }
  await page.getByTestId('deform-bake-btn').click();
  const check=async()=>page.evaluate(async(layers)=>{
    const lm=window.__debugPixi?.layerManager;
    if(!lm)return false;
    const folder=layers.find(l=>l.meta?.animation);
    const cels=layers.filter(l=>l.meta?.cel);
    if(!folder||!cels.length||!cels.every(l=>l.parentId===folder.id))return false;
    const data=await lm.readLayerCroppedPixelsAsync(cels[0].id);
    return !!data?.data.some((a,i)=>i%4===3&&a>0);
  },(await readLocalCanvases(page)).find(r=>r.canvas.id===first.canvas.id).layers);
  await waitFor('baked pixels',check);
  await delay(2000);
  await reloadGallery(page);
  await cardFor(page,first.canvas.title).click();
  await waitForCanvas(page,first.canvas.id);
  await waitFor('reloaded baked pixels',check);
  console.log('PASS bake');
}
