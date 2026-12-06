import assert from 'node:assert/strict';
import { io, type Socket } from 'socket.io-client';
import * as socketParser from 'socket.io-parser';
import { CHAT_LAYER_NAME_MAX, tileSocketParser, type ChatMessage, type LaserPointerPacket } from '@atelier/shared';

// 1×1 transparent PNG
const PNG_1PX = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

function nextEvent<T>(socket: Socket, event: string, predicate?: (data: T) => boolean, ms = 5000): Promise<T> {
  return new Promise((resolve, reject) => {
    const receive = (data: T) => {
      if (predicate && !predicate(data)) return;
      clearTimeout(timeout);
      socket.off(event, receive);
      resolve(data);
    };
    const timeout = setTimeout(() => {
      socket.off(event, receive);
      reject(new Error(`Timed out waiting for ${event}`));
    }, ms);
    socket.on(event, receive);
  });
}

/** Resolves true if `event` arrives within `ms` */
function arrives(socket: Socket, event: string, predicate: (data: any) => boolean, ms = 700): Promise<boolean> {
  return nextEvent(socket, event, predicate, ms).then(() => true, () => false);
}

async function runTest() {
  assert(process.env.DATA_DIR && process.env.PORT === '0', 'Run with the isolated test runner');
  const app = await (await import('../src/app')).buildApp();
  const sockets: Socket[] = [];
  try {
    const baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
    const api = async (token: string, method: string, url: string, body?: unknown) => {
      const headers = new Headers();
      if (token) headers.set('Authorization', `Bearer ${token}`);
      if (body !== undefined) headers.set('Content-Type', 'application/json');
      const response = await fetch(`${baseUrl}${url}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
      return { status: response.status, data: await response.json() };
    };
    const register = async (username: string) => {
      const result = await api('', 'POST', '/api/auth/register', { username, password: 'password123', displayName: username });
      assert.equal(result.status, 201);
      return { token: result.data.token as string, userId: result.data.user.id as string };
    };
    const alice = await register('alice_b3');
    const bob = await register('bob_b3');
    const carol = await register('carol_b3'); // viewer
    const canvasRes = await api(alice.token, 'POST', '/api/canvases', { title: 'ChatAttachRoom', width: 800, height: 600 });
    assert.equal(canvasRes.status, 201);
    const canvasId = canvasRes.data.canvas.id as string;
    assert.equal((await api(bob.token, 'POST', '/api/canvases/join', { canvasId })).status, 200);
    assert.equal((await api(carol.token, 'POST', '/api/canvases/join', { canvasId })).status, 200);
    assert.equal((await api(alice.token, 'PATCH', `/api/canvases/${canvasId}/members/${carol.userId}/role`, { role: 'viewer' })).status, 200);

    const connect = async (token: string) => {
      const socket = io(baseUrl, { auth: { token, canvasId }, transports: ['websocket'], parser: tileSocketParser(socketParser) });
      sockets.push(socket);
      const syncPromise = nextEvent(socket, 'collab_state_sync');
      await nextEvent(socket, 'connect');
      await syncPromise;
      return socket;
    };
    const sockAlice = await connect(alice.token);
    const sockBob = await connect(bob.token);
    const sockCarol = await connect(carol.token);

    // 1. Picture-only message (no text) reaches the room with a validated attachment
    const attachment = { kind: 'layer_image', layerId: 'layer_1', layerName: `  ${'線'.repeat(80)}\u0007 `, layerType: 'raster', width: 1, height: 1, imageDataUrl: PNG_1PX };
    const got = nextEvent<ChatMessage>(sockBob, 'chat_message', (m) => m.id === 'm_pic');
    sockAlice.emit('chat_message', { canvasId, id: 'm_pic', text: '', attachment });
    const msg = await got;
    assert.equal(msg.userId, alice.userId);
    assert.equal(msg.text, '');
    assert.ok(msg.attachment);
    assert.equal(msg.attachment.imageDataUrl, PNG_1PX);
    assert.equal(Array.from(msg.attachment.layerName).length, CHAT_LAYER_NAME_MAX, 'layer name trimmed to 60 characters');
    assert.equal(msg.attachment.layerType, 'raster');

    // 2. Plain text chat is unchanged
    const plain = nextEvent<ChatMessage>(sockBob, 'chat_message', (m) => m.id === 'm_text');
    sockAlice.emit('chat_message', { canvasId, id: 'm_text', text: '  hello  ' });
    const plainMsg = await plain;
    assert.equal(plainMsg.text, 'hello');
    assert.equal('attachment' in plainMsg, false);

    // 3. Wrong format, SVG and oversized pictures are refused with CHAT_ATTACHMENT_INVALID and never broadcast
    for (const [id, bad] of [
      ['m_gif', { ...attachment, imageDataUrl: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=' }],
      ['m_svg', { ...attachment, imageDataUrl: 'data:image/svg+xml;base64,PHN2Zy8+' }],
      ['m_big', { ...attachment, imageDataUrl: `data:image/png;base64,${'A'.repeat(1_600_000)}` }],
      ['m_dim', { ...attachment, width: 4000 }],
    ] as const) {
      const err = nextEvent<{ code: string }>(sockAlice, 'error', (e) => e.code === 'CHAT_ATTACHMENT_INVALID');
      const leaked = arrives(sockBob, 'chat_message', (m) => m.id === id);
      sockAlice.emit('chat_message', { canvasId, id, text: 'x', attachment: bad });
      await err;
      assert.equal(await leaked, false, `${id} must not be broadcast`);
    }

    // 4. A view-only member cannot share layer pictures (text chat still works)
    const denied = nextEvent<{ code: string }>(sockCarol, 'error', (e) => e.code === 'PERMISSION_DENIED');
    sockCarol.emit('chat_message', { canvasId, id: 'm_viewer', attachment });
    await denied;
    const viewerText = nextEvent<ChatMessage>(sockAlice, 'chat_message', (m) => m.id === 'm_viewer_text');
    sockCarol.emit('chat_message', { canvasId, id: 'm_viewer_text', text: 'nice' });
    assert.equal((await viewerText).userId, carol.userId);

    // 5. Rate limit: 6 pictures a minute per connection (1 already sent above)
    for (let i = 0; i < 5; i++) {
      const ok = nextEvent<ChatMessage>(sockAlice, 'chat_message', (m) => m.id === `m_rl_${i}`);
      sockBob.emit('chat_message', { canvasId, id: `m_rl_${i}`, attachment });
      await ok;
    }
    const sixth = nextEvent<ChatMessage>(sockAlice, 'chat_message', (m) => m.id === 'm_rl_5');
    sockBob.emit('chat_message', { canvasId, id: 'm_rl_5', attachment });
    await sixth;
    const limited = nextEvent<{ code: string }>(sockBob, 'error', (e) => e.code === 'RATE_LIMITED');
    sockBob.emit('chat_message', { canvasId, id: 'm_rl_6', attachment });
    await limited;

    // 6. Laser pointer: relayed to the others with the sender's identity, never echoed, junk dropped
    const laser = nextEvent<LaserPointerPacket>(sockBob, 'laser_pointer', (p) => p.strokeId === 's1');
    const echoed = arrives(sockAlice, 'laser_pointer', (p) => p.strokeId === 's1');
    sockAlice.emit('laser_pointer', { canvasId, strokeId: 's1', points: [{ x: 10.04, y: 20 }, { x: 30, y: 40 }], color: '#00ff00', userId: 'spoof' });
    const relayed = await laser;
    assert.equal(relayed.userId, alice.userId, 'server stamps the real sender');
    assert.deepEqual(relayed.points, [{ x: 10, y: 20 }, { x: 30, y: 40 }]);
    assert.equal(await echoed, false);
    const junk = arrives(sockBob, 'laser_pointer', (p) => p.strokeId === 's_bad');
    sockAlice.emit('laser_pointer', { canvasId, strokeId: 's_bad', points: [{ x: 'NaN', y: 1 }] });
    assert.equal(await junk, false, 'malformed laser packets are dropped');

    console.log('✅ test-v16-b3-chat-attachment-laser passed!');
  } finally {
    for (const s of sockets) s.disconnect();
    await app.close();
  }
}

runTest().catch((err) => {
  console.error('❌ test-v16-b3-chat-attachment-laser failed:', err);
  process.exit(1);
});
