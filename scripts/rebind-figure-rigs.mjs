/**
 * X2 (29.3) Figure Rig Calibration, Smooth Weight Redistribution & 30-Joint Finger Rigging.
 *
 * Processes the 9 mannequin `.bin` files in `apps/client/public/figures/`:
 *   shino, shibu, vita, female, fumiriya, hoodie, male, twintail, vivi
 *
 * 1. Calibrates the 19 core joints (shoulder, elbow, wrist, hip, knee, ankle) to their
 *    true mesh cross-section centers with strict left/right symmetry.
 * 2. Eliminates cross-limb weight contamination (e.g. thighL/thighR pulling each other,
 *    arm/leg mixing, cross-finger mixing) and applies topology-aware Laplacian smoothing
 *    across anatomical transitions (shoulder/armpit, groin, elbow, knee, wrist, ankle).
 *    Every vertex is guaranteed <= 4 bones, sorted strongest-first, sum(weights) === 255.
 * 3. Extracts all 5 fingers on both hands from the welded mesh geodesic graph, places
 *    15 left + 15 right finger joints (3 per finger) with local right-handed frames
 *    strictly aligned to `hand.bin` / `HAND_POSES`, and computes smooth per-finger weights.
 *
 * Usage:
 *   node scripts/rebind-figure-rigs.mjs --check   (read-only diagnostics)
 *   node scripts/rebind-figure-rigs.mjs --write   (update .bin files & verify invariants)
 */
import fs from 'node:fs';
import path from 'node:path';

const FIGURES_DIR = path.resolve('apps/client/public/figures');
const FIGURE_FILES = ['shino', 'shibu', 'vita', 'female', 'fumiriya', 'hoodie', 'male', 'twintail', 'vivi'];

const ORDER = [
  'hips', 'spine', 'chest', 'neck', 'head',
  'shoulderL', 'upperArmL', 'forearmL', 'handL',
  'shoulderR', 'upperArmR', 'forearmR', 'handR',
  'thighL', 'shinL', 'footL',
  'thighR', 'shinR', 'footR',
];
const IDX = Object.fromEntries(ORDER.map((n, i) => [n, i]));
const FINGER_NAMES = ['thumb', 'index', 'middle', 'ring', 'pinky'];

// Bone groups for strict anti-contamination filtering:
// Two bones may share weights on a vertex ONLY if they are anatomically adjacent (distance <= 1 in bone adjacency graph,
// or same torso/shoulder hub). Strictly forbids L/R limb cross-mixing and arm/leg cross-mixing.
const ALLOWED_NEIGHBORS = (() => {
  const m = Array.from({ length: 49 }, () => new Set());
  const link = (a, b) => { m[a].add(b); m[b].add(a); };
  for (let i = 0; i < 49; i++) m[i].add(i);
  // Spine chain
  link(IDX.hips, IDX.spine);
  link(IDX.spine, IDX.chest);
  link(IDX.chest, IDX.neck);
  link(IDX.neck, IDX.head);
  link(IDX.hips, IDX.chest); // dress/coat overlap on torso
  link(IDX.chest, IDX.head); // hair/collar overlap
  // Left arm chain
  link(IDX.chest, IDX.shoulderL);
  link(IDX.spine, IDX.shoulderL);
  link(IDX.neck, IDX.shoulderL);
  link(IDX.shoulderL, IDX.upperArmL);
  link(IDX.chest, IDX.upperArmL); // armpit smooth transition
  link(IDX.upperArmL, IDX.forearmL);
  link(IDX.forearmL, IDX.handL);
  // Right arm chain
  link(IDX.chest, IDX.shoulderR);
  link(IDX.spine, IDX.shoulderR);
  link(IDX.neck, IDX.shoulderR);
  link(IDX.shoulderR, IDX.upperArmR);
  link(IDX.chest, IDX.upperArmR); // armpit smooth transition
  link(IDX.upperArmR, IDX.forearmR);
  link(IDX.forearmR, IDX.handR);
  // Left leg chain (NEVER linked to right leg!)
  link(IDX.hips, IDX.thighL);
  link(IDX.spine, IDX.thighL); // skirt/hip transition
  link(IDX.thighL, IDX.shinL);
  link(IDX.shinL, IDX.footL);
  // Right leg chain (NEVER linked to left leg!)
  link(IDX.hips, IDX.thighR);
  link(IDX.spine, IDX.thighR);
  link(IDX.thighR, IDX.shinR);
  link(IDX.shinR, IDX.footR);
  // Left fingers (19..33) & Right fingers (34..48)
  for (let side = 0; side < 2; side++) {
    const handIdx = side === 0 ? IDX.handL : IDX.handR;
    const base = 19 + side * 15;
    for (let f = 0; f < 5; f++) {
      const f1 = base + f * 3;
      const f2 = f1 + 1;
      const f3 = f1 + 2;
      link(handIdx, f1);
      link(f1, f2);
      link(f2, f3);
    }
  }
  return m;
})();

function isLeftLimb(b) { return b === 5 || b === 6 || b === 7 || b === 8 || b === 13 || b === 14 || b === 15 || (b >= 19 && b <= 33); }
function isRightLimb(b) { return b === 9 || b === 10 || b === 11 || b === 12 || b === 16 || b === 17 || b === 18 || (b >= 34 && b <= 48); }

// Vector helpers
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const norm = (a) => { const l = len(a); return l > 1e-8 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 1, 0]; };

/** Convert a 3x3 orthonormal right-handed rotation matrix (columns X, Y, Z) into quaternion [qx, qy, qz, qw]. */
function basisToQuat(X, Y, Z) {
  const m00 = X[0], m01 = Y[0], m02 = Z[0];
  const m10 = X[1], m11 = Y[1], m12 = Z[1];
  const m20 = X[2], m21 = Y[2], m22 = Z[2];
  const trace = m00 + m11 + m22;
  let qw, qx, qy, qz;
  if (trace > 0) {
    const s = 0.5 / Math.sqrt(trace + 1.0);
    qw = 0.25 / s;
    qx = (m21 - m12) * s;
    qy = (m02 - m20) * s;
    qz = (m10 - m01) * s;
  } else if (m00 > m11 && m00 > m22) {
    const s = 2.0 * Math.sqrt(1.0 + m00 - m11 - m22);
    qw = (m21 - m12) / s;
    qx = 0.25 * s;
    qy = (m01 + m10) / s;
    qz = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = 2.0 * Math.sqrt(1.0 + m11 - m00 - m22);
    qw = (m02 - m20) / s;
    qx = (m01 + m10) / s;
    qy = 0.25 * s;
    qz = (m12 + m21) / s;
  } else {
    const s = 2.0 * Math.sqrt(1.0 + m22 - m00 - m11);
    qw = (m10 - m01) / s;
    qx = (m02 + m20) / s;
    qy = (m12 + m21) / s;
    qz = 0.25 * s;
  }
  const ql = Math.hypot(qx, qy, qz, qw) || 1;
  return [qx / ql, qy / ql, qz / ql, qw / ql];
}

