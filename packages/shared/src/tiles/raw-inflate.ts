/**
 * Minimal, dependency-free synchronous RFC 1951 raw DEFLATE (inflate) decoder.
 * Used as the synchronous fallback for compact `ltile` payloads in environments
 * or hot synchronous code paths where async DecompressionStream / node:zlib is unavailable.
 */

const LEN_BASE = new Uint16Array([
  3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31,
  35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258,
]);
const LEN_EXTRA = new Uint8Array([
  0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2,
  3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
]);
const DIST_BASE = new Uint16Array([
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193,
  257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577,
]);
const DIST_EXTRA = new Uint8Array([
  0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6,
  7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13,
]);
const CODE_LEN_ORDER = new Uint8Array([
  16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15,
]);

interface HuffmanTable {
  /** Lookup table indexed by reversed bit pattern of width `bits`: (len << 16) | symbol */
  table: Int32Array;
  bits: number;
  mask: number;
}

const BIT_REV_15 = new Uint16Array(32768);
for (let i = 0; i < 32768; i++) {
  let x = i;
  let r = 0;
  for (let b = 0; b < 15; b++) {
    r = (r << 1) | (x & 1);
    x >>>= 1;
  }
  BIT_REV_15[i] = r;
}

function buildHuffman(lengths: Uint8Array, count: number): HuffmanTable {
  const blCount = new Int32Array(16);
  let maxBits = 0;
  for (let i = 0; i < count; i++) {
    const l = lengths[i];
    if (l > 0) {
      blCount[l]++;
      if (l > maxBits) maxBits = l;
    }
  }
  if (maxBits === 0) {
    return { table: new Int32Array(2), bits: 1, mask: 1 };
  }
  const nextCode = new Int32Array(16);
  let code = 0;
  for (let bits = 1; bits <= maxBits; bits++) {
    code = (code + blCount[bits - 1]) << 1;
    nextCode[bits] = code;
  }
  const tableSize = 1 << maxBits;
  const table = new Int32Array(tableSize);
  const shift = 15 - maxBits;
  for (let sym = 0; sym < count; sym++) {
    const len = lengths[sym];
    if (len === 0) continue;
    const c = nextCode[len]++;
    const rev = BIT_REV_15[c << (15 - len)];
    const entry = (len << 16) | sym;
    const step = 1 << len;
    for (let idx = rev; idx < tableSize; idx += step) {
      table[idx] = entry;
    }
  }
  void shift;
  return { table, bits: maxBits, mask: tableSize - 1 };
}

const FIXED_LIT_TABLE = (() => {
  const lens = new Uint8Array(288);
  lens.fill(8, 0, 144);
  lens.fill(9, 144, 256);
  lens.fill(7, 256, 280);
  lens.fill(8, 280, 288);
  return buildHuffman(lens, 288);
})();

const FIXED_DIST_TABLE = (() => {
  const lens = new Uint8Array(32);
  lens.fill(5);
  return buildHuffman(lens, 32);
})();

/**
 * Inflates an RFC 1951 raw DEFLATE stream into `out` (or a newly allocated buffer of `expectedLength`).
 * Throws if the stream is truncated, corrupt, or exceeds `expectedLength`.
 */
