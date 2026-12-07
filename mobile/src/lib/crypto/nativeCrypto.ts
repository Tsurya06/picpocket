/**
 * Optional hardware-accelerated native crypto backed by `modules/native-ige`.
 *
 * Uses Expo Modules API (`requireOptionalNativeModule`), so Expo Go or environments
 * without the native module fall back seamlessly to pure-JS `@noble/ciphers` & `@noble/hashes`.
 * Network traffic to Telegram is 100% unchanged — only local CPU work moves to native code.
 */
import type { IAesCtr } from '@mtcute/core/utils.js';
import { NativeIge } from '../../../modules/native-ige';

const GCM_TAG_BYTES = 16;

export function nativeSealGcm(
  key: Uint8Array,
  plain: Uint8Array,
  iv: Uint8Array,
): Uint8Array | null {
  if (!NativeIge) return null;
  return NativeIge.gcmSeal(key, iv, plain);
}

export function nativeOpenGcm(
  key: Uint8Array,
  iv: Uint8Array,
  sealedBody: Uint8Array,
): Uint8Array | null {
  if (!NativeIge) return null;
  if (sealedBody.byteLength < GCM_TAG_BYTES) {
    throw new Error('Encrypted payload is truncated.');
  }
  return NativeIge.gcmOpen(key, iv, sealedBody);
}

export function nativeCreateCtr(key: Uint8Array, iv: Uint8Array): IAesCtr | null {
  if (!NativeIge) return null;
  const id = NativeIge.ctrCreate(key, iv);
  return {
    process(data: Uint8Array): Uint8Array {
      return NativeIge!.ctrProcess(id, data);
    },
  };
}

export function nativeHash(algo: 'sha1' | 'sha256', data: Uint8Array): Uint8Array | null {
  if (!NativeIge) return null;
  return algo === 'sha1' ? NativeIge.sha1(data) : NativeIge.sha256(data);
}

export function nativeHmacSha256(key: Uint8Array, data: Uint8Array): Uint8Array | null {
  if (!NativeIge) return null;
  return NativeIge.hmacSha256(key, data);
}
