/**
 * PBKDF2-HMAC-SHA256 with visible progress.
 *
 * noble's `pbkdf2Async` works, but it reports nothing and its default yield
 * every 10 iterations turns into tens of thousands of React Native timers.
 * This version keeps the same output (verified against noble's sync PBKDF2),
 * reuses one HMAC state, and yields every `CHUNK_ITERATIONS` so the screen can
 * show a real percentage and the app never looks frozen.
 */
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';

/** Big enough to be fast, small enough that the UI updates every few hundred ms. */
export const PBKDF2_CHUNK_ITERATIONS = 5_000;

/** sha256 output and HMAC block size, fixed for this KDF. */
const HASH_BYTES = 32;

const yieldToUi = (): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, 0);
  });

/**
 * Matches RFC 8018 PBKDF2 for a 32-byte key, which is the first (and only)
 * block for SHA-256, so the counter is always 1.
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

  const passwordBytes = new TextEncoder().encode(passphrase);
  const template = hmac.create(sha256, passwordBytes);
  const work = template.clone();
  const u = new Uint8Array(HASH_BYTES);
  const block = new Uint8Array(HASH_BYTES);

  // U1 = PRF(P, S || INT(1))
  const first = new Uint8Array(salt.byteLength + 4);
  first.set(salt, 0);
  first[salt.byteLength + 3] = 1;
  template._cloneInto(work).update(first).digestInto(u);
  block.set(u);

  for (let round = 1; round < iterations; round += 1) {
    template._cloneInto(work).update(u).digestInto(u);
    for (let index = 0; index < HASH_BYTES; index += 1) block[index] ^= u[index];
    if (round % PBKDF2_CHUNK_ITERATIONS === 0) {
      onProgress?.(round / iterations);
      await yieldToUi();
    }
  }

  onProgress?.(1);
  return block;
}
