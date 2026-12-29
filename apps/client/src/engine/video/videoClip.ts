/**
 * Single pictures of a video file, exact to the frame. MP4 / MOV go through a VideoDecoder (every picture
 * can be asked for by its time, and the next ones are decoded ahead); other files through a video element.
 */
import { readMp4Video, type Mp4Sample, type Mp4Video } from './mp4Demux';

export interface VideoPicture {
  image: CanvasImageSource;
  width: number;
  height: number;
  /** Quarter turns clockwise to show it upright */
  rotation: 0 | 1 | 2 | 3;
}

export interface VideoInfo {
  width: number;
  height: number;
  duration: number;
  /** 0 = not known */
  fps: number;
  hasAudio: boolean;
}

interface Reader {
  /** Which picture of the file is shown at this time */
  indexAt(time: number): number;
  /** The picture, if it is decoded; it may be closed once another time is asked for */
  peek(index: number): VideoPicture | null;
  /** The nearest decoded one before it */
  nearest(index: number): VideoPicture | null;
  /** Decodes this one next, and `ahead` after it */
  want(index: number, ahead: number): void;
  destroy(): void;
}

/** Pictures kept decoded: a hardware decoder stops when too many of its pictures are held */
const KEEP = 6;
const QUEUE = 6;
/** Pictures that came out too early are held this much longer, instead of being decoded twice */
const EARLY = 4;
/** A decoder that says nothing for this long waits for more to read */
const GIVE_MS = 40;
const READ_BYTES = 4 * 1024 * 1024;

class DecodedReader implements Reader {
  /** Samples in the order they are shown, and where each decoded one goes in that order */
  private readonly shown: Mp4Sample[];
  private readonly shownAt: number[];
  private readonly decodeAt: number[];
  private decoder: VideoDecoder | null = null;
  private pictures = new Map<number, VideoFrame>();
  private block: { start: number; bytes: Uint8Array } | null = null;
  private target = -1;
  private ahead = 0;
  /** Next sample (in decoding order) to hand to the decoder; -1 = has to start at a key picture */
  private next = -1;
  /** The last picture (as shown) the decoder gave out since it started: they come in that order */
  private given = -1;
  private pumping = false;
  private again = false;
  private closed = false;
  /** How many samples past a picture this decoder wants to see before it gives the picture out (found out as it goes) */
  private extra = 0;
  private gave: (() => void) | null = null;

  constructor(private file: Blob, private video: Mp4Video, private onPicture: () => void, private onFail: (error: unknown) => void) {
    const order = video.samples.map((_, i) => i).sort((a, b) => video.samples[a].time - video.samples[b].time || a - b);
    this.shown = order.map((i) => video.samples[i]);
    this.decodeAt = order;
    this.shownAt = new Array(order.length);
    order.forEach((sample, index) => { this.shownAt[sample] = index; });
  }

