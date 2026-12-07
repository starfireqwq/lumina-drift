import type { SqliteReader, SqliteRow, SqliteValue } from '@atelier/shared';
import { externalIdFromSqliteValue, readClipExternalChunk, type ClipContainer } from './clipContainer';
import { zlibInflate } from './color/iccEmbed';

export interface ClipCmtNode {
  name: string;
  type: string;
  value: unknown;
  attrs: Record<string, string>;
  children: ClipCmtNode[];
}

export interface ClipCelPlacement {
  /** 0-based start frame relative to timeline startFrame */
  startFrame: number;
  /** Number of frames held (>= 1) */
  hold: number;
  /** Target cel layer name, or null for explicit blank cel */
  celName: string | null;
  /** True when this placement starts a new clip segment (ActionNodeClip boundary) */
  clipBreak?: boolean;
}

export interface ClipAnimationTrackSchedule {
  layerUuidHex: string;
  trackKind: number;
  placements: ClipCelPlacement[];
  clipCount: number;
  endFrame: number;
}

export interface ClipTimelineDecodeResult {
  hasTimeline: boolean;
  name: string;
  fps: number;
  startFrame: number;
  endFrame: number;
  length: number;
  /** Key: 32-char lowercase hex UUID (Layer.LayerUuid with hyphens removed) */
  tracksByLayerUuid: Map<string, ClipAnimationTrackSchedule>;
  /** Human-readable deduplicated summary of skipped/unsupported special tracks */
  skippedTracks: string[];
  /** Extra timelines beyond the primary timeline, if any */
  extraTimelineCount: number;
}

export function normalizeClipUuidHex(value: SqliteValue | undefined): string | null {
  if (typeof value === 'string') return value.replace(/[-\s]/g, '').toLowerCase() || null;
  if (!(value instanceof Uint8Array) || value.byteLength !== 16) return null;
  return Array.from(value, byte => byte.toString(16).padStart(2, '0')).join('');
}

const utf8 = new TextDecoder('utf-8');
const MAX_CMT_DEPTH = 64;
const MAX_CMT_ARRAY_LENGTH = 500_000;

function hasCmtMagic(bytes: Uint8Array): boolean {
  return utf8.decode(bytes.subarray(0, 6)) === 'cmt 01';
}

async function unpackCmt(raw: Uint8Array): Promise<Uint8Array | null> {
  if (raw.byteLength >= 12 && hasCmtMagic(raw)) return raw;
  if (raw[4] === 0x78) {
    const length = new DataView(raw.buffer, raw.byteOffset, 4).getUint32(0, true);
    try {
      return await zlibInflate(raw.subarray(4, Math.min(raw.byteLength, 4 + length)));
    } catch {
      return zlibInflate(raw);
    }
  }
  return raw[0] === 0x78 ? zlibInflate(raw) : null;
}

