/** A flushed view is borrowed until the next flush returns its side to the writer. */
export class DoubleBufferedDabScratch {
  private readonly buffers: Float32Array[];
  private side = 0;
  private used = 0;
  private allocations = 2;

  constructor(initialCapacity = 2048) {
    if (!Number.isSafeInteger(initialCapacity) || initialCapacity < 1) throw new RangeError('Invalid dab capacity');
    this.buffers = [new Float32Array(initialCapacity), new Float32Array(initialCapacity)];
  }

  get length(): number { return this.used; }
  /** Counts backing buffers, excluding the borrowed subarray views. */
  get allocationCount(): number { return this.allocations; }

  append(dabs: Float32Array): void {
    const required = this.used + dabs.length;
    let buffer = this.buffers[this.side];
    if (required > buffer.length) {
      let capacity = buffer.length;
      while (capacity < required) capacity *= 2;
      const grown = new Float32Array(capacity);
      grown.set(buffer);
      this.buffers[this.side] = buffer = grown;
      this.allocations++;
    }
    buffer.set(dabs, this.used);
    this.used = required;
  }

  flush(): Float32Array {
    const view = this.buffers[this.side].subarray(0, this.used);
    this.side ^= 1;
    this.reset();
    return view;
  }

  reset(): void {
    this.used = 0;
  }
}
