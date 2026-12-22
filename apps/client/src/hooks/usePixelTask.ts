import { useEffect, useRef, useState } from 'react';
import type { PixelTaskOptions } from '../engine/pixelJobs';

/** Shorter work than this shows no progress: a flash of numbers says nothing */
const SHOW_AFTER_MS = 300;

/** One piece of background work in a tool window: progress once it takes a while, cancel, and why it failed */
export function usePixelTask() {
  const running = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => () => running.current?.abort(), []);

  /** True when it finished; false when it was cancelled, failed, or something is already running */
  const run = async (work: (options: PixelTaskOptions) => Promise<void>): Promise<boolean> => {
    if (running.current) return false;
    const controller = running.current = new AbortController();
    const started = performance.now();
    let done = 0;
    const show = () => { if (running.current === controller && performance.now() - started >= SHOW_AFTER_MS) setProgress(done); };
    const timer = setTimeout(show, SHOW_AFTER_MS + 10);
    setBusy(true);
    setProblem(null);
    try {
      await work({ signal: controller.signal, onProgress: (value) => { done = value; show(); } });
      return !controller.signal.aborted;
    } catch (error) {
      if (!controller.signal.aborted) setProblem(error instanceof Error ? error.message : String(error));
      return false;
    } finally {
      clearTimeout(timer);
      running.current = null;
      setBusy(false);
      setProgress(null);
    }
  };

  return { run, cancel: () => running.current?.abort(), busy, progress, problem };
}
