import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MAX_ATTACHMENT_BYTES, type CanvasModel } from '@atelier/shared';

async function main() {
  const dir = mkdtempSync(join(tmpdir(), 'atelier-attachments-'));
  process.env.DATA_DIR = dir;
  process.env.DATABASE_PATH = join(dir, 'attachments.db');
  process.env.ADMIN_PASSWORD = 'local-attachment-test-admin';
  const { buildApp } = await import('../src/app');
  const app = await buildApp();
  try {
    const register = async (username: string) => {
      const response = await app.inject({ method: 'POST', url: '/api/auth/register',
        payload: { username, displayName: username, password: 'local-attachment-test' } });
      assert.equal(response.statusCode, 201, response.body);
      return { authorization: `Bearer ${response.json().token}` };
    };
    const owner = await register('attachment-owner');
    const stranger = await register('attachment-stranger');
    const created = await app.inject({ method: 'POST', url: '/api/canvases/grouped', headers: owner,
      payload: { title: 'Private', newGroupTitle: 'Private group', roomPassword: 'secret' } });
    assert.equal(created.statusCode, 201, created.body);
    const base = `/api/canvases/${created.json<{ canvas: CanvasModel }>().canvas.id}/attachments`;

    const data = randomBytes(300_000);
    const hash = createHash('sha256').update(data).digest('hex');
    const put = (headers: Record<string, string>, name = hash, payload = data) => app.inject({
      method: 'PUT', url: `${base}/${name}`, payload, headers: { ...headers, 'content-type': 'application/octet-stream' },
    });
    assert.equal((await put({})).statusCode, 401);
    assert.ok([401, 403].includes((await put(stranger)).statusCode), 'a locked room takes nothing from outside');
    const strangerLayer = await app.inject({ method: 'POST', url: base.replace(/attachments$/, 'layers'), headers: stranger, payload: { name: 'x', layerType: 'raster' } });
    assert.ok([401, 403].includes(strangerLayer.statusCode), 'nor a layer');
    assert.equal((await put(owner, '0'.repeat(64))).statusCode, 400, 'the name must be the hash');
    assert.equal((await put(owner, hash, randomBytes(MAX_ATTACHMENT_BYTES + 1))).statusCode, 413);
    assert.equal((await put(owner)).statusCode, 204);
    assert.equal((await put(owner)).statusCode, 204, 'sending it again is fine');

    const list = await app.inject({ method: 'GET', url: base, headers: owner });
    assert.deepEqual(list.json(), { hashes: [hash] });
    const got = await app.inject({ method: 'GET', url: `${base}/${hash}`, headers: owner });
    assert.equal(got.statusCode, 200);
    assert.ok(got.rawPayload.equals(data));
    assert.equal((await app.inject({ method: 'GET', url: `${base}/${'1'.repeat(64)}`, headers: owner })).statusCode, 404);
    assert.ok([401, 403].includes((await app.inject({ method: 'GET', url: `${base}/${hash}`, headers: stranger })).statusCode));
    const withPassword = await app.inject({ method: 'GET', url: `${base}/${hash}`, headers: { ...stranger, 'x-room-password': 'secret' } });
    assert.equal(withPassword.statusCode, 200, 'whoever may read the layers may read their attachments');
    console.log('Layer attachment routes passed.');
  } finally {
    await app.close();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