export async function parseClipCmtBinary(raw: Uint8Array): Promise<ClipCmtNode | null> {
  try {
    const bytes = await unpackCmt(raw);
    if (!bytes || bytes.byteLength < 20 || !hasCmtMagic(bytes)) return null;

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const stringCount = view.getUint32(16, true);
    if (stringCount > 200_000 || stringCount > bytes.byteLength - 20) return null;

    let offset = 20;
    let arrayEntriesLeft = 1_000_000;
    const strings: string[] = [];

    function take(size: number): number {
      const start = offset;
      offset += size;
      if (offset > view.byteLength) throw new RangeError('Truncated CMT data');
      return start;
    }

    const readU32 = () => view.getUint32(take(4), true);
    const readF32 = () => view.getFloat32(take(4), true);
    const readF64 = () => view.getFloat64(take(8), true);

    function readStringLength(): number {
      let length = 0;
      for (let shift = 0; shift <= 28; shift += 7) {
        const byte = view.getUint8(take(1));
        length += (byte & 0x7f) * 2 ** shift;
        if (byte < 0x80) return length;
      }
      throw new RangeError('Invalid CMT string length');
    }

    for (let i = 0; i < stringCount; i++) {
      const length = readStringLength();
      const start = take(length);
      strings.push(utf8.decode(bytes.subarray(start, start + length)));
    }

    function readStringRef(): string {
      const value = strings[readU32()];
      if (value === undefined) throw new RangeError('Invalid CMT string index');
      return value;
    }

    function readValue(type: string, arrayDepth = 0): unknown {
      if (type.endsWith('[]')) {
        const count = readU32();
        arrayEntriesLeft -= count;
        if (count > MAX_CMT_ARRAY_LENGTH || arrayEntriesLeft < 0 || arrayDepth >= MAX_CMT_DEPTH) {
          throw new RangeError('CMT array exceeds decode limits');
        }
        const elementType = type.slice(0, -2);
        const values: unknown[] = [];
        for (let i = 0; i < count; i++) values.push(readValue(elementType, arrayDepth + 1));
        return values;
      }

      switch (type) {
        case 'null': return null;
        case 'Byte': return view.getUint8(take(1));
        case 'SByte': return view.getInt8(take(1));
        case 'UInt16': return view.getUint16(take(2), true);
        case 'Int16': return view.getInt16(take(2), true);
        case 'UInt32': return readU32();
        case 'Int32': return view.getInt32(take(4), true);
        case 'Single': return readF32();
        case 'Double': return readF64();
        case 'String': return strings[readU32()] ?? '';
        case 'Float2': return [readF32(), readF32()];
        case 'Float3': return [readF32(), readF32(), readF32()];
        case 'Double2': return [readF64(), readF64()];
        case 'Double3': return [readF64(), readF64(), readF64()];
        case 'Quat': return [readF32(), readF32(), readF32(), readF32()];
        case 'Double4': return [readF64(), readF64(), readF64(), readF64()];
        case 'Matrix44':
          take(64);
          return null;
        default: throw new RangeError(`Unsupported CMT type ${type}`);
      }
    }

    function readNode(depth: number): ClipCmtNode {
      if (depth > MAX_CMT_DEPTH) throw new RangeError('CMT tree exceeds decode limits');
      const name = readStringRef();
      const type = readStringRef();
      const value = readValue(type);
      const attrCount = readU32();
      if (attrCount > (view.byteLength - offset - 4) / 8) throw new RangeError('Truncated CMT attributes');
      const entries: [string, string][] = [];
      for (let i = 0; i < attrCount; i++) entries.push([readStringRef(), readStringRef()]);
      const childCount = readU32();
      if (childCount > (view.byteLength - offset) / 16) throw new RangeError('Truncated CMT children');
      const children: ClipCmtNode[] = [];
      for (let i = 0; i < childCount; i++) children.push(readNode(depth + 1));
      return { name, type, value, attrs: Object.fromEntries(entries), children };
    }

    return readNode(0);
  } catch {
    return null;
  }
}

function child(node: ClipCmtNode | undefined, name: string): ClipCmtNode | undefined {
  return node?.children.find(entry => entry.name === name);
}

function findNode(
  node: ClipCmtNode | undefined,
  matches: (entry: ClipCmtNode) => boolean,
): ClipCmtNode | undefined {
  if (!node || matches(node)) return node;
  for (const entry of node.children) {
    const match = findNode(entry, matches);
    if (match) return match;
  }
  return undefined;
}

