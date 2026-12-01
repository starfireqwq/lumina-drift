import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CLOSED_ONLINE_TABS_KEY,
  filterVisibleOnlineCanvases,
  loadClosedOnlineCanvasIds,
  parseClosedOnlineTabsMap,
  saveClosedOnlineCanvasIds,
} from '../src/utils/roomJoinGuard.ts';
import { zhTW } from '../src/locales/zh-TW.ts';
import { zhCN } from '../src/locales/zh-CN.ts';
import { enUS } from '../src/locales/en-US.ts';
import { jaJP } from '../src/locales/ja-JP.ts';

function withMockStorage(fn: (store: Map<string, string>) => void) {
  const store = new Map<string, string>();
  const prevWindow = (globalThis as any).window;
  const prevStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  (globalThis as any).window = globalThis;
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
      setItem: (k: string, v: string) => { store.set(k, String(v)); },
      removeItem: (k: string) => { store.delete(k); },
      clear: () => store.clear(),
    },
  });
  try {
    fn(store);
  } finally {
    (globalThis as any).window = prevWindow;
    if (prevStorage) Object.defineProperty(globalThis, 'localStorage', prevStorage);
    else delete (globalThis as any).localStorage;
  }
}

test('online closed tabs persist per server origin and keep default welcome room closed across restarts', () => {
  withMockStorage((store) => {
    const serverA = 'https://room-a.trycloudflare.com/';
    const serverB = 'https://room-b.trycloudflare.com';

    saveClosedOnlineCanvasIds(serverA, new Set(['welcome-room-1', 'local_ignored']));
    assert.ok(store.has(CLOSED_ONLINE_TABS_KEY));

    const loadedA = loadClosedOnlineCanvasIds('https://ROOM-A.trycloudflare.com');
    assert.deepEqual(Array.from(loadedA), ['welcome-room-1']);

    const loadedB = loadClosedOnlineCanvasIds(serverB);
    assert.equal(loadedB.size, 0, 'closing a room on Server A must not hide rooms on Server B');

    const serverRooms = [
      { id: 'welcome-room-1', title: '歡迎來到 Lumina Drift 流光畫室' },
      { id: 'user-room-2', title: 'My Studio' },
      { id: 'local_stray', title: 'Offline Stray' },
    ];
    const visible = filterVisibleOnlineCanvases(serverRooms, loadedA);
    assert.deepEqual(visible.map((c) => c.id), ['user-room-2']);

    // Unclosing clears the server entry cleanly
    loadedA.delete('welcome-room-1');
    saveClosedOnlineCanvasIds(serverA, loadedA);
    assert.equal(loadClosedOnlineCanvasIds(serverA).size, 0);
  });
});

test('parseClosedOnlineTabsMap tolerates corrupted JSON and drops local_* IDs', () => {
  assert.deepEqual(parseClosedOnlineTabsMap(null), {});
  assert.deepEqual(parseClosedOnlineTabsMap('not-json'), {});
  assert.deepEqual(parseClosedOnlineTabsMap('["array"]'), {});
  const parsed = parseClosedOnlineTabsMap(
    JSON.stringify({
      'HTTP://Example.com/': ['room-1', 'room-1', 'local_123', ''],
      empty: ['local_only'],
    })
  );
  assert.deepEqual(parsed, { 'http://example.com': ['room-1'] });
});

test('four locales contain all Phase 6.2 room access and online tab close strings', () => {
  const keys = [
    'closeRoomTabHint',
    'roomAccessSettings',
    'roomAccessTitle',
    'roomAccessModeLabel',
    'roomAccessPublic',
    'roomAccessPublicDesc',
    'roomAccessPassword',
    'roomAccessPasswordDesc',
    'roomAccessWhitelist',
    'roomAccessWhitelistDesc',
    'roomAccessPasswordKeepHint',
    'roomAccessPasswordMissing',
    'roomAccessSaveFailed',
    'roomWhitelistMembersTitle',
    'roomWhitelistUsernamePlaceholder',
    'roomWhitelistAdd',
    'roomWhitelistRemove',
    'roomWhitelistEmpty',
    'roomWhitelistAddFailed',
    'roomWhitelistRemoveFailed',
    'roomWhitelistRequired',
    'roomWhitelistDesc',
    'roomWhitelistBadge',
  ] as const;
  for (const [name, locale] of [['zh-TW', zhTW], ['zh-CN', zhCN], ['en-US', enUS], ['ja-JP', jaJP]] as const) {
    for (const key of keys) {
      const val = locale.canvas[key];
      assert.equal(typeof val, 'string', `${name}.canvas.${key} must be string`);
      assert.ok(val.trim().length > 0, `${name}.canvas.${key} must be non-empty`);
    }
  }
});
