/**
 * PBKDF2-HMAC-SHA256 tuned for React Native.
 *
 * Runtime reality: the browser derives this key with native WebCrypto in a few
 * milliseconds, but React Native has no native PBKDF2 in Expo Go, so every
 * iteration has to run in JS. A generic HMAC costs four SHA-256 compressions
 * per iteration (ipad block, password tail, opad block, digest tail). Both pad
 * blocks are the same on every iteration, so their midstate is computed once:
 * that drops the loop to two compressions per iteration, with no allocations.
 *
 * The output is byte-identical to RFC 8018 / WebCrypto PBKDF2-SHA256, so the
 * same passphrase opens a vault created on the web app and vice versa.
 */

/** sha256 output and HMAC block size, fixed for this KDF. */
const HASH_BYTES = 32;
const BLOCK_BYTES = 64;
/** (64-byte ipad block + 32-byte message) in bits. */
const TAIL_BITS = (BLOCK_BYTES + HASH_BYTES) * 8;

const K256 = new Int32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const SHA256_IV = new Int32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
]);

/** One SHA-256 compression round over `w` (64 words, first 16 already filled). */
function compress(state: Int32Array, w: Int32Array): void {
  for (let i = 16; i < 64; i += 1) {
    const x = w[i - 15];
    const y = w[i - 2];
    const s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
    const s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
    w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
  }

  let a = state[0];
  let b = state[1];
  let c = state[2];
  let d = state[3];
  let e = state[4];
  let f = state[5];
  let g = state[6];
  let h = state[7];

  for (let i = 0; i < 64; i += 1) {
    const s1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
    const ch = (e & f) ^ (~e & g);
    const t1 = (h + s1 + ch + K256[i] + w[i]) | 0;
    const s0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
    const maj = (a & b) ^ (a & c) ^ (b & c);
    const t2 = (s0 + maj) | 0;
    h = g;
    g = f;
    f = e;
    e = (d + t1) | 0;
    d = c;
    c = b;
    b = a;
    a = (t1 + t2) | 0;
  }

  state[0] = (state[0] + a) | 0;
  state[1] = (state[1] + b) | 0;
  state[2] = (state[2] + c) | 0;
  state[3] = (state[3] + d) | 0;
  state[4] = (state[4] + e) | 0;
  state[5] = (state[5] + f) | 0;
  state[6] = (state[6] + g) | 0;
  state[7] = (state[7] + h) | 0;
}

const loadWords = (bytes: Uint8Array, offset: number, w: Int32Array, count: number): void => {
  for (let i = 0; i < count; i += 1) {
    const p = offset + i * 4;
    w[i] = (bytes[p] << 24) | (bytes[p + 1] << 16) | (bytes[p + 2] << 8) | bytes[p + 3];
  }
};

const wordsToBytes = (words: Int32Array, out: Uint8Array): void => {
  for (let i = 0; i < 8; i += 1) {
    const word = words[i];
    const p = i * 4;
    out[p] = (word >>> 24) & 0xff;
    out[p + 1] = (word >>> 16) & 0xff;
    out[p + 2] = (word >>> 8) & 0xff;
    out[p + 3] = word & 0xff;
  }
};

const bytesToWords = (bytes: Uint8Array, out: Int32Array): void => loadWords(bytes, 0, out, 8);

/** State right after absorbing one 64-byte block. */
const midstateOf = (block: Uint8Array): Int32Array => {
  const state = new Int32Array(8);
  state.set(SHA256_IV);
  const w = new Int32Array(64);
  loadWords(block, 0, w, 16);
  compress(state, w);
  return state;
};

/**
 * Finishes a SHA-256 hash whose first 64 bytes were already absorbed into
 * `mid`. `prefixBytes` counts those absorbed bytes (64 for HMAC, 0 for plain).
 */
function finishFromMid(mid: Int32Array, msg: Uint8Array, prefixBytes: number): Int32Array {
  const totalBits = (prefixBytes + msg.byteLength) * 8;
  const tailBytes = (((msg.byteLength + 9) + 63) >> 6) << 6;
  const tail = new Uint8Array(tailBytes);
  tail.set(msg, 0);
  tail[msg.byteLength] = 0x80;
  const hi = Math.floor(totalBits / 0x100000000);
  const lo = totalBits >>> 0;
  const end = tailBytes - 8;
  tail[end] = (hi >>> 24) & 0xff;
  tail[end + 1] = (hi >>> 16) & 0xff;
  tail[end + 2] = (hi >>> 8) & 0xff;
  tail[end + 3] = hi & 0xff;
  tail[end + 4] = (lo >>> 24) & 0xff;
  tail[end + 5] = (lo >>> 16) & 0xff;
  tail[end + 6] = (lo >>> 8) & 0xff;
  tail[end + 7] = lo & 0xff;

  const state = new Int32Array(8);
  state.set(mid);
  const w = new Int32Array(64);
  for (let offset = 0; offset < tailBytes; offset += 64) {
    loadWords(tail, offset, w, 16);
    compress(state, w);
  }
  return state;
}

