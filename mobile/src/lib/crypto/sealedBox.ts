/**
 * X25519 (RFC 7748) + HKDF-SHA256 + AES-256-GCM sealed-box encryption.
 *
 * Allows a locked background worker holding ONLY the 32-byte public key to
 * encrypt and upload new photos, while only the unlocked vault (deriving the
 * private key from `vaultKey`) can ever decrypt them.
 */
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { concatBytes, utf8ToBytes } from '../encoding';
import { openGcm, randomBytes, sealGcm } from './aes';

const KEYPAIR_INFO = utf8ToBytes('picpocket-bg-x25519-v1');
const SEAL_INFO = utf8ToBytes('picpocket-sealed-v1');
const KEY_BYTES = 32;
// 12-byte IV + 32-byte ephemeral fileKey + 16-byte GCM tag
const WRAPPED_KEY_BYTES = 60;

const P = (1n << 255n) - 19n;
const A24 = 121665n;

const mod = (x: bigint): bigint => ((x % P) + P) % P;

const powPMinus2 = (x: bigint): bigint => {
  let r = 1n;
  let b = mod(x);
  let e = P - 2n;
  while (e > 0n) {
    if (e & 1n) r = (r * b) % P;
    b = (b * b) % P;
    e >>= 1n;
  }
  return r;
};

const clampScalar = (k: Uint8Array): Uint8Array => {
  const s = new Uint8Array(k);
  s[0] &= 248;
  s[31] &= 127;
  s[31] |= 64;
  return s;
};

const decodeU = (bytes: Uint8Array): bigint => {
  let u = 0n;
  for (let i = 0; i < 32; i += 1) u |= BigInt(bytes[i] ?? 0) << BigInt(8 * i);
  return u & ((1n << 255n) - 1n);
};

const decodeK = (bytes: Uint8Array): bigint => {
  const s = clampScalar(bytes);
  let k = 0n;
  for (let i = 0; i < 32; i += 1) k |= BigInt(s[i] ?? 0) << BigInt(8 * i);
  return k;
};

const encodeU = (u: bigint): Uint8Array => {
  const out = new Uint8Array(32);
  let v = mod(u);
  for (let i = 0; i < 32; i += 1) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
};

const BASE_POINT = ((): Uint8Array => {
  const base = new Uint8Array(32);
  base[0] = 9;
  return base;
})();

export function x25519(scalar: Uint8Array, point: Uint8Array): Uint8Array {
  const k = decodeK(scalar);
  const x1 = decodeU(point);
  let x2 = 1n;
  let z2 = 0n;
  let x3 = x1;
  let z3 = 1n;
  let swap = 0n;
  for (let t = 254n; t >= 0n; t -= 1n) {
    const kt = (k >> t) & 1n;
    swap ^= kt;
    if (swap) {
      [x2, x3] = [x3, x2];
      [z2, z3] = [z3, z2];
    }
    swap = kt;
    const a = mod(x2 + z2);
    const aa = (a * a) % P;
    const b = mod(x2 - z2);
    const bb = (b * b) % P;
    const e = mod(aa - bb);
    const c = mod(x3 + z3);
    const d = mod(x3 - z3);
    const da = (d * a) % P;
    const cb = (c * b) % P;
    x3 = mod(da + cb);
    x3 = (x3 * x3) % P;
    z3 = mod(da - cb);
    z3 = (x1 * ((z3 * z3) % P)) % P;
    x2 = (aa * bb) % P;
    z2 = (e * (aa + A24 * e)) % P;
  }
  if (swap) {
    [x2, x3] = [x3, x2];
    [z2, z3] = [z3, z2];
  }
  return encodeU((x2 * powPMinus2(z2)) % P);
}

export function deriveSealedKeypair(vaultKey: Uint8Array): {
  readonly privateKey: Uint8Array;
  readonly publicKey: Uint8Array;
} {
  const privateKey = hkdf(sha256, vaultKey, undefined, KEYPAIR_INFO, KEY_BYTES);
  const publicKey = x25519(privateKey, BASE_POINT);
  return { privateKey, publicKey };
}

/**
 * Encrypts `plain` using ONLY `recipientPublicKey` (32-byte X25519 public key).
 * Output layout: `ephemeralPub (32) || wrappedFileKey (60) || sealGcm(fileKey, plain)`.
 */
export function sealWithPublicKey(
  recipientPublicKey: Uint8Array,
  plain: Uint8Array,
): Uint8Array {
  if (recipientPublicKey.byteLength !== KEY_BYTES) {
    throw new Error('Invalid public upload key.');
  }
  const ephPriv = randomBytes(KEY_BYTES);
  const ephPub = x25519(ephPriv, BASE_POINT);
  const shared = x25519(ephPriv, recipientPublicKey);
  const wrapKey = hkdf(sha256, shared, ephPub, SEAL_INFO, KEY_BYTES);
  const fileKey = randomBytes(KEY_BYTES);
  const wrappedFileKey = sealGcm(wrapKey, fileKey);
  const body = sealGcm(fileKey, plain);
  return concatBytes(ephPub, wrappedFileKey, body);
}

/** Decrypts a payload produced by `sealWithPublicKey` using the vault's private key. */
export function openWithPrivateKey(
  recipientPrivateKey: Uint8Array,
  sealed: Uint8Array,
): Uint8Array {
  if (sealed.byteLength <= KEY_BYTES + WRAPPED_KEY_BYTES) {
    throw new Error('Sealed payload is truncated.');
  }
  const ephPub = sealed.subarray(0, KEY_BYTES);
  const wrappedFileKey = sealed.subarray(KEY_BYTES, KEY_BYTES + WRAPPED_KEY_BYTES);
  const body = sealed.subarray(KEY_BYTES + WRAPPED_KEY_BYTES);
  const shared = x25519(recipientPrivateKey, ephPub);
  const wrapKey = hkdf(sha256, shared, ephPub, SEAL_INFO, KEY_BYTES);
  const fileKey = openGcm(wrapKey, wrappedFileKey);
  return openGcm(fileKey, body);
}
