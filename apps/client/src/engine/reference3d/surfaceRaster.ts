/**
 * Finds which texels of an object's texture a brush, or a picture seen from the camera, lands on.
 * Works on the real triangles in world space, so a stroke keeps its width everywhere, runs on across
 * texture seams and never touches a neighbour that only happens to lie beside it in the texture.
 *
 * Texture rows start at v = 0. No three.js or DOM in here.
 */

export interface PaintGeometry {
  /** World positions, xyz per vertex */
  pos: Float32Array;
  uv: Float32Array;
  index: Uint32Array;
}

type V3 = readonly [number, number, number];

/** Calls `at` for every texel of a triangle (barycentric weights included), grown by `grow` texels to cover seams */
function eachTexel(
  x0: number, y0: number, x1: number, y1: number, x2: number, y2: number, size: number, grow: number,
  at: (x: number, y: number, w0: number, w1: number, w2: number) => void,
) {
  const area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
  if (Math.abs(area) < 1e-9) return;
  const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2) - grow)), maxX = Math.min(size - 1, Math.ceil(Math.max(x0, x1, x2) + grow));
  const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2) - grow)), maxY = Math.min(size - 1, Math.ceil(Math.max(y0, y1, y2) + grow));
  // How far outside each edge still counts, as a weight
  const g0 = (-grow * Math.hypot(x2 - x1, y2 - y1)) / Math.abs(area);
  const g1 = (-grow * Math.hypot(x0 - x2, y0 - y2)) / Math.abs(area);
  const g2 = (-grow * Math.hypot(x1 - x0, y1 - y0)) / Math.abs(area);
  for (let y = minY; y <= maxY; y++) {
    const py = y + 0.5;
    for (let x = minX; x <= maxX; x++) {
      const px = x + 0.5;
      const w0 = ((x1 - px) * (y2 - py) - (x2 - px) * (y1 - py)) / area;
      if (w0 < g0) continue;
      const w1 = ((x2 - px) * (y0 - py) - (x0 - px) * (y2 - py)) / area;
      if (w1 < g1) continue;
      const w2 = 1 - w0 - w1;
      if (w2 < g2) continue;
      at(x, y, w0, w1, w2);
    }
  }
}

const SEAM = 1.5;

/** Brush: texels within `radius` of the line a-b (world), on surfaces facing the same way as `normal` */
export function coverStroke(
  geo: PaintGeometry, size: number, a: V3, b: V3, normal: V3, radius: number,
  put: (texel: number, coverage: number) => void,
) {
  const { pos, uv, index } = geo;
  const lo = [0, 1, 2].map((k) => Math.min(a[k], b[k]) - radius), hi = [0, 1, 2].map((k) => Math.max(a[k], b[k]) + radius);
  const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
  const len2 = dx * dx + dy * dy + dz * dz;
  for (let t = 0; t < index.length; t += 3) {
    const i = index[t] * 3, j = index[t + 1] * 3, k = index[t + 2] * 3;
    if ((pos[i] < lo[0] && pos[j] < lo[0] && pos[k] < lo[0]) || (pos[i] > hi[0] && pos[j] > hi[0] && pos[k] > hi[0])) continue;
    if ((pos[i + 1] < lo[1] && pos[j + 1] < lo[1] && pos[k + 1] < lo[1]) || (pos[i + 1] > hi[1] && pos[j + 1] > hi[1] && pos[k + 1] > hi[1])) continue;
    if ((pos[i + 2] < lo[2] && pos[j + 2] < lo[2] && pos[k + 2] < lo[2]) || (pos[i + 2] > hi[2] && pos[j + 2] > hi[2] && pos[k + 2] > hi[2])) continue;
    const ex = pos[j] - pos[i], ey = pos[j + 1] - pos[i + 1], ez = pos[j + 2] - pos[i + 2];
    const fx = pos[k] - pos[i], fy = pos[k + 1] - pos[i + 1], fz = pos[k + 2] - pos[i + 2];
    const nx = ey * fz - ez * fy, ny = ez * fx - ex * fz, nz = ex * fy - ey * fx;
    const nl = Math.hypot(nx, ny, nz);
    if (nl < 1e-12 || nx * normal[0] + ny * normal[1] + nz * normal[2] <= nl * 0.05) continue;
    const p = index[t] * 2, q = index[t + 1] * 2, r = index[t + 2] * 2;
    const ux0 = uv[p] * size, uy0 = uv[p + 1] * size, ux1 = uv[q] * size, uy1 = uv[q + 1] * size, ux2 = uv[r] * size, uy2 = uv[r + 1] * size;
    // The edge fades over about one texel
    const texel = Math.sqrt(nl / Math.max(1e-9, Math.abs((ux1 - ux0) * (uy2 - uy0) - (ux2 - ux0) * (uy1 - uy0))));
    eachTexel(ux0, uy0, ux1, uy1, ux2, uy2, size, SEAM, (x, y, w0, w1, w2) => {
      const wx = pos[i] * w0 + pos[j] * w1 + pos[k] * w2 - a[0];
      const wy = pos[i + 1] * w0 + pos[j + 1] * w1 + pos[k + 1] * w2 - a[1];
      const wz = pos[i + 2] * w0 + pos[j + 2] * w1 + pos[k + 2] * w2 - a[2];
      const s = len2 > 0 ? Math.max(0, Math.min(1, (wx * dx + wy * dy + wz * dz) / len2)) : 0;
      const c = (radius - Math.hypot(wx - dx * s, wy - dy * s, wz - dz * s)) / texel + 0.5;
      if (c > 0) put(y * size + x, c < 1 ? c : 1);
    });
  }
}

