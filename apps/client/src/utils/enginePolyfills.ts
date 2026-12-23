/**
 * Missing pieces of older browser engines. Tablets without an app store keep the system WebView they shipped
 * with; before Chrome 93 the app stopped at Object.hasOwn and left a blank dark screen. Loaded first by
 * main.tsx and by every worker, because a worker has its own globals. The build itself needs Chrome 80.
 */
type Loose = Record<string, unknown>;

const define = (target: object | undefined, name: string, value: unknown) => {
  if (target && !(name in target)) Object.defineProperty(target, name, { configurable: true, writable: true, value });
};

/** Same rules as the built-in for the data the app copies; what it cannot copy throws, as there. */
export function cloneStructured<T>(input: T): T {
  const seen = new Map<object, unknown>();
  const refuse = (): never => {
    throw new DOMException('The object could not be cloned.', 'DataCloneError');
  };
  const copy = (value: unknown): unknown => {
    if (typeof value === 'function' || typeof value === 'symbol') return refuse();
    if (typeof value !== 'object' || value === null) return value;
    if (seen.has(value)) return seen.get(value);
    const keep = <V>(made: V): V => {
      seen.set(value, made);
      return made;
    };
    if (Array.isArray(value)) {
      const out = keep(new Array(value.length) as unknown[]);
      for (const key of Object.keys(value)) (out as unknown as Loose)[key] = copy((value as unknown as Loose)[key]);
      return out;
    }
    if (value instanceof ArrayBuffer) return keep(value.slice(0));
    if (ArrayBuffer.isView(value)) {
      const buffer = copy(value.buffer) as ArrayBuffer;
      if (value instanceof DataView) return keep(new DataView(buffer, value.byteOffset, value.byteLength));
      const View = value.constructor as new (b: ArrayBuffer, offset: number, length: number) => object;
      return keep(new View(buffer, value.byteOffset, (value as Uint8Array).length));
    }
    if (value instanceof Date) return keep(new Date(value.getTime()));
    if (value instanceof RegExp) return keep(new RegExp(value.source, value.flags));
    if (value instanceof Map) {
      const out = keep(new Map());
      value.forEach((v, k) => out.set(copy(k), copy(v)));
      return out;
    }
    if (value instanceof Set) {
      const out = keep(new Set());
      value.forEach((v) => out.add(copy(v)));
      return out;
    }
    if (typeof Blob !== 'undefined' && value instanceof Blob) return keep(value); // never changes, so shared
    if (value instanceof Error) {
      const out = keep(new Error(value.message));
      out.name = value.name;
      return out;
    }
    if (/^\[object (?!Object\])/.test(Object.prototype.toString.call(value))) return refuse();
    const out = keep({} as Loose);
    for (const key of Object.keys(value)) out[key] = copy((value as Loose)[key]);
    return out;
  };
  return copy(input) as T;
}

export function installEnginePolyfills(g: typeof globalThis = globalThis): void {
  // Chrome 92
  const at = function (this: ArrayLike<unknown>, index?: number) {
    const i = Math.trunc(Number(index)) || 0;
    return this[i < 0 ? this.length + i : i];
  };
  define(g.Array.prototype, 'at', at);
  define(g.String.prototype, 'at', at);
  define(Object.getPrototypeOf(g.Uint8Array.prototype) as object, 'at', at);
  // Chrome 93
  define(g.Object, 'hasOwn', (target: object, key: PropertyKey) => Object.prototype.hasOwnProperty.call(target, key));
  // Chrome 98
  define(g, 'structuredClone', cloneStructured);
  // Chrome 85
  define(g.String.prototype, 'replaceAll', function (this: string, find: string | RegExp, put: string) {
    if (Object.prototype.toString.call(find) === '[object RegExp]') return this.replace(find, put);
    return this.replace(new RegExp(String(find).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'), put);
  });
  // Chrome 84. Holds on to the object: only a cache lives longer than it has to
  define(g, 'WeakRef', class {
    private readonly target: object;
    constructor(target: object) { this.target = target; }
    deref() { return this.target; }
  });
  // Chrome 86
  const replaceChildren = function (this: ParentNode & Node, ...nodes: Array<Node | string>) {
    while (this.firstChild) this.removeChild(this.firstChild);
    this.append(...nodes);
  };
  for (const kind of [g.Element, g.Document, g.DocumentFragment]) define(kind?.prototype, 'replaceChildren', replaceChildren);
  // Chrome 99
  const roundRect = function (this: CanvasPath, x: number, y: number, w: number, h: number, radius: number | number[] = 0) {
    const r = Math.max(0, Math.min(Number(Array.isArray(radius) ? radius[0] : radius) || 0, Math.abs(w) / 2, Math.abs(h) / 2));
    const [left, top, right, bottom] = [Math.min(x, x + w), Math.min(y, y + h), Math.max(x, x + w), Math.max(y, y + h)];
    this.moveTo(left + r, top);
    this.arcTo(right, top, right, bottom, r);
    this.arcTo(right, bottom, left, bottom, r);
    this.arcTo(left, bottom, left, top, r);
    this.arcTo(left, top, right, top, r);
    this.closePath();
  };
  for (const kind of [g.CanvasRenderingContext2D, g.OffscreenCanvasRenderingContext2D, g.Path2D]) define(kind?.prototype, 'roundRect', roundRect);
}

installEnginePolyfills();
