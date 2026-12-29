import {
  CAMERA_MAX_SCALE, CAMERA_MIN_SCALE, evaluateEasing, inflateRawSync,
  type KeyframeEasing, type SqliteReader, type SqliteRow, type SqliteValue, type TransformKeyframe,
} from '@atelier/shared';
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

export type ClipSkippedTrackItem =
  | { code: 'track_3d'; count: number }
  | { code: 'track_audio_external'; count: number; names?: string[]; startFrame?: number; endFrame?: number }
  | { code: 'track_camera'; count: number }
  | { code: 'track_other_animation'; count: number };

export interface ClipTimelineInfo {
  index: number;
  mainId: number;
  name: string;
  fps: number;
  startFrame: number;
  endFrame: number;
  length: number;
  trackCount: number;
  isPrimary: boolean;
}

export interface ClipTimelineDecodeOptions {
  timelineIndex?: number;
  timelineId?: number;
}

export interface ClipCameraTrackData {
  layerUuidHex: string | null;
  name: string;
  width?: number;
  height?: number;
  keyframes: TransformKeyframe[];
}

export interface ClipAudioTrackInfo {
  layerUuidHex: string | null;
  name: string;
  fileName?: string;
  startFrame: number;
  endFrame: number;
  durationFrames: number;
  durationSec: number;
  volume: number;
  muted: boolean;
  externalReference: true;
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
  cameraTracks: ClipCameraTrackData[];
  cameraTracksByLayerUuid: Map<string, ClipCameraTrackData>;
  audioTracks: ClipAudioTrackInfo[];
  skippedTracks: ClipSkippedTrackItem[];
  timelines: ClipTimelineInfo[];
  selectedTimelineIndex: number;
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
  async function inflate(slice: Uint8Array): Promise<Uint8Array | null> {
    const [b0, b1] = slice;
    if (slice.length < 6 || (b0 & 0x0f) !== 8 || ((b0 << 8) | b1) % 31 !== 0 || (b1 & 0x20) !== 0) return null;
    try {
      return await zlibInflate(slice);
    } catch {
      // Some native decoders reject padding after the compressed stream.
      const maxBytes = Math.min(32 * 1024 * 1024, Math.max(65536, slice.byteLength * 24));
      try {
        return inflateRawSync(slice.subarray(2, -4), maxBytes);
      } catch {
        return null;
      }
    }
  }
  if (raw.length >= 10) {
    const length = new DataView(raw.buffer, raw.byteOffset, 4).getUint32(0, true);
    const unpacked = await inflate(raw.subarray(4, 4 + length));
    if (unpacked) return unpacked;
  }
  return inflate(raw);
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

function actionClips(root: ClipCmtNode): ClipCmtNode[] {
  const general = root.name === 'General' ? root : child(root, 'General');
  return general?.children.filter(node => node.name === 'ActionNodeClip') ?? [];
}

function toTimelineFrame(time: number, rate: number, fps: number, timelineStartFrame: number): number {
  return Math.round(time * fps / (rate > 0 ? rate : 60)) - timelineStartFrame;
}

function motionFrameMapper(node: ClipCmtNode, time: ClipTiming, fps: number, timelineStartFrame: number) {
  const motion = clipTiming(child(node, 'MotionClip'), time);
  const timeRate = time.rate > 0 ? time.rate : 60;
  const animRate = nodeNumber(child(node, 'TimeInfo'), 'Rate', timeRate);
  return (frame: number) => {
    const mapped = time.start + (frame - motion.start) * (timeRate / (animRate > 0 ? animRate : timeRate));
    return toTimelineFrame(mapped, timeRate, fps, timelineStartFrame);
  };
}

export function extractCelPlacementsFromCmt(
  root: ClipCmtNode,
  fps: number,
  timelineStartFrame: number,
  timelineLength: number,
): { placements: ClipCelPlacement[]; clipCount: number; endFrame: number } {
  const clips: { node: ClipCmtNode; time: ClipTiming; start: number; end: number }[] = [];
  for (const node of actionClips(root)) {
    const time = clipTiming(child(node, 'TimeClip'), { start: 0, end: 0, rate: 60 });
    const start = Math.max(0, toTimelineFrame(time.start, time.rate, fps, timelineStartFrame));
    const end = Math.max(start, toTimelineFrame(time.end, time.rate, fps, timelineStartFrame));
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

    const toFrame = motionFrameMapper(node, time, fps, timelineStartFrame);
    const curve = findNode(child(node, 'AnimInfo'), entry => entry.name === 'FCurve' && entry.attrs.Type === 'ImageCelName');
    const frames = nodeArray(curve, 'Frame');
    const values = nodeArray(curve, 'Value');
    const tags = nodeArray(curve, 'Tag');
    // Saved files name the cel at every key; a shorter list is a table the values point into
    const tagPerKey = tags.length === frames.length;
    const keys = new Map<number, string | null>();
    for (const [index, frame] of frames.entries()) {
      if (typeof frame !== 'number' || !Number.isFinite(frame)) continue;
      const keyFrame = toFrame(frame);
      if (!Number.isFinite(keyFrame) || keyFrame >= segmentEnd) continue;
      const value = values[index];
      const tag = tagPerKey ? tags[index]
        : typeof value === 'number' && Number.isFinite(value) ? tags[Math.round(value)] : undefined;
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

type CameraChannel = 'x' | 'y' | 'scaleX' | 'scaleY' | 'rotation' | 'pivotX' | 'pivotY';
type CameraKeyframeOptions = { pivotX?: number; pivotY?: number; scale?: number };
type CameraChannelKey = { frame: number; value: number; easing: KeyframeEasing };

const cameraChannels = new Map<string, readonly CameraChannel[]>([
  ...['positionx', 'translatex', 'camerapositionx', 'movex'].map(name => [name, ['x']] as const),
  ...['positiony', 'translatey', 'camerapositiony', 'movey'].map(name => [name, ['y']] as const),
  ...['position', 'translate', 'cameraposition'].map(name => [name, ['x', 'y']] as const),
  ...['scalex', 'camerascalex'].map(name => [name, ['scaleX']] as const),
  ...['scaley', 'camerascaley'].map(name => [name, ['scaleY']] as const),
  ...['scale', 'camerascale', 'zoom', 'camerazoom'].map(name => [name, ['scaleX', 'scaleY']] as const),
  ...['rotation', 'rotate', 'rotatez', 'rotationz', 'camerarotate', 'camerarotation', 'angle']
    .map(name => [name, ['rotation']] as const),
  ...['pivotx', 'centerx'].map(name => [name, ['pivotX']] as const),
  ...['pivoty', 'centery'].map(name => [name, ['pivotY']] as const),
  ...['pivot', 'center'].map(name => [name, ['pivotX', 'pivotY']] as const),
]);

const cameraEasings: readonly KeyframeEasing[] = ['step', 'linear', 'easeInOut', 'easeIn', 'easeOut'];

function* walkCmt(node: ClipCmtNode | undefined): Generator<ClipCmtNode> {
  if (!node) return;
  yield node;
  for (const entry of node.children) yield* walkCmt(entry);
}

function cameraChannelValue(
  raw: unknown, channel: CameraChannel, type: string, unit: string | undefined, positionScale: number,
): number | undefined {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return undefined;
  if (channel === 'scaleX' || channel === 'scaleY') {
    const ratio = Math.abs(raw) / (unit === 'percent' || Math.abs(raw) > 20 ? 100 : 1);
    const scale = type.endsWith('zoom') ? 1 / ratio : ratio;
    return Math.max(CAMERA_MIN_SCALE, Math.min(CAMERA_MAX_SCALE, scale));
  }
  const value = channel === 'rotation'
    ? (unit === 'rad' || unit === 'radian' ? raw : raw * (Math.PI / 180))
    : raw * positionScale;
  return Number.isFinite(value) ? value : undefined;
}

function cameraChannelsInClip(
  node: ClipCmtNode, toFrame: (frame: number) => number, positionScale: number,
): Map<CameraChannel, Map<number, CameraChannelKey>> {
  const channels = new Map<CameraChannel, Map<number, CameraChannelKey>>();
  for (const curve of walkCmt(child(node, 'AnimInfo'))) {
    if (curve.name !== 'FCurve') continue;
    const type = curve.attrs.Type?.toLowerCase() ?? '';
    const targets = cameraChannels.get(type);
    if (!targets) continue;
    const frames = nodeArray(curve, 'Frame');
    const valueNode = child(curve, 'Value');
    const rawValue = valueNode?.value;
    const singleVector = /^(?:Float|Double)[23]$/.test(valueNode?.type ?? '');
    const values = Array.isArray(rawValue) && !singleVector ? rawValue : [rawValue];
    const interpolation = child(curve, 'Interpolation') ?? child(curve, 'Interp') ?? child(curve, 'CurveType');
    const curveEasing = curve.attrs.Interpolation ?? curve.attrs.Interp ?? curve.attrs.CurveType;
    for (const [index, sourceFrame] of frames.entries()) {
      if (typeof sourceFrame !== 'number' || !Number.isFinite(sourceFrame)) continue;
      const frame = toFrame(sourceFrame);
      if (!Number.isFinite(frame)) continue;
      const raw = values[index];
      const interp = Array.isArray(interpolation?.value) ? interpolation.value[index] : interpolation?.value;
      const easing = cameraEasings[finiteNumber(interp ?? curveEasing) ?? 1] ?? 'linear';
      for (const [component, channel] of targets.entries()) {
        const scalarScale = channel === 'scaleX' || channel === 'scaleY';
        const input = Array.isArray(raw) ? raw[component] : targets.length === 1 || scalarScale ? raw : undefined;
        const value = cameraChannelValue(input, channel, type, curve.attrs.Unit?.toLowerCase(), positionScale);
        if (value === undefined) continue;
        let keys = channels.get(channel);
        if (!keys) channels.set(channel, keys = new Map());
        keys.set(frame, { frame, value, easing });
      }
    }
  }
  return channels;
}

export function extractCameraKeyframesFromCmt(
  root: ClipCmtNode, fps: number, timelineStartFrame: number, options?: CameraKeyframeOptions,
): TransformKeyframe[] {
  const positionScale = finiteNumber(options?.scale) ?? 1;
  const clips = actionClips(root).map(node => {
    const time = clipTiming(child(node, 'TimeClip'), { start: 0, end: 0, rate: 60 });
    const start = Math.max(0, toTimelineFrame(time.start, time.rate, fps, timelineStartFrame));
    const end = toTimelineFrame(time.end, time.rate, fps, timelineStartFrame);
    return { node, time, start, end };
  }).filter(({ start, end }) => Number.isFinite(start) && Number.isFinite(end) && end > start)
    .sort((a, b) => a.start - b.start);

  const keyframes: TransformKeyframe[] = [];
  const pivotX = finiteNumber(options?.pivotX) ?? 0;
  const pivotY = finiteNumber(options?.pivotY) ?? 0;
  for (const [index, { node, time, start, end }] of clips.entries()) {
    const segmentEnd = Math.min(end, clips[index + 1]?.start ?? end);
    if (segmentEnd <= start) continue;
    const channels = cameraChannelsInClip(node, motionFrameMapper(node, time, fps, timelineStartFrame), positionScale);
    const sortedChannels = [...channels].map(([channel, keys]) => ({
      channel, keys: [...keys.values()].sort((a, b) => a.frame - b.frame), index: 0,
    }));
    const frames = new Set<number>();
    for (const { keys } of sortedChannels) {
      for (const key of keys) {
        if (key.frame < segmentEnd) frames.add(Math.max(start, key.frame));
      }
      // Keep the final visible sample when a motion curve extends beyond the clip.
      if (keys[0].frame < segmentEnd && keys[keys.length - 1].frame >= segmentEnd) frames.add(segmentEnd - 1);
    }
    for (const frame of [...frames].sort((a, b) => a - b)) {
      const key: TransformKeyframe = {
        frame, x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, easing: 'linear',
        pivotX, pivotY,
      };
      for (const entry of sortedChannels) {
        while (entry.index + 1 < entry.keys.length && entry.keys[entry.index + 1].frame <= frame) entry.index++;
        const current = entry.keys[entry.index];
        const next = entry.keys[entry.index + 1];
        key[entry.channel] = current.value;
        if (current.frame < frame && next) {
          const t = evaluateEasing((frame - current.frame) / (next.frame - current.frame), current.easing);
          const value = current.value * (1 - t) + next.value * t;
          if (Number.isFinite(value)) key[entry.channel] = value;
        }
        if (current.frame === frame && key.easing === 'linear') key.easing = current.easing;
      }
      keyframes.push(key);
    }
  }
  return keyframes;
}

function finiteNumber(value: unknown): number | undefined {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return undefined;
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

function rowNumber(value: SqliteValue | undefined): number {
  return finiteNumber(value) ?? 0;
}

function rowId(row: SqliteRow): number {
  return rowNumber(row.MainId ?? row._rowid);
}

function collectTimelineTracks(
  timeline: SqliteRow, indexed: ReadonlyMap<number, SqliteRow>, ownedTracks: readonly SqliteRow[],
): Set<SqliteRow> {
  const selected = new Set<SqliteRow>();
  let index = rowNumber(timeline.FirstTrack);
  while (index > 0) {
    const track = indexed.get(index);
    if (!track || selected.has(track)) break;
    selected.add(track);
    index = rowNumber(track.TrackNextIndex);
  }

  for (const track of ownedTracks) selected.add(track);
  return selected;
}

function orderTimelineRows(rows: SqliteRow[]): SqliteRow[] {
  const byId = new Map(rows.map(row => [rowId(row), row]));
  const links = new Map<SqliteRow, SqliteRow>();
  for (const row of rows) {
    const nextId = rowNumber(row.NextTimeLine);
    const next = nextId > 0 ? byId.get(nextId) : undefined;
    if (next) links.set(row, next);
  }
  const linked = new Set(links.values());
  const ordered = new Set<SqliteRow>();
  function follow(head: SqliteRow): void {
    for (let row: SqliteRow | undefined = head; row && !ordered.has(row); row = links.get(row)) {
      ordered.add(row);
    }
  }
  for (const row of links.keys()) {
    if (!linked.has(row)) follow(row);
  }
  for (const row of rows) follow(row);
  return [...ordered];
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

type SpecialTrackCode = ClipSkippedTrackItem['code'];

function specialTrackCategory(track: SqliteRow, kind: number): SpecialTrackCode | undefined {
  if (kind >= 4000) return 'track_audio_external';
  if (kind >= 3000) return 'track_3d';

  const labels = [track.TrackType, track.TrackTypeName, track.TrackName]
    .filter((label): label is string => typeof label === 'string').join(' ');
  if (/\b(?:audio|sound)(?:\b|track)|音訊|音频|オーディオ|サウンド/i.test(labels)) return 'track_audio_external';
  if (/camera|攝影機|摄影机|摄像机|相機|相机|カメラ/i.test(labels)) return 'track_camera';
  return undefined;
}

function flagIsSet(value: unknown): boolean {
  if (typeof value === 'string') return !/^(?:0+(?:\.0+)?|false|no|off)?$/i.test(value.trim());
  return typeof value === 'number' ? Number.isFinite(value) && value !== 0 : value === true;
}

function cmtField(root: ClipCmtNode | null, name: string): unknown {
  for (const node of walkCmt(root ?? undefined)) {
    if (node.name === name && node.value != null && node.value !== '') return node.value;
    if (node.attrs[name]) return node.attrs[name];
  }
  return undefined;
}

function safeAudioName(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const basename = value.trim().split(/[/\\]/).at(-1) ?? '';
  const name = basename.replace(/^[a-z]:/i, '').replace(/[\p{Cc}\p{Cf}:*?"<>|]/gu, '')
    .trim().replace(/\.+$/g, '').trim().slice(0, 160).replace(/[\uD800-\uDBFF]$/, '');
  return name || undefined;
}

function trackLayerUuid(track: SqliteRow): string | null {
  return normalizeClipUuidHex(track.LayerUuidWithTrack) ?? normalizeClipUuidHex(track.LayerUuid);
}

export function extractAudioTrackInfoFromCmt(
  root: ClipCmtNode | null, track: SqliteRow, fps: number, timelineStartFrame: number, timelineLength: number,
): ClipAudioTrackInfo {
  const lastFrame = Math.max(0, timelineLength - 1);
  const clampFrame = (frame: number) => Math.min(lastFrame, Math.max(0, frame));
  let firstClipFrame = Infinity;
  let lastClipFrame = -Infinity;
  for (const clip of root ? actionClips(root) : []) {
    const time = clipTiming(child(clip, 'TimeClip'), { start: 0, end: 0, rate: 60 });
    if (time.end <= time.start) continue;
    const start = toTimelineFrame(time.start, time.rate, fps, timelineStartFrame);
    const end = toTimelineFrame(time.end, time.rate, fps, timelineStartFrame) - 1;
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < 0 || start > lastFrame) continue;
    firstClipFrame = Math.min(firstClipFrame, start);
    lastClipFrame = Math.max(lastClipFrame, start, end);
  }
  const trackStart = finiteNumber(track.StartFrame);
  const trackEnd = finiteNumber(track.EndFrame);
  const startFrame = clampFrame(Number.isFinite(firstClipFrame) ? firstClipFrame
    : trackStart === undefined ? 0 : Math.round(trackStart) - timelineStartFrame);
  const endFrame = Math.max(startFrame, clampFrame(Number.isFinite(lastClipFrame) ? lastClipFrame
    : trackEnd === undefined ? lastFrame : Math.round(trackEnd) - timelineStartFrame));
  const durationFrames = endFrame - startFrame + 1;
  const referenceFields = ['FilePath', 'FileName', 'AudioPath', 'SoundName', 'ClipName', 'TrackName'];
  let fileName: string | undefined;
  for (const field of referenceFields) {
    fileName = safeAudioName(cmtField(root, field)) ?? safeAudioName(track[field]);
    if (fileName) break;
  }
  const name = safeAudioName(track.TrackName) ?? safeAudioName(cmtField(root, 'TrackName')) ?? fileName ?? 'Audio';
  const volume = finiteNumber(cmtField(root, 'Volume')) ?? finiteNumber(track.Volume) ?? 1;
  return {
    layerUuidHex: trackLayerUuid(track), name, fileName, startFrame, endFrame, durationFrames, durationSec: durationFrames / fps,
    volume: Math.min(1, Math.max(0, volume)),
    muted: flagIsSet(cmtField(root, 'Mute') ?? track.Mute),
    externalReference: true,
  };
}

function cameraDimension(root: ClipCmtNode, track: SqliteRow, axis: 'Width' | 'Height'): number | undefined {
  for (const field of ['Camera' + axis, 'Frame' + axis, axis]) {
    const value = finiteNumber(cmtField(root, field)) ?? finiteNumber(track[field]);
    if (value !== undefined && value > 0) return value;
  }
  return undefined;
}

export async function decodeClipTimelines(
  db: SqliteReader, container: ClipContainer, options?: ClipTimelineDecodeOptions, cameraDefaults?: CameraKeyframeOptions,
): Promise<ClipTimelineDecodeResult> {
  const rows = orderTimelineRows(db.readTable('TimeLine', Number.MAX_SAFE_INTEGER));
  const tracks = db.readTable('Track', Number.MAX_SAFE_INTEGER);
  const indexed = new Map(tracks.map(track => [rowId(track), track]));
  const tracksByTimeline = new Map<number, SqliteRow[]>();
  for (const track of tracks) {
    const id = finiteNumber(track.ItemId);
    if (id === undefined) continue;
    let ownedTracks = tracksByTimeline.get(id);
    if (!ownedTracks) tracksByTimeline.set(id, ownedTracks = []);
    ownedTracks.push(track);
  }
  const records = rows.map((row, index) => {
    const mainId = rowId(row);
    const trackRows = collectTimelineTracks(row, indexed, tracksByTimeline.get(mainId) ?? []);
    const fps = Math.min(120, Math.max(1, Math.round(rowNumber(row.FrameRate) || 24)));
    const startFrame = Math.max(0, Math.round(rowNumber(row.StartFrame)));
    const endFrame = Math.max(startFrame + 1, Math.round(rowNumber(row.EndFrame) || 24));
    const name = row.TimeLineName ?? row.TimelineName ?? row.Name;
    const info: ClipTimelineInfo = {
      index, mainId, name: typeof name === 'string' ? name : '', fps, startFrame, endFrame,
      length: Math.max(1, endFrame - startFrame), trackCount: trackRows.size, isPrimary: false,
    };
    return { row, info, trackRows };
  });
  const currentIndex = records.findIndex(({ row }) => [row.CurrentTimeLine, row.IsCurrent, row.Selected].some(flagIsSet));
  const firstWithTracks = records.findIndex(({ info }) => info.trackCount > 0);
  const primaryIndex = currentIndex >= 0 ? currentIndex : Math.max(0, firstWithTracks);
  if (records[primaryIndex]) records[primaryIndex].info.isPrimary = true;
  const requestedIdIndex = records.findIndex(({ info }) => info.mainId === options?.timelineId);
  const requestedIndex = options?.timelineIndex ?? -1;
  const selectedTimelineIndex = requestedIdIndex >= 0 ? requestedIdIndex
    : Number.isInteger(requestedIndex) && records[requestedIndex] ? requestedIndex : primaryIndex;
  const selected = records[selectedTimelineIndex];
  const { name, fps, startFrame, endFrame, length } = selected?.info
    ?? { name: '', fps: 24, startFrame: 0, endFrame: 24, length: 24 };
  const tracksByLayerUuid = new Map<string, ClipAnimationTrackSchedule>();
  const cameraTracks: ClipCameraTrackData[] = [];
  const cameraTracksByLayerUuid = new Map<string, ClipCameraTrackData>();
  const audioTracksByIdentity = new Map<string | SqliteRow, ClipAudioTrackInfo>();
  const skippedByCategory = new Map<SpecialTrackCode, Set<string | SqliteRow>>();

  if (selected) {
    for (const track of selected.trackRows) {
      const uuidHex = trackLayerUuid(track);
      const kind = rowNumber(track.TrackKind);
      if (kind === 2000) {
        if (!uuidHex) continue;
        const root = await readTrackCmt(container, track);
        if (!root) {
          tracksByLayerUuid.set(uuidHex, { layerUuidHex: uuidHex, trackKind: kind, placements: [], clipCount: 0, endFrame: 0 });
          continue;
        }
        const schedule = extractCelPlacementsFromCmt(root, fps, startFrame, length);
        tracksByLayerUuid.set(uuidHex, { layerUuidHex: uuidHex, trackKind: kind, ...schedule });
        continue;
      }

      let category = specialTrackCategory(track, kind);
      const root = category === 'track_3d' ? null : await readTrackCmt(container, track);
      if (category === 'track_audio_external') {
        const identity = uuidHex ?? track;
        if (!audioTracksByIdentity.has(identity)) {
          audioTracksByIdentity.set(identity, extractAudioTrackInfoFromCmt(root, track, fps, startFrame, length));
        }
      } else if (root && category !== 'track_3d') {
        const named = category === 'track_camera';
        const staticKind = kind === 1000 || kind === 2001 || kind === 2003;
        const keyframes = named || !staticKind
          ? extractCameraKeyframesFromCmt(root, fps, startFrame, cameraDefaults).filter(key => key.frame < length)
          : [];
        if (keyframes.length > 0) {
          if (uuidHex && cameraTracksByLayerUuid.has(uuidHex)) continue;
          const camera: ClipCameraTrackData = {
            layerUuidHex: uuidHex,
            name: typeof track.TrackName === 'string' && track.TrackName.trim() ? track.TrackName.trim() : '2D Camera',
            width: cameraDimension(root, track, 'Width'),
            height: cameraDimension(root, track, 'Height'),
            keyframes,
          };
          cameraTracks.push(camera);
          if (uuidHex) cameraTracksByLayerUuid.set(uuidHex, camera);
          continue;
        }
      }
      if (!category) {
        const animatedCurve = findNode(root ?? undefined, node => node.name === 'FCurve' && nodeArray(node, 'Frame').length > 1);
        if (!animatedCurve) continue;
        category = 'track_other_animation';
      }

      const group = skippedByCategory.get(category) ?? new Set<string | SqliteRow>();
      group.add(uuidHex ?? track);
      skippedByCategory.set(category, group);
    }
  }

  const audioTracks = [...audioTracksByIdentity.values()];
  const skippedTracks = [...skippedByCategory].map(([code, group]): ClipSkippedTrackItem => {
    if (code !== 'track_audio_external') return { code, count: group.size };
    const names = [...new Set(audioTracks.map(audio => audio.fileName ?? audio.name))];
    let startFrame = length - 1;
    let endFrame = 0;
    for (const audio of audioTracks) {
      startFrame = Math.min(startFrame, audio.startFrame);
      endFrame = Math.max(endFrame, audio.endFrame);
    }
    return { code, count: group.size, names, startFrame, endFrame };
  });
  return {
    hasTimeline: selected !== undefined,
    name,
    fps,
    startFrame,
    endFrame,
    length,
    tracksByLayerUuid,
    cameraTracks,
    cameraTracksByLayerUuid,
    audioTracks,
    skippedTracks,
    timelines: records.map(({ info }) => info),
    selectedTimelineIndex,
    extraTimelineCount: Math.max(0, records.length - 1),
  };
}