interface HmacTemplates {
  readonly inner: Int32Array;
  readonly outer: Int32Array;
}

/** Precomputes the SHA-256 state after the ipad and opad blocks. */
function hmacTemplates(key: Uint8Array): HmacTemplates {
  let keyBlock = key;
  if (key.byteLength > BLOCK_BYTES) {
    const digest = finishFromMid(SHA256_IV, key, 0);
    const hashed = new Uint8Array(HASH_BYTES);
    wordsToBytes(digest, hashed);
    keyBlock = hashed;
  }
  const ipad = new Uint8Array(BLOCK_BYTES);
  const opad = new Uint8Array(BLOCK_BYTES);
  for (let i = 0; i < BLOCK_BYTES; i += 1) {
    const byte = i < keyBlock.byteLength ? keyBlock[i] : 0;
    ipad[i] = byte ^ 0x36;
    opad[i] = byte ^ 0x5c;
  }
  return { inner: midstateOf(ipad), outer: midstateOf(opad) };
}

/** Full HMAC-SHA256, used only for the first PBKDF2 block input. */
function hmacBytes(templates: HmacTemplates, msg: Uint8Array): Uint8Array {
  const innerDigest = finishFromMid(templates.inner, msg, BLOCK_BYTES);
  const joined = new Uint8Array(HASH_BYTES);
  wordsToBytes(innerDigest, joined);
  const outerDigest = finishFromMid(templates.outer, joined, BLOCK_BYTES);
  const out = new Uint8Array(HASH_BYTES);
  wordsToBytes(outerDigest, out);
  return out;
}

/**
 * HMAC-SHA256 of exactly the 32-byte `u`, written into `out` as words. This is
 * the PBKDF2 inner loop: two compressions, zero allocations.
 */
function hmacWords(
  templates: HmacTemplates,
  u: Int32Array,
  out: Int32Array,
  w: Int32Array,
  state: Int32Array,
): void {
  for (let i = 0; i < 8; i += 1) w[i] = u[i];
  w[8] = 0x80000000;
  for (let i = 9; i < 15; i += 1) w[i] = 0;
  w[15] = TAIL_BITS;

  state.set(templates.inner);
  compress(state, w);

  for (let i = 0; i < 8; i += 1) w[i] = state[i];
  w[8] = 0x80000000;
  for (let i = 9; i < 15; i += 1) w[i] = 0;
  w[15] = TAIL_BITS;

  state.set(templates.outer);
  compress(state, w);

  out.set(state);
}

const yieldToUi = (): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, 0);
  });

/** Roughly this many progress updates, whatever the iteration count. */
const TARGET_UPDATES = 20;

/**
 * Matches RFC 8018 PBKDF2 for a 32-byte key, which is the first (and only)
 * block for SHA-256, so the block counter is always 1.
 */
export async function pbkdf2Sha256(
  passphrase: string,
  salt: Uint8Array,
  iterations: number,
  onProgress?: (fraction: number) => void,
): Promise<Uint8Array> {
  if (!Number.isFinite(iterations) || iterations < 1) {
    throw new Error('Invalid key derivation strength.');
  }

  const templates = hmacTemplates(new TextEncoder().encode(passphrase));

  // U1 = PRF(P, S || INT(1))
  const first = new Uint8Array(salt.byteLength + 4);
  first.set(salt, 0);
  first[salt.byteLength + 3] = 1;
  const u = new Int32Array(8);
  bytesToWords(hmacBytes(templates, first), u);
  const block = new Int32Array(8);
  block.set(u);

  const out = new Int32Array(8);
  const w = new Int32Array(64);
  const state = new Int32Array(8);
  const chunk = Math.max(1_000, Math.floor(iterations / TARGET_UPDATES));

  for (let round = 1; round < iterations; round += 1) {
    hmacWords(templates, u, out, w, state);
    u.set(out);
    for (let i = 0; i < 8; i += 1) block[i] ^= u[i];
    if (round % chunk === 0) {
      onProgress?.(round / iterations);
      await yieldToUi();
    }
  }

  const result = new Uint8Array(HASH_BYTES);
  wordsToBytes(block, result);
  onProgress?.(1);
  return result;
}
