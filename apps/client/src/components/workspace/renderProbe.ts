export function noteRender(name: string): void {
  const probe = (globalThis as typeof globalThis & {
    __atelierRenderProbe?: { enabled?: boolean; counts?: Record<string, number> };
  }).__atelierRenderProbe;
  if (probe?.enabled !== true) return;

  const counts = probe.counts ??= Object.create(null) as Record<string, number>;
  counts[name] = (counts[name] ?? 0) + 1;
}
