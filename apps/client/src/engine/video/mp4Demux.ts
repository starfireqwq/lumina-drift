/**
 * Where the pictures of an MP4 / MOV file are: enough of the format to hand single pictures to a
 * VideoDecoder. Only the index is read, never the whole file. null = something this cannot read (the
 * caller falls back to a video element).
 */
export interface Mp4Sample {
  offset: number;
  size: number;
  /** Seconds, on the clock a player shows */
  time: number;
  key: boolean;
}

export interface Mp4Video {
  codec: string;
  description?: Uint8Array;
  /** How its colours are to be read; a decoder does not look this up itself */
  colorSpace?: VideoColorSpaceInit;
  /** As stored; `rotation` says how it is to be shown */
  codedWidth: number;
  codedHeight: number;
  /** Quarter turns clockwise */
  rotation: 0 | 1 | 2 | 3;
  duration: number;
  fps: number;
  /** In the order they are decoded */
  samples: Mp4Sample[];
  hasAudio: boolean;
}

/** An index bigger than this belongs to a file hours long */
const MAX_INDEX_BYTES = 64 * 1024 * 1024;
const MAX_SAMPLES = 1_000_000;

type Box = { type: string; start: number; end: number };

const typeAt = (view: DataView, at: number) => String.fromCharCode(view.getUint8(at), view.getUint8(at + 1), view.getUint8(at + 2), view.getUint8(at + 3));

function boxesIn(view: DataView, start: number, end: number): Box[] {
  const out: Box[] = [];
  let at = start;
  while (at + 8 <= end) {
    let size = view.getUint32(at), head = 8;
    if (size === 1 && at + 16 <= end) {
      size = Number(view.getBigUint64(at + 8));
      head = 16;
    } else if (size === 0) size = end - at;
    if (size < head || at + size > end) break;
    out.push({ type: typeAt(view, at + 4), start: at + head, end: at + size });
    at += size;
  }
  return out;
}

const find = (view: DataView, box: Box | undefined, ...path: string[]): Box | undefined => {
  let now = box;
  for (const type of path) {
    if (!now) return undefined;
    now = boxesIn(view, now.start, now.end).find((b) => b.type === type);
  }
  return now;
};

/** The index box ('moov') of the file, wherever it is */
async function readIndex(file: Blob): Promise<DataView | null> {
  let at = 0;
  for (let i = 0; i < 4096 && at + 8 <= file.size; i++) {
    const head = new DataView(await file.slice(at, at + 16).arrayBuffer());
    if (head.byteLength < 8) return null;
    let size = head.getUint32(0);
    const type = typeAt(head, 4);
    if (i === 0 && !/^(ftyp|moov|mdat|free|skip|wide|pnot)$/.test(type)) return null;
    if (size === 1 && head.byteLength >= 16) size = Number(head.getBigUint64(8));
    else if (size === 0) size = file.size - at;
    if (size < 8) return null;
    if (type === 'moov') return size <= MAX_INDEX_BYTES ? new DataView(await file.slice(at, at + size).arrayBuffer()) : null;
    at += size;
  }
  return null;
}

const hex = (n: number) => n.toString(16).padStart(2, '0');
const two = (n: number) => String(n).padStart(2, '0');

