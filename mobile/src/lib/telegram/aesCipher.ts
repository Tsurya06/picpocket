/**
 * AES block cipher with a precomputed key schedule.
 *
 * `@noble/ciphers` seals a cipher instance after one `encrypt()` call and
 * expands the key schedule inside every call, so MTProto's IGE mode can only
 * use it one 16-byte block at a time — measured at ~5.6 MiB/s, which becomes
 * the ceiling for every upload and download on Hermes.
 *
 * This module expands the schedule once per key and keeps the classic
 * T-table rounds, so a whole packet is encrypted in one pass.
 */

const BLOCK = 16;

/** GF(2^8) multiply, only used while building the tables. */
const gmul = (a: number, b: number): number => {
  let result = 0;
  let left = a;
  let right = b;
  for (let i = 0; i < 8; i += 1) {
    if (right & 1) result ^= left;
    const high = left & 0x80;
    left = (left << 1) & 0xff;
    if (high) left ^= 0x1b;
    right >>= 1;
  }
  return result;
};

const rotl8 = (value: number, shift: number): number =>
  ((value << shift) | (value >>> (8 - shift))) & 0xff;

const SBOX = new Uint8Array(256);
const ISBOX = new Uint8Array(256);

{
  for (let value = 0; value < 256; value += 1) {
    // Multiplicative inverse in GF(2^8) is a^254 (0 maps to 0).
    let inverse = 0;
    if (value !== 0) {
      inverse = 1;
      for (let power = 0; power < 254; power += 1) inverse = gmul(inverse, value);
    }
    const s =
      inverse ^
      rotl8(inverse, 1) ^
      rotl8(inverse, 2) ^
      rotl8(inverse, 3) ^
      rotl8(inverse, 4) ^
      0x63;
    SBOX[value] = s & 0xff;
    ISBOX[s & 0xff] = value;
  }
}

const te0 = new Uint32Array(256);
const te1 = new Uint32Array(256);
const te2 = new Uint32Array(256);
const te3 = new Uint32Array(256);
const td0 = new Uint32Array(256);
const td1 = new Uint32Array(256);
const td2 = new Uint32Array(256);
const td3 = new Uint32Array(256);

{
  for (let index = 0; index < 256; index += 1) {
    const forward = SBOX[index] ?? 0;
    // Forward MixColumns folded into the T-tables: (2s, s, s, 3s).
    te0[index] =
      ((gmul(forward, 2) << 24) |
        (forward << 16) |
        (forward << 8) |
        gmul(forward, 3)) >>>
      0;
    te1[index] = ((te0[index]! >>> 8) | (te0[index]! << 24)) >>> 0;
    te2[index] = ((te0[index]! >>> 16) | (te0[index]! << 16)) >>> 0;
    te3[index] = ((te0[index]! >>> 24) | (te0[index]! << 8)) >>> 0;

    const backward = ISBOX[index] ?? 0;
    // InvMixColumns: (14s, 9s, 13s, 11s) — the byte order the Td rounds expect.
    td0[index] =
      ((gmul(backward, 0x0e) << 24) |
        (gmul(backward, 0x09) << 16) |
        (gmul(backward, 0x0d) << 8) |
        gmul(backward, 0x0b)) >>>
      0;
    td1[index] = ((td0[index]! >>> 8) | (td0[index]! << 24)) >>> 0;
    td2[index] = ((td0[index]! >>> 16) | (td0[index]! << 16)) >>> 0;
    td3[index] = ((td0[index]! >>> 24) | (td0[index]! << 8)) >>> 0;
  }
}

export interface AesSchedule {
  /** Encrypts exactly one 16-byte block. */
  encryptBlock(block: Uint8Array): Uint8Array;
  /** Decrypts exactly one 16-byte block. */
  decryptBlock(block: Uint8Array): Uint8Array;
  /** Encrypts one block from `src` into `dst` without allocating. */
  encryptInto(src: Uint8Array, srcOffset: number, dst: Uint8Array, dstOffset: number): void;
  /** Decrypts one block from `src` into `dst` without allocating. */
  decryptInto(src: Uint8Array, srcOffset: number, dst: Uint8Array, dstOffset: number): void;
}

