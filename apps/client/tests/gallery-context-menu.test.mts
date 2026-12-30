import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createGalleryLongPress,clampGalleryMenu,applyGalleryCanvasChange,runGalleryChanges} from '../src/services/galleryContextMenu';
test('long press cancels beyond 10 pixels and opens at 450 ms',t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const press=createGalleryLongPress();
  let hits=0;
  press.start(1,0,0,()=>hits++);press.move(1,10,1);t.mock.timers.tick(500);
  press.start(2,0,0,()=>hits++);press.move(2,6,8);t.mock.timers.tick(449);assert.equal(hits,0);
  t.mock.timers.tick(1);assert.equal(hits,1);
  assert.deepEqual(clampGalleryMenu(400,500,180,240,400,500),{left:212,top:252});
});
test('single and batch changes retain other cards',async()=>{
  let cards=[{id:'a'},{id:'b'}] as any[];
  const update=(c:any)=>{cards=applyGalleryCanvasChange(cards,c)};
  const add=async(id:string)=>({added:{id:id+'2'} as any});
  update(await add('a'));assert.equal(cards.length,3);
  update({removed:'a2'});
  await runGalleryChanges(['a','b'],add,update,()=>{});
  assert.equal(cards.length,4);
  await runGalleryChanges(['a','b'],async removed=>({removed}),update,()=>{});
  assert.deepEqual(cards.map(c=>c.id).sort(),['a2','b2']);
});