/** The codec string and what a decoder needs besides the pictures */
function codecOf(view: DataView, entry: Box): { codec: string; description?: Uint8Array } | null {
  // A video sample entry has 78 bytes before the boxes in it
  const inner = boxesIn(view, entry.start + 78, entry.end);
  const bytes = (b: Box) => new Uint8Array(view.buffer.slice(view.byteOffset + b.start, view.byteOffset + b.end));
  const config = (type: string) => {
    const b = inner.find((x) => x.type === type);
    return b && b.end - b.start >= 4 ? bytes(b) : null;
  };
  if (entry.type === 'avc1' || entry.type === 'avc3') {
    const c = config('avcC');
    return c && { codec: `${entry.type}.${hex(c[1])}${hex(c[2])}${hex(c[3])}`, description: c };
  }
  if (entry.type === 'hvc1' || entry.type === 'hev1') {
    const c = config('hvcC');
    if (!c || c.length < 13) return null;
    const flags = new DataView(c.buffer).getUint32(2);
    let reversed = 0;
    for (let i = 0; i < 32; i++) if (flags & (1 << i)) reversed |= 1 << (31 - i);
    const limits = [...c.slice(6, 12)];
    while (limits.length && !limits[limits.length - 1]) limits.pop();
    const profile = `${['', 'A', 'B', 'C'][c[1] >> 6]}${c[1] & 31}`;
    return {
      codec: [entry.type, profile, (reversed >>> 0).toString(16), `${c[1] & 32 ? 'H' : 'L'}${c[12]}`, ...limits.map((v) => v.toString(16))].join('.'),
      description: c,
    };
  }
  if (entry.type === 'vp09') {
    const c = config('vpcC');
    return c && c.length >= 7 ? { codec: `vp09.${two(c[4])}.${two(c[5])}.${two(c[6] >> 4)}` } : null;
  }
  if (entry.type === 'av01') {
    const c = config('av1C');
    if (!c) return null;
    const profile = c[1] >> 5, level = c[1] & 31, tier = c[2] >> 7;
    const depth = c[2] & 64 ? (profile === 2 && c[2] & 32 ? 12 : 10) : 8;
    return { codec: `av01.${profile}.${two(level)}${tier ? 'H' : 'M'}.${two(depth)}`, description: c };
  }
  return null;
}

const PRIMARIES: Record<number, string> = { 1: 'bt709', 5: 'bt470bg', 6: 'smpte170m', 9: 'bt2020', 12: 'smpte432' };
const TRANSFERS: Record<number, string> = { 1: 'bt709', 6: 'smpte170m', 8: 'linear', 13: 'iec61966-2-1', 14: 'bt709', 15: 'bt709', 16: 'pq', 18: 'hlg' };
const MATRICES: Record<number, string> = { 0: 'rgb', 1: 'bt709', 5: 'bt470bg', 6: 'smpte170m', 9: 'bt2020-ncl' };

/** What the file says; a small H.264 / H.265 video that says nothing uses the older standard, as players assume */
function colorOf(view: DataView, entry: Box, width: number, height: number): VideoColorSpaceInit | undefined {
  const colr = boxesIn(view, entry.start + 78, entry.end).find((b) => b.type === 'colr');
  if (colr && typeAt(view, colr.start) === 'nclx' && colr.end - colr.start >= 11) {
    const [p, t, m] = [4, 6, 8].map((o) => view.getUint16(colr.start + o));
    if (PRIMARIES[p] && TRANSFERS[t] && MATRICES[m]) {
      return { primaries: PRIMARIES[p], transfer: TRANSFERS[t], matrix: MATRICES[m], fullRange: Boolean(view.getUint8(colr.start + 10) & 128) } as VideoColorSpaceInit;
    }
  }
  return /^(avc|hvc|hev)/.test(entry.type) && Math.min(width, height) < 720 && Math.max(width, height) < 1280
    ? { primaries: 'smpte170m', transfer: 'smpte170m', matrix: 'smpte170m', fullRange: false } : undefined;
}

function rotationOf(view: DataView, tkhd: Box): Mp4Video['rotation'] | null {
  const at = tkhd.start + (view.getUint8(tkhd.start) === 1 ? 52 : 40);
  if (at + 20 > tkhd.end) return 0;
  const [a, b, c, d] = [0, 4, 12, 16].map((o) => Math.round(view.getInt32(at + o) / 65536));
  if (a === 1 && b === 0 && c === 0 && d === 1) return 0;
  if (a === 0 && b === 1 && c === -1 && d === 0) return 1;
  if (a === -1 && b === 0 && c === 0 && d === -1) return 2;
  if (a === 0 && b === -1 && c === 1 && d === 0) return 3;
  return a === 0 && b === 0 && c === 0 && d === 0 ? 0 : null; // mirrored: leave it to the browser
}

const readWith = async <T>(file: Blob, parse: (view: DataView, fileSize: number) => T | null): Promise<T | null> => {
  const view = await readIndex(file).catch(() => null);
  if (!view) return null;
  try {
    return parse(view, file.size);
  } catch {
    return null; // cut off or damaged
  }
};