export function inflateRawSync(src: Uint8Array, expectedLength: number, out?: Uint8Array): Uint8Array {
  const dst = out && out.length >= expectedLength ? out : new Uint8Array(expectedLength);
  const srcLen = src.length;
  let pos = 0;
  let bitBuf = 0;
  let bitCount = 0;
  let outPos = 0;

  const ensureBits = (n: number) => {
    while (bitCount < n) {
      if (pos >= srcLen) break;
      bitBuf |= src[pos++] << bitCount;
      bitCount += 8;
    }
  };

  const readBits = (n: number): number => {
    if (bitCount < n) ensureBits(n);
    const val = bitBuf & ((1 << n) - 1);
    bitBuf >>>= n;
    bitCount -= n;
    return val;
  };

  const decodeSym = (h: HuffmanTable): number => {
    if (bitCount < h.bits) ensureBits(h.bits);
    const entry = h.table[bitBuf & h.mask];
    const len = entry >>> 16;
    if (len === 0 || len > bitCount) {
      throw new Error('Invalid DEFLATE Huffman symbol');
    }
    bitBuf >>>= len;
    bitCount -= len;
    return entry & 0xffff;
  };

  let isFinal = 0;
  const codeLengths = new Uint8Array(19);
  const dynamicLengths = new Uint8Array(320);

  while (!isFinal) {
    isFinal = readBits(1);
    const btype = readBits(2);

    if (btype === 0) {
      // Stored (uncompressed) block: align to byte boundary
      const drop = bitCount & 7;
      bitBuf >>>= drop;
      bitCount -= drop;
      // Rewind any buffered whole bytes back to pos
      const unreadBytes = bitCount >>> 3;
      pos -= unreadBytes;
      bitBuf = 0;
      bitCount = 0;
      if (pos + 4 > srcLen) throw new Error('Truncated stored DEFLATE block');
      const len = src[pos] | (src[pos + 1] << 8);
      const nlen = src[pos + 2] | (src[pos + 3] << 8);
      pos += 4;
      if ((len ^ 0xffff) !== nlen) throw new Error('Invalid stored DEFLATE block length');
      if (pos + len > srcLen || outPos + len > expectedLength) {
        throw new Error('Stored DEFLATE block out of bounds');
      }
      dst.set(src.subarray(pos, pos + len), outPos);
      pos += len;
      outPos += len;
      continue;
    }

    let litTable: HuffmanTable;
    let distTable: HuffmanTable;

    if (btype === 1) {
      litTable = FIXED_LIT_TABLE;
      distTable = FIXED_DIST_TABLE;
    } else if (btype === 2) {
      const hlit = readBits(5) + 257;
      const hdist = readBits(5) + 1;
      const hclen = readBits(4) + 4;
      codeLengths.fill(0);
      for (let i = 0; i < hclen; i++) {
        codeLengths[CODE_LEN_ORDER[i]] = readBits(3);
      }
      const codeTable = buildHuffman(codeLengths, 19);
      const total = hlit + hdist;
      let idx = 0;
      while (idx < total) {
        const sym = decodeSym(codeTable);
        if (sym < 16) {
          dynamicLengths[idx++] = sym;
        } else if (sym === 16) {
          if (idx === 0) throw new Error('Invalid DEFLATE repeat length');
          const repeat = readBits(2) + 3;
          const prev = dynamicLengths[idx - 1];
          for (let r = 0; r < repeat && idx < total; r++) dynamicLengths[idx++] = prev;
        } else if (sym === 17) {
          const repeat = readBits(3) + 3;
          for (let r = 0; r < repeat && idx < total; r++) dynamicLengths[idx++] = 0;
        } else if (sym === 18) {
          const repeat = readBits(7) + 11;
          for (let r = 0; r < repeat && idx < total; r++) dynamicLengths[idx++] = 0;
        } else {
          throw new Error('Invalid DEFLATE code length symbol');
        }
      }
      litTable = buildHuffman(dynamicLengths.subarray(0, hlit), hlit);
      distTable = buildHuffman(dynamicLengths.subarray(hlit, total), hdist);
    } else {
      throw new Error('Invalid DEFLATE block type');
    }

    const litTbl = litTable.table;
    const litMask = litTable.mask;
    const litBits = litTable.bits;
    const distTbl = distTable.table;
    const distMask = distTable.mask;
    const distBits = distTable.bits;

    for (;;) {
      while (bitCount < litBits && pos < srcLen) {
        bitBuf |= src[pos++] << bitCount;
        bitCount += 8;
      }
      const entry = litTbl[bitBuf & litMask];
      const len = entry >>> 16;
      if (len === 0 || len > bitCount) throw new Error('Invalid DEFLATE literal symbol');
      bitBuf >>>= len;
      bitCount -= len;
      const sym = entry & 0xffff;

      if (sym < 256) {
        if (outPos >= expectedLength) throw new Error('DEFLATE output overflow');
        dst[outPos++] = sym;
      } else if (sym === 256) {
        break;
      } else {
        const lenIdx = sym - 257;
        if (lenIdx >= 29) throw new Error('Invalid DEFLATE length code');
        const extraL = LEN_EXTRA[lenIdx];
        const matchLen = LEN_BASE[lenIdx] + (extraL ? readBits(extraL) : 0);

        while (bitCount < distBits && pos < srcLen) {
          bitBuf |= src[pos++] << bitCount;
          bitCount += 8;
        }
        const dEntry = distTbl[bitBuf & distMask];
        const dLen = dEntry >>> 16;
        if (dLen === 0 || dLen > bitCount) throw new Error('Invalid DEFLATE distance symbol');
        bitBuf >>>= dLen;
        bitCount -= dLen;
        const distIdx = dEntry & 0xffff;
        if (distIdx >= 30) throw new Error('Invalid DEFLATE distance code');
        const extraD = DIST_EXTRA[distIdx];
        const dist = DIST_BASE[distIdx] + (extraD ? readBits(extraD) : 0);

        if (dist > outPos || outPos + matchLen > expectedLength) {
          throw new Error('DEFLATE back-reference out of bounds');
        }
        let copyFrom = outPos - dist;
        if (dist === 1) {
          const b = dst[copyFrom];
          dst.fill(b, outPos, outPos + matchLen);
          outPos += matchLen;
        } else if (dist >= matchLen) {
          dst.set(dst.subarray(copyFrom, copyFrom + matchLen), outPos);
          outPos += matchLen;
        } else {
          for (let i = 0; i < matchLen; i++) {
            dst[outPos++] = dst[copyFrom++];
          }
        }
      }
    }
  }

  return outPos === dst.length ? dst : dst.subarray(0, outPos);
}
