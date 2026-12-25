/**
 * Optional desktop-only bridge to a user-installed system FFmpeg binary (Option B).
 *
 * No FFmpeg binary is bundled inside the installer (+0 MB, core app stays MIT).
 * All invocations strictly use `execFile` / `spawn` with `shell: false` and atomic
 * temp files cleaned up automatically on cancel, error, or app quit.
 */

import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'child_process';

export type FfmpegIntermediateFormat = 'prores-422-hq' | 'prores-4444' | 'dnxhr-hqx';

export interface FfmpegProbeResult {
  available: boolean;
  path?: string;
  version?: string;
  encoders: {
    prores_ks: boolean;
    dnxhd: boolean;
    libvpx_vp9: boolean;
    png: boolean;
  };
  error?: string;
}

export interface FfmpegColorArgs {
  primaries: string;
  trc: string;
  colorspace: string;
  range: 'tv' | 'pc';
}

export interface StartFfmpegSessionInput {
  exePath: string;
  outputPath: string;
  width: number;
  height: number;
  fps: number;
  format: FfmpegIntermediateFormat;
  color: FfmpegColorArgs;
  audioWavBytes?: Uint8Array;
}

interface FfmpegSession {
  id: string;
  proc: ChildProcessWithoutNullStreams;
  outputPath: string;
  tmpPath: string;
  tmpWavPath: string | null;
  width: number;
  height: number;
  expectedFrameBytes: number;
  stderrTail: string;
  exitPromise: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  exited: boolean;
  aborted: boolean;
}

const MAX_FFMPEG_SESSIONS = 4;
const MAX_STDERR_TAIL = 4096;
const sessions = new Map<string, FfmpegSession>();

function runExecFile(
  file: string,
  args: string[],
  timeoutMs = 8000,
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      { shell: false, windowsHide: true, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          reject(err);
          return;
        }
        resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
      },
    );
  });
}

function emptyEncoders(): FfmpegProbeResult['encoders'] {
  return { prores_ks: false, dnxhd: false, libvpx_vp9: false, png: false };
}