export const readMp4Video = (file: Blob): Promise<Mp4Video | null> => readWith(file, parseVideo);

export interface Mp4Sound {
  /** AudioSpecificConfig */
  config: Uint8Array;
  sampleRate: number;
  channels: number;
  duration: number;
  /** In playing order */
  samples: Mp4Sample[];
}

/** The AAC sound of the file; null = none, or in another format */
export const readMp4Sound = (file: Blob): Promise<Mp4Sound | null> => readWith(file, parseSound);

function tracksOf(view: DataView): { trak: Box; kind: string }[] | null {
  const moov = boxesIn(view, 0, view.byteLength)[0];
  const inMoov = boxesIn(view, moov.start, moov.end);
  // In pieces (a live recording): the index is spread over the file
  if (inMoov.some((b) => b.type === 'mvex')) return null;
  return inMoov.filter((b) => b.type === 'trak').map((trak) => {
    const hdlr = find(view, trak, 'mdia', 'hdlr');
    return { trak, kind: hdlr ? typeAt(view, hdlr.start + 8) : '' };
  });
}

/** Where the samples of a track are and when they are played; null = something unusual */
function samplesOf(view: DataView, trak: Box, fileSize: number): { entry: Box; samples: Mp4Sample[]; length: number; timescale: number } | null {
  const mdhd = find(view, trak, 'mdia', 'mdhd');
  const stbl = find(view, trak, 'mdia', 'minf', 'stbl');
  if (!mdhd || !stbl) return null;
  const long = view.getUint8(mdhd.start) === 1;
  const timescale = view.getUint32(mdhd.start + (long ? 20 : 12));
  if (!timescale) return null;

  const table = (type: string) => find(view, stbl, type);
  const stsd = table('stsd'), stts = table('stts'), stsc = table('stsc'), stsz = table('stsz');
  const stco = table('stco'), co64 = table('co64'), ctts = table('ctts'), stss = table('stss');
  if (!stsd || !stts || !stsc || !stsz || !(stco || co64)) return null;
  const entries = boxesIn(view, stsd.start + 8, stsd.end);
  if (entries.length !== 1) return null; // the format changes half way

  const count = view.getUint32(stsz.start + 8), same = view.getUint32(stsz.start + 4);
  if (!count || count > MAX_SAMPLES) return null;
  const sizeAt = (i: number) => same || view.getUint32(stsz.start + 12 + i * 4);

  const ticks = new Float64Array(count);
  let i = 0, clock = 0;
  for (let e = 0, n = view.getUint32(stts.start + 4); e < n && i < count; e++) {
    const run = view.getUint32(stts.start + 8 + e * 8), step = view.getUint32(stts.start + 12 + e * 8);
    for (let k = 0; k < run && i < count; k++) {
      ticks[i++] = clock;
      clock += step;
    }
  }
  if (i < count) return null;
  if (ctts) {
    i = 0;
    for (let e = 0, n = view.getUint32(ctts.start + 4); e < n && i < count; e++) {
      const run = view.getUint32(ctts.start + 8 + e * 8), shift = view.getInt32(ctts.start + 12 + e * 8);
      for (let k = 0; k < run && i < count; k++) ticks[i++] += shift;
    }
  }
  // An edit list that starts inside the track: players begin there
  let from = 0;
  const elst = find(view, trak, 'edts', 'elst');
  if (elst) {
    const wide = view.getUint8(elst.start) === 1, n = view.getUint32(elst.start + 4);
    const media: number[] = [];
    for (let e = 0; e < n; e++) {
      const at = elst.start + 8 + e * (wide ? 20 : 12);
      const start = wide ? Number(view.getBigInt64(at + 8)) : view.getInt32(at + 4);
      if (start >= 0) media.push(start);
    }
    if (media.length > 1) return null; // cut together from several places
    if (media.length) from = media[0];
  }

  const keys = stss ? new Set(Array.from({ length: view.getUint32(stss.start + 4) }, (_, k) => view.getUint32(stss.start + 8 + k * 4) - 1)) : null;
  const chunks = view.getUint32((stco ?? co64)!.start + 4);
  const chunkAt = (c: number) => (stco ? view.getUint32(stco.start + 8 + c * 4) : Number(view.getBigUint64(co64!.start + 8 + c * 8)));
  const runs = view.getUint32(stsc.start + 4);
  const samples: Mp4Sample[] = [];
  let run = 0;
  for (let c = 0; c < chunks && samples.length < count; c++) {
    while (run + 1 < runs && view.getUint32(stsc.start + 8 + (run + 1) * 12) <= c + 1) run++;
    let offset = chunkAt(c);
    for (let k = view.getUint32(stsc.start + 12 + run * 12); k > 0 && samples.length < count; k--) {
      const at = samples.length, size = sizeAt(at);
      if (offset + size > fileSize) return null;
      samples.push({ offset, size, time: (ticks[at] - from) / timescale, key: keys ? keys.has(at) : true });
      offset += size;
    }
  }
  return samples.length === count ? { entry: entries[0], samples, length: clock / timescale, timescale } : null;
}

