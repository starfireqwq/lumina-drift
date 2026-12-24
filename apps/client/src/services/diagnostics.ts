import { getFrameStats } from './frameMonitor';
import { getMemoryTelemetrySnapshot, getPerformanceSettings } from './performanceSettings';

/**
 * A plain-text report for finding out what went wrong. It never holds artwork, names of layers,
 * files, rooms or people, or addresses: see cleanText for what is taken out of error messages.
 */
interface Problem { at: number; kind: string; text: string; times: number }

const MAX_PROBLEMS = 40;
const MAX_PAUSES = 40;
const LONG_PAUSE_MS = 200;
const problems: Problem[] = [];
const pauses: Array<{ at: number; ms: number }> = [];

/** Leaves the kind of error and where in the program it happened; the rest may be about the artwork */
export function cleanText(text: string): string {
  return text
    .replace(/\b(?:data|blob):[^\s"')]+/gi, '(data)')
    .replace(/\b(?:https?|wss?|file|capacitor|content):\/\/[^\s"')]*/gi, (url) => /([\w.-]+\.(?:js|mjs|cjs|ts|tsx)(?::\d+){0,2})$/.exec(url)?.[1] ?? '(address)')
    .replace(/(?:\b[a-z]:|\\)[\\/][^\n"'<>|:*?]*/gi, (path) => /[\\/]([\w.-]+\.(?:js|mjs|cjs|ts|tsx))$/.exec(path)?.[1] ?? '(path)')
    .replace(/(^|[\s"'(])\/(?:users|home|data|storage|sdcard|var|tmp|private|volumes|mnt)\/[^\n"')]*/gi, '$1(path)')
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '(email)')
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g, '(address)')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '(id)')
    .replace(/[^\s"'(]*\.(?:lumina|png|jpe?g|webp|gif|psd|clip|kra|ora|svg|mp4|webm|mov|wav|mp3|zip|asbrush\w*|abr|glb|gltf|obj|fbx|json|pdf)\b/gi, '(file)')
    .replace(/[^\x00-\x7f]+/g, '(text)')
    .slice(0, 1200);
}

export function noteProblem(kind: string, error: unknown) {
  const text = cleanText(error instanceof Error ? (error.stack || `${error.name}: ${error.message}`).split('\n').slice(0, 8).join('\n') : String(error));
  const latest = problems.at(-1);
  if (latest?.kind === kind && latest.text === text) {
    latest.times++;
    latest.at = Date.now();
    return;
  }
  problems.push({ at: Date.now(), kind, text, times: 1 });
  if (problems.length > MAX_PROBLEMS) problems.shift();
}

/** Called once at the start: remembers errors and long pauses of this session, in memory only */
export function watchProblems() {
  window.addEventListener('error', (event) => { if (event.error || event.message) noteProblem('error', event.error ?? event.message); });
  window.addEventListener('unhandledrejection', (event) => noteProblem('promise', event.reason));
  const report = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    report(...args);
    const error = args.find((arg) => arg instanceof Error);
    noteProblem('log', error ?? args.filter((arg) => typeof arg === 'string').join(' '));
  };
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (entry.duration < LONG_PAUSE_MS) continue;
        pauses.push({ at: performance.timeOrigin + entry.startTime, ms: Math.round(entry.duration) });
        if (pauses.length > MAX_PAUSES) pauses.shift();
      }
    }).observe({ type: 'longtask', buffered: true });
  } catch { /* not in this browser */ }
}

let source: (() => Record<string, unknown>) | null = null;
/** What the open canvas adds: sizes and counts only */
export function setDiagnosticsSource(next: (() => Record<string, unknown>) | null) {
  source = next;
}

function graphics(): Record<string, unknown> {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2');
    if (!gl) return { webgl2: false };
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    const found = {
      renderer: gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER) as string,
      maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE) as number,
    };
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return found;
  } catch {
    return { webgl2: false };
  }
}

export function buildDiagnostics(appVersion: string): string {
  const nav = navigator as Navigator & { deviceMemory?: number };
  const desktop = (window as { atelierDesktop?: { platform?: string; arch?: string; portable?: boolean } }).atelierDesktop;
  const time = (at: number) => new Date(at).toISOString();
  let canvas: Record<string, unknown> | null = null;
  try { canvas = source?.() ?? null; } catch (error) { noteProblem('diagnostics', error); }
  return JSON.stringify({
    about: 'Lumina Drift diagnostics. No artwork, names or addresses inside.',
    app: { version: appVersion, kind: desktop ? 'desktop' : (window as { atelierMobile?: { isAndroid?: boolean } }).atelierMobile?.isAndroid ? 'android' : 'web', platform: desktop?.platform, arch: desktop?.arch, portable: desktop?.portable },
    made: time(Date.now()),
    openMinutes: Math.round(performance.now() / 60_000),
    device: {
      browser: nav.userAgent,
      cores: nav.hardwareConcurrency,
      memoryGb: nav.deviceMemory,
      touchPoints: nav.maxTouchPoints,
      screen: [screen.width, screen.height],
      window: [innerWidth, innerHeight],
      pixelRatio: devicePixelRatio,
      ...graphics(),
    },
    settings: getPerformanceSettings(),
    memory: getMemoryTelemetrySnapshot(),
    speed: getFrameStats(),
    canvas,
    longPauses: pauses.map(({ at, ms }) => ({ at: time(at), ms })),
    problems: problems.map(({ at, ...rest }) => ({ at: time(at), ...rest })),
  }, null, 2);
}
