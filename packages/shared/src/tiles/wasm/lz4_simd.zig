// Build: zig build-exe lz4_simd.zig -target wasm32-freestanding -mcpu=generic+simd128 -O ReleaseFast -fstrip -fno-entry -rdynamic -femit-bin=lz4_simd.wasm
const std = @import("std");

const IN_CAP: usize = 512 * 1024;
const OUT_CAP: usize = 576 * 1024;
const HASH_BITS = 14;
const HASH_SIZE: usize = 1 << HASH_BITS;

var in_buf: [IN_CAP]u8 align(16) = undefined;
var out_buf: [OUT_CAP]u8 align(16) = undefined;
var hash_table: [HASH_SIZE]u32 align(16) = undefined;

export fn getInputPtr() [*]u8 {
    return &in_buf;
}
export fn getOutputPtr() [*]u8 {
    return &out_buf;
}
export fn getInputCap() usize {
    return IN_CAP;
}
export fn getOutputCap() usize {
    return OUT_CAP;
}

inline fn readU32LE(ptr: [*]const u8, off: usize) u32 {
    return std.mem.readInt(u32, ptr[off..][0..4], .little);
}
inline fn readU16LE(ptr: [*]const u8, off: usize) u16 {
    return std.mem.readInt(u16, ptr[off..][0..2], .little);
}
inline fn writeU32LE(ptr: [*]u8, off: usize, val: u32) void {
    std.mem.writeInt(u32, ptr[off..][0..4], val, .little);
}
inline fn writeU16LE(ptr: [*]u8, off: usize, val: u16) void {
    std.mem.writeInt(u16, ptr[off..][0..2], val, .little);
}
inline fn hash4(v: u32) usize {
    return @intCast((v *% 2654435761) >> (32 - HASH_BITS));
}

fn lz4HeaderChecksum(flg: u8, bd: u8) u8 {
    const PRIME1: u32 = 2654435761;
    const PRIME2: u32 = 2246822519;
    const PRIME3: u32 = 3266489917;
    const PRIME5: u32 = 374761393;
    var h32: u32 = PRIME5 +% 2;
    h32 +%= @as(u32, flg) *% PRIME5;
    h32 = std.math.rotl(u32, h32, 11) *% PRIME1;
    h32 +%= @as(u32, bd) *% PRIME5;
    h32 = std.math.rotl(u32, h32, 11) *% PRIME1;
    h32 ^= h32 >> 15;
    h32 *%= PRIME2;
    h32 ^= h32 >> 13;
    h32 *%= PRIME3;
    h32 ^= h32 >> 16;
    return @truncate((h32 >> 8) & 0xff);
}