function readBin(filePath) {
  const buf = fs.readFileSync(filePath);
  const headLen = buf.readUInt32LE(0);
  const head = JSON.parse(buf.subarray(4, 4 + headLen).toString('utf8'));
  let at = 4 + headLen;
  const n = head.verts;
  const pRaw = new Int16Array(buf.buffer, buf.byteOffset + at, n * 4); at += n * 8;
  const qRaw = new Int8Array(buf.buffer, buf.byteOffset + at, n * 4); at += n * 4;
  const uRaw = new Uint16Array(buf.buffer, buf.byteOffset + at, n * 2); at += n * 4;
  const siRaw = new Uint8Array(buf.buffer, buf.byteOffset + at, n * 4); at += n * 4;
  const swRaw = new Uint8Array(buf.buffer, buf.byteOffset + at, n * 4); at += n * 4;
  const triBytes = (head.tris * 3 + (head.tris % 2)) * 2;
  const triBuf = Buffer.from(buf.subarray(at, at + triBytes));
  const tris = new Uint16Array(buf.buffer, buf.byteOffset + at, head.tris * 3); at += triBytes;
  const imgBuf = Buffer.from(buf.subarray(at, at + head.image));

  const positions = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    positions[i * 3] = pRaw[i * 4] * head.scale;
    positions[i * 3 + 1] = pRaw[i * 4 + 1] * head.scale;
    positions[i * 3 + 2] = pRaw[i * 4 + 2] * head.scale;
  }

  return {
    head,
    positions,
    pBuf: Buffer.from(buf.subarray(4 + headLen, 4 + headLen + n * 8)),
    qBuf: Buffer.from(buf.subarray(4 + headLen + n * 8, 4 + headLen + n * 12)),
    uBuf: Buffer.from(buf.subarray(4 + headLen + n * 12, 4 + headLen + n * 16)),
    si: new Uint8Array(siRaw),
    sw: new Uint8Array(swRaw),
    tris,
    triBuf,
    imgBuf,
  };
}

function writeBin(filePath, parsed, head, si, sw) {
  const headStr = JSON.stringify(head);
  let headBuf = Buffer.from(headStr, 'utf8');
  const pad = (4 - (headBuf.length % 4)) % 4;
  if (pad) headBuf = Buffer.concat([headBuf, Buffer.alloc(pad, 0x20)]);
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32LE(headBuf.length, 0);
  const out = Buffer.concat([
    lenBuf,
    headBuf,
    parsed.pBuf,
    parsed.qBuf,
    parsed.uBuf,
    Buffer.from(si.buffer, si.byteOffset, si.byteLength),
    Buffer.from(sw.buffer, sw.byteOffset, sw.byteLength),
    parsed.triBuf,
    parsed.imgBuf,
  ]);
  fs.writeFileSync(filePath, out);
  return out.length;
}

/** Robust trimmed mean (drops top/bottom 15% outliers along each axis to resist loose sleeves/skirts). */
function trimmedCenter(pts) {
  if (!pts.length) return null;
  const out = [0, 0, 0];
  for (let axis = 0; axis < 3; axis++) {
    const vals = pts.map((p) => p[axis]).sort((a, b) => a - b);
    const lo = Math.floor(vals.length * 0.15);
    const hi = Math.max(lo + 1, Math.ceil(vals.length * 0.85));
    let s = 0;
    for (let i = lo; i < hi; i++) s += vals[i];
    out[axis] = s / (hi - lo);
  }
  return out;
}

/** Calibrate 19 mannequin joints to mesh cross-section centers with strict L/R symmetry. */
function calibrateJoints(positions, si, sw, origJoints) {
  const n = positions.length / 3;
  const joints = origJoints.map((j) => [...j]);
  const pos = (i) => [positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]];

  const arm = Math.abs(joints[7][0] - joints[6][0]) / 0.22;
  const leg = dist(joints[13], joints[14]) / 0.38;
  const sampleSlice = (center, axis, band, maxRad, allowedBones, sideSign = 0) => {
    const pts = [];
    for (let i = 0; i < n; i++) {
      const maj = si[i * 4];
      if (!allowedBones.includes(maj) || sw[i * 4] < 85) continue;
      const p = pos(i);
      if (sideSign > 0 && p[0] < 0.012) continue;
      if (sideSign < 0 && p[0] > -0.012) continue;
      const dAxis = axis === 'x' ? Math.abs(p[0] - center[0]) : Math.abs(p[1] - center[1]);
      if (dAxis <= band && dist(p, center) <= maxRad) pts.push(p);
    }
    if (pts.length < 8) return trimmedCenter(pts);
    // Opposite surface quantiles give equal influence to both sides even on dense seams.
    return center.map((_, k) => {
      const values = pts.map(p => p[k]).sort((a, b) => a - b);
      const trim = Math.floor(values.length * 0.08);
      return (values[trim] + values[values.length - 1 - trim]) / 2;
    });
  };

  // Calibrate left-side joints, then mirror cleanly to right-side joints (average with right-side slice too!)
  const pairs = [
    { l: IDX.upperArmL, r: IDX.upperArmR, axis: 'x', band: 0.018, rad: 0.085, bonesL: [IDX.shoulderL, IDX.upperArmL], bonesR: [IDX.shoulderR, IDX.upperArmR], clampShift: 0.014 },
    { l: IDX.forearmL,  r: IDX.forearmR,  axis: 'x', band: 0.016, rad: 0.068, bonesL: [IDX.upperArmL, IDX.forearmL], bonesR: [IDX.upperArmR, IDX.forearmR], clampShift: 0.015 },
    { l: IDX.handL,     r: IDX.handR,     axis: 'x', band: 0.012, rad: 0.050, bonesL: [IDX.forearmL, IDX.handL], bonesR: [IDX.forearmR, IDX.handR], clampShift: 0.012 },
    { l: IDX.thighL,    r: IDX.thighR,    axis: 'y', band: 0.022, rad: 0.110, bonesL: [IDX.thighL], bonesR: [IDX.thighR], clampShift: 0.016 },
    { l: IDX.shinL,     r: IDX.shinR,     axis: 'y', band: 0.020, rad: 0.082, bonesL: [IDX.thighL, IDX.shinL], bonesR: [IDX.thighR, IDX.shinR], clampShift: 0.014 },
    { l: IDX.footL,     r: IDX.footR,     axis: 'y', band: 0.016, rad: 0.065, bonesL: [IDX.shinL, IDX.footL], bonesR: [IDX.shinR, IDX.footR], clampShift: 0.012 },
  ];

  const report = {};
  for (const spec of pairs) {
    const scale = spec.axis === 'x' ? arm : leg;
    const longArm = spec.l === IDX.forearmL || spec.l === IDX.upperArmL;
    const radius = scale * (longArm ? 0.145 : spec.rad * 1.2);
    const band = spec.band * scale * 1.3;
    const cL = sampleSlice(joints[spec.l], spec.axis, band, radius, spec.bonesL, 1);
    const cR = sampleSlice(joints[spec.r], spec.axis, band, radius, spec.bonesR, -1);
    if (!cL || !cR) {
      const [x, y, z] = joints[spec.l];
      joints[spec.r] = [-x, y, z];
      continue;
    }
    // Symmetrize L and R target centers
    const symX = (Math.abs(cL[0]) + Math.abs(cR[0])) * 0.5;
    const symY = (cL[1] + cR[1]) * 0.5;
    const symZ = (cL[2] + cR[2]) * 0.5;
    const before = [...joints[spec.l]];
    const limit = longArm ? radius * 0.6 : spec.clampShift * scale;
    const clampDelta = (cur, target) => cur + Math.max(-limit, Math.min(limit, target - cur));
    if (spec.axis === 'x') {
      // Arms extend along X: center Y & Z to cross-section center
      const ny = clampDelta(joints[spec.l][1], symY);
      const nz = clampDelta(joints[spec.l][2], symZ);
      const nx = (Math.abs(joints[spec.l][0]) + Math.abs(joints[spec.r][0])) * 0.5;
      joints[spec.l] = [nx, ny, nz];
      joints[spec.r] = [-nx, ny, nz];
    } else {
      // Legs extend along Y: center X & Z to cross-section center
      const nx = clampDelta(Math.abs(joints[spec.l][0]), symX);
      const nz = clampDelta(joints[spec.l][2], symZ);
      const ny = (joints[spec.l][1] + joints[spec.r][1]) * 0.5;
      joints[spec.l] = [nx, ny, nz];
      joints[spec.r] = [-nx, ny, nz];
    }
    report[ORDER[spec.l]] = {
      shiftMm: +(dist(before, joints[spec.l]) * 1000).toFixed(1),
    };
  }
  // Suppress isolated elbow offsets (partial slices, cuffs) while retaining slight bent arms.
  for (const axis of [1, 2]) {
    const mid = (joints[6][axis] + joints[8][axis]) / 2;
    const slack = arm * 0.026;
    joints[7][axis] = joints[11][axis] = Math.max(mid - slack, Math.min(mid + slack, joints[7][axis]));
  }
  report.forearmL = { shiftMm: +(dist(origJoints[7], joints[7]) * 1000).toFixed(1) };
  // Keep shoulderL/R strictly symmetric and smoothly bridging chest -> upperArm
  const shX = (Math.abs(joints[IDX.shoulderL][0]) + Math.abs(joints[IDX.shoulderR][0])) * 0.5;
  const shY = (joints[IDX.shoulderL][1] + joints[IDX.shoulderR][1]) * 0.5;
  const shZ = joints[IDX.chest][2] * 0.55 + joints[IDX.upperArmL][2] * 0.45;
  joints[IDX.shoulderL] = [shX, shY, shZ];
  joints[IDX.shoulderR] = [-shX, shY, shZ];
  // Centerline joints strictly X = 0
  for (const ci of [IDX.hips, IDX.spine, IDX.chest, IDX.neck, IDX.head]) {
    joints[ci][0] = 0;
  }

  return { joints, report };
}