const endOf = (samples: readonly Mp4Sample[], length: number) => {
  let last = 0;
  for (const { time } of samples) if (time > last) last = time;
  return last + length / samples.length;
};

function parseVideo(view: DataView, fileSize: number): Mp4Video | null {
  const tracks = tracksOf(view);
  const trak = tracks?.find(({ kind }) => kind === 'vide')?.trak;
  const tkhd = find(view, trak, 'tkhd');
  if (!tracks || !trak || !tkhd) return null;
  const rotation = rotationOf(view, tkhd);
  const found = samplesOf(view, trak, fileSize);
  if (rotation === null || !found || !found.samples[0].key) return null;
  const { entry, samples, length } = found;
  const codec = codecOf(view, entry);
  if (!codec) return null;
  const codedWidth = view.getUint16(entry.start + 24), codedHeight = view.getUint16(entry.start + 26);
  const colorSpace = colorOf(view, entry, codedWidth, codedHeight);
  return {
    ...codec, ...(colorSpace && { colorSpace }), rotation, codedWidth, codedHeight,
    duration: endOf(samples, length),
    fps: samples.length > 1 ? Math.round(samples.length / length * 1000) / 1000 : 0,
    samples, hasAudio: tracks.some(({ kind }) => kind === 'soun'),
  };
}

const RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];

function parseSound(view: DataView, fileSize: number): Mp4Sound | null {
  const trak = tracksOf(view)?.find(({ kind }) => kind === 'soun')?.trak;
  const found = trak && samplesOf(view, trak, fileSize);
  if (!found || found.entry.type !== 'mp4a') return null;
  const { entry, samples, length } = found;
  // MOV files may have more fields before the boxes
  const version = view.getUint16(entry.start + 8);
  let esds = boxesIn(view, entry.start + 28 + (version === 1 ? 16 : version === 2 ? 36 : 0), entry.end).find((b) => b.type === 'esds' || b.type === 'wave');
  if (esds?.type === 'wave') esds = boxesIn(view, esds.start, esds.end).find((b) => b.type === 'esds');
  if (!esds) return null;
  // Descriptors: a tag, a length in 7-bit steps, the content. The config is tag 5, inside 4, inside 3
  let at = esds.start + 4;
  while (at < esds.end) {
    const tag = view.getUint8(at++);
    let size = 0, byte: number;
    do {
      byte = view.getUint8(at++);
      size = size << 7 | byte & 127;
    } while (byte & 128);
    if (tag === 3) at += 3;
    else if (tag === 4) {
      if (view.getUint8(at) !== 0x40) return null; // MP3 or something else
      at += 13;
    } else if (tag === 5) {
      const config = new Uint8Array(view.buffer.slice(view.byteOffset + at, view.byteOffset + at + size));
      const rate = RATES[(config[0] & 7) << 1 | config[1] >> 7];
      const channels = config[1] >> 3 & 15;
      return config[0] >> 3 === 2 && rate && channels ? { config, sampleRate: rate, channels, duration: endOf(samples, length), samples } : null;
    } else at += size;
  }
  return null;
}
