import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { SqliteReader } from '@atelier/shared';
import { parseClipContainer } from '../src/engine/clipContainer.ts';
import { decodeClipTimelines } from '../src/engine/clipTimelineDecoder.ts';
import { unpackClipProject } from '../src/engine/clipProjectImporter.ts';

const uuid = 'abcd0000000000000000000000000001';

function fixture(emptyMixer: boolean) {
  const dir = mkdtempSync(join(tmpdir(), 'clip-folder-'));
  const path = join(dir, 'fixture.db');
  const db = new DatabaseSync(path);
  let sqlite: Buffer;
  try {
    db.exec(`
      CREATE TABLE Canvas (CanvasWidth, CanvasHeight, CanvasRootFolder);
      INSERT INTO Canvas VALUES (300, 260, 1);
      CREATE TABLE TimeLine (MainId, FrameRate, StartFrame, EndFrame, FirstTrack);
      INSERT INTO TimeLine VALUES (1, 24, 0, 12, 1);
      CREATE TABLE Track (MainId, ItemId, TrackKind, LayerUuidWithTrack, TrackActionMixer);
      INSERT INTO Track VALUES (1, 1, 2000, '${uuid}', ${emptyMixer ? "X''" : 'NULL'});
      CREATE TABLE Layer (MainId, LayerFolder, LayerName, LayerUuid, AnimationFolder, LayerFirstChildIndex, LayerNextIndex);
      INSERT INTO Layer VALUES (1, 1, 'Root', NULL, 0, 2, NULL),
        (2, 17, 'Flag', NULL, 2, NULL, 3),
        (3, 17, 'Track', '${uuid}', 0, 4, NULL),
        (4, 1, 'Drawing', NULL, 0, NULL, NULL);
    `);
    sqlite = readFileSync(path);
  } finally {
    db.close();
    rmSync(dir, { recursive: true });
  }
  const u64 = (n: number) => {
    const bytes = Buffer.alloc(8);
    bytes.writeBigUInt64BE(BigInt(n));
    return bytes;
  };
  const chunk = (tag: string, data: Buffer) => Buffer.concat([Buffer.from(tag), u64(data.length), data]);
  const head = chunk('CHNKHead', Buffer.concat([u64(256), u64(80), u64(16), Buffer.alloc(16)]));
  const body = Buffer.concat([head, chunk('CHNKSQLi', sqlite), chunk('CHNKFoot', Buffer.alloc(0))]);
  return Buffer.concat([Buffer.from('CSFCHUNK'), u64(24 + body.length), u64(24), body]);
}

test('missing and empty mixers retain a folder schedule', async () => {
  for (const empty of [false, true]) {
    const container = parseClipContainer(fixture(empty));
    const timeline = await decodeClipTimelines(new SqliteReader(container.sqliteSlice), container);
    assert.deepEqual(timeline.tracksByLayerUuid.get(uuid), {
      layerUuidHex: uuid, trackKind: 2000, placements: [], clipCount: 0, endFrame: 0,
    });
  }
});

test('positive folder flags and empty tracks independently create animation folders', async () => {
  const project = await unpackClipProject(fixture(true));
  const named = (name: string) => project.layers.find(layer => layer.name === name);
  assert.equal(named('Flag')?.meta?.animation?.fps, 24);
  assert.equal(named('Track')?.meta?.animation?.fps, 24);
  assert.ok(named('Drawing'));
  assert.equal(named('Drawing')?.parentId, named('Track')?.id);
});