fn lz4CompressBlock(src: [*]const u8, src_len: usize, dst: [*]u8, dst_cap: usize) usize {
    if (src_len < 13) return 0;
    @memset(&hash_table, 0);

    const mflimit = src_len - 12;
    const matchlimit = src_len - 5;
    var ip: usize = 1;
    var anchor: usize = 0;
    var op: usize = 0;
    const Vec16 = @Vector(16, u8);

    hash_table[hash4(readU32LE(src, 0))] = 0;

    while (ip < mflimit) {
        var step: usize = 1;
        var search_nb: usize = 1 << 6;
        var ref: usize = 0;
        var found = false;

        while (true) {
            const h = hash4(readU32LE(src, ip));
            ref = hash_table[h];
            hash_table[h] = @intCast(ip);

            if (ip > ref and (ip - ref) <= 65535 and readU32LE(src, ref) == readU32LE(src, ip)) {
                found = true;
                break;
            }
            ip += step;
            if (ip >= mflimit) break;
            step = search_nb >> 6;
            search_nb += 1;
        }
        if (!found) break;

        while (ip > anchor and ref > 0 and src[ip - 1] == src[ref - 1]) {
            ip -= 1;
            ref -= 1;
        }

        // Emit literals
        var lit_len = ip - anchor;
        var token_pos = op;
        op += 1;
        if (op + lit_len + (lit_len / 255) + 8 > dst_cap) return 0;

        if (lit_len >= 15) {
            dst[token_pos] = 0xF0;
            var rem = lit_len - 15;
            while (rem >= 255) : (rem -= 255) {
                dst[op] = 255;
                op += 1;
            }
            dst[op] = @intCast(rem);
            op += 1;
        } else {
            dst[token_pos] = @intCast(lit_len << 4);
        }
        if (lit_len > 0) {
            @memcpy(dst[op .. op + lit_len], src[anchor .. anchor + lit_len]);
            op += lit_len;
        }

        while (true) {
            // Write offset
            writeU16LE(dst, op, @intCast(ip - ref));
            op += 2;

            // Extend match using 16-byte SIMD
            const match_start = ip + 4;
            ip = match_start;
            ref += 4;
            while (ip + 16 <= matchlimit) {
                const a: Vec16 = src[ip..][0..16].*;
                const b: Vec16 = src[ref..][0..16].*;
                const mask: u16 = @bitCast(a != b);
                if (mask != 0) {
                    const tz: usize = @ctz(mask);
                    ip += tz;
                    ref += tz;
                    break;
                }
                ip += 16;
                ref += 16;
            } else {
                while (ip < matchlimit and src[ip] == src[ref]) {
                    ip += 1;
                    ref += 1;
                }
            }

            const ml = ip - match_start;
            if (op + (ml / 255) + 6 > dst_cap) return 0;
            if (ml >= 15) {
                dst[token_pos] |= 0x0F;
                var rem = ml - 15;
                while (rem >= 255) : (rem -= 255) {
                    dst[op] = 255;
                    op += 1;
                }
                dst[op] = @intCast(rem);
                op += 1;
            } else {
                dst[token_pos] |= @intCast(ml);
            }

            anchor = ip;
            if (ip >= mflimit) break;

            hash_table[hash4(readU32LE(src, ip - 2))] = @intCast(ip - 2);
            const h2 = hash4(readU32LE(src, ip));
            ref = hash_table[h2];
            hash_table[h2] = @intCast(ip);

            if (ip > ref and (ip - ref) <= 65535 and readU32LE(src, ref) == readU32LE(src, ip)) {
                token_pos = op;
                dst[token_pos] = 0;
                op += 1;
                lit_len = 0;
                continue;
            }
            ip += 1;
            break;
        }
    }

    // Last literals
    const last_lit = src_len - anchor;
    if (op + 1 + last_lit + (last_lit / 255) + 1 > dst_cap) return 0;
    if (last_lit >= 15) {
        dst[op] = 0xF0;
        op += 1;
        var rem = last_lit - 15;
        while (rem >= 255) : (rem -= 255) {
            dst[op] = 255;
            op += 1;
        }
        dst[op] = @intCast(rem);
        op += 1;
    } else {
        dst[op] = @intCast(last_lit << 4);
        op += 1;
    }
    if (last_lit > 0) {
        @memcpy(dst[op .. op + last_lit], src[anchor .. anchor + last_lit]);
        op += last_lit;
    }
    return op;
}

export fn lz4CompressFrame(src_len: usize) usize {
    if (src_len > IN_CAP) return 0;
    const src: [*]const u8 = &in_buf;
    const dst: [*]u8 = &out_buf;

    dst[0] = 0x04;
    dst[1] = 0x22;
    dst[2] = 0x4D;
    dst[3] = 0x18;
    const flg: u8 = 0x60;
    const bd: u8 = 0x70;
    dst[4] = flg;
    dst[5] = bd;
    dst[6] = lz4HeaderChecksum(flg, bd);

    if (src_len == 0) {
        writeU32LE(dst, 7, 0);
        return 11;
    }

    const block_start: usize = 11;
    const block_len = lz4CompressBlock(src, src_len, dst + block_start, src_len);
    if (block_len == 0 or block_len >= src_len) {
        writeU32LE(dst, 7, @as(u32, @intCast(src_len)) | 0x80000000);
        @memcpy(dst[block_start .. block_start + src_len], src[0..src_len]);
        const end_off = block_start + src_len;
        writeU32LE(dst, end_off, 0);
        return end_off + 4;
    }
    writeU32LE(dst, 7, @intCast(block_len));
    const end_off = block_start + block_len;
    writeU32LE(dst, end_off, 0);
    return end_off + 4;
}

