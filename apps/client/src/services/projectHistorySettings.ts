import type { VideoExportResolution } from '../engine/videoExport';

/** Whether saving a solo canvas to .lumina also writes its replay history (off by default: kept on this device only) */
export const PROJECT_HISTORY_IN_FILE_KEY = 'lumina_project_history_in_file';

const listeners = new Set<() => void>();

function read(): boolean {
  try {
    if (typeof localStorage === 'undefined') return false;
    const raw = localStorage.getItem(PROJECT_HISTORY_IN_FILE_KEY);
    return raw === '1' || raw === 'true';
  } catch {
    return false;
  }
}

let enabled = read();

export function getProjectHistoryInFile(): boolean {
  return enabled;
}

export function setProjectHistoryInFile(next: boolean): void {
  const value = Boolean(next);
  if (value === enabled) return;
  enabled = value;
  try {
    localStorage.setItem(PROJECT_HISTORY_IN_FILE_KEY, value ? '1' : '0');
  } catch {
    // Ignore storage error
  }
  listeners.forEach((listener) => listener());
}

export function subscribeProjectHistoryInFile(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Size the replay history is kept at inside the file (fits the canvas, never enlarges it); 1080p by default */
export const PROJECT_HISTORY_RESOLUTION_KEY = 'lumina_project_history_resolution';
const RESOLUTIONS: readonly VideoExportResolution[] = ['1080p', '2k', '4k'];

function readResolution(): VideoExportResolution {
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(PROJECT_HISTORY_RESOLUTION_KEY);
    return RESOLUTIONS.includes(raw as VideoExportResolution) ? (raw as VideoExportResolution) : '1080p';
  } catch {
    return '1080p';
  }
}

let resolution = readResolution();

export function getProjectHistoryResolution(): VideoExportResolution {
  return resolution;
}

export function setProjectHistoryResolution(next: VideoExportResolution): void {
  if (!RESOLUTIONS.includes(next) || next === resolution) return;
  resolution = next;
  try {
    localStorage.setItem(PROJECT_HISTORY_RESOLUTION_KEY, next);
  } catch {
    // Ignore storage error
  }
  listeners.forEach((listener) => listener());
}