/** Build welded vertex graph (merging duplicate UV-seam vertices by quantized 3D position). */
function buildWeldedGraph(positions, tris) {
  const n = positions.length / 3;
  const vToW = new Int32Array(n);
  const wPos = [];
  const wVerts = [];
  const keyMap = new Map();
  for (let i = 0; i < n; i++) {
    const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
    const k = `${Math.round(x * 2000)},${Math.round(y * 2000)},${Math.round(z * 2000)}`;
    let w = keyMap.get(k);
    if (w === undefined) {
      w = wPos.length;
      keyMap.set(k, w);
      wPos.push([x, y, z]);
      wVerts.push([]);
    }
    vToW[i] = w;
    wVerts[w].push(i);
  }
  const adj = Array.from({ length: wPos.length }, () => new Set());
  for (let t = 0; t < tris.length; t += 3) {
    const a = vToW[tris[t]], b = vToW[tris[t + 1]], c = vToW[tris[t + 2]];
    if (a !== b) { adj[a].add(b); adj[b].add(a); }
    if (b !== c) { adj[b].add(c); adj[c].add(b); }
    if (c !== a) { adj[c].add(a); adj[a].add(c); }
  }
  return { vToW, wPos, wVerts, adj };
}

/** Normalize a Map<bone, weight> into top-4 integer bytes summing strictly to 255. */
function packTop4(weightsMap, fallbackBone) {
  const entries = [...weightsMap.entries()].filter(([, w]) => w > 1e-6).sort((a, b) => b[1] - a[1]).slice(0, 4);
  if (!entries.length) return { idx: [fallbackBone, 0, 0, 0], wt: [255, 0, 0, 0] };
  const total = entries.reduce((s, [, w]) => s + w, 0);
  const floats = entries.map(([b, w]) => [b, (w / total) * 255]);
  const ints = floats.map(([b, f]) => [b, Math.floor(f), f - Math.floor(f)]);
  let rem = 255 - ints.reduce((s, x) => s + x[1], 0);
  const order = ints.map((x, i) => [i, x[2]]).sort((a, b) => b[1] - a[1]);
  for (let k = 0; k < rem; k++) ints[order[k % order.length][0]][1] += 1;
  // Drop zero-weight slots and re-sort strongest-first
  const nonZero = ints.filter((x) => x[1] > 0).sort((a, b) => b[1] - a[1]);
  const idx = [0, 0, 0, 0];
  const wt = [0, 0, 0, 0];
  for (let k = 0; k < nonZero.length; k++) {
    idx[k] = nonZero[k][0];
    wt[k] = nonZero[k][1];
  }
  return { idx, wt };
}

/**
 * Clean cross-limb contamination and smooth joint transitions on the 19 core bones
 * using welded-graph Laplacian diffusion restricted to anatomically adjacent bones.
 */