  indexAt(time: number): number {
    let low = 0, high = this.shown.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (this.shown[middle].time <= time + 1e-6) low = middle;
      else high = middle - 1;
    }
    return low;
  }

  peek(index: number): VideoPicture | null {
    const frame = this.pictures.get(index);
    return frame ? { image: frame, width: frame.displayWidth, height: frame.displayHeight, rotation: this.video.rotation } : null;
  }

  nearest(index: number): VideoPicture | null {
    let best = -1;
    for (const at of this.pictures.keys()) if (at <= index && at > best) best = at;
    return best < 0 ? null : this.peek(best);
  }

  want(index: number, ahead: number): void {
    if (this.closed) return;
    this.target = index;
    this.ahead = Math.min(KEEP - 2, Math.max(0, ahead));
    this.tidy();
    if (this.pumping) this.again = true;
    else void this.pump();
  }

  /** One picture before the wanted one stays (stepping back and forth), and the ones after it */
  private tidy(): void {
    for (const [at, frame] of this.pictures) {
      if (at >= this.target - 1 && at < this.target + KEEP + EARLY) continue;
      frame.close();
      this.pictures.delete(at);
    }
  }

  private start(): VideoDecoder {
    this.given = -1;
    if (this.decoder && this.decoder.state !== 'closed') {
      this.decoder.reset();
      this.decoder.configure(configOf(this.video));
      return this.decoder;
    }
    const decoder: VideoDecoder = new VideoDecoder({
      output: (frame) => {
        const at = frame.timestamp;
        this.given = Math.max(this.given, at);
        this.gave?.();
        // Handed out too early, so it has to be decoded once more later: feed less
        if (decoder === this.decoder && this.extra > 0 && at >= this.target + KEEP) this.extra--;
        if (this.closed || decoder !== this.decoder || at < this.target - 1 || at >= this.target + KEEP + EARLY || this.pictures.has(at)) {
          frame.close();
          return;
        }
        this.pictures.set(at, frame);
        if (at >= this.target) this.onPicture();
      },
      error: (error) => {
        if (this.closed || decoder !== this.decoder) return;
        this.decoder = null;
        this.onFail(error);
      },
    });
    decoder.configure(configOf(this.video));
    this.decoder = decoder;
    return decoder;
  }

  private async bytes({ offset, size }: Mp4Sample): Promise<Uint8Array> {
    let block = this.block;
    if (!block || offset < block.start || offset + size > block.start + block.bytes.length) {
      const bytes = new Uint8Array(await this.file.slice(offset, offset + Math.max(size, READ_BYTES)).arrayBuffer());
      block = this.block = { start: offset, bytes };
    }
    return block.bytes.subarray(offset - block.start, offset - block.start + size);
  }

  /** The next picture asked for that is not there; -1 = all there */
  private missing(): number {
    for (let at = this.target; at <= Math.min(this.shown.length - 1, this.target + this.ahead); at++) if (!this.pictures.has(at)) return at;
    return -1;
  }

  private async pump(): Promise<void> {
    this.pumping = true;
    try {
      let flushes = 0;
      while (!this.closed) {
        this.again = false;
        const goal = this.missing();
        if (goal < 0) return;
        const sample = this.decodeAt[goal];
        // Only as far as needed: pictures nobody can keep yet would have to be decoded again
        let last = sample;
        for (let at = goal + 1; at <= Math.min(this.shown.length - 1, this.target + this.ahead); at++) last = Math.max(last, this.decodeAt[at]);
        let key = sample;
        while (key > 0 && !this.video.samples[key].key) key--;
        // Start over when it was given out and let go already; a key picture further on is a shortcut
        if (!this.decoder || this.next < 0 || goal <= this.given) {
          this.start();
          this.next = key;
        } else if (key > this.next) this.next = key;
        const decoder = this.decoder!;
        // The decoder gives a picture out once it has seen a few of the ones after it
        while (!this.closed && !this.again && decoder === this.decoder && this.next < this.video.samples.length &&
          decoder.decodeQueueSize < QUEUE && this.missing() >= 0 && this.next <= last + this.extra) {
          const at = this.next, one = this.video.samples[at];
          const data = await this.bytes(one);
          if (this.closed || decoder !== this.decoder) break;
          decoder.decode(new EncodedVideoChunk({ type: one.key ? 'key' : 'delta', timestamp: this.shownAt[at], data }));
          this.next = at + 1;
        }
        if (this.closed || this.missing() < 0) return;
        if (this.again) continue;
        const before = this.missing();
        if (decoder.decodeQueueSize >= QUEUE) await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 100);
          decoder.addEventListener('dequeue', () => { clearTimeout(timer); resolve(); }, { once: true });
        });
        else if (this.next >= this.video.samples.length || this.extra >= QUEUE * 3) {
          // Everything it needs was handed over: make it give out what it holds back
          if (++flushes > 3) throw new Error('The decoder gave no picture');
          await decoder.flush();
          this.next = -1;
        } else {
          const came = await new Promise<boolean>((resolve) => {
            const timer = setTimeout(() => { this.gave = null; resolve(false); }, GIVE_MS);
            this.gave = () => { clearTimeout(timer); this.gave = null; resolve(true); };
          });
          if (!came && !this.closed && decoder === this.decoder && !decoder.decodeQueueSize && this.next > last + this.extra) this.extra++;
        }
        if (this.missing() !== before) flushes = 0;
      }
    } catch (error) {
      if (!this.closed && (error as DOMException)?.name !== 'AbortError') this.onFail(error);
    } finally {
      this.pumping = false;
      if (this.again && !this.closed) void this.pump();
    }
  }
  destroy(): void {
    this.closed = true;
    if (this.decoder && this.decoder.state !== 'closed') this.decoder.close();
    this.decoder = null;
    for (const frame of this.pictures.values()) frame.close();
    this.pictures.clear();
    this.block = null;
  }
}