const scheduleCache = new WeakMap<Uint8Array, AesSchedule>();
const scheduleByKeyHex = new Map<string, AesSchedule>();

const wordAt = (bytes: Uint8Array, offset: number): number =>
  ((bytes[offset] ?? 0) * 0x1000000) |
  ((bytes[offset + 1] ?? 0) << 16) |
  ((bytes[offset + 2] ?? 0) << 8) |
  (bytes[offset + 3] ?? 0);

const buildSchedule = (key: Uint8Array): AesSchedule => {
  const length = key.length;
  if (length !== 16 && length !== 24 && length !== 32) {
    throw new Error(`AES needs a 16, 24 or 32 byte key, got ${length}.`);
  }

  const nk = length / 4;
  const rounds = nk + 6;
  const total = 4 * (rounds + 1);
  const words = new Uint32Array(total);

  const subWord = (word: number): number =>
    (((SBOX[(word >>> 24) & 0xff] ?? 0) << 24) |
      ((SBOX[(word >>> 16) & 0xff] ?? 0) << 16) |
      ((SBOX[(word >>> 8) & 0xff] ?? 0) << 8) |
      (SBOX[word & 0xff] ?? 0)) >>>
    0;

  let rcon = 1;
  for (let index = 0; index < nk; index += 1) words[index] = wordAt(key, index * 4);
  for (let index = nk; index < total; index += 1) {
    let temp = words[index - 1] ?? 0;
    if (index % nk === 0) {
      temp = subWord(((temp << 8) | (temp >>> 24)) >>> 0) ^ (rcon << 24);
      rcon = gmul(rcon, 2);
    } else if (nk > 6 && index % nk === 4) {
      temp = subWord(temp);
    }
    words[index] = ((words[index - nk] ?? 0) ^ temp) >>> 0;
  }

  // Equivalent inverse cipher: reversed round keys with InvMixColumns applied
  // to the middle rounds (the Td tables already fold InvMixColumns in).
  const decryptKeys = new Uint32Array(total);
  for (let index = 0; index < total; index += 1) {
    decryptKeys[index] = words[total - 4 - (index & ~3) + (index & 3)] ?? 0;
  }
  for (let round = 1; round < rounds; round += 1) {
    for (let column = 0; column < 4; column += 1) {
      const word = decryptKeys[round * 4 + column] ?? 0;
      decryptKeys[round * 4 + column] = (
        td0[SBOX[(word >>> 24) & 0xff] ?? 0]! ^
        td1[SBOX[(word >>> 16) & 0xff] ?? 0]! ^
        td2[SBOX[(word >>> 8) & 0xff] ?? 0]! ^
        td3[SBOX[word & 0xff] ?? 0]!
      ) >>> 0;
    }
  }

  const encryptWords = (
    s0: number,
    s1: number,
    s2: number,
    s3: number,
    out: Uint32Array,
  ): void => {
    s0 ^= words[0]!;
    s1 ^= words[1]!;
    s2 ^= words[2]!;
    s3 ^= words[3]!;
    for (let round = 1; round < rounds; round += 1) {
      const base = round * 4;
      const t0 =
        te0[s0 >>> 24]! ^ te1[(s1 >>> 16) & 0xff]! ^ te2[(s2 >>> 8) & 0xff]! ^ te3[s3 & 0xff]! ^
        words[base]!;
      const t1 =
        te0[s1 >>> 24]! ^ te1[(s2 >>> 16) & 0xff]! ^ te2[(s3 >>> 8) & 0xff]! ^ te3[s0 & 0xff]! ^
        words[base + 1]!;
      const t2 =
        te0[s2 >>> 24]! ^ te1[(s3 >>> 16) & 0xff]! ^ te2[(s0 >>> 8) & 0xff]! ^ te3[s1 & 0xff]! ^
        words[base + 2]!;
      const t3 =
        te0[s3 >>> 24]! ^ te1[(s0 >>> 16) & 0xff]! ^ te2[(s1 >>> 8) & 0xff]! ^ te3[s2 & 0xff]! ^
        words[base + 3]!;
      s0 = t0;
      s1 = t1;
      s2 = t2;
      s3 = t3;
    }
    const last = rounds * 4;
    out[0] =
      (((SBOX[s0 >>> 24] ?? 0) << 24) |
        ((SBOX[(s1 >>> 16) & 0xff] ?? 0) << 16) |
        ((SBOX[(s2 >>> 8) & 0xff] ?? 0) << 8) |
        (SBOX[s3 & 0xff] ?? 0)) ^
      words[last]!;
    out[1] =
      (((SBOX[s1 >>> 24] ?? 0) << 24) |
        ((SBOX[(s2 >>> 16) & 0xff] ?? 0) << 16) |
        ((SBOX[(s3 >>> 8) & 0xff] ?? 0) << 8) |
        (SBOX[s0 & 0xff] ?? 0)) ^
      words[last + 1]!;
    out[2] =
      (((SBOX[s2 >>> 24] ?? 0) << 24) |
        ((SBOX[(s3 >>> 16) & 0xff] ?? 0) << 16) |
        ((SBOX[(s0 >>> 8) & 0xff] ?? 0) << 8) |
        (SBOX[s1 & 0xff] ?? 0)) ^
      words[last + 2]!;
    out[3] =
      (((SBOX[s3 >>> 24] ?? 0) << 24) |
        ((SBOX[(s0 >>> 16) & 0xff] ?? 0) << 16) |
        ((SBOX[(s1 >>> 8) & 0xff] ?? 0) << 8) |
        (SBOX[s2 & 0xff] ?? 0)) ^
      words[last + 3]!;
  };

  const decryptWords = (
    s0: number,
    s1: number,
    s2: number,
    s3: number,
    out: Uint32Array,
  ): void => {
    s0 ^= decryptKeys[0]!;
    s1 ^= decryptKeys[1]!;
    s2 ^= decryptKeys[2]!;
    s3 ^= decryptKeys[3]!;
    for (let round = 1; round < rounds; round += 1) {
      const base = round * 4;
      const t0 =
        td0[s0 >>> 24]! ^ td1[(s3 >>> 16) & 0xff]! ^ td2[(s2 >>> 8) & 0xff]! ^ td3[s1 & 0xff]! ^
        decryptKeys[base]!;
      const t1 =
        td0[s1 >>> 24]! ^ td1[(s0 >>> 16) & 0xff]! ^ td2[(s3 >>> 8) & 0xff]! ^ td3[s2 & 0xff]! ^
        decryptKeys[base + 1]!;
      const t2 =
        td0[s2 >>> 24]! ^ td1[(s1 >>> 16) & 0xff]! ^ td2[(s0 >>> 8) & 0xff]! ^ td3[s3 & 0xff]! ^
        decryptKeys[base + 2]!;
      const t3 =
        td0[s3 >>> 24]! ^ td1[(s2 >>> 16) & 0xff]! ^ td2[(s1 >>> 8) & 0xff]! ^ td3[s0 & 0xff]! ^
        decryptKeys[base + 3]!;
      s0 = t0;
      s1 = t1;
      s2 = t2;
      s3 = t3;
    }
    const last = rounds * 4;
    out[0] =
      (((ISBOX[s0 >>> 24] ?? 0) << 24) |
        ((ISBOX[(s3 >>> 16) & 0xff] ?? 0) << 16) |
        ((ISBOX[(s2 >>> 8) & 0xff] ?? 0) << 8) |
        (ISBOX[s1 & 0xff] ?? 0)) ^
      decryptKeys[last]!;
    out[1] =
      (((ISBOX[s1 >>> 24] ?? 0) << 24) |
        ((ISBOX[(s0 >>> 16) & 0xff] ?? 0) << 16) |
        ((ISBOX[(s3 >>> 8) & 0xff] ?? 0) << 8) |
        (ISBOX[s2 & 0xff] ?? 0)) ^
      decryptKeys[last + 1]!;
    out[2] =
      (((ISBOX[s2 >>> 24] ?? 0) << 24) |
        ((ISBOX[(s1 >>> 16) & 0xff] ?? 0) << 16) |
        ((ISBOX[(s0 >>> 8) & 0xff] ?? 0) << 8) |
        (ISBOX[s3 & 0xff] ?? 0)) ^
      decryptKeys[last + 2]!;
    out[3] =
      (((ISBOX[s3 >>> 24] ?? 0) << 24) |
        ((ISBOX[(s2 >>> 16) & 0xff] ?? 0) << 16) |
        ((ISBOX[(s1 >>> 8) & 0xff] ?? 0) << 8) |
        (ISBOX[s0 & 0xff] ?? 0)) ^
      decryptKeys[last + 3]!;
  };

  const words16 = new Uint32Array(4);

  const runInto = (
    src: Uint8Array,
    srcOffset: number,
    dst: Uint8Array,
    dstOffset: number,
    decrypt: boolean,
  ): void => {
    const s0 = wordAt(src, srcOffset);
    const s1 = wordAt(src, srcOffset + 4);
    const s2 = wordAt(src, srcOffset + 8);
    const s3 = wordAt(src, srcOffset + 12);
    if (decrypt) decryptWords(s0, s1, s2, s3, words16);
    else encryptWords(s0, s1, s2, s3, words16);
    const w0 = words16[0]!;
    const w1 = words16[1]!;
    const w2 = words16[2]!;
    const w3 = words16[3]!;
    dst[dstOffset] = w0 >>> 24;
    dst[dstOffset + 1] = (w0 >>> 16) & 0xff;
    dst[dstOffset + 2] = (w0 >>> 8) & 0xff;
    dst[dstOffset + 3] = w0 & 0xff;
    dst[dstOffset + 4] = w1 >>> 24;
    dst[dstOffset + 5] = (w1 >>> 16) & 0xff;
    dst[dstOffset + 6] = (w1 >>> 8) & 0xff;
    dst[dstOffset + 7] = w1 & 0xff;
    dst[dstOffset + 8] = w2 >>> 24;
    dst[dstOffset + 9] = (w2 >>> 16) & 0xff;
    dst[dstOffset + 10] = (w2 >>> 8) & 0xff;
    dst[dstOffset + 11] = w2 & 0xff;
    dst[dstOffset + 12] = w3 >>> 24;
    dst[dstOffset + 13] = (w3 >>> 16) & 0xff;
    dst[dstOffset + 14] = (w3 >>> 8) & 0xff;
    dst[dstOffset + 15] = w3 & 0xff;
  };

  return {
    encryptBlock(block) {
      const out = new Uint8Array(BLOCK);
      runInto(block, 0, out, 0, false);
      return out;
    },
    decryptBlock(block) {
      const out = new Uint8Array(BLOCK);
      runInto(block, 0, out, 0, true);
      return out;
    },
    encryptInto(src, srcOffset, dst, dstOffset) {
      runInto(src, srcOffset, dst, dstOffset, false);
    },
    decryptInto(src, srcOffset, dst, dstOffset) {
      runInto(src, srcOffset, dst, dstOffset, true);
    },
  };
};

/** One AES schedule per key: MTProto reuses the same auth-key twice forever. */
export const aesSchedule = (key: Uint8Array): AesSchedule => {
  const cached = scheduleCache.get(key);
  if (cached) return cached;
  let hex = '';
  for (const byte of key) hex += byte.toString(16).padStart(2, '0');
  const byHex = scheduleByKeyHex.get(hex);
  if (byHex) {
    scheduleCache.set(key, byHex);
    return byHex;
  }
  const schedule = buildSchedule(key);
  scheduleCache.set(key, schedule);
  if (scheduleByKeyHex.size < 8) scheduleByKeyHex.set(hex, schedule);
  return schedule;
};