function redistributeBodyWeights(positions, si, sw, joints, graph) {
  const n = positions.length / 3;
  const { vToW, wPos, wVerts, adj } = graph;
  const W = wPos.length;

  // Step 1: Aggregate welded vertex weights & strip illegal cross-limb mixing
  const maps = Array.from({ length: W }, () => new Map());
  const primaryBone = new Uint8Array(W);
  for (let w = 0; w < W; w++) {
    const acc = new Map();
    for (const vi of wVerts[w]) {
      for (let s = 0; s < 4; s++) {
        const wt = sw[vi * 4 + s];
        if (!wt) continue;
        let b = si[vi * 4 + s];
        // Idempotency: collapse any existing finger weights back into handL/handR before re-rigging
        if (b >= 19 && b <= 33) b = IDX.handL;
        else if (b >= 34 && b <= 48) b = IDX.handR;
        else if (b >= 19) continue;
        acc.set(b, (acc.get(b) ?? 0) + wt);
      }
    }
    const px = wPos[w][0];
    // Determine dominant bone; if near midline with conflicting L/R limbs, resolve by spatial side px
    const sorted = [...acc.entries()].sort((a, b) => b[1] - a[1]);
    let dom = sorted[0]?.[0] ?? IDX.hips;
    // Prevent wrong-side thigh/arm assignment across midline
    if (isLeftLimb(dom) && px < -0.008) {
      const twin = dom === IDX.thighL ? IDX.thighR : dom === IDX.shinL ? IDX.shinR : dom === IDX.footL ? IDX.footR : dom;
      if (acc.has(twin)) dom = twin;
    } else if (isRightLimb(dom) && px > 0.008) {
      const twin = dom === IDX.thighR ? IDX.thighL : dom === IDX.shinR ? IDX.shinL : dom === IDX.footR ? IDX.footL : dom;
      if (acc.has(twin)) dom = twin;
    }
    primaryBone[w] = dom;

    // Filter out any bone that is NOT anatomically allowed with `dom`
    // (e.g. eliminates thighL+thighR cross-pull, arm+leg cross-pull, left+right arm cross-pull)
    const allowed = ALLOWED_NEIGHBORS[dom];
    const clean = new Map();
    let sum = 0;
    for (const [b, wt] of acc.entries()) {
      if (allowed.has(b)) {
        // Also strictly forbid L/R limb coexistence even if dom is hips/spine/chest:
        clean.set(b, wt);
        sum += wt;
      } else if ((dom === IDX.thighL && b === IDX.thighR) || (dom === IDX.thighR && b === IDX.thighL)) {
        // Redirect cross-thigh spill smoothly into hips (pelvis/groin bridge)
        clean.set(IDX.hips, (clean.get(IDX.hips) ?? 0) + wt * 0.75);
        clean.set(dom, (clean.get(dom) ?? 0) + wt * 0.25);
        sum += wt;
      }
    }
    // If dominant is hips/spine/chest, do not mix BOTH left and right limbs on the exact same vertex
    if (!isLeftLimb(dom) && !isRightLimb(dom)) {
      let sumL = 0, sumR = 0;
      for (const [b, wt] of clean.entries()) {
        if (isLeftLimb(b)) sumL += wt;
        if (isRightLimb(b)) sumR += wt;
      }
      if (sumL > 0 && sumR > 0) {
        const dropLeft = px < 0 || (Math.abs(px) <= 1e-4 && sumR > sumL);
        for (const [b, wt] of [...clean.entries()]) {
          if (dropLeft ? isLeftLimb(b) : isRightLimb(b)) {
            clean.delete(b);
            clean.set(dom, (clean.get(dom) ?? 0) + wt);
          }
        }
      }
    }
    if (sum <= 1e-6) {
      clean.set(dom, 1);
      sum = 1;
    }
    for (const [b, wt] of clean.entries()) clean.set(b, wt / sum);
    maps[w] = clean;
  }

  // Step 2: Compute joint-proximity mask for gentle Laplacian smoothing at key bend joints
  // (shoulder/armpit, elbow, wrist, groin/hip, knee, ankle)
  const smoothJoints = [];
  for (const side of ['L', 'R']) {
    const joint = name => joints[IDX[name + side]];
    const arm = dist(joint('upperArm'), joint('forearm'));
    const leg = dist(joint('thigh'), joint('shin'));
    const shoulder = arm * 0.34 + Math.abs(joint('upperArm')[0]) * 0.38;
    for (const [name, r] of [
      ['shoulder', shoulder], ['upperArm', shoulder], ['forearm', arm * 0.45],
      ['hand', arm * 0.21], ['thigh', leg * 0.41], ['shin', leg * 0.31], ['foot', leg * 0.19],
    ]) smoothJoints.push({ pos: joint(name), r });
  }
  const smoothFactor = new Float32Array(W);
  for (let w = 0; w < W; w++) {
    // Do not smooth vertices beyond the wrist (fingers get their own precise weighting!)
    if (primaryBone[w] === IDX.handL || primaryBone[w] === IDX.handR) {
      const wrist = primaryBone[w] === IDX.handL ? joints[IDX.handL] : joints[IDX.handR];
      const beyondWrist = primaryBone[w] === IDX.handL ? wPos[w][0] - wrist[0] : wrist[0] - wPos[w][0];
      if (beyondWrist > 0.015) continue;
    }
    let best = 0;
    for (const sj of smoothJoints) {
      const d = dist(wPos[w], sj.pos);
      if (d < sj.r) {
        const t = 1 - d / sj.r;
        const g = t * t * (3 - 2 * t) * 0.42;
        if (g > best) best = g;
      }
    }
    smoothFactor[w] = best;
  }

  // Run 6 iterations of adjacency-constrained Laplacian smoothing
  for (let iter = 0; iter < 6; iter++) {
    const nextMaps = new Array(W);
    for (let w = 0; w < W; w++) {
      const alpha = smoothFactor[w];
      if (alpha < 0.01 || adj[w].size === 0) {
        nextMaps[w] = maps[w];
        continue;
      }
      const dom = primaryBone[w];
      const allowed = ALLOWED_NEIGHBORS[dom];
      const px = wPos[w][0];
      const blended = new Map();
      for (const [b, wt] of maps[w].entries()) blended.set(b, wt * (1 - alpha));
      const nbScale = alpha / adj[w].size;
      for (const nb of adj[w]) {
        for (const [b, wt] of maps[nb].entries()) {
          if (!allowed.has(b)) continue;
          // Enforce side safety: never pull opposite-side limb across midline
          if (isLeftLimb(b) && (isRightLimb(dom) || px < -0.005)) continue;
          if (isRightLimb(b) && (isLeftLimb(dom) || px > 0.005)) continue;
          blended.set(b, (blended.get(b) ?? 0) + wt * nbScale);
        }
      }
      // Enforce no L+R limb coexistence
      let hasL = false, hasR = false;
      for (const b of blended.keys()) { if (isLeftLimb(b)) hasL = true; if (isRightLimb(b)) hasR = true; }
      if (hasL && hasR) {
        const dropL = px < 0;
        for (const [b, wt] of [...blended.entries()]) {
          if (dropL ? isLeftLimb(b) : isRightLimb(b)) {
            blended.delete(b);
            blended.set(IDX.hips, (blended.get(IDX.hips) ?? 0) + wt);
          }
        }
      }
      let sum = 0;
      for (const wt of blended.values()) sum += wt;
      if (sum > 1e-6) {
        for (const [b, wt] of blended.entries()) blended.set(b, wt / sum);
        nextMaps[w] = blended;
      } else {
        nextMaps[w] = maps[w];
      }
    }
    for (let w = 0; w < W; w++) maps[w] = nextMaps[w];
  }

  return { maps, primaryBone };
}

/**
 * Extract 5 fingers from left hand welded subgraph, build mirrored right-hand 15 joints,
 * and assign smooth weights for all 30 finger joints (indices 19..48).
 */
