/**
 * Pure-JS `ICryptoProvider` for mtcute. Replaces the WASM/WebCrypto provider
 * that `@mtcute/web` uses, because Hermes has neither WASM nor WebCrypto.
 */
import { gcm } from '@noble/ciphers/aes.js';
import { hmac } from '@noble/hashes/hmac.js';
import { pbkdf2 } from '@noble/hashes/pbkdf2.js';
import { sha1 } from '@noble/hashes/legacy.js';
import { sha256, sha512 } from '@noble/hashes/sha2.js';
import { gunzipSync, gzipSync, inflateSync } from 'fflate';
import {
  factorizePQSync,
  type IAesCtr,
  type ICryptoProvider,
  type IEncryptionScheme,
} from '@mtcute/core/utils.js';
import { aesSchedule } from './aesCipher';
import {
  nativeCreateCtr,
  nativeHash,
  nativeHmacSha256,
} from '../crypto/nativeCrypto';
import { NativeIge } from '../../../modules/native-ige';

const BLOCK = 16;

/** AES-CTR built on native hardware AES when available, with pure-JS fallback. */
function createCtr(key: Uint8Array, iv: Uint8Array): IAesCtr {
  const native = nativeCreateCtr(key, iv);
  if (native) return native;
  const schedule = aesSchedule(key);
  const counter = Uint8Array.from(iv);
  const keystream = new Uint8Array(BLOCK);
  let position = BLOCK;

  const nextBlock = (): void => {
    schedule.encryptInto(counter, 0, keystream, 0);
    // Big-endian increment of the whole 16-byte counter.
    for (let i = counter.length - 1; i >= 0; i -= 1) {
      counter[i] = (counter[i] ?? 0) + 1;
      if (counter[i] !== 0) break;
    }
    position = 0;
  };

  return {
    process(data: Uint8Array): Uint8Array {
      const out = new Uint8Array(data.length);
      for (let i = 0; i < data.length; i += 1) {
        if (position >= BLOCK) nextBlock();
        out[i] = (data[i] ?? 0) ^ (keystream[position] ?? 0);
        position += 1;
      }
      return out;
    },
  };
}

/**
 * AES-IGE as used by MTProto:
 *   C_i = E(P_i XOR C_{i-1}) XOR P_{i-1}
 * with C_{-1} = iv[0..16] and P_{-1} = iv[16..32].
 */
function createIge(key: Uint8Array, iv: Uint8Array): IEncryptionScheme {
  if (NativeIge) {
    const keyCopy = Uint8Array.from(key);
    const ivCopy = Uint8Array.from(iv);
    return {
      encrypt(data: Uint8Array): Uint8Array {
        return NativeIge!.encrypt(keyCopy, ivCopy, data);
      },
      decrypt(data: Uint8Array): Uint8Array {
        return NativeIge!.decrypt(keyCopy, ivCopy, data);
      },
    };
  }
  // One key schedule for the whole packet: every 16-byte block reuses it,
  // instead of expanding the key again per block like a sealed cipher does.
  const schedule = aesSchedule(key);
  const ivCipher = Uint8Array.from(iv.subarray(0, 16));
  const ivPlain = Uint8Array.from(iv.subarray(16, 32));
  const scratch = new Uint8Array(BLOCK);

  return {
    encrypt(data: Uint8Array): Uint8Array {
      if (data.length % BLOCK !== 0) throw new Error('IGE needs whole AES blocks.');
      const out = new Uint8Array(data.length);
      let prevCipher: Uint8Array = ivCipher;
      let prevPlain: Uint8Array = ivPlain;
      for (let offset = 0; offset < data.length; offset += BLOCK) {
        for (let i = 0; i < BLOCK; i += 1) {
          scratch[i] = (data[offset + i] ?? 0) ^ (prevCipher[i] ?? 0);
        }
        schedule.encryptInto(scratch, 0, out, offset);
        for (let i = 0; i < BLOCK; i += 1) {
          out[offset + i] = (out[offset + i] ?? 0) ^ (prevPlain[i] ?? 0);
        }
        prevCipher = out.subarray(offset, offset + BLOCK);
        prevPlain = data.subarray(offset, offset + BLOCK);
      }
      return out;
    },
    decrypt(data: Uint8Array): Uint8Array {
      if (data.length % BLOCK !== 0) throw new Error('IGE needs whole AES blocks.');
      const out = new Uint8Array(data.length);
      let prevCipher: Uint8Array = ivCipher;
      let prevPlain: Uint8Array = ivPlain;
      for (let offset = 0; offset < data.length; offset += BLOCK) {
        for (let i = 0; i < BLOCK; i += 1) {
          scratch[i] = (data[offset + i] ?? 0) ^ (prevPlain[i] ?? 0);
        }
        schedule.decryptInto(scratch, 0, out, offset);
        for (let i = 0; i < BLOCK; i += 1) {
          out[offset + i] = (out[offset + i] ?? 0) ^ (prevCipher[i] ?? 0);
        }
        prevCipher = data.subarray(offset, offset + BLOCK);
        prevPlain = out.subarray(offset, offset + BLOCK);
      }
      return out;
    },
  };
}

const hashOf = (algo: string | undefined) => {
  switch ((algo ?? 'sha256').toLowerCase()) {
    case 'sha1':
      return sha1;
    case 'sha512':
      return sha512;
    default:
      return sha256;
  }
};

export const cryptoProvider: ICryptoProvider = {
  sha1: (data) => nativeHash('sha1', data) ?? sha1(data),
  sha256: (data) => nativeHash('sha256', data) ?? sha256(data),
  pbkdf2: (password, salt, iterations, keylen = 64, algo) =>
    pbkdf2(hashOf(algo), password, salt, { c: iterations, dkLen: keylen }),
  hmacSha256: (data, key) => nativeHmacSha256(key, data) ?? hmac(sha256, key, data),
  createAesCtr: (key, iv) => createCtr(key, iv),
  createAesIge: (key, iv) => createIge(key, iv),
  // The auth-key handshake needs this on every fresh session; mtcute ships a
  // pure-JS Brent-Pollard rho fallback for providers without a native one.
  factorizePQ: (pq) => factorizePQSync(cryptoProvider, pq),
  gzip: (data, maxSize) => {
    const out = gzipSync(data);
    return out.byteLength > maxSize ? null : out;
  },
  gunzip: (data) => gunzipSync(data),
  inflate: (data) => inflateSync(data),
  randomFill: (buf) => {
    buf.set(crypto.getRandomValues(new Uint8Array(buf.length)));
  },
  randomBytes: (size) => crypto.getRandomValues(new Uint8Array(size)),
};

export { gcm };
