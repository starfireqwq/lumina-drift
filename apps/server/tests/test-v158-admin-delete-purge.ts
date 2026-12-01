import assert from 'node:assert/strict';
import { buildApp } from '../src/app';
import { sqlite } from '../src/db';

async function main() {
  const fastify = await buildApp();
  await fastify.listen({ port: 0, host: '127.0.0.1' });
  const addr = fastify.server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Admin login
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'admin123' }),
    });
    assert.equal(loginRes.status, 200);
    const { token: adminToken, user: adminUser } = (await loginRes.json()) as {
      token: string;
      user: { id: string; username: string };
    };

    // 2. Register an artist who will own a canvas, a personal layer, a group, and an op
    const regArtist = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'artist_with_work', displayName: 'Artist With Work', password: 'password123' }),
    });
    assert.equal(regArtist.status, 201);
    const { token: artistToken, user: artistUser } = (await regArtist.json()) as {
      token: string;
      user: { id: string; username: string };
    };

    // 3. Register two empty-shell accounts (one active, one frozen)
    const regEmpty1 = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'empty_shell_1', displayName: 'Empty One', password: 'password123' }),
    });
    assert.equal(regEmpty1.status, 201);
    const empty1 = ((await regEmpty1.json()) as { user: { id: string } }).user;

    const regEmpty2 = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'empty_shell_2', displayName: 'Empty Two', password: 'password123' }),
    });
    assert.equal(regEmpty2.status, 201);
    const empty2 = ((await regEmpty2.json()) as { user: { id: string } }).user;

    // Freeze empty_shell_2 to ensure purge-empty cleans both active and frozen shells
    const freezeRes = await fetch(`${baseUrl}/api/admin/users/${empty2.id}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ isActive: false }),
    });
    assert.equal(freezeRes.status, 200);

    // 4. Artist creates a canvas, group, personal owner_only layer, and a canvas_op row
    const createCanvasRes = await fetch(`${baseUrl}/api/canvases`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${artistToken}` },
      body: JSON.stringify({ title: 'Transferable Canvas', width: 1024, height: 1024 }),
    });
    assert.equal(createCanvasRes.status, 201);
    const createdCanvas = (await createCanvasRes.json()) as {
      canvas: { id: string };
      layers: Array<{ id: string }>;
    };
    const canvasId = createdCanvas.canvas.id;
    const layerId = createdCanvas.layers[0].id;

    sqlite
      .prepare('INSERT INTO canvas_groups (id, owner_id, title) VALUES (?, ?, ?)')
      .run('grp-test-1', artistUser.id, 'Artist Group');
    sqlite
      .prepare("UPDATE layers SET owner_id = ?, acl_mode = 'owner_only' WHERE id = ?")
      .run(artistUser.id, layerId);
    sqlite
      .prepare(
        'INSERT INTO canvas_ops (canvas_id, seq, user_id, layer_id, op_type, payload_blob, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
      )
      .run(canvasId, 1, artistUser.id, layerId, 'STROKE', Buffer.from('{}'), Date.now());

    // 5. Verify listAllUsers reports accurate counts & isEmptyShell flags
    const listRes1 = await fetch(`${baseUrl}/api/admin/users`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(listRes1.status, 200);
    const listData1 = (await listRes1.json()) as {
      users: Array<{
        id: string;
        username: string;
        ownedCanvasCount: number;
        ownedLayerCount: number;
        opCount: number;
        isEmptyShell: boolean;
      }>;
    };
    const artistRow = listData1.users.find((u) => u.id === artistUser.id);
    assert.ok(artistRow, 'artist row present');
    assert.equal(artistRow.ownedCanvasCount, 1);
    assert.equal(artistRow.ownedLayerCount, createdCanvas.layers.length);
    assert.equal(artistRow.opCount, 1);
    assert.equal(artistRow.isEmptyShell, false);

    const emptyRow1 = listData1.users.find((u) => u.id === empty1.id);
    assert.ok(emptyRow1 && emptyRow1.isEmptyShell === true, 'empty1 marked as empty shell');
    const adminRow = listData1.users.find((u) => u.id === adminUser.id);
    assert.ok(adminRow && adminRow.isEmptyShell === false, 'admin never marked as empty shell');

    // 6. Verify admin cannot delete themselves
    const selfDelRes = await fetch(`${baseUrl}/api/admin/users/${adminUser.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(selfDelRes.status, 400);

    // 7. Purge empty shell accounts -> should delete empty1 & empty2, keep admin & artist_with_work
    const purgeRes = await fetch(`${baseUrl}/api/admin/users/purge-empty`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ includeInactive: true }),
    });
    assert.equal(purgeRes.status, 200);
    const purgeData = (await purgeRes.json()) as {
      success: boolean;
      deletedCount: number;
      deletedUsers: Array<{ id: string; username: string }>;
    };
    assert.equal(purgeData.success, true);
    assert.equal(purgeData.deletedCount, 2);
    assert.deepEqual(
      purgeData.deletedUsers.map((u) => u.username).sort(),
      ['empty_shell_1', 'empty_shell_2']
    );

    // 8. Delete artist_with_work -> canvas, group, ops transferred to admin, layer owner cleared & shared_all
    const delArtistRes = await fetch(`${baseUrl}/api/admin/users/${artistUser.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(delArtistRes.status, 200);
    const delArtistData = (await delArtistRes.json()) as {
      success: boolean;
      transferredCanvases: number;
      releasedLayers: number;
      transferredOps: number;
    };
    assert.equal(delArtistData.success, true);
    assert.equal(delArtistData.transferredCanvases, 1);
    assert.equal(delArtistData.releasedLayers, createdCanvas.layers.length);
    assert.equal(delArtistData.transferredOps, 1);

    // Verify DB state after transaction
    const userAfter = sqlite.prepare('SELECT id FROM users WHERE id = ?').get(artistUser.id);
    assert.equal(userAfter, undefined, 'deleted user no longer exists');

    const canvasAfter = sqlite
      .prepare('SELECT owner_id FROM canvases WHERE id = ?')
      .get(canvasId) as { owner_id: string };
    assert.equal(canvasAfter.owner_id, adminUser.id, 'canvas transferred to acting admin');

    const memberAfter = sqlite
      .prepare('SELECT role FROM canvas_members WHERE canvas_id = ? AND user_id = ?')
      .get(canvasId, adminUser.id) as { role: string };
    assert.equal(memberAfter.role, 'owner', 'acting admin granted owner membership on transferred canvas');

    const groupAfter = sqlite
      .prepare('SELECT owner_id FROM canvas_groups WHERE id = ?')
      .get('grp-test-1') as { owner_id: string };
    assert.equal(groupAfter.owner_id, adminUser.id, 'canvas group transferred to acting admin');

    const opAfter = sqlite
      .prepare('SELECT user_id FROM canvas_ops WHERE canvas_id = ? AND seq = 1')
      .get(canvasId) as { user_id: string };
    assert.equal(opAfter.user_id, adminUser.id, 'canvas_ops user_id transferred to acting admin');

    const layerAfter = sqlite
      .prepare('SELECT owner_id, acl_mode FROM layers WHERE id = ?')
      .get(layerId) as { owner_id: string | null; acl_mode: string };
    assert.equal(layerAfter.owner_id, null, 'layer owner_id cleared to NULL');
    assert.equal(layerAfter.acl_mode, 'shared_all', 'owner_only layer unlocked to shared_all');

    console.log('✓ test-v158-admin-delete-purge passed');
  } finally {
    await fastify.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
