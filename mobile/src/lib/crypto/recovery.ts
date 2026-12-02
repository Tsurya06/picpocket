/**
 * 24-word recovery key, byte-compatible with the web app.
 *
 * The words are BIP39 encoding the vault key itself, not a password:
 *
 *   recovery            "TGP1R:" + base64url(iv | AES-GCM(vaultKey, passphrase))
 *   passphrase wrapper  "TGP1P:" + base64url(iv | AES-GCM(newPassKey, passphrase))
 *
 * Resetting the passphrase seals the same vault key under the new passphrase,
 * so media and channel keys keep working.
 */
import { entropyToMnemonic, mnemonicToEntropy, validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { SALT_BYTES, deriveKey, openGcm, randomBytes, sealGcm } from './aes';
import { fromBase64Url, toBase64Url, utf8ToBytes } from '../encoding';

export const RECOVERY_PREFIX = 'TGP1R:';
export const PASSPHRASE_WRAP_PREFIX = 'TGP1P:';
export const VERIFIER_PREFIX = 'TGP1V:';
export const VERIFIER_PLAINTEXT = 'vault-photos:key-check:v1';
export const RECOVERY_WORD_COUNT = 24;

export interface VaultRecovery {
  readonly v: 2;
  readonly encryptedPassphrase: string;
}

export interface PassphraseWrap {
  readonly v: 1;
  readonly saltB64: string;
  readonly wrappedPassphrase: string;
}

export const isVaultRecovery = (value: unknown): value is VaultRecovery => {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Partial<VaultRecovery>;
  return candidate.v === 2 && typeof candidate.encryptedPassphrase === 'string';
};

export const isPassphraseWrap = (value: unknown): value is PassphraseWrap => {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Partial<PassphraseWrap>;
  return (
    candidate.v === 1 &&
    typeof candidate.saltB64 === 'string' &&
    typeof candidate.wrappedPassphrase === 'string'
  );
};

export const normalizeRecoveryWords = (words: string): string =>
  words.trim().toLowerCase().split(/\s+/).filter(Boolean).join(' ');

/** True when the text can be a recovery phrase instead of a passphrase. */
export const looksLikeRecoveryWords = (value: string): boolean =>
  value.trim().split(/\s+/).filter(Boolean).length === RECOVERY_WORD_COUNT;

const textDecoder = new TextDecoder();

export async function createRecovery(
  passphrase: string,
  saltB64: string,
): Promise<{ words: string; recovery: VaultRecovery }> {
  const salt = fromBase64Url(saltB64);
  if (salt.byteLength !== SALT_BYTES) throw new Error('Invalid vault salt.');
  // Re-derive the exact AES key, then encode those 32 bytes as 24 words.
  const rawKey = await deriveKey(passphrase, salt);
  const words = entropyToMnemonic(rawKey, wordlist);
  const sealed = sealGcm(rawKey, utf8ToBytes(passphrase));
  return {
    words,
    recovery: { v: 2, encryptedPassphrase: `${RECOVERY_PREFIX}${toBase64Url(sealed)}` },
  };
}

/** Decodes the vault key and its original passphrase from the 24 words. */
export async function recoverVaultKey(
  words: string,
  recovery: VaultRecovery,
  verifierB64: string,
): Promise<{ key: Uint8Array; passphrase: string }> {
  if (recovery.v !== 2 || !recovery.encryptedPassphrase.startsWith(RECOVERY_PREFIX)) {
    throw new Error('The stored recovery data is corrupted.');
  }
  const normalized = normalizeRecoveryWords(words);
  if (!validateMnemonic(normalized, wordlist)) {
    throw new Error('That is not a valid 24-word recovery phrase.');
  }
  const rawKey = mnemonicToEntropy(normalized, wordlist);

  if (!verifierB64.startsWith(VERIFIER_PREFIX)) {
    throw new Error('The stored vault profile is corrupted.');
  }
  try {
    const plain = openGcm(rawKey, fromBase64Url(verifierB64.slice(VERIFIER_PREFIX.length)));
    if (textDecoder.decode(plain) !== VERIFIER_PLAINTEXT) {
      throw new Error('Vault verifier mismatch.');
    }
  } catch {
    throw new Error('That recovery phrase does not unlock this vault.');
  }

  let passphrase: string;
  try {
    const raw = fromBase64Url(
      recovery.encryptedPassphrase.slice(RECOVERY_PREFIX.length),
    );
    passphrase = textDecoder.decode(openGcm(rawKey, raw));
  } catch {
    throw new Error('That recovery phrase does not unlock this vault.');
  }
  return { key: rawKey, passphrase };
}

/** Seals the current passphrase under a new one (what a reset stores). */
export async function wrapPassphrase(
  currentPassphrase: string,
  newPassphrase: string,
  onProgress?: (fraction: number) => void,
): Promise<PassphraseWrap> {
  if (newPassphrase.length < 8) {
    throw new Error('Use at least 8 characters for the new passphrase.');
  }
  const salt = randomBytes(SALT_BYTES);
  const wrappingKey = await deriveKey(newPassphrase, salt, onProgress ? { onProgress } : {});
  const sealed = sealGcm(wrappingKey, utf8ToBytes(currentPassphrase));
  return {
    v: 1,
    saltB64: toBase64Url(salt),
    wrappedPassphrase: `${PASSPHRASE_WRAP_PREFIX}${toBase64Url(sealed)}`,
  };
}

export async function unwrapPassphrase(
  passphrase: string,
  wrap: PassphraseWrap,
): Promise<string> {
  if (wrap.v !== 1 || !wrap.wrappedPassphrase.startsWith(PASSPHRASE_WRAP_PREFIX)) {
    throw new Error('The stored passphrase wrapper is corrupted.');
  }
  const salt = fromBase64Url(wrap.saltB64);
  if (salt.byteLength !== SALT_BYTES) throw new Error('Invalid passphrase salt.');
  const wrappingKey = await deriveKey(passphrase, salt);
  try {
    const sealed = fromBase64Url(
      wrap.wrappedPassphrase.slice(PASSPHRASE_WRAP_PREFIX.length),
    );
    return textDecoder.decode(openGcm(wrappingKey, sealed));
  } catch {
    throw new Error('That passphrase does not unlock this vault.');
  }
}
