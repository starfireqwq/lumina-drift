/** Three made-up shots of 24 drawings with known colours, for measuring 跨格自動上色 */
type P = [number, number];
interface Part { id: number; color: string; pts: P[] }
export interface Shot { name: string; width: number; height: number; frames: Array<{
  px: Uint8Array; truth: Uint8Array; colors: string[];
  /** Middle of each part, by part id */
  middle: Record<number, P>;
}> }

const rng = (seed: number) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
const ellipse = (cx: number, cy: number, rx: number, ry: number, rot = 0, n = 40): P[] => Array.from({ length: n }, (_, i) => {
  const a = (i / n) * Math.PI * 2, x = Math.cos(a) * rx, y = Math.sin(a) * ry;
  return [cx + x * Math.cos(rot) - y * Math.sin(rot), cy + x * Math.sin(rot) + y * Math.cos(rot)];
});
/** A tapered limb */
const limb = (x0: number, y0: number, x1: number, y1: number, r0: number, r1: number): P[] => {
  const a = Math.atan2(y1 - y0, x1 - x0), out: P[] = [];
  for (let i = 0; i <= 10; i++) { const t = a + Math.PI / 2 + (i / 10) * Math.PI; out.push([x0 + Math.cos(t) * r0, y0 + Math.sin(t) * r0]); }
  for (let i = 0; i <= 10; i++) { const t = a - Math.PI / 2 + (i / 10) * Math.PI; out.push([x1 + Math.cos(t) * r1, y1 + Math.sin(t) * r1]); }
  return out;
};

/** Painted back to front: each part covers the lines behind it, then gets its own outline */
const SCALE = 2; // the shapes are written for 960 × 720 and drawn at 1920 × 1440
function draw(parts: Part[], w: number, h: number, random: () => number, line = 4) {
  const width = w * SCALE, height = h * SCALE;
  const truth = new Uint8Array(width * height), ink = new Uint8Array(width * height);
  const colors = ['', ...new Array(255).fill('')];
  for (const part of parts) {
    colors[part.id] = part.color;
    const pts = part.pts.map(([x, y]) => [(x + (random() - 0.5) * 1.6) * SCALE, (y + (random() - 0.5) * 1.6) * SCALE] as P); // no two drawings are alike
    const y0 = Math.max(0, Math.floor(Math.min(...pts.map((p) => p[1])))), y1 = Math.min(height - 1, Math.ceil(Math.max(...pts.map((p) => p[1]))));
    for (let y = y0; y <= y1; y++) {
      const xs: number[] = [];
      for (let i = 0; i < pts.length; i++) {
        const [ax, ay] = pts[i], [bx, by] = pts[(i + 1) % pts.length];
        if (ay <= y !== by <= y) xs.push(ax + ((y - ay) / (by - ay)) * (bx - ax));
      }
      xs.sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k += 2) for (let x = Math.max(0, Math.ceil(xs[k])); x <= Math.min(width - 1, xs[k + 1]); x++) { truth[y * width + x] = part.id; ink[y * width + x] = 0; }
    }
    const open = random() < 0.25 ? Math.floor(random() * pts.length) : -1; // now and then a line does not quite meet
    for (let i = 0; i < pts.length; i++) {
      const [ax, ay] = pts[i], [bx, by] = pts[(i + 1) % pts.length];
      const len = Math.hypot(bx - ax, by - ay), steps = Math.max(1, Math.ceil(len * 2));
      for (let s = 0; s <= steps; s++) {
        if (i === open && s / 2 > 3 && s / 2 < 7) continue;
        const x = ax + ((bx - ax) * s) / steps, y = ay + ((by - ay) * s) / steps;
        for (let v = Math.floor(y - line / 2); v <= y + line / 2; v++) for (let u = Math.floor(x - line / 2); u <= x + line / 2; u++) if (u >= 0 && v >= 0 && u < width && v < height && Math.hypot(u - x, v - y) <= line / 2) ink[v * width + u] = 255;
      }
    }
  }
  const px = new Uint8Array(width * height * 4);
  for (let p = 0; p < ink.length; p++) if (ink[p]) px[p * 4 + 3] = 255;
  const middle: Record<number, P> = {};
  for (const { id, pts } of parts) middle[id] = [(pts.reduce((s, p) => s + p[0], 0) / pts.length) * SCALE, (pts.reduce((s, p) => s + p[1], 0) / pts.length) * SCALE];
  return { px, truth, colors, middle };
}

