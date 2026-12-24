import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanText } from '../src/services/diagnostics.ts';
import { summarizeFrames } from '../src/services/frameMonitor.ts';
import { MemoryAlarm, memoryLevel, type MemorySample } from '../src/services/memoryWatch.ts';

const GB = 1024 ** 3;
const sample = (patch: Partial<MemorySample>): MemorySample => ({
  processBytes: null, systemFreeBytes: null, systemTotalBytes: null, heapBytes: null, heapLimitBytes: null, knownBytes: 0, deviceBytes: null, ...patch,
});

test('memory is called low before it runs out, and only when it matters', () => {
  const pc = (free: number, own: number) => memoryLevel(sample({ processBytes: own * GB, systemFreeBytes: free * GB, systemTotalBytes: 16 * GB }));
  assert.equal(pc(6, 8), 'ok');
  assert.equal(pc(0.9, 4), 'low');
  assert.equal(pc(0.9, 0.3), 'ok'); // someone else took it, and we need little
  assert.equal(pc(0.4, 0.3), 'critical');
  assert.equal(memoryLevel(sample({ heapBytes: 3.4 * GB, heapLimitBytes: 4 * GB })), 'low');
  assert.equal(memoryLevel(sample({ heapBytes: 3.8 * GB, heapLimitBytes: 4 * GB })), 'critical');
  assert.equal(memoryLevel(sample({ knownBytes: 1.5 * GB, deviceBytes: 4 * GB })), 'low');
  assert.equal(memoryLevel(sample({ knownBytes: 1.5 * GB, deviceBytes: 8 * GB })), 'ok');
  assert.equal(memoryLevel(sample({})), 'ok');
});

test('the notice does not nag, but speaks up again when it gets worse', () => {
  const alarm = new MemoryAlarm();
  const minute = 60_000;
  assert.equal(alarm.next('ok', 0), null);
  assert.equal(alarm.next('low', 1000), 'low');
  assert.equal(alarm.next('low', 6000), null);
  assert.equal(alarm.next('critical', 11_000), 'critical');
  assert.equal(alarm.next('critical', 16_000), null);
  assert.equal(alarm.next('low', 5 * minute), null);
  assert.equal(alarm.next('low', 16 * minute), 'low');
  assert.equal(alarm.next('critical', 17 * minute), 'critical');
  for (let at = 18 * minute; at <= 20 * minute; at += 5000) assert.equal(alarm.next('ok', at), null);
  assert.equal(alarm.next('critical', 21 * minute), 'critical'); // it had been fine in between
});

test('frames are summed up as a rate and the longest one', () => {
  assert.deepEqual(summarizeFrames(Array.from({ length: 60 }, () => ({ ms: 1000 / 60 }))), { fps: 60, worstMs: 17 });
  assert.deepEqual(summarizeFrames([{ ms: 10 }, { ms: 190 }]), { fps: 10, worstMs: 190 });
  assert.deepEqual(summarizeFrames([]), { fps: null, worstMs: null });
});

test('the diagnostic file keeps where an error happened and drops what it was about', () => {
  const secret = /王小明|wang|secret|作品|192\.168|example|KHUser|夕陽/i;
  const lines = [
    'TypeError: x is undefined at save (file:///C:/Users/wang/AppData/app/assets/index-Ab1.js:10:20)',
    'at C:\\Users\\王小明\\Desktop\\lumina\\dist\\index-Ab1.js:3:4',
    'ENOENT: no such file, open \'C:\\Users\\wang\\My Secret 作品\\夕陽.lumina\'',
    'Failed to fetch https://paint.example.com/api/canvases/12?token=secret',
    'connect ECONNREFUSED 192.168.1.20:3000',
    'Layer "夕陽" is locked by wang@example.com',
    'cannot read secret-drawing.psd or /home/wang/pictures/a b.png',
    'bad image data:image/png;base64,c2VjcmV0secret and blob:http://192.168.0.2/abc-secret',
    'UNC \\\\nas\\wang\\secret',
  ];
  for (const line of lines) assert.doesNotMatch(cleanText(line), secret, line);
  assert.match(cleanText(lines[0]), /TypeError: x is undefined at save \(index-Ab1\.js:10:20\)/);
  assert.match(cleanText(lines[1]), /index-Ab1\.js:3:4/);
  assert.match(cleanText(lines[4]), /ECONNREFUSED/);
  assert.equal(cleanText('Canvas 12f0c0de-1111-4222-8333-444455556666 gone'), 'Canvas (id) gone');
});
