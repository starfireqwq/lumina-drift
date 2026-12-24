import assert from 'node:assert/strict';
import { test } from 'node:test';

/** Three stores, answers after the current task; `full` refuses writes like a full disk */
const disk: Record<string, Map<string, unknown>> = { items: new Map(), images: new Map(), meta: new Map() };
let full = false;
const later = (fn: () => void) => void setImmediate(fn);
const request = (result: unknown) => { const r: { result: unknown; onsuccess?: () => void } = { result }; later(() => r.onsuccess?.()); return r; };
const transaction = (_names: string[], mode: string) => {
  const draft = Object.fromEntries(Object.entries(disk).map(([name, map]) => [name, new Map(map)]));
  const tx = {
    error: null as unknown, oncomplete: undefined as undefined | (() => void), onabort: undefined as undefined | (() => void),
    objectStore: (name: string) => ({
      get: (key: string) => request(structuredClone(draft[name].get(key))),
      getAll: () => request([...draft[name].values()].map((value) => structuredClone(value))),
      put: (value: unknown, key: string) => { draft[name].set(key, structuredClone(value)); },
      delete: (key: string) => { draft[name].delete(key); },
    }),
  };
  if (mode === 'readwrite') later(() => later(() => {
    if (full) { tx.error = new Error('QuotaExceededError'); tx.onabort?.(); return; }
    for (const name of Object.keys(disk)) disk[name] = draft[name];
    tx.oncomplete?.();
  }));
  return tx;
};
const local = new Map<string, string>();
const LOCAL_LIMIT = 5_000_000;
Object.assign(globalThis, {
  localStorage: {
    getItem: (key: string) => local.get(key) ?? null,
    setItem: (key: string, value: string) => { if (value.length > LOCAL_LIMIT) throw new Error('QuotaExceededError'); local.set(key, value); },
    removeItem: (key: string) => { local.delete(key); },
  },
  indexedDB: { open: () => { const r: { result: unknown; onsuccess?: () => void } = { result: { transaction } }; later(() => r.onsuccess?.()); return r; } },
});

const picture = (n: number, length = 100_000) => `data:image/png;base64,${String(n).repeat(length)}`;
const material = (n: number, length?: number) => ({
  name: `素材 ${n}`, category: 'image' as const, folderId: 'user_custom', tags: ['圖片'], thumbnail: 'data:small', payload: { kind: 'image' as const, dataUrl: picture(n, length) },
});

test('materials of 1.8.7 move to storage with their pictures, and the old copy goes', async () => {
  local.set('lumina_material_library_v1', JSON.stringify({ folders: [{ id: 'mf_1', name: '背景', parentId: 'user_custom' }], items: [{ ...material(1), id: 'old', folderId: 'mf_1', createdAt: 1 }] }));
  const { materialLibraryStore } = await import('../src/services/materialLibrary.ts');
  const { wholeMaterial } = await import('../src/services/materialStorage.ts');
  assert.equal(materialLibraryStore.getItem('old')?.name, '素材 1'); // listed at once
  materialLibraryStore.subscribe(() => {});
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(await materialLibraryStore.settled(), true);
  assert.equal(local.size, 0);
  assert.equal(disk.images.get('old'), picture(1));
  assert.deepEqual(disk.meta.get('folders'), [{ id: 'mf_1', name: '背景', parentId: 'user_custom' }]);
  const listed = materialLibraryStore.getItem('old')!;
  assert.ok(JSON.stringify(listed).length < 1000); // the picture is not held here any more
  assert.deepEqual((await wholeMaterial(listed))!.payload, { kind: 'image', dataUrl: picture(1) });
});

test('pictures far over the old 5 MB are kept', async () => {
  const { materialLibraryStore } = await import('../src/services/materialLibrary.ts');
  const { wholeMaterial, readMaterials } = await import('../src/services/materialStorage.ts');
  const added = [2, 3, 4].map((n) => materialLibraryStore.addItem(material(n, 6_000_000)));
  assert.equal(await materialLibraryStore.settled(), true);
  assert.equal((await readMaterials()).items.length, 4);
  for (const [i, { id }] of added.entries()) {
    assert.equal(((await wholeMaterial(materialLibraryStore.getItem(id)!))!.payload as { dataUrl: string }).dataUrl, picture(i + 2, 6_000_000));
  }
});

test('tags, folders and deleting change only what they are about', async () => {
  const { materialLibraryStore } = await import('../src/services/materialLibrary.ts');
  const { wholeMaterial } = await import('../src/services/materialStorage.ts');
  materialLibraryStore.updateItemTags('old', ['樹', '樹', ' 山 ']);
  materialLibraryStore.deleteFolder('mf_1');
  await materialLibraryStore.settled();
  const stored = disk.items.get('old') as { tags: string[]; folderId: string };
  assert.deepEqual([stored.tags, stored.folderId, disk.meta.get('folders')], [['樹', '山'], 'user_custom', []]);
  assert.ok(await wholeMaterial(materialLibraryStore.getItem('old')!)); // the picture outlives the edits
  materialLibraryStore.deleteItem('old');
  await materialLibraryStore.settled();
  assert.equal(disk.items.has('old') || disk.images.has('old'), false);
});

test('a material that does not fit is reported, stays usable, and is stored once there is room', async () => {
  const { materialLibraryStore } = await import('../src/services/materialLibrary.ts');
  const { wholeMaterial } = await import('../src/services/materialStorage.ts');
  let failed = 0;
  const stop = materialLibraryStore.onSaveFailed(() => { failed++; });
  full = true;
  const { id } = materialLibraryStore.addItem(material(5, 6_000_000));
  assert.equal(await materialLibraryStore.settled(), false);
  assert.equal(failed, 1);
  assert.equal(((await wholeMaterial(materialLibraryStore.getItem(id)!))!.payload as { dataUrl: string }).dataUrl.length, 6_000_022);
  full = false;
  materialLibraryStore.updateItemTags(id, ['後來']);
  assert.equal(await materialLibraryStore.settled(), true);
  assert.ok(disk.images.has(id));
  stop();
  assert.equal(await wholeMaterial({ ...materialLibraryStore.getItem(id)!, payload: { kind: 'image', dataUrl: 'lumina-material:gone' } }), null);
});