export function walkShot(seed = 7, width = 960, height = 720): Shot {
  const random = rng(seed);
  const frames = Array.from({ length: 24 }, (_, f) => {
    const t = (f / 24) * Math.PI * 2, cx = width / 2 - 140 + f * 12, bob = Math.abs(Math.sin(t)) * -10, hipY = 400 + bob, shY = 240 + bob;
    const leg = (phase: number, id: number, far: boolean): Part[] => {
      const a = Math.sin(t + phase) * 0.55, bend = Math.max(0, Math.sin(t + phase + 1.2)) * 0.9;
      const kx = cx + Math.sin(a) * 110, ky = hipY + Math.cos(a) * 110, ax = kx + Math.sin(a - bend) * 105, ay = ky + Math.cos(a - bend) * 105;
      return [{ id: id + 2, color: 'shoe', pts: ellipse(ax + 14, ay + 6, 32, 14, -(a - bend) * 0.4) }, { id: id + 1, color: far ? 'sock' : 'sock', pts: limb(kx, ky, ax, ay, 19, 13) }, { id, color: 'pants', pts: limb(cx, hipY, kx, ky, 30, 21) }];
    };
    const arm = (phase: number, id: number): Part[] => {
      const a = Math.sin(t + phase) * 0.6, e = a + 0.35;
      const ex = cx + Math.sin(a) * 78, ey = shY + 14 + Math.cos(a) * 78, hx = ex + Math.sin(e) * 74, hy = ey + Math.cos(e) * 74;
      return [{ id: id + 2, color: 'skin', pts: ellipse(hx, hy + 8, 14, 17) }, { id: id + 1, color: 'skin', pts: limb(ex, ey, hx, hy, 14, 11) }, { id, color: 'shirt', pts: limb(cx, shY + 14, ex, ey, 21, 17) }];
    };
    const hy = shY - 82, sway = Math.sin(t * 2) * 6;
    const parts: Part[] = [
      { id: 1, color: 'ground', pts: [[-20, 640], [width + 20, 640], [width + 20, height + 20], [-20, height + 20]] },
      ...arm(0, 10), ...leg(Math.PI, 20, true),
      { id: 2, color: 'bag', pts: ellipse(cx - 62, shY + 72, 40, 62, 0.08) },
      { id: 3, color: 'hair', pts: ellipse(cx - 22 - sway, hy + 14, 52, 66, 0.2) },
      ...leg(0, 30, false),
      { id: 4, color: 'shirt', pts: [[cx - 42, shY - 6], [cx + 36, shY - 6], [cx + 44, shY + 80], [cx + 34, hipY + 8], [cx - 38, hipY + 8], [cx - 46, shY + 80]] },
      { id: 5, color: 'stripe', pts: [[cx - 45, shY + 66], [cx + 43, shY + 66], [cx + 43, shY + 92], [cx - 45, shY + 92]] },
      { id: 6, color: 'belt', pts: [[cx - 40, hipY - 10], [cx + 36, hipY - 10], [cx + 35, hipY + 8], [cx - 39, hipY + 8]] },
      { id: 7, color: 'skin', pts: limb(cx, shY - 22, cx + 3, shY, 15, 17) },
      { id: 8, color: 'skin', pts: ellipse(cx + 8, hy, 47, 54) },
      { id: 9, color: 'white', pts: ellipse(cx + 30, hy + 2, 9, 13) }, { id: 40, color: 'iris', pts: ellipse(cx + 32, hy + 3, 5, 8) },
      { id: 41, color: 'skin', pts: ellipse(cx - 14, hy + 10, 9, 13) },
      { id: 42, color: 'hair', pts: [[cx - 46, hy + 2], [cx - 34, hy - 48], [cx + 6, hy - 66], [cx + 48, hy - 40], [cx + 54, hy - 12], [cx + 26, hy - 26], [cx + 8, hy - 18], [cx - 12, hy - 24], [cx - 24, hy + 6]] },
      ...arm(Math.PI, 50),
    ];
    return draw(parts, width, height, random);
  });
  return { name: 'walk', width: width * SCALE, height: height * SCALE, frames };
}