function rigHandsAndFingers(positions, joints, graph, maps, primaryBone) {
  const { vToW, wPos, wVerts, adj } = graph;
  const W = wPos.length;
  const wristL = joints[IDX.handL];
  const wristR = joints[IDX.handR];

  // Collect welded vertices belonging to left hand (handL primary or x beyond wristL - 1cm with handL weight)
  const handLNodes = [];
  const inHandL = new Uint8Array(W);
  for (let w = 0; w < W; w++) {
    const wh = maps[w].get(IDX.handL) ?? 0;
    if (wh >= 0.25 && wPos[w][0] > wristL[0] - 0.025) {
      inHandL[w] = 1;
      handLNodes.push(w);
    }
  }

  // Dijkstra from vertex closest to wristL within handLNodes
  let rootW = handLNodes[0], bestRootD = Infinity;
  for (const w of handLNodes) {
    const d = dist(wPos[w], wristL);
    if (d < bestRootD) { bestRootD = d; rootW = w; }
  }
  const geoDist = new Float64Array(W).fill(Infinity);
  const parentNode = new Int32Array(W).fill(-1);
  geoDist[rootW] = 0;
  const pq = [[0, rootW]];
  while (pq.length) {
    pq.sort((a, b) => a[0] - b[0]);
    const [d, u] = pq.shift();
    if (d > geoDist[u] + 1e-6) continue;
    for (const v of adj[u]) {
      if (!inHandL[v]) continue;
      const nd = d + dist(wPos[u], wPos[v]);
      if (nd < geoDist[v]) {
        geoDist[v] = nd;
        parentNode[v] = u;
        pq.push([nd, v]);
      }
    }
  }

  // Detect 5 fingertip local maxima (5-hop neighborhood)
  const rawTips = [];
  for (const u of handLNodes) {
    if (!Number.isFinite(geoDist[u]) || geoDist[u] < 0.04) continue;
    const seen = new Set([u]);
    let front = [u], isMax = true;
    for (let h = 0; h < 5 && isMax; h++) {
      const nxt = [];
      for (const cur of front) {
        for (const nb of adj[cur]) {
          if (!inHandL[nb] || seen.has(nb)) continue;
          seen.add(nb);
          if (geoDist[nb] > geoDist[u] + 1e-5) { isMax = false; break; }
          nxt.push(nb);
        }
      }
      front = nxt;
    }
    if (isMax) rawTips.push({ w: u, d: geoDist[u], pos: wPos[u] });
  }
  const tips = [];
  rawTips.sort((a, b) => b.d - a.d);
  for (const t of rawTips) {
    if (!tips.some((m) => dist(m.pos, t.pos) < 0.01)) tips.push(t);
  }
  if (tips.length !== 5) {
    throw new Error(`Expected 5 fingertips on left hand, found ${tips.length}`);
  }
  // Sort by +Z -> -Z: thumb (highest +Z), index, middle, ring, pinky (lowest -Z)
  tips.sort((a, b) => b.pos[2] - a.pos[2]);

  // Trace each finger's geodesic path back to wrist, and find cross-section centerline points
  const paths = tips.map((tip) => {
    const seq = [];
    let cur = tip.w;
    while (cur >= 0) { seq.push(cur); cur = parentNode[cur]; }
    seq.reverse(); // wrist -> tip
    return seq;
  });

  // A geodesic maximum may land on the nail. Fit the end cap on the same
  // digit before measuring length; otherwise the distal lever is too long.
  const capRadius = dist(wristL, tips[2].pos) * 0.13;
  for (const tip of tips) {
    const cap = handLNodes.filter(w => dist(wPos[w], tip.pos) < capRadius &&
      tips.every(other => other === tip || dist(wPos[w], tip.pos) <= dist(wPos[w], other.pos)))
      .map(w => wPos[w]).sort((a, b) => dist(b, wristL) - dist(a, wristL));
    tip.pos = trimmedCenter(cap.slice(0, 3)) ?? tip.pos;
  }
  const handSpan = dist(wristL, tips[2].pos);
  const reach = tips[2].pos[0] - wristL[0];
  // First find knuckles from transverse slices. A shortest path can hug the
  // dorsal surface or run through a neighbouring web instead of the bone.
  const roots = tips.map(({ pos: tip }, f) => {
    const offset = sub(tip, wristL);
    if (!f) return [...wristL]; // CMC is fitted after the palm plane is known.
    const x = wristL[0] + reach * [0, 0.52, 0.53, 0.51, 0.46][f];
    const z = wristL[2] + offset[2] * 0.89;
    const ys = handLNodes.map(w => wPos[w]).filter(p =>
      Math.abs(p[0] - x) < reach * 0.065 && Math.abs(p[2] - z) < reach * 0.055
    ).map(p => p[1]).sort((a, b) => a - b);
    const trim = Math.floor(ys.length * 0.08);
    const y = ys.length ? (ys[trim] + ys[ys.length - 1 - trim]) / 2 : wristL[1];
    return [x, y, z];
  });
  const centerY = trimmedCenter(roots.slice(1))[1];
  for (const p of roots.slice(1)) p[1] = centerY + (p[1] - centerY) * 0.3;
  const alongHand = norm(sub(roots[2], wristL));
  let palmDirL = norm(cross(sub(roots[4], roots[1]), alongHand));
  if (palmDirL[1] > 0) palmDirL = mul(palmDirL, -1);
  const acrossHand = norm(cross(alongHand, palmDirL));
  // Place CMC inside the thenar pad. Wider abducted thumbs have a more
  // lateral base. Use palm coordinates so a dropped wrist cannot tilt the arc.
  const contact = add(roots[2], mul(add(mul(alongHand, -0.10), mul(palmDirL, 0.31)), reach));
  // Solve for the palm-width fraction where folded thumb reach matches contact.
  // Segment fractions .46/.28/.26 with MCP/IP flexion 31/25 degrees.
  const radians = Math.PI / 180;
  const dx = 0.46 + 0.28 * Math.cos(31 * radians) + 0.26 * Math.cos(56 * radians);
  const dy = 0.28 * Math.sin(31 * radians) + 0.26 * Math.sin(56 * radians);
  const foldedReach = Math.hypot(dx, dy);
  const foldedAngle = Math.atan2(dy, dx) / radians;
  let lo = 0.17, hi = 0.34;
  for (let i = 0; i < 12; i++) {
    const width = (lo + hi) / 2;
    roots[0] = add(wristL, mul(add(mul(alongHand, 0.19),
      add(mul(acrossHand, -width), mul(palmDirL, 0.095))), reach));
    if (dist(roots[0], tips[0].pos) * foldedReach > dist(roots[0], contact)) lo = width;
    else hi = width;
  }
  const leftFingerData = [];
  for (let f = 0; f < 5; f++) {
    const isThumb = f === 0;
    const tipPos = tips[f].pos;
    const pathNodes = paths[f];
    const totalD = geoDist[tips[f].w];

    const sampleCenterAt = (frac) => {
      const targetD = totalD * frac;
      let bestNode = pathNodes[0], bestErr = Infinity;
      for (const u of pathNodes) {
        const err = Math.abs(geoDist[u] - targetD);
        if (err < bestErr) { bestErr = err; bestNode = u; }
      }
      const p0 = wPos[bestNode];
      const rad = Math.max(0.008, handSpan * (isThumb ? 0.085 : 0.068));
      const pts = [];
      for (const u of handLNodes) {
        if (dist(wPos[u], p0) <= rad && Math.abs(geoDist[u] - targetD) <= rad * 1.15) {
          pts.push(wPos[u]);
        }
      }
      return pts.length >= 3 ? trimmedCenter(pts) : [...p0];
    };

    const p1 = roots[f];
    const chord = sub(tipPos, p1);
    const forward = norm(sub(chord, mul(palmDirL, dot(chord, palmDirL))));
    // Fit a shallow planar arc to both samples. Averaging the sag rejects
    // zigzags from alternating sides of sparsely tessellated fingers.
    const sag = [0.71, 0.86].map(t => {
      const v = sub(sampleCenterAt(t), p1);
      return dot(chord, palmDirL) * dot(v, forward) / dot(chord, forward) - dot(v, palmDirL);
    });
    const depth = Math.max(0, dot(chord, palmDirL));
    const bow = isThumb ? 0 : Math.min(len(chord) * 0.12,
      Math.max(depth * 0.18, depth * 0.22 + (sag[0] + sag[1]) * 0.2));
    const at = t => sub(add(p1, mul(chord, t)), mul(palmDirL, bow * 4 * t * (1 - t)));
    // Space pivots by bone length along the arc, not chord parameter.
    // On a steeply curled pinky the latter overestimates distal length.
    const arc = Array.from({ length: 25 }, (_, i) => at(i / 24));
    const lengths = [0];
    for (let i = 1; i < arc.length; i++) lengths.push(lengths[i - 1] + dist(arc[i - 1], arc[i]));
    const pivotAt = fraction => {
      const target = fraction * lengths.at(-1);
      const i = lengths.findIndex(d => d >= target);
      return at((i - 1 + (target - lengths[i - 1]) / (lengths[i] - lengths[i - 1])) / 24);
    };
    const p2 = pivotAt(isThumb ? 0.46 : 0.495);
    const p3 = pivotAt(isThumb ? 0.74 : 0.785);
    const segVecs = [norm(sub(p2, p1)), norm(sub(p3, p2)), norm(sub(tipPos, p3))];
    const angles = segVecs.map(v => Math.atan2(dot(v, palmDirL), dot(v, forward)) * 180 / Math.PI);
    const restCurls = angles.map((a, i) => +(a - (angles[i - 1] ?? 0)).toFixed(2));
    // Aim the opposition arc at the outside of the folded middle phalanx.
    // Account for the MCP/IP contribution to the angle of the whole thumb.
    let opposition;
    if (isThumb) {
      opposition = norm(sub(contact, p1));
      const sweep = Math.acos(Math.max(-1, Math.min(1, dot(segVecs[0], opposition)))) * 180 / Math.PI;
      restCurls[0] = +(64 + foldedAngle - sweep).toFixed(2);
      restCurls[1] = restCurls[2] = 0;
    }
    const quats = [];
    const bases = [];
    for (let seg = 0; seg < 3; seg++) {
      const yAxis = segVecs[seg];
      const zHint = isThumb ? opposition : palmDirL;
      const zAxis = norm(sub(zHint, mul(yAxis, dot(zHint, yAxis))));
      const xAxis = norm(cross(yAxis, zAxis));
      quats.push(basisToQuat(xAxis, yAxis, zAxis));
      bases.push({ xAxis, yAxis, zAxis });
    }

    leftFingerData.push({
      fingerName: FINGER_NAMES[f],
      isThumb,
      p: [p1, p2, p3],
      tip: tipPos,
      quats,
      bases,
      restCurls,
    });
  }

  // Build mirrored right-hand finger frames (mirror X -> -X across body symmetry plane, keeping right-handed det=+1!)
  const mirrorPt = (p) => [-p[0], p[1], p[2]];
  const rightFingerData = leftFingerData.map((fd) => {
    const pR = fd.p.map(mirrorPt);
    const tipR = mirrorPt(fd.tip);
    const quatsR = fd.bases.map((b) => {
      const yR = norm([-b.yAxis[0], b.yAxis[1], b.yAxis[2]]);
      const zR = norm([-b.zAxis[0], b.zAxis[1], b.zAxis[2]]);
      const xR = norm(cross(yR, zR));
      return basisToQuat(xR, yR, zR);
    });
    return {
      fingerName: fd.fingerName,
      isThumb: fd.isThumb,
      p: pR,
      tip: tipR,
      quats: quatsR,
      restCurls: fd.restCurls,
    };
  });

  // Build the 30 PropJoint entries (15 left: indices 19..33, 15 right: indices 34..48)
  const fingers = [];
  for (let side = 0; side < 2; side++) {
    const suf = side === 0 ? 'L' : 'R';
    const handIdx = side === 0 ? IDX.handL : IDX.handR;
    const dataList = side === 0 ? leftFingerData : rightFingerData;
    const baseIdx = 19 + side * 15;
    for (let f = 0; f < 5; f++) {
      const fd = dataList[f];
      for (let seg = 0; seg < 3; seg++) {
        const myGlobal = baseIdx + f * 3 + seg;
        const parentGlobal = seg === 0 ? handIdx : myGlobal - 1;
        fingers.push({
          name: `${fd.fingerName}${seg + 1}${suf}`,
          parent: parentGlobal,
          pos: fd.p[seg].map((v) => +v.toFixed(5)),
          quat: fd.quats[seg].map((v) => +v.toFixed(8)),
          restCurl: fd.restCurls[seg],
        });
      }
    }
  }

  // Assign smooth per-finger weights on both left hand and right hand!
  const assignHandSide = (side) => {
    const handIdx = side === 0 ? IDX.handL : IDX.handR;
    const wrist = side === 0 ? wristL : wristR;
    const dataList = side === 0 ? leftFingerData : rightFingerData;
    const baseIdx = 19 + side * 15;

    // Collect all welded vertices on this hand
    const sideNodes = [];
    const inSide = new Uint8Array(W);
    for (let w = 0; w < W; w++) {
      const wh = maps[w].get(handIdx) ?? 0;
      const beyond = side === 0 ? wPos[w][0] - wrist[0] : wrist[0] - wPos[w][0];
      if (wh >= 0.25 && beyond > -0.025) {
        inSide[w] = 1;
        sideNodes.push(w);
      }
    }

    // Multi-source geodesic Voronoi from the 5 finger segments (stops adjacent fingers from bleeding into each other!)
    // Seed each finger with vertices closest to its 3 bone segments (p1->p2, p2->p3, p3->tip)
    const fingerOwner = new Int8Array(W).fill(-1);
    const seedDist = new Float64Array(W).fill(Infinity);
    const mq = [];

    const pointSegDist = (pt, a, b) => {
      const ab = sub(b, a);
      const ab2 = dot(ab, ab) || 1e-10;
      const t = Math.max(0, Math.min(1, dot(sub(pt, a), ab) / ab2));
      return { d: dist(pt, add(a, mul(ab, t))), t };
    };

    for (let f = 0; f < 5; f++) {
      const fd = dataList[f];
      const segs = [[fd.p[0], fd.p[1]], [fd.p[1], fd.p[2]], [fd.p[2], fd.tip]];
      // Keep seed radius strictly inside each finger cylinder (thumb slightly wider to cover its whole root ring)
      const seedRad = Math.max(0.007, handSpan * (fd.isThumb ? 0.11 : 0.058));
      for (const w of sideNodes) {
        let minD = Infinity;
        for (const [a, b] of segs) {
          const { d } = pointSegDist(wPos[w], a, b);
          if (d < minD) minD = d;
        }
        // Only seed vertices forward of the finger base p1 (allow slight behind-p1 for thumb thenar transition)
        const fDir = norm(sub(fd.tip, fd.p[0]));
        const along = dot(sub(wPos[w], fd.p[0]), fDir);
        if (minD <= seedRad && along >= (fd.isThumb ? -handSpan * 0.08 : 0) && minD < seedDist[w]) {
          seedDist[w] = minD;
          fingerOwner[w] = f;
        }
      }
    }
    for (const w of sideNodes) {
      if (fingerOwner[w] >= 0) mq.push([seedDist[w], w, fingerOwner[w]]);
    }
    // Expand slightly along mesh edges to capture fingertips/undersides of each finger without leaking into central palm
    while (mq.length) {
      mq.sort((a, b) => a[0] - b[0]);
      const [d, u, f] = mq.shift();
      if (d > seedDist[u] + 1e-6) continue;
      const fd = dataList[f];
      const fDir = norm(sub(fd.tip, fd.p[0]));
      for (const nb of adj[u]) {
        if (!inSide[nb]) continue;
        const along = dot(sub(wPos[nb], fd.p[0]), fDir);
        if (along < -handSpan * (fd.isThumb ? 0.10 : 0.025)) continue;
        const nd = d + dist(wPos[u], wPos[nb]);
        if (nd < seedDist[nb] && nd < handSpan * (fd.isThumb ? 0.22 : 0.22)) {
          seedDist[nb] = nd;
          fingerOwner[nb] = f;
          mq.push([nd, nb, f]);
        }
      }
    }

    // In the bind pose fingers extend along +/-X. Only trust a distal mesh
    // component if it contains exactly one fingertip, away from the web.
    const reachX = w => Math.abs(wPos[w][0]);
    const rootLimits = dataList.map(({ p }) => Math.abs(p[0][0] + 0.4 * (p[1][0] - p[0][0])));
    const cut = Math.max(...rootLimits.slice(1));
    const tipNodes = tips.map(({ w }) => {
      if (!side) return w;
      const target = mirrorPt(wPos[w]);
      return sideNodes.reduce((a, b) => dist(wPos[a], target) < dist(wPos[b], target) ? a : b);
    });
    for (const [f, tip] of tipNodes.entries()) {
      if (reachX(tip) < cut) continue;
      const branch = new Set([tip]);
      for (const w of branch) {
        for (const nb of adj[w]) if (inSide[nb] && reachX(nb) >= cut) branch.add(nb);
      }
      if (tipNodes.some(other => other !== tip && branch.has(other))) continue;
      for (const w of branch) fingerOwner[w] = f;
    }

    // Strict majority flips decrease the number of disagreeing edges.
    let changed;
    do {
      changed = false;
      for (const w of sideNodes) {
        const f = fingerOwner[w];
        if (f < 1 || reachX(w) < cut) continue;
        const votes = [0, 0, 0, 0, 0];
        for (const nb of adj[w]) {
          const nf = fingerOwner[nb];
          if (nf >= 1 && nf !== f && ++votes[nf] > adj[w].size / 2) {
            fingerOwner[w] = nf;
            changed = true;
            break;
          }
        }
      }
    } while (changed);

    // Compute webbing-safe finger boundary ONLY between the 4 adjacent fingers (f=1..4, excluding thumb),
    // and then run topology-aware Laplacian smoothing purely between `handIdx <-> single finger`
    // so low-poly anime hands transition seamlessly from palm to thumb/fingers with ZERO spikes or membranes!
    const isFourFingerWeb = new Uint8Array(W);
    for (const w of sideNodes) {
      const f = fingerOwner[w];
      if (f < 1) continue; // only between index/middle/ring/pinky
      for (const nb of adj[w]) {
        const nf = fingerOwner[nb];
        if (nf >= 1 && nf !== f) {
          isFourFingerWeb[w] = 1;
          isFourFingerWeb[nb] = 1;
        }
      }
    }

    // Compute initial smooth per-phalanx weights along each finger's 3-segment polyline
    const smooth = (edge0, edge1, x) => {
      if (edge1 <= edge0) return x < edge0 ? 0 : 1;
      const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
      return t * t * (3 - 2 * t);
    };

    // Track per-node palm->finger factor [0..1] for each owned finger so we can Laplacian-smooth it along mesh edges!
    const fingerFactor = new Float32Array(W); // 0 = 100% palm, 1 = 100% finger
    const phalanxSplit = new Array(W); // [wF1Rel, wF2Rel, wF3Rel] summing to 1

    for (const w of sideNodes) {
      const f = fingerOwner[w];
      if (f < 0) continue;
      const fd = dataList[f];
      const pt = wPos[w];
      const dir = norm(sub(fd.tip, fd.p[0]));
      const d1 = 0;
      const d2 = dot(sub(fd.p[1], fd.p[0]), dir);
      const d3 = dot(sub(fd.p[2], fd.p[0]), dir);
      const s = dot(sub(pt, fd.p[0]), dir);

      const b0 = Math.max(0.005, (d2 - d1) * (f === 0 ? 0.65 : 0.54));
      const b1 = Math.max(0.004, (d2 - d1) * 0.43);
      const b2 = Math.max(0.0035, (d3 - d2) * 0.43);

      let tPalmTo1 = smooth(d1 - b0 * (f === 0 ? 0.65 : 0.48), d1 + b0 * 0.88, s);
      if (isFourFingerWeb[w] && s < d2 * 0.45) tPalmTo1 *= 0.15;
      fingerFactor[w] = tPalmTo1;

      const t1To2 = smooth(d2 - b1, d2 + b1, s);
      const t2To3 = smooth(d3 - b2, d3 + b2, s);
      phalanxSplit[w] = [1 - t1To2, t1To2 * (1 - t2To3), t1To2 * t2To3];
    }

    // Run 4 iterations of pure palm<->finger Laplacian smoothing along mesh edges (NEVER mixes two different fingers!)
    for (let iter = 0; iter < 4; iter++) {
      const nextF = new Float32Array(fingerFactor);
      for (const w of sideNodes) {
        const f = fingerOwner[w];
        if (f < 0) continue;
        // Keep mid/distal phalanges untouched (already 1.0); smooth only the base transition zone
        if (fingerFactor[w] > 0.98) {
          let anyLower = false;
          for (const nb of adj[w]) if (inSide[nb] && fingerFactor[nb] < 0.95) { anyLower = true; break; }
          if (!anyLower) continue;
        }
        let sum = fingerFactor[w] * 2;
        let wtSum = 2;
        for (const nb of adj[w]) {
          if (!inSide[nb]) continue;
          const nf = fingerOwner[nb];
          if (nf === f) { sum += fingerFactor[nb]; wtSum += 1; }
          else if (nf < 0) { sum += 0; wtSum += 1; }
          // Neighbors on a different finger count as 0 (webbing crease anchors smoothly to palm!)
          else if (f >= 1 && nf >= 1) { sum += 0; wtSum += 1.5; }
        }
        nextF[w] = sum / wtSum;
      }
      fingerFactor.set(nextF);
    }

    for (const w of sideNodes) {
      const f = fingerOwner[w];
      if (f < 0) continue;
      const tPalmTo1 = fingerFactor[w];
      if (tPalmTo1 <= 1e-4) continue;
      const [r1, r2, r3] = phalanxSplit[w];
      const wPalm = 1 - tPalmTo1;
      const wF1 = tPalmTo1 * r1;
      const wF2 = tPalmTo1 * r2;
      const wF3 = tPalmTo1 * r3;

      // Preserve any forearm weight if vertex is somehow right at wrist, scale the handIdx portion into palm + fingers
      const handShare = maps[w].get(handIdx) ?? 0;
      if (handShare <= 1e-4) continue;
      const next = new Map();
      for (const [b, wt] of maps[w].entries()) {
        if (b !== handIdx) next.set(b, wt);
      }
      const f1Idx = baseIdx + f * 3;
      const f2Idx = f1Idx + 1;
      const f3Idx = f1Idx + 2;
      if (wPalm > 1e-4) next.set(handIdx, (next.get(handIdx) ?? 0) + handShare * wPalm);
      if (wF1 > 1e-4) next.set(f1Idx, handShare * wF1);
      if (wF2 > 1e-4) next.set(f2Idx, handShare * wF2);
      if (wF3 > 1e-4) next.set(f3Idx, handShare * wF3);
      maps[w] = next;
    }
  };

  assignHandSide(0);
  assignHandSide(1);
  return fingers;
}