const configOf = (video: Mp4Video): VideoDecoderConfig => ({
  codec: video.codec, codedWidth: video.codedWidth, codedHeight: video.codedHeight,
  ...(video.description && { description: video.description }),
  ...(video.colorSpace && { colorSpace: video.colorSpace }),
});

/** Seeks a video element: slower, but it reads whatever the browser can play */
class ElementReader implements Reader {
  private kept: { index: number; canvas: HTMLCanvasElement } | null = null;
  private target = -1;
  private seeking = false;
  private closed = false;
  readonly step: number;

  constructor(private element: HTMLVideoElement, fps: number, private onPicture: () => void) {
    this.step = 1 / (fps || 60);
  }

  indexAt(time: number): number {
    return Math.max(0, Math.floor(time / this.step + 1e-3));
  }

  peek(index: number): VideoPicture | null {
    return this.kept?.index === index ? this.nearest() : null;
  }

  nearest(): VideoPicture | null {
    const canvas = this.kept?.canvas;
    return canvas ? { image: canvas, width: canvas.width, height: canvas.height, rotation: 0 } : null;
  }

  want(index: number): void {
    this.target = index;
    if (!this.seeking && !this.closed && this.kept?.index !== index) void this.seek();
  }

  private async seek(): Promise<void> {
    this.seeking = true;
    const video = this.element;
    try {
      while (!this.closed && this.kept?.index !== this.target) {
        const index = this.target;
        await seekTo(video, Math.min(video.duration - 1e-3, (index + 0.5) * this.step));
        if (this.closed) return;
        const canvas = this.kept?.canvas ?? document.createElement('canvas');
        if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
          canvas.width = video.videoWidth;
          canvas.height = video.videoHeight;
        }
        canvas.getContext('2d')!.drawImage(video, 0, 0);
        this.kept = { index, canvas };
        this.onPicture();
      }
    } finally {
      this.seeking = false;
    }
  }

  destroy(): void {
    this.closed = true;
    closeVideoElement(this.element);
    if (this.kept) this.kept.canvas.width = this.kept.canvas.height = 0;
    this.kept = null;
  }
}

const SEEK_LIMIT_MS = 10_000;

function seekTo(video: HTMLVideoElement, time: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const done = (error?: Error) => {
      clearTimeout(timer);
      video.onseeked = null;
      if (error) reject(error);
      else resolve();
    };
    const timer = setTimeout(() => done(new Error('The video does not answer')), SEEK_LIMIT_MS);
    // The picture belonging to the new time is there one repaint after the event in some engines
    video.onseeked = () => {
      if (typeof VideoDecoder !== 'undefined' && 'chrome' in window) done();
      else setTimeout(done, 60);
    };
    video.currentTime = time;
  });
}

export function closeVideoElement(video: HTMLVideoElement): void {
  const url = video.src;
  video.removeAttribute('src');
  try {
    video.load();
  } finally {
    if (video.parentNode) video.remove();
    if (url.startsWith('blob:')) URL.revokeObjectURL(url);
  }
}