export function turnShot(seed = 21, width = 960, height = 720): Shot {
  const random = rng(seed), cx = 480, cy = 330, R = 190;
  const frames = Array.from({ length: 24 }, (_, f) => {
    const yaw = -1.0 + (f / 23) * 2.0;
    const at = (lon: number, lat: number, r = R) => { const a = lon + yaw; return { x: cx + Math.sin(a) * Math.cos(lat) * r, y: cy - Math.sin(lat) * r * 1.12, z: Math.cos(a) * Math.cos(lat), s: Math.max(0.12, Math.cos(a)) }; };
    const eye = (lon: number, id: number): Part[] => { const e = at(lon, 0.02); if (e.z < 0.2) return []; return [
      { id, color: 'white', pts: ellipse(e.x, e.y, 34 * e.s, 30) }, { id: id + 1, color: 'iris', pts: ellipse(e.x + 2 * e.s, e.y + 3, 20 * e.s, 24) },
      { id: id + 2, color: 'pupil', pts: ellipse(e.x + 2 * e.s, e.y + 5, 9 * e.s, 12) }, { id: id + 3, color: 'white', pts: ellipse(e.x - 7 * e.s, e.y - 8, 6 * e.s, 7) }]; };
    const brow = (lon: number, id: number): Part[] => { const e = at(lon, 0.3); return e.z < 0.2 ? [] : [{ id, color: 'brow', pts: ellipse(e.x, e.y, 32 * e.s, 7, 0.1 * Math.sign(lon)) }]; };
    const ear = (lon: number, id: number): Part[] => { const e = at(lon, -0.05, R * 1.02); return e.z < -0.45 ? [] : [{ id, color: 'skin', pts: ellipse(e.x, e.y, 26, 42) }, { id: id + 1, color: 'earIn', pts: ellipse(e.x, e.y + 2, 12, 24) }]; };
    const lock = (lon: number, id: number, len: number): Part[] => { const e = at(lon, 0.62, R * 1.06), g = at(lon + 0.05, 0.62 - len, R * 1.06), w = 0.2, a = at(lon - w, 0.75, R * 1.08), b = at(lon + w, 0.75, R * 1.08); return e.z < 0 ? [] : [{ id, color: 'hair', pts: [[a.x, a.y], [b.x, b.y], [(b.x + g.x) / 2 + 6, (b.y + g.y) / 2], [g.x, g.y], [(a.x + g.x) / 2 - 6, (a.y + g.y) / 2]] }]; };
    const nose = at(0, -0.22, R * 1.08), mouth = at(0, -0.52);
    const parts: Part[] = [
      { id: 1, color: 'hairBack', pts: ellipse(cx - Math.sin(yaw) * 34, cy + 40, 232, 262) },
      { id: 2, color: 'skin', pts: [[cx - 54, cy + 150], [cx + 54, cy + 150], [cx + 62, cy + 300], [cx - 62, cy + 300]] },
      { id: 3, color: 'coat', pts: [[cx - 62, cy + 262], [cx + 62, cy + 262], [cx + 290, cy + 340], [cx + 320, height + 20], [cx - 320, height + 20], [cx - 290, cy + 340]] },
      { id: 4, color: 'collar', pts: [[cx - 66, cy + 250], [cx - 4, cy + 330], [cx - 60, cy + 372], [cx - 118, cy + 280]] },
      { id: 5, color: 'collar', pts: [[cx + 66, cy + 250], [cx + 4, cy + 330], [cx + 60, cy + 372], [cx + 118, cy + 280]] },
      { id: 6, color: 'ribbon', pts: ellipse(cx, cy + 344, 26, 20) },
      ...ear(-1.45, 60), ...ear(1.45, 64),
      { id: 7, color: 'skin', pts: ellipse(cx, cy, R, R * 1.12) },
      ...eye(-0.42, 10), ...eye(0.42, 20), ...brow(-0.42, 30), ...brow(0.42, 31),
      { id: 8, color: 'nose', pts: ellipse(nose.x, nose.y, 9, 8) },
      { id: 9, color: 'mouth', pts: ellipse(mouth.x, mouth.y, 36 * mouth.s, 13) }, { id: 32, color: 'tongue', pts: ellipse(mouth.x, mouth.y + 6, 20 * mouth.s, 5) },
      { id: 33, color: 'hair', pts: [...ellipse(cx, cy - 20, R * 1.08, R * 1.18).filter(([, y]) => y < cy - 100), [cx + R * 0.92, cy - 104], [cx, cy - 128], [cx - R * 0.92, cy - 104]].sort((a, b) => Math.atan2(a[1] - (cy - 150), a[0] - cx) - Math.atan2(b[1] - (cy - 150), b[0] - cx)) as P[] },
      ...[-1.2, -0.8, -0.4, 0, 0.4, 0.8, 1.2].flatMap((lon, i) => lock(lon, 40 + i, i % 2 ? 0.55 : 0.42)),
    ];
    return draw(parts, width, height, random);
  });
  return { name: 'turn', width: width * SCALE, height: height * SCALE, frames };
}

