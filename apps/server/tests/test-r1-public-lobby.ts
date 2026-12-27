import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { io, Socket } from 'socket.io-client';
import type { AuthResponse, LayerModel, PublicRoomSummary } from '@atelier/shared';

function event(socket: Socket, name: string, matches = (_data: any) => true): Promise<any> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.off(name, receive);
      reject(new Error('Timed out waiting for ' + name));
    }, 4000);
    function receive(data: any) {
      if (!matches(data)) return;
      clearTimeout(timeout);
      socket.off(name, receive);
      resolve(data);
    }
    socket.on(name, receive);
  });
}

async function main() {
  const dir = mkdtempSync(join(tmpdir(), 'r1-lobby-'));
  Object.assign(process.env, { DATA_DIR: dir, DATABASE_PATH: join(dir, 'rooms.db'), PORT: '0', HOST: '127.0.0.1' });
  const { buildApp } = await import('../src/app');
  const { sqlite, initDatabase } = await import('../src/db');
  const app = await buildApp();
  const sockets: Socket[] = [];
  try {
    const base = await app.listen({ port: 0, host: '127.0.0.1' });
    async function api(url: string, account?: AuthResponse, method = 'GET', body?: object, expected = 200) {
      const response = await fetch(base + url, {
        method, headers: {
          ...(account ? { Authorization: 'Bearer ' + account.token } : {}),
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        }, body: JSON.stringify(body),
      });
      const data = await response.json() as any;
      assert.equal(response.status, expected, method + ' ' + url + ' ' + data.error);
      return data;
    }
    async function connect(account?: AuthResponse) {
      const socket = io(base, { transports: ['websocket'], auth: { token: account?.token }, reconnection: false });
      sockets.push(socket);
      await event(socket, 'connect');
      return socket;
    }
    const register = (username: string): Promise<AuthResponse> =>
      api('/api/auth/register', undefined, 'POST', { username, displayName: username, password: 'TestPassword123!' }, 201);
    const owner = await register('lobby_owner');
    const a = await register('artist_a');
    const b = await register('artist_b');
    const lobby = async (query = ''): Promise<PublicRoomSummary[]> => (await api('/api/rooms/public' + query)).rooms;
    const created = await api('/api/canvases', owner, 'POST', { title: 'Tea Studio' }, 201);
    const canvasId = created.canvas.id;
    const path = '/api/canvases/' + canvasId;
    const patch = (body: object) => api(path, owner, 'PATCH', body);
    const visible = async (query = '') => (await lobby(query)).find(room => room.id === canvasId);
    assert.equal(created.canvas.visibility, 'unlisted');
    assert.equal(await visible(), undefined);
    const legacy = await api('/api/canvases', owner, 'POST', { title: 'Legacy', accessMode: 'whitelist' }, 201);
    for (const column of ['visibility', 'tags', 'max_members', 'default_guest_role', 'require_approval', 'banned_users']) {
      sqlite.exec('ALTER TABLE canvases DROP COLUMN ' + column);
    }
    initDatabase();
    initDatabase();
    assert.equal(sqlite.prepare("SELECT count(*) FROM canvases WHERE visibility != 'unlisted'").pluck().get(), 0);
    assert.equal((await api('/api/canvases/' + legacy.canvas.id, owner)).canvas.visibility, 'whitelist');
    assert.equal(await visible(), undefined);

    await patch({ visibility: 'public', tags: ['draw_tea', 'free_draw', ' draw_tea ', 5, '\u0000'],
      maxMembers: 2, defaultGuestRole: 'viewer', roomPassword: 'studio-pass' });
    assert.equal(await visible('?noPasswordOnly=true'), undefined);
    assert.equal((await visible())?.hasPassword, true);
    await patch({ roomPassword: null });
    const summary = await visible('?q=STUDIO&tag=draw_tea&availableOnly=true&noPasswordOnly=1');
    assert.ok(summary && !('roomPassHash' in summary) && !('bannedUsers' in summary));
    assert.deepEqual(summary.tags, ['draw_tea', 'free_draw']);
    assert.equal(summary.maxMembers, 2);
    assert.equal(summary.defaultGuestRole, 'viewer');
    assert.ok(await visible('?q=LOBBY_OWNER'));
    assert.ok(await visible('?q=FREE_DRAW'));
    assert.equal(await visible('?tag=practice'), undefined);
    const host = await connect(owner);
    const sa = await connect(a);
    const sb = await connect(b);
    const enter = async (socket: Socket, code?: string) => {
      const wait = code ? event(socket, 'error') :
        event(socket, 'room_state', state => state.members.some((m: any) => m.socketId === socket.id));
      socket.emit('join_canvas', { canvasId });
      const result = await wait;
      if (code) assert.equal(result.code, code);
      return result;
    };
    await enter(host);
    await enter(sa);
    await enter(await connect(a));
    assert.equal((await visible())?.onlineCount, 2);
    assert.equal(await visible('?availableOnly=1'), undefined);
    assert.equal((await api(path, a)).myMembership.role, 'viewer');
    await api(path + '/layers', a, 'POST', { name: 'denied' }, 403);
    await api(path, a, 'PATCH', { visibility: 'unlisted' }, 403);
    await api(path + '/knocks', a, 'GET', undefined, 403);
    const draw = (layerId: string) => sa.emit('op_commit', { canvasId, layerId, opType: 'STROKE', payload: { x: 1, y: 2 } });
    const rejected = event(sa, 'op_rejected');
    draw(created.layers[0].id);
    await rejected;
    await api(path + '/members/' + a.user.id + '/role', owner, 'PATCH', { role: 'editor' });
    const personal = (await api(path + '/layers', a, 'POST', { name: 'A', aclMode: 'owner_only' }, 201)).layer;
    const drawn = event(host, 'op_broadcast');
    draw(personal.id);
    await drawn;
    await api(path + '/layers/' + created.layers[0].id, a, 'DELETE', undefined, 403);
    await enter(sb, 'ROOM_FULL');
    await patch({ maxMembers: 4, requireApproval: true, defaultGuestRole: 'editor' });
    const request = event(host, 'room_knock_request');
    const pending = event(sb, 'room_knock_pending');
    await enter(sb, 'APPROVAL_REQUIRED');
    assert.equal((await request).userId, b.user.id);
    await pending;
    const restJoin = () => api('/api/canvases/join', b, 'POST', { canvasId }, 403);
    assert.equal((await restJoin()).code, 'APPROVAL_REQUIRED');
    assert.equal((await api(path + '/knocks', owner)).knocks.length, 1);
    const resolve = path + '/knocks/' + b.user.id + '/resolve';
    const decision = event(sb, 'room_knock_resolved');
    assert.equal((await api(resolve, owner, 'POST', { approve: true })).role, 'editor');
    assert.equal((await decision).approved, true);
    const assigned = event(host, 'layer_created');
    await enter(sb);
    const layer = (await assigned).layer;
    assert.equal(layer.ownerId, b.user.id);
    assert.equal(layer.aclMode, 'owner_only');
    const otherTab = await connect(b);
    await enter(otherTab);
    const guest = await connect();
    const guestKnock = event(host, 'room_knock_request');
    await enter(guest, 'APPROVAL_REQUIRED');
    const guestId = (await guestKnock).userId;
    const guestResolve = path + '/knocks/' + guestId + '/resolve';
    const refused = event(guest, 'room_knock_resolved');
    await api(guestResolve, owner, 'POST', { approve: false });
    assert.equal((await refused).approved, false);
    await enter(guest, 'APPROVAL_REQUIRED');
    await api(guestResolve, owner, 'POST', { approve: true });
    const state = await enter(guest);
    assert.equal(state.members.find((m: any) => m.userId === guestId).canvasRole, 'viewer');
    const purge = (id: string) => path + '/members/' + id + '/purge-layers';
    await api(purge(owner.user.id), owner, 'POST', undefined, 403);
    await api(purge(b.user.id), a, 'POST', undefined, 403);
    const deleted = event(sa, 'layer_deleted');
    assert.deepEqual((await api(purge(b.user.id), owner, 'POST')).deletedLayerIds, [layer.id]);
    assert.equal((await deleted).layerId, layer.id);
    const ids = (await api(path, owner)).layers.map((l: LayerModel) => l.id);
    assert.deepEqual(ids.sort(), [...created.layers.map((l: LayerModel) => l.id), personal.id].sort());
    const kicked = [sb, otherTab].map(socket => event(socket, 'room_kicked'));
    await api(path + '/ban', owner, 'POST', { userId: b.user.id });
    for (const result of await Promise.all(kicked)) assert.equal(result.code, 'ROOM_BANNED');
    await enter(await connect(b), 'ROOM_BANNED');
    assert.equal((await restJoin()).code, 'ROOM_BANNED');
    assert.equal((await api(path, b, 'GET', undefined, 403)).code, 'ROOM_BANNED');
    await api(path + '/ban/' + b.user.id, owner, 'DELETE');
    await patch({ requireApproval: false });
    await enter(sb);
    const update = event(sa, 'canvas_updated', data => data.visibility === 'unlisted');
    await patch({ visibility: 'unlisted' });
    await update;
    assert.equal(await visible(), undefined);
    const stillDrawing = event(host, 'op_broadcast');
    draw(personal.id);
    await stillDrawing;
    let limited = false;
    for (let i = 0; i < 61; i++) {
      const response = await app.inject({ url: '/api/rooms/public', remoteAddress: '192.0.2.1' });
      if (response.statusCode === 429) { limited = true; break; }
      assert.equal(response.statusCode, 200);
    }
    assert.ok(limited);
    console.log('R1 public lobby and room governance passed');
  } finally {
    for (const socket of sockets) socket.disconnect();
    await app.close();
    sqlite.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