export async function openVideoElement(file: Blob, timeoutMs = SEEK_LIMIT_MS): Promise<HTMLVideoElement> {
  const video = document.createElement('video');
  video.muted = true;
  video.defaultMuted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.setAttribute('muted', '');
  video.setAttribute('playsinline', '');
  video.setAttribute('webkit-playsinline', '');
  try {
    if (typeof document !== 'undefined' && document.body) {
      video.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0.001;pointer-events:none';
      document.body.appendChild(video);
    }
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let waking = false;
      let seekTimer: ReturnType<typeof setTimeout> | undefined;
      let graceTimer: ReturnType<typeof setTimeout> | undefined;
      const timer = setTimeout(() => finish(new Error('The video does not answer')), timeoutMs);
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearTimeout(seekTimer);
        clearTimeout(graceTimer);
        video.onloadeddata = video.oncanplay = video.onloadedmetadata = video.onseeked = video.onerror = null;
        if (error) reject(error);
        else resolve();
      };
      const check = () => {
        if (settled) return;
        if (video.readyState >= 2 && video.videoWidth > 0) return finish();
        if (waking || video.readyState !== 1) return;
        waking = true;
        // WebKit may expose metadata but defer the first picture until playback or a seek.
        seekTimer = setTimeout(() => {
          if (video.readyState >= 2) return check();
          const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 1;
          try { video.currentTime = Math.min(0.001, duration / 2); } catch {}
        }, 150);
        graceTimer = setTimeout(() => {
          if (video.readyState >= 1 && video.videoWidth > 0) finish();
        }, 1500);
        try {
          video.play()?.then(() => { try { video.pause(); } catch {} }).catch(() => {});
        } catch {}
      };
      video.onloadeddata = video.oncanplay = () => finish();
      video.onloadedmetadata = video.onseeked = check;
      video.onerror = () => finish(new Error('This video cannot be read'));
      try {
        video.src = URL.createObjectURL(file);
        video.load();
        check();
      } catch (error) {
        finish(error instanceof Error ? error : new Error('This video cannot be read'));
      }
    });
    if (video.duration === Infinity) {
      // Recorded without an index: the length is known once the end was looked for
      await seekTo(video, 1e7).catch(() => undefined);
    }
    if (!video.videoWidth || !Number.isFinite(video.duration) || video.duration <= 0) throw new Error('This video cannot be read');
    return video;
  } catch (error) {
    closeVideoElement(video);
    throw error;
  }
}

export async function probeVideoDuration(file: Blob): Promise<number> {
  const mp4 = await readMp4Video(file).catch(() => null);
  if (mp4 && Number.isFinite(mp4.duration) && mp4.duration > 0) return mp4.duration;
  try {
    const el = await openVideoElement(file);
    try {
      return el.duration;
    } finally {
      closeVideoElement(el);
    }
  } catch {
    return 0;
  }
}

/** Whether there is sound, as far as the engine tells */
const soundOf = (video: HTMLVideoElement): boolean => {
  const v = video as HTMLVideoElement & { webkitAudioDecodedByteCount?: number; mozHasAudio?: boolean; audioTracks?: { length: number } };
  return Boolean(v.mozHasAudio || v.audioTracks?.length || v.webkitAudioDecodedByteCount);
};