export function hairShot(seed = 99, width = 960, height = 720): Shot {
  const random = rng(seed), cx = 380, cy = 270;
  const frames = Array.from({ length: 24 }, (_, f) => {
    const t = (f / 24) * Math.PI * 2;
    const strand = (i: number, id: number, color: string, len: number, w: number, y0: number): Part[] => {
      const left: P[] = [], right: P[] = [], mid: P[] = [];
      for (let k = 0; k <= 14; k++) {
        const u = k / 14, x = cx + 40 + u * len, y = y0 + u * u * 150 + Math.sin(t - u * 4 + i * 0.5) * 46 * u;
        const r = w * (1 - u) * (0.7 + Math.sin(u * Math.PI) * 0.6) + 1;
        left.push([x, y - r]); right.unshift([x, y + r]);
        if (k > 3 && k < 9) mid.push([x, y]);
      }
      const shine: P[] = [...mid.map(([x, y]) => [x, y - w * 0.28] as P), ...[...mid].reverse().map(([x, y]) => [x, y + w * 0.12] as P)];
      return [{ id, color, pts: [...left, ...right] }, ...(i % 2 ? [{ id: id + 1, color: 'shine', pts: shine }] : [])];
    };
    const parts: Part[] = [
      ...Array.from({ length: 4 }, (_, i) => strand(i * 2, 10 + i * 2, 'hairBack', 420 - i * 20, 34, cy - 40 + i * 58)).flat(),
      { id: 1, color: 'skin', pts: limb(cx, cy + 90, cx, cy + 210, 36, 44) },
      { id: 2, color: 'dress', pts: [[cx - 60, cy + 190], [cx + 60, cy + 190], [cx + 190, cy + 280], [cx + 200, height + 20], [cx - 200, height + 20], [cx - 190, cy + 280]] },
      ...Array.from({ length: 6 }, (_, i) => strand(i, 30 + i * 2, 'hair', 380 - i * 18, 27, cy - 80 + i * 36)).flat(),
      { id: 3, color: 'skin', pts: ellipse(cx, cy, 108, 128) },
      { id: 4, color: 'white', pts: ellipse(cx - 44, cy + 10, 20, 18) }, { id: 5, color: 'iris', pts: ellipse(cx - 46, cy + 11, 11, 14) },
      { id: 6, color: 'white', pts: ellipse(cx + 24, cy + 10, 22, 18) }, { id: 7, color: 'iris', pts: ellipse(cx + 22, cy + 11, 12, 14) },
      { id: 8, color: 'mouth', pts: ellipse(cx - 12, cy + 72, 22, 7) },
      { id: 9, color: 'hair', pts: [[cx - 116, cy + 6], [cx - 96, cy - 100], [cx, cy - 146], [cx + 100, cy - 96], [cx + 118, cy + 20], [cx + 84, cy - 34 + Math.sin(t) * 5], [cx + 40, cy - 50], [cx + 6, cy - 22 + Math.sin(t + 1) * 6], [cx - 34, cy - 52], [cx - 74, cy - 18 + Math.sin(t + 2) * 6]] },
      { id: 50, color: 'ribbon', pts: ellipse(cx + 92, cy - 70, 30, 17, 0.6 + Math.sin(t) * 0.1) }, { id: 51, color: 'ribbon', pts: ellipse(cx + 122, cy - 96, 28, 15, -0.7 + Math.sin(t) * 0.1) }, { id: 52, color: 'pin', pts: ellipse(cx + 106, cy - 82, 10, 10) },
    ];
    return draw(parts, width, height, random);
  });
  return { name: 'hair', width: width * SCALE, height: height * SCALE, frames };
}