/** Verify all X2 invariants on output skinIndex / skinWeight arrays. */
function verifyWeights(n, si, sw) {
  let badSum = 0;
  let legCross = 0;
  let armCross = 0;
  let fingerCross = 0;
  let fingerVertsL = 0;
  let fingerVertsR = 0;
  let palmOnlyL = 0;
  const perFingerL = [0, 0, 0, 0, 0];
  for (let i = 0; i < n; i++) {
    let sum = 0;
    const bones = [];
    for (let s = 0; s < 4; s++) {
      const wt = sw[i * 4 + s];
      if (wt > 0) {
        sum += wt;
        bones.push(si[i * 4 + s]);
      }
    }
    if (sum !== 255) badSum++;
    const hasLegL = bones.some((b) => b === 13 || b === 14 || b === 15);
    const hasLegR = bones.some((b) => b === 16 || b === 17 || b === 18);
    if (hasLegL && hasLegR) legCross++;
    const hasArmL = bones.some((b) => (b >= 5 && b <= 8) || (b >= 19 && b <= 33));
    const hasArmR = bones.some((b) => (b >= 9 && b <= 12) || (b >= 34 && b <= 48));
    if (hasArmL && hasArmR) armCross++;
    const fGroups = new Set();
    for (const b of bones) {
      if (b >= 19 && b <= 33) { fGroups.add(`L${Math.floor((b - 19) / 3)}`); }
      if (b >= 34 && b <= 48) { fGroups.add(`R${Math.floor((b - 34) / 3)}`); }
    }
    if (fGroups.size > 1) fingerCross++;
    const hasFL = bones.some((b) => b >= 19 && b <= 33);
    if (hasFL) {
      fingerVertsL++;
      const majF = bones.find((b) => b >= 19 && b <= 33);
      if (majF !== undefined) perFingerL[Math.floor((majF - 19) / 3)]++;
    } else if (bones[0] === 8) {
      palmOnlyL++;
    }
    if (bones.some((b) => b >= 34 && b <= 48)) fingerVertsR++;
  }
  return { badSum, legCross, armCross, fingerCross, fingerVertsL, fingerVertsR, palmOnlyL, perFingerL };
}

