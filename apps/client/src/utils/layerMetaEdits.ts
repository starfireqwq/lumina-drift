type Meta = Record<string, unknown>;

/**
 * Layer settings (border, tone, filters, display colour, ruler…) are saved as one `meta` object, built
 * from the last saved copy. Saving takes a round trip, so two quick edits would both start from the
 * same copy and the second would undo the first. This keeps the edits still on their way and lays each
 * new one on top: only the keys an edit really changed are taken from it.
 */
export class LayerMetaEdits {
  private readonly pending = new Map<string, { meta: Meta; count: number }>();

  /** What to send for this edit; call `done` once it is saved (or failed) */
  begin(layerId: string, saved: object | null | undefined, next: object): { meta: Meta; done: () => void } {
    const base = (saved ?? {}) as Meta;
    const edit = next as Meta;
    const entry = this.pending.get(layerId) ?? { meta: { ...base }, count: 0 };
    const meta = { ...entry.meta };
    for (const key of new Set([...Object.keys(base), ...Object.keys(edit)])) {
      if (Object.is(base[key], edit[key])) continue;
      if (key in edit) meta[key] = edit[key];
      else delete meta[key];
    }
    entry.meta = meta;
    entry.count += 1;
    this.pending.set(layerId, entry);
    let finished = false;
    return {
      meta,
      done: () => {
        if (finished) return;
        finished = true;
        entry.count -= 1;
        if (entry.count <= 0 && this.pending.get(layerId) === entry) this.pending.delete(layerId);
      },
    };
  }
}