interface Wait {
  index: number;
  done: (picture: VideoPicture | null, error?: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class VideoClip {
  private listeners = new Set<() => void>();
  private lost = false;
  private constructor(readonly file: Blob, readonly info: VideoInfo, private reader: Reader, readonly exact: boolean) {}

  /** Throws when this device cannot read the file */
  static async open(file: Blob): Promise<VideoClip> {
    let clip: VideoClip | null = null;
    const changed = () => clip?.changed();
    const mp4 = typeof VideoDecoder === 'undefined' ? null : await readMp4Video(file);
    if (mp4 && (await VideoDecoder.isConfigSupported(configOf(mp4)).catch(() => null))?.supported) {
      const turned = mp4.rotation % 2 === 1;
      const info = {
        width: turned ? mp4.codedHeight : mp4.codedWidth, height: turned ? mp4.codedWidth : mp4.codedHeight,
        duration: mp4.duration, fps: mp4.fps, hasAudio: mp4.hasAudio,
      };
      clip = new VideoClip(file, info, new DecodedReader(file, mp4, changed, (error) => {
        console.warn('[video] decoder', error);
        void clip?.fallBack();
      }), true);
      // Its first picture tells whether the decoder really can, and the size it is shown at
      const first = await clip.picture(0, ({ width, height }) => ({ width, height })).catch(() => null);
      if (first && !clip.lost) {
        info.width = turned ? first.height : first.width;
        info.height = turned ? first.width : first.height;
        return clip;
      }
      clip.destroy();
    }
    const element = await openVideoElement(file);
    const fps = mp4?.fps ?? 0;
    clip = new VideoClip(file, {
      width: element.videoWidth, height: element.videoHeight, duration: element.duration, fps, hasAudio: mp4?.hasAudio ?? soundOf(element),
    }, new ElementReader(element, fps, changed), false);
    return clip;
  }

  /** The decoder gave up half way: carry on with the browser's own player */
  private async fallBack(): Promise<void> {
    if (this.lost) return;
    this.lost = true;
    this.reader.destroy();
    const element = await openVideoElement(this.file).catch(() => null);
    if (!element) return;
    if (this.closed) return closeVideoElement(element);
    this.reader = new ElementReader(element, this.info.fps, () => this.changed());
    this.changed();
  }
  private closed = false;

  indexAt(time: number): number {
    return this.reader.indexAt(Math.max(0, Math.min(this.info.duration, time)));
  }

  /** What is decoded now for this time, exact or not; asks for the exact one. Use it before anything else is asked */
  show(time: number, ahead = 0): { picture: VideoPicture | null; index: number; exact: boolean } {
    const index = this.indexAt(time);
    const picture = this.reader.peek(index);
    if (this.waits.length) this.next = { index, ahead };
    else this.reader.want(index, ahead);
    return { picture: picture ?? this.reader.nearest(index), index, exact: Boolean(picture) };
  }

  has(time: number): boolean {
    return Boolean(this.reader.peek(this.indexAt(time)));
  }

  /** Tells when another picture is decoded */
  onPicture(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  /** Hands the exact picture to `use` as soon as it is decoded, before anything `show` asks for */
  picture<T>(time: number, use: (picture: VideoPicture) => T): Promise<T> {
    const index = this.indexAt(time);
    return new Promise<T>((resolve, reject) => {
      const wait: Wait = {
        index,
        done: (picture, error) => {
          clearTimeout(wait.timer);
          this.waits = this.waits.filter((one) => one !== wait);
          try {
            if (!picture) throw error ?? new Error('The video does not answer');
            resolve(use(picture));
          } catch (e) {
            reject(e);
          }
        },
        timer: setTimeout(() => {
          wait.done(null);
          this.serve();
        }, SEEK_LIMIT_MS),
      };
      this.waits.push(wait);
      this.serve();
    });
  }
  private waits: Wait[] = [];
  private next: { index: number; ahead: number } | null = null;

  private serve(): void {
    for (const wait of [...this.waits]) {
      const picture = this.reader.peek(wait.index);
      if (picture) wait.done(picture);
    }
    if (this.waits.length) this.reader.want(this.waits[0].index, 0);
    else if (this.next) {
      const { index, ahead } = this.next;
      this.next = null;
      this.reader.want(index, ahead);
    }
  }

  private changed(): void {
    this.serve();
    for (const listener of this.listeners) listener();
  }

  destroy(): void {
    this.closed = true;
    this.lost = true;
    this.listeners.clear();
    this.reader.destroy();
    for (const wait of [...this.waits]) wait.done(null, new Error('closed'));
  }
}

/** Draws a picture upright into `canvas` at this size */
export function paintVideoPicture(canvas: HTMLCanvasElement, picture: VideoPicture, width: number, height: number): void {
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  const paint = canvas.getContext('2d')!;
  paint.imageSmoothingQuality = 'high';
  drawVideoPicture(paint, picture, width, height);
}

/** Upright and `width` × `height` big, from the origin of the context as it is transformed now */
export function drawVideoPicture(paint: CanvasRenderingContext2D, { image, rotation }: VideoPicture, width: number, height: number): void {
  const turned = rotation % 2 === 1;
  paint.save();
  paint.translate(width / 2, height / 2);
  paint.rotate(rotation * Math.PI / 2);
  const w = turned ? height : width, h = turned ? width : height;
  paint.drawImage(image, -w / 2, -h / 2, w, h);
  paint.restore();
}
