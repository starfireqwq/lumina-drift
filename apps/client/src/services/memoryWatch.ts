import { detectConstrainedDevice } from '../engine/gpuProfile';

const MB = 1024 * 1024;

export type MemoryLevel = 'ok' | 'low' | 'critical';

export interface MemorySample {
  /** This program's window */
  processBytes: number | null;
  systemFreeBytes: number | null;
  systemTotalBytes: number | null;
  heapBytes: number | null;
  heapLimitBytes: number | null;
  /** Artwork, undo steps and caches we know of, where the system tells us nothing */
  knownBytes: number;
  /** Phones and small tablets only */
  deviceBytes: number | null;
}

interface MemoryBridge { memory?: () => Promise<{ process: number; free: number; total: number }> }

export async function sampleMemory(knownBytes: number): Promise<MemorySample> {
  const heap = (performance as Performance & { memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number } }).memory;
  const desktop = (window as unknown as { atelierDesktop?: MemoryBridge }).atelierDesktop;
  const system = await desktop?.memory?.().catch(() => null);
  const device = detectConstrainedDevice();
  return {
    processBytes: system?.process ?? null,
    systemFreeBytes: system?.free ?? null,
    systemTotalBytes: system?.total ?? null,
    heapBytes: heap?.usedJSHeapSize ?? null,
    heapLimitBytes: heap?.jsHeapSizeLimit ?? null,
    knownBytes,
    deviceBytes: device.isMobileOrTablet ? device.deviceMemoryGb * 1024 * MB : null,
  };
}

export function memoryLevel(sample: MemorySample): MemoryLevel {
  const { systemFreeBytes: free, systemTotalBytes: total, heapBytes, heapLimitBytes, deviceBytes, knownBytes, processBytes } = sample;
  const heap = heapBytes && heapLimitBytes ? heapBytes / heapLimitBytes : 0;
  if (heap > 0.9) return 'critical';
  if (free !== null && total) {
    if (free < Math.min(512 * MB, total * 0.05)) return 'critical';
    // Another program may have taken it all: only worth a word when we hold a good part ourselves
    if (free < Math.min(1024 * MB, total * 0.1) && (processBytes ?? 0) > 600 * MB) return 'low';
  }
  if (deviceBytes) {
    if (knownBytes > deviceBytes * 0.45) return 'critical';
    if (knownBytes > deviceBytes * 0.33) return 'low';
  }
  return heap > 0.8 ? 'low' : 'ok';
}

const REPEAT_AFTER = 15 * 60_000;
const CALM_FOR = 60_000;

/** Decides when to speak up: at once when it gets worse, otherwise not again for a while */
export class MemoryAlarm {
  private told: MemoryLevel = 'ok';
  private toldAt = -Infinity;
  private calmSince: number | null = null;

  /** The level to tell the painter about now, or null */
  next(level: MemoryLevel, now: number): Exclude<MemoryLevel, 'ok'> | null {
    if (level === 'ok') {
      this.calmSince ??= now;
      if (now - this.calmSince >= CALM_FOR) this.told = 'ok';
      return null;
    }
    this.calmSince = null;
    const worse = level === 'critical' && this.told !== 'critical';
    if (!worse && now - this.toldAt < REPEAT_AFTER) return null;
    this.told = level;
    this.toldAt = now;
    return level;
  }
}
