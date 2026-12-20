/**
 * Pure non-overlapping UV atlas packing math for built-in 3D mannequins and multi-part props.
 * Ensures every face of every limb/block occupies its own disjoint [u0, v0, u1, v1] sub-rectangle
 * in [0, 1] x [0, 1] so painting on one surface NEVER mirrors onto other faces or body parts.
 */

export type UVRect = [u0: number, v0: number, u1: number, v1: number];

/**
 * Partition [0, 1] x [0, 1] into a clean grid of disjoint tiles for `totalParts` parts.
 */
export function computeGridTile(partIndex: number, totalParts: number, gutter = 0.012): UVRect {
  const n = Math.max(1, totalParts);
  const idx = Math.max(0, Math.min(n - 1, partIndex));
  if (n === 1) return [0, 0, 1, 1];
  const cols = Math.ceil(Math.sqrt(n));
  const rows = Math.ceil(n / cols);
  const col = idx % cols;
  const row = Math.floor(idx / cols);
  const cw = 1 / cols;
  const ch = 1 / rows;
  const padU = cw * gutter;
  const padV = ch * gutter;
  return [
    col * cw + padU,
    row * ch + padV,
    (col + 1) * cw - padU,
    (row + 1) * ch - padV,
  ];
}

/**
 * Unpack the 6 faces (+X, -X, +Y, -Y, +Z, -Z) of a box into a 3x2 grid inside `tile`,
 * with small gutter padding so bilinear texture filtering never bleeds across seams.
 */
export function computeBoxFaceRect(tile: UVRect, faceIndex: number, gutter = 0.03): UVRect {
  const [tu0, tv0, tu1, tv1] = tile;
  const tw = tu1 - tu0;
  const th = tv1 - tv0;
  const f = Math.max(0, Math.min(5, Math.floor(faceIndex)));
  const col = f % 3;
  const row = Math.floor(f / 3);
  const fw = tw / 3;
  const fh = th / 2;
  const padU = fw * gutter;
  const padV = fh * gutter;
  return [
    tu0 + col * fw + padU,
    tv0 + row * fh + padV,
    tu0 + (col + 1) * fw - padU,
    tv0 + (row + 1) * fh - padV,
  ];
}

/** Returns true if two UV rectangles overlap with non-zero area (used for invariant testing). */
export function uvRectsOverlap(a: UVRect, b: UVRect, eps = 1e-6): boolean {
  return a[0] < b[2] - eps && a[2] > b[0] + eps && a[1] < b[3] - eps && a[3] > b[1] + eps;
}