export fn lz4DecompressFrame(src_len: usize, expected_len: usize) usize {
    if (src_len < 11 or src_len > IN_CAP or expected_len > OUT_CAP) return 0;
    const src: [*]const u8 = &in_buf;
    const dst: [*]u8 = &out_buf;

    if (readU32LE(src, 0) != 0x184D2204) return 0;
    const flg = src[4];
    // Only handle standard LZ4 frame v01 without content checksum; fallback to JS otherwise
    if ((flg & 0xC0) != 0x40 or (flg & 0x04) != 0) return 0;
    var ip: usize = 6;
    const has_content_size = (flg & 0x08) != 0;
    const has_block_checksum = (flg & 0x10) != 0;
    const has_dict_id = (flg & 0x01) != 0;
    if (has_content_size) ip += 8;
    if (has_dict_id) ip += 4;
    ip += 1; // header checksum

    var op: usize = 0;
    while (ip + 4 <= src_len) {
        const bsize_raw = readU32LE(src, ip);
        ip += 4;
        if (bsize_raw == 0) break; // end mark
        const uncompressed = (bsize_raw & 0x80000000) != 0;
        const bsize: usize = @intCast(bsize_raw & 0x7FFFFFFF);
        if (ip + bsize > src_len) return 0;

        if (uncompressed) {
            if (op + bsize > OUT_CAP) return 0;
            @memcpy(dst[op .. op + bsize], src[ip .. ip + bsize]);
            op += bsize;
            ip += bsize;
        } else {
            const block_end = ip + bsize;
            while (ip < block_end) {
                const token = src[ip];
                ip += 1;
                var lit_len: usize = token >> 4;
                if (lit_len == 15) {
                    while (ip < block_end) {
                        const s = src[ip];
                        ip += 1;
                        lit_len += s;
                        if (s != 255) break;
                    }
                }
                if (ip + lit_len > block_end or op + lit_len > OUT_CAP) return 0;
                if (lit_len > 0) {
                    @memcpy(dst[op .. op + lit_len], src[ip .. ip + lit_len]);
                    ip += lit_len;
                    op += lit_len;
                }
                if (ip >= block_end) break;

                if (ip + 2 > block_end) return 0;
                const offset: usize = readU16LE(src, ip);
                ip += 2;
                if (offset == 0 or offset > op) return 0;

                var ml: usize = (token & 0x0F) + 4;
                if ((token & 0x0F) == 15) {
                    while (ip < block_end) {
                        const s = src[ip];
                        ip += 1;
                        ml += s;
                        if (s != 255) break;
                    }
                }
                if (op + ml > OUT_CAP) return 0;
                var mpos = op - offset;
                if (offset >= 16) {
                    while (ml >= 16) {
                        const v: @Vector(16, u8) = dst[mpos..][0..16].*;
                        dst[op..][0..16].* = v;
                        mpos += 16;
                        op += 16;
                        ml -= 16;
                    }
                    while (ml > 0) : (ml -= 1) {
                        dst[op] = dst[mpos];
                        op += 1;
                        mpos += 1;
                    }
                } else if (offset == 4) {
                    const pat = readU32LE(dst, mpos);
                    const pvec: @Vector(4, u32) = @splat(pat);
                    const bvec: @Vector(16, u8) = @bitCast(pvec);
                    while (ml >= 16) {
                        dst[op..][0..16].* = bvec;
                        op += 16;
                        ml -= 16;
                    }
                    while (ml > 0) : (ml -= 1) {
                        dst[op] = dst[mpos];
                        op += 1;
                        mpos += 1;
                    }
                } else {
                    while (ml > 0) : (ml -= 1) {
                        dst[op] = dst[mpos];
                        op += 1;
                        mpos += 1;
                    }
                }
            }
        }
        if (has_block_checksum) ip += 4;
    }
    return op;
}

// SIMD RGBA Sub-delta filter (matches ltile filterRgbaSub)
export fn filterRgbaSubSimd(len: usize) usize {
    if (len > IN_CAP or len > OUT_CAP) return 0;
    const src: [*]const u8 = &in_buf;
    const dst: [*]u8 = &out_buf;
    if (len < 4) {
        @memcpy(dst[0..len], src[0..len]);
        return len;
    }
    dst[0] = src[0];
    dst[1] = src[1];
    dst[2] = src[2];
    dst[3] = src[3];
    const Vec16 = @Vector(16, u8);
    var i: usize = 4;
    while (i + 16 <= len) : (i += 16) {
        const cur: Vec16 = src[i..][0..16].*;
        const prev: Vec16 = src[i - 4 ..][0..16].*;
        dst[i..][0..16].* = cur -% prev;
    }
    while (i < len) : (i += 1) {
        dst[i] = src[i] -% src[i - 4];
    }
    return len;
}

// Unfilter RGBA Sub-delta (matches ltile unfilterRgbaSub)
export fn unfilterRgbaSubSimd(len: usize) usize {
    if (len > IN_CAP or len > OUT_CAP) return 0;
    const src: [*]const u8 = &in_buf;
    const dst: [*]u8 = &out_buf;
    if (len < 4) {
        @memcpy(dst[0..len], src[0..len]);
        return len;
    }
    var r: u8 = src[0];
    var g: u8 = src[1];
    var b: u8 = src[2];
    var a: u8 = src[3];
    dst[0] = r;
    dst[1] = g;
    dst[2] = b;
    dst[3] = a;
    var i: usize = 4;
    while (i + 4 <= len) : (i += 4) {
        r +%= src[i];
        g +%= src[i + 1];
        b +%= src[i + 2];
        a +%= src[i + 3];
        dst[i] = r;
        dst[i + 1] = g;
        dst[i + 2] = b;
        dst[i + 3] = a;
    }
    return len;
}