function crossingFingers(tris, si, sw) {
  const strong = new Int8Array(si.length / 4).fill(-1);
  for (let i = 0; i < si.length; i++) {
    if (si[i] >= 19 && sw[i] >= 80) strong[i >> 2] = Math.floor((si[i] - 19) / 3);
  }
  const affected = new Set();
  for (let i = 0; i < tris.length; i += 3) {
    const a = strong[tris[i]], b = strong[tris[i + 1]], c = strong[tris[i + 2]];
    if ((a >= 0 && b >= 0 && a !== b) || (b >= 0 && c >= 0 && b !== c) || (c >= 0 && a >= 0 && c !== a)) {
      for (const f of [a, b, c]) if (f >= 0) affected.add(f);
    }
  }
  return affected;
}

const doWrite = process.argv.includes('--write');
console.log(`Mode: ${doWrite ? 'WRITE' : 'CHECK (dry-run)'}`);

for (const name of FIGURE_FILES) {
  const fp = path.join(FIGURES_DIR, `${name}.bin`);
  const parsed = readBin(fp);
  const n = parsed.head.verts;
  const beforeStats = verifyWeights(n, parsed.si, parsed.sw);
  // Recalibrating and smoothing an already bound body accumulates drift.
  // On a valid X2 rig keep the bind frames and only repair affected digits.
  const repair = parsed.head.fingers?.length === 30 && !beforeStats.badSum &&
    !beforeStats.legCross && !beforeStats.armCross && !beforeStats.fingerCross;
  const affected = crossingFingers(parsed.tris, parsed.si, parsed.sw);
  const { joints, report } = repair ? { joints: parsed.head.joints, report: {} }
    : calibrateJoints(parsed.positions, parsed.si, parsed.sw, parsed.head.joints);
  const graph = buildWeldedGraph(parsed.positions, parsed.tris);
  const { maps, primaryBone } = redistributeBodyWeights(parsed.positions, parsed.si, parsed.sw, joints, graph);
  const fingers = rigHandsAndFingers(parsed.positions, joints, graph, maps, primaryBone);

  const nextSi = parsed.si.slice();
  const nextSw = parsed.sw.slice();
  const needsRepair = b => b >= 19 && affected.has(Math.floor((b - 19) / 3));
  for (let i = 0; i < n; i++) {
    const w = graph.vToW[i];
    const { idx, wt } = packTop4(maps[w], primaryBone[w]);
    if (repair && !idx.some(needsRepair) && !parsed.si.subarray(i * 4, i * 4 + 4).some(needsRepair)) continue;
    for (let s = 0; s < 4; s++) {
      nextSi[i * 4 + s] = idx[s];
      nextSw[i * 4 + s] = wt[s];
    }
  }
  const afterStats = verifyWeights(n, nextSi, nextSw);
  if (crossingFingers(parsed.tris, nextSi, nextSw).size) {
    throw new Error(`Cross-finger triangles remain for ${name}`);
  }
  if (afterStats.badSum !== 0 || afterStats.legCross !== 0 || afterStats.armCross !== 0 || afterStats.fingerCross !== 0) {
    throw new Error(`Invariant failed for ${name}: ${JSON.stringify(afterStats)}`);
  }
  let sizeInfo = '';
  if (doWrite) {
    const nextHead = repair ? parsed.head : {
      ...parsed.head,
      joints: joints.map((j) => j.map((v) => +v.toFixed(5))),
      fingers,
    };
    const bytes = writeBin(fp, parsed, nextHead, nextSi, nextSw);
    sizeInfo = ` -> written ${(bytes / 1024).toFixed(1)} KB`;
  }
  console.log(
    `${name.padEnd(9)} legCross:${beforeStats.legCross}->${afterStats.legCross}`
    + ` badSum:${afterStats.badSum} armCross:${afterStats.armCross} fingerCross:${afterStats.fingerCross} palmL:${afterStats.palmOnlyL} perFingerL:${JSON.stringify(afterStats.perFingerL)} fR:${afterStats.fingerVertsR}`
    + ` shifts(mm):${JSON.stringify(Object.fromEntries(Object.entries(report).map(([k, v]) => [k, v.shiftMm])))}`
    + sizeInfo,
  );
}