async function probeCandidateExecutable(exePath: string): Promise<FfmpegProbeResult> {
  try {
    const verRes = await runExecFile(exePath, ['-version'], 6000);
    const firstLine = (verRes.stdout || verRes.stderr).split(/\r?\n/)[0]?.trim() ?? '';
    const encRes = await runExecFile(exePath, ['-hide_banner', '-encoders'], 8000);
    const text = encRes.stdout;
    return {
      available: true,
      path: exePath,
      version: firstLine.slice(0, 120) || 'ffmpeg',
      encoders: {
        prores_ks: /\bprores_ks\b/.test(text),
        dnxhd: /\bdnxhd\b/.test(text),
        libvpx_vp9: /\blibvpx-vp9\b/.test(text),
        png: /\bV\S*\s+png\b/.test(text),
      },
    };
  } catch (err) {
    return {
      available: false,
      encoders: emptyEncoders(),
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function probeSystemFfmpeg(customPath?: string): Promise<FfmpegProbeResult> {
  const candidates: string[] = [];
  if (typeof customPath === 'string' && customPath.trim()) {
    candidates.push(path.resolve(customPath.trim()));
  }
  if (process.platform === 'win32') {
    candidates.push('ffmpeg.exe', 'ffmpeg');
  } else {
    candidates.push('ffmpeg', '/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg');
  }

  let lastError = 'ffmpeg not found';
  for (const candidate of candidates) {
    if (path.isAbsolute(candidate) && !fs.existsSync(candidate)) {
      lastError = `File not found: ${candidate}`;
      continue;
    }
    const res = await probeCandidateExecutable(candidate);
    if (res.available) return res;
    if (res.error) lastError = res.error;
  }
  return { available: false, encoders: emptyEncoders(), error: lastError };
}

function buildFfmpegCodecArgs(format: FfmpegIntermediateFormat): string[] {
  switch (format) {
    case 'prores-4444':
      return ['-c:v', 'prores_ks', '-profile:v', '4', '-vendor', 'apl0', '-pix_fmt', 'yuva444p10le', '-alpha_bits', '16'];
    case 'dnxhr-hqx':
      return ['-c:v', 'dnxhd', '-profile:v', 'dnxhr_hqx', '-pix_fmt', 'yuv422p10le'];
    case 'prores-422-hq':
    default:
      return ['-c:v', 'prores_ks', '-profile:v', '3', '-vendor', 'apl0', '-pix_fmt', 'yuv422p10le'];
  }
}

function sanitizeColorFlag(value: string, allowed: ReadonlySet<string>, fallback: string): string {
  return allowed.has(value) ? value : fallback;
}

const ALLOWED_PRIMARIES = new Set(['bt709', 'smpte170m']);
const ALLOWED_TRC = new Set(['bt709', 'iec61966-2-1', 'smpte170m']);
const ALLOWED_COLORSPACE = new Set(['bt709', 'smpte170m']);

async function safeUnlink(filePath: string | null): Promise<void> {
  if (!filePath) return;
  try {
    await fs.promises.unlink(filePath);
  } catch {
    // ignore missing temp files
  }
}

export async function startFfmpegSession(
  input: StartFfmpegSessionInput,
): Promise<{ ok: boolean; sessionId?: string; error?: string }> {
  if (sessions.size >= MAX_FFMPEG_SESSIONS) {
    return { ok: false, error: 'Too many concurrent FFmpeg export sessions' };
  }
  const width = Math.max(2, Math.floor(input.width));
  const height = Math.max(2, Math.floor(input.height));
  const fps = Math.max(1, Math.min(240, Number(input.fps) || 24));
  const outputPath = path.resolve(input.outputPath);
  const outDir = path.dirname(outputPath);
  const baseName = path.basename(outputPath);
  const token = `${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}`;
  const tmpPath = path.join(outDir, `.${baseName}.${token}.tmp.mov`);
  let tmpWavPath: string | null = null;

  if (input.audioWavBytes && input.audioWavBytes.byteLength > 0) {
    tmpWavPath = path.join(outDir, `.${baseName}.${token}.tmp.wav`);
    try {
      await fs.promises.writeFile(
        tmpWavPath,
        Buffer.from(
          input.audioWavBytes.buffer,
          input.audioWavBytes.byteOffset,
          input.audioWavBytes.byteLength,
        ),
      );
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  const primaries = sanitizeColorFlag(input.color.primaries, ALLOWED_PRIMARIES, 'bt709');
  const trc = sanitizeColorFlag(input.color.trc, ALLOWED_TRC, 'bt709');
  const colorspace = sanitizeColorFlag(input.color.colorspace, ALLOWED_COLORSPACE, 'bt709');
  const colorRange = input.color.range === 'pc' ? 'pc' : 'tv';

  const args: string[] = [
    '-y',
    '-hide_banner',
    '-loglevel', 'error',
    '-f', 'rawvideo',
    '-pix_fmt', 'rgba',
    '-s', `${width}x${height}`,
    '-r', String(fps),
    '-i', 'pipe:0',
    ...(tmpWavPath ? ['-i', tmpWavPath] : []),
    ...buildFfmpegCodecArgs(input.format),
    '-color_primaries', primaries,
    '-color_trc', trc,
    '-colorspace', colorspace,
    '-color_range', colorRange,
    ...(tmpWavPath ? ['-c:a', 'pcm_s16le', '-shortest'] : ['-an']),
    '-movflags', '+faststart',
    '-f', 'mov',
    tmpPath,
  ];

  let proc: ChildProcessWithoutNullStreams;
  try {
    proc = spawn(input.exePath, args, { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  } catch (err) {
    await safeUnlink(tmpWavPath);
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }

  const id = crypto.randomUUID();
  const session: FfmpegSession = {
    id,
    proc,
    outputPath,
    tmpPath,
    tmpWavPath,
    width,
    height,
    expectedFrameBytes: width * height * 4,
    stderrTail: '',
    exitPromise: Promise.resolve({ code: null, signal: null }),
    exited: false,
    aborted: false,
  };

  proc.stderr.on('data', (chunk: Buffer) => {
    const str = chunk.toString('utf8');
    session.stderrTail = (session.stderrTail + str).slice(-MAX_STDERR_TAIL);
  });

  // Ignore EPIPE when aborting a session mid-write
  proc.stdin.on('error', () => {
    // handled via write/exitPromise
  });

  session.exitPromise = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    proc.once('error', (err) => {
      session.exited = true;
      session.stderrTail = (session.stderrTail + `\n${err.message}`).slice(-MAX_STDERR_TAIL);
      resolve({ code: -1, signal: null });
    });
    proc.once('close', (code, signal) => {
      session.exited = true;
      resolve({ code, signal });
    });
  });

  sessions.set(id, session);
  return { ok: true, sessionId: id };
}

function writeBufferWithDrain(
  stream: NodeJS.WritableStream,
  buf: Buffer,
  isExited: () => boolean,
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (isExited()) {
      reject(new Error('FFmpeg process exited unexpectedly'));
      return;
    }
    const onError = (err: Error) => {
      stream.removeListener('drain', onDrain);
      reject(err);
    };
    const onDrain = () => {
      stream.removeListener('error', onError);
      resolve();
    };
    stream.once('error', onError);
    const ok = stream.write(buf);
    if (ok) {
      stream.removeListener('error', onError);
      resolve();
    } else {
      stream.once('drain', onDrain);
    }
  });
}

export async function writeFfmpegFrame(
  sessionId: string,
  rgbaBytes: Uint8Array,
  repeatCount: number,
  frameIndex: number,
): Promise<{ ok: boolean; failedFrameIndex?: number; error?: string }> {
  const session = sessions.get(sessionId);
  if (!session) {
    return { ok: false, failedFrameIndex: frameIndex, error: 'FFmpeg session not found' };
  }
  if (session.aborted) {
    return { ok: false, failedFrameIndex: frameIndex, error: 'FFmpeg session aborted' };
  }
  if (session.exited) {
    return {
      ok: false,
      failedFrameIndex: frameIndex,
      error: session.stderrTail.trim() || 'FFmpeg process exited prematurely',
    };
  }
  if (rgbaBytes.byteLength !== session.expectedFrameBytes) {
    return {
      ok: false,
      failedFrameIndex: frameIndex,
      error: `Invalid frame buffer size: got ${rgbaBytes.byteLength}, expected ${session.expectedFrameBytes}`,
    };
  }

  const buf = Buffer.from(rgbaBytes.buffer, rgbaBytes.byteOffset, rgbaBytes.byteLength);
  const repeats = Math.max(1, Math.floor(repeatCount) || 1);
  try {
    for (let k = 0; k < repeats; k++) {
      await writeBufferWithDrain(session.proc.stdin, buf, () => session.exited || session.aborted);
    }
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      failedFrameIndex: frameIndex,
      error: session.stderrTail.trim() || (err instanceof Error ? err.message : String(err)),
    };
  }
}

export async function finishFfmpegSession(
  sessionId: string,
): Promise<{ ok: boolean; filePath?: string; error?: string }> {
  const session = sessions.get(sessionId);
  if (!session) return { ok: false, error: 'FFmpeg session not found' };
  sessions.delete(sessionId);

  try {
    if (!session.proc.stdin.destroyed && !session.exited) {
      session.proc.stdin.end();
    }
    const { code } = await session.exitPromise;
    if (session.aborted || code !== 0) {
      await safeUnlink(session.tmpPath);
      await safeUnlink(session.tmpWavPath);
      return {
        ok: false,
        error: session.stderrTail.trim() || `FFmpeg exited with code ${String(code)}`,
      };
    }
    await fs.promises.rename(session.tmpPath, session.outputPath);
    await safeUnlink(session.tmpWavPath);
    return { ok: true, filePath: session.outputPath };
  } catch (err) {
    await safeUnlink(session.tmpPath);
    await safeUnlink(session.tmpWavPath);
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function abortFfmpegSession(sessionId: string): Promise<boolean> {
  const session = sessions.get(sessionId);
  if (!session) return false;
  session.aborted = true;
  sessions.delete(sessionId);

  try {
    if (!session.proc.stdin.destroyed) session.proc.stdin.destroy();
    if (!session.exited) session.proc.kill('SIGKILL');
    await session.exitPromise;
  } catch {
    // ignore termination errors
  }
  await safeUnlink(session.tmpPath);
  await safeUnlink(session.tmpWavPath);
  return true;
}

export async function abortAllFfmpegSessions(): Promise<void> {
  const ids = [...sessions.keys()];
  await Promise.all(ids.map((id) => abortFfmpegSession(id)));
}
