import { attachmentHashesOf, MAX_CANVAS_ATTACHMENT_BYTES } from '@atelier/shared';
import { sqlite } from '../db';
import { getLayersByCanvasId } from './layer.service';

/** An attachment no layer uses is kept this long: its layer may be about to arrive, or be undone back */
const UNUSED_KEEP_MS = 7 * 24 * 60 * 60 * 1000;

export const listAttachments = (canvasId: string): string[] =>
  (sqlite.prepare('SELECT hash FROM layer_attachments WHERE canvas_id = ?').all(canvasId) as { hash: string }[]).map((row) => row.hash);

export function readAttachment(canvasId: string, hash: string): Buffer | null {
  const row = sqlite.prepare('SELECT data FROM layer_attachments WHERE canvas_id = ? AND hash = ?').get(canvasId, hash) as { data: Buffer } | undefined;
  return row?.data ?? null;
}

const usedBytes = (canvasId: string): number =>
  (sqlite.prepare('SELECT COALESCE(SUM(LENGTH(data)), 0) AS total FROM layer_attachments WHERE canvas_id = ?').get(canvasId) as { total: number }).total;

/** Removes old attachments no layer of the canvas refers to any more */
function dropUnused(canvasId: string): void {
  const used = new Set(attachmentHashesOf(getLayersByCanvasId(canvasId)));
  const old = sqlite.prepare('SELECT hash FROM layer_attachments WHERE canvas_id = ? AND created_at < ?')
    .all(canvasId, Date.now() - UNUSED_KEEP_MS) as { hash: string }[];
  const remove = sqlite.prepare('DELETE FROM layer_attachments WHERE canvas_id = ? AND hash = ?');
  for (const { hash } of old) if (!used.has(hash)) remove.run(canvasId, hash);
}

/** False when the canvas has no room left for it */
export function saveAttachment(canvasId: string, hash: string, data: Buffer, userId: string): boolean {
  if (sqlite.prepare('SELECT 1 FROM layer_attachments WHERE canvas_id = ? AND hash = ?').get(canvasId, hash)) return true;
  if (usedBytes(canvasId) + data.length > MAX_CANVAS_ATTACHMENT_BYTES) {
    dropUnused(canvasId);
    if (usedBytes(canvasId) + data.length > MAX_CANVAS_ATTACHMENT_BYTES) return false;
  }
  sqlite.prepare('INSERT OR IGNORE INTO layer_attachments (canvas_id, hash, data, created_by, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(canvasId, hash, data, userId, Date.now());
  return true;
}