/**
 * Picture: texels the camera can see, with where each lands in the view.
 * @param viewProj column-major world-to-clip matrix
 * @param put receives the texel and its place in the view, 0..1 from the top left
 */
export function coverView(
  geo: PaintGeometry, size: number, viewProj: ArrayLike<number>, aspect: number,
  put: (texel: number, u: number, v: number) => void,
) {
  const { pos, uv, index } = geo;
  const m = viewProj;
  const n = pos.length / 3;
  const H = Math.round(Math.sqrt((900 * 900) / Math.max(0.1, aspect))), W = Math.round(H * aspect);
  const sx = new Float32Array(n), sy = new Float32Array(n), sw = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
    const w = m[3] * x + m[7] * y + m[11] * z + m[15];
    sw[i] = w;
    if (w <= 1e-4) continue;
    sx[i] = ((m[0] * x + m[4] * y + m[8] * z + m[12]) / w + 1) * 0.5 * W;
    sy[i] = (1 - (m[1] * x + m[5] * y + m[9] * z + m[13]) / w) * 0.5 * H;
  }
  // What is nearest at each view pixel; negative when its back is showing
  const near = new Float32Array(W * H);
  const facing = new Int8Array(index.length / 3);
  for (let t = 0; t < index.length; t += 3) {
    const a = index[t], b = index[t + 1], c = index[t + 2];
    if (sw[a] <= 1e-4 || sw[b] <= 1e-4 || sw[c] <= 1e-4) continue;
    const area = (sx[b] - sx[a]) * (sy[c] - sy[a]) - (sx[c] - sx[a]) * (sy[b] - sy[a]);
    const side = area < 0 ? 1 : -1; // y runs down in the view
    facing[t / 3] = side;
    if (Math.max(sx[a], sx[b], sx[c]) < 0 || Math.min(sx[a], sx[b], sx[c]) > W || Math.max(sy[a], sy[b], sy[c]) < 0 || Math.min(sy[a], sy[b], sy[c]) > H) continue;
    const wide = Math.max(W, H);
    eachTexel(sx[a], sy[a], sx[b], sy[b], sx[c], sy[c], wide, 0.5, (x, y, w0, w1, w2) => {
      if (x >= W || y >= H) return;
      const depth = 1 / Math.max(1e-6, w0 / sw[a] + w1 / sw[b] + w2 / sw[c]);
      const at = y * W + x;
      if (near[at] === 0 || depth < Math.abs(near[at])) near[at] = depth * side;
    });
  }
  for (let t = 0; t < index.length; t += 3) {
    const side = facing[t / 3];
    if (!side) continue;
    const a = index[t], b = index[t + 1], c = index[t + 2];
    eachTexel(uv[a * 2] * size, uv[a * 2 + 1] * size, uv[b * 2] * size, uv[b * 2 + 1] * size, uv[c * 2] * size, uv[c * 2 + 1] * size, size, SEAM, (x, y, w0, w1, w2) => {
      const px = pos[a * 3] * w0 + pos[b * 3] * w1 + pos[c * 3] * w2;
      const py = pos[a * 3 + 1] * w0 + pos[b * 3 + 1] * w1 + pos[c * 3 + 1] * w2;
      const pz = pos[a * 3 + 2] * w0 + pos[b * 3 + 2] * w1 + pos[c * 3 + 2] * w2;
      const w = m[3] * px + m[7] * py + m[11] * pz + m[15];
      if (w <= 1e-4) return;
      const u = ((m[0] * px + m[4] * py + m[8] * pz + m[12]) / w + 1) * 0.5, v = (1 - (m[1] * px + m[5] * py + m[9] * pz + m[13]) / w) * 0.5;
      if (u < 0 || u >= 1 || v < 0 || v >= 1) return;
      const cx = Math.floor(u * W), cy = Math.floor(v * H);
      // Hidden when everything around that view pixel is clearly nearer, or it is the other side of a thin sheet
      let far = 0, same = false;
      for (let oy = -1; oy <= 1; oy++) for (let ox = -1; ox <= 1; ox++) {
        const qx = cx + ox, qy = cy + oy;
        if (qx < 0 || qy < 0 || qx >= W || qy >= H) continue;
        const d = near[qy * W + qx];
        if (d === 0) continue;
        far = Math.max(far, Math.abs(d));
        if (d > 0 === side > 0) same = true;
      }
      if (same && w <= far * 1.002 + 0.004) put(y * size + x, u, v);
    });
  }
}

/** Outlines of the texture's islands: uv pairs of every edge that only one triangle uses */
export function islandOutlines(geo: Pick<PaintGeometry, 'uv' | 'index'>): Float32Array {
  const { uv, index } = geo;
  const key = (i: number) => Math.round(uv[i * 2] * 8192) * 16384 + Math.round(uv[i * 2 + 1] * 8192);
  const edges = new Map<string, [number, number] | null>();
  for (let t = 0; t < index.length; t += 3) for (let e = 0; e < 3; e++) {
    const a = index[t + e], b = index[t + ((e + 1) % 3)];
    const ka = key(a), kb = key(b);
    if (ka === kb) continue;
    const k = ka < kb ? `${ka},${kb}` : `${kb},${ka}`;
    edges.set(k, edges.has(k) ? null : [a, b]);
  }
  const out: number[] = [];
  for (const e of edges.values()) if (e) out.push(uv[e[0] * 2], uv[e[0] * 2 + 1], uv[e[1] * 2], uv[e[1] * 2 + 1]);
  return new Float32Array(out);
}