function nodeNumber(node: ClipCmtNode | undefined, name: string, fallback: number): number {
  const value = child(node, name)?.value;
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function nodeArray(node: ClipCmtNode | undefined, name: string): readonly unknown[] {
  const value = child(node, name)?.value;
  return Array.isArray(value) ? value : [];
}

interface ClipTiming {
  start: number;
  end: number;
  rate: number;
}

function clipTiming(node: ClipCmtNode | undefined, fallback: ClipTiming): ClipTiming {
  return {
    start: nodeNumber(node, 'Start', fallback.start),
    end: nodeNumber(node, 'End', fallback.end),
    rate: nodeNumber(node, 'Rate', fallback.rate),
  };
}

export function extractCelPlacementsFromCmt(
  root: ClipCmtNode,
  fps: number,
  timelineStartFrame: number,
  timelineLength: number,
): { placements: ClipCelPlacement[]; clipCount: number; endFrame: number } {
  const general = root.name === 'General' ? root : child(root, 'General');
  const toTimelineFrame = (time: number, rate: number) =>
    Math.round((time * fps) / (rate > 0 ? rate : 60)) - timelineStartFrame;
  const clips: { node: ClipCmtNode; time: ClipTiming; start: number; end: number }[] = [];
  for (const node of general?.children ?? []) {
    if (node.name !== 'ActionNodeClip') continue;
    const time = clipTiming(child(node, 'TimeClip'), { start: 0, end: 0, rate: 60 });
    const start = Math.max(0, toTimelineFrame(time.start, time.rate));
    const end = Math.max(start, toTimelineFrame(time.end, time.rate));
    if (Number.isFinite(start) && Number.isFinite(end) && end > start) clips.push({ node, time, start, end });
  }
  clips.sort((a, b) => a.start - b.start);

  const placements: ClipCelPlacement[] = [];
  let clipCount = 0;
  let previousEnd = 0;

  function append(startFrame: number, end: number, celName: string | null, clipBreak: boolean): void {
    const previous = placements.at(-1);
    if (!clipBreak && celName === null && previous?.celName === null && previous.startFrame + previous.hold === startFrame) {
      previous.hold = end - previous.startFrame;
    } else {
      const placement: ClipCelPlacement = { startFrame, hold: end - startFrame, celName };
      if (clipBreak) placement.clipBreak = true;
      placements.push(placement);
    }
  }

  clips.forEach(({ node, time, start, end }, index) => {
    // A later segment owns the schedule from its start, including overlapping ranges.
    const segmentEnd = Math.min(end, clips[index + 1]?.start ?? end);
    if (segmentEnd <= start) return;

    const motion = clipTiming(child(node, 'MotionClip'), time);
    const timeRate = time.rate > 0 ? time.rate : 60;
    const animRate = nodeNumber(child(node, 'TimeInfo'), 'Rate', timeRate);
    const curve = findNode(child(node, 'AnimInfo'), entry => entry.name === 'FCurve' && entry.attrs.Type === 'ImageCelName');
    const frames = nodeArray(curve, 'Frame');
    const values = nodeArray(curve, 'Value');
    const tags = nodeArray(curve, 'Tag');
    const keys = new Map<number, string | null>();
    for (const [index, frame] of frames.entries()) {
      if (typeof frame !== 'number' || !Number.isFinite(frame)) continue;
      const mappedTime = time.start + (frame - motion.start) * (timeRate / (animRate > 0 ? animRate : timeRate));
      const keyFrame = toTimelineFrame(mappedTime, timeRate);
      if (!Number.isFinite(keyFrame) || keyFrame >= segmentEnd) continue;
      const value = values[index];
      const tag = typeof value === 'number' && Number.isFinite(value) ? tags[Math.round(value)] : undefined;
      keys.set(keyFrame, typeof tag === 'string' && tag.trim() !== '' ? tag : null);
    }

    if (clipCount > 0 && previousEnd < start) append(previousEnd, start, null, false);

    let currentFrame = start;
    let celName: string | null = null;
    let clipBreak = clipCount > 0;
    for (const [frame, name] of [...keys].sort(([a], [b]) => a - b)) {
      if (frame > start) {
        append(currentFrame, frame, celName, clipBreak);
        clipBreak = false;
        currentFrame = frame;
      }
      celName = name;
    }
    append(currentFrame, segmentEnd, celName, clipBreak);
    previousEnd = segmentEnd;
    clipCount++;
  });

  return { placements, clipCount, endFrame: clipCount > 0 ? previousEnd : timelineLength };
}

function rowNumber(value: SqliteValue | undefined): number {
  if (typeof value !== 'number' && typeof value !== 'string') return 0;
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function collectTimelineTracks(db: SqliteReader, timeline: SqliteRow): Set<SqliteRow> {
  const tracks = db.readTable('Track', Number.MAX_SAFE_INTEGER);
  const indexed = new Map(tracks.map(track => [rowNumber(track.MainId ?? track._rowid), track]));
  const selected = new Set<SqliteRow>();
  let index = rowNumber(timeline.FirstTrack);
  while (index > 0) {
    const track = indexed.get(index);
    if (!track || selected.has(track)) break;
    selected.add(track);
    index = rowNumber(track.TrackNextIndex);
  }

  const itemId = rowNumber(timeline.MainId ?? timeline._rowid);
  for (const track of tracks) {
    if (track.ItemId != null && rowNumber(track.ItemId) === itemId) selected.add(track);
  }
  return selected;
}

async function readTrackCmt(container: ClipContainer, track: SqliteRow): Promise<ClipCmtNode | null> {
  for (const ref of [track.TrackActionMixer2, track.TrackActionMixer]) {
    const raw = readClipExternalChunk(container, externalIdFromSqliteValue(ref));
    if (!raw) continue;
    const cmt = await parseClipCmtBinary(raw);
    if (cmt) return cmt;
  }
  return null;
}

function specialTrackCategory(track: SqliteRow, kind: number): string | undefined {
  if (kind >= 4000) return '音訊軌道';
  if (kind >= 3000) return '3D 軌道';

  const isStaticKind = kind === 1000 || kind === 2001 || kind === 2003;
  const labels = [track.TrackType, track.TrackTypeName, isStaticKind ? undefined : track.TrackName]
    .filter((label): label is string => typeof label === 'string').join(' ');
  if (/\b(?:audio|sound)\b|音訊|音频/i.test(labels)) return '音訊軌道';
  if (/camera|攝影機|摄像机/i.test(labels)) return '攝影機軌道';
  return undefined;
}

export async function decodeClipTimelines(db: SqliteReader, container: ClipContainer): Promise<ClipTimelineDecodeResult> {
  const timelines = db.readTable('TimeLine', Number.MAX_SAFE_INTEGER);
  // The first row is the primary timeline and NextTimeLine links the additional timelines.
  const timeline = timelines[0];
  const fps = Math.min(120, Math.max(1, Math.round(rowNumber(timeline?.FrameRate) || 24)));
  const startFrame = Math.max(0, Math.round(rowNumber(timeline?.StartFrame)));
  const endFrame = Math.max(startFrame + 1, Math.round(rowNumber(timeline?.EndFrame) || 24));
  const length = Math.max(1, endFrame - startFrame);
  const name = timeline?.TimeLineName ?? timeline?.TimelineName ?? timeline?.Name;
  const tracksByLayerUuid = new Map<string, ClipAnimationTrackSchedule>();
  const skippedByCategory = new Map<string, Set<string | SqliteRow>>();

  if (timeline) {
    for (const track of collectTimelineTracks(db, timeline)) {
      const uuidHex = normalizeClipUuidHex(track.LayerUuidWithTrack);
      const kind = rowNumber(track.TrackKind);
      if (kind === 2000) {
        if (!uuidHex) continue;
        const root = await readTrackCmt(container, track);
        if (!root) continue;
        const schedule = extractCelPlacementsFromCmt(root, fps, startFrame, length);
        tracksByLayerUuid.set(uuidHex, { layerUuidHex: uuidHex, trackKind: kind, ...schedule });
        continue;
      }

      let category = specialTrackCategory(track, kind);
      if (!category) {
        const root = await readTrackCmt(container, track);
        const animatedCurve = findNode(root ?? undefined, node => node.name === 'FCurve' && nodeArray(node, 'Frame').length > 1);
        if (!animatedCurve) continue;
        category = '其他動畫軌道';
      }

      const group = skippedByCategory.get(category) ?? new Set<string | SqliteRow>();
      group.add(uuidHex ?? track);
      skippedByCategory.set(category, group);
    }
  }

  return {
    hasTimeline: timeline !== undefined,
    name: typeof name === 'string' ? name : '',
    fps,
    startFrame,
    endFrame,
    length,
    tracksByLayerUuid,
    skippedTracks: [...skippedByCategory].map(([category, group]) => `${category}（${group.size}）`),
    extraTimelineCount: Math.max(0, timelines.length - 1),
  };
}
