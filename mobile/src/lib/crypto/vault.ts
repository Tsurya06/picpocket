/**
 * Vault key management, byte-for-byte compatible with the web app:
 *
 *   bytes    "TGP1" | iv(12) | ciphertext + tag
 *   caption  "TGP1M:" + base64url(iv | ciphertext + tag)
 *   verifier "TGP1V:" + base64url(iv | ciphertext + tag)
 */
import {
  IV_BYTES,
  SALT_BYTES,
  deriveKey,
  openGcm,
  randomBytes,
  sealGcm,
} from './aes';
import { concatBytes, fromBase64Url, toBase64Url, utf8ToBytes } from '../encoding';
import { deriveSealedKeypair, openWithPrivateKey, sealWithPublicKey } from './sealedBox';
import {
  createRecovery,
  recoverVaultKey,
  unwrapPassphrase,
  wrapPassphrase,
  VERIFIER_PLAINTEXT,
  VERIFIER_PREFIX,
  type PassphraseWrap,
  type VaultRecovery,
} from './recovery';

export const MAGIC = new Uint8Array([0x54, 0x47, 0x50, 0x31]); // "TGP1"
export const MAGIC_SEALED = new Uint8Array([0x54, 0x47, 0x50, 0x32]); // "TGP2"
const META_PREFIX = 'TGP1M:';
const META_SEALED_PREFIX = 'TGP2M:';
export type { PassphraseWrap, VaultRecovery };

export interface VaultMetadata {
  readonly v: 1;
  readonly mid: string;
  readonly name: string;
  readonly mime: string;
  readonly kind: 'photo' | 'video' | 'file';
  readonly width: number;
  readonly height: number;
  readonly takenAt: number;
  readonly size: number;
  readonly duration?: number;
  readonly caption?: string;
  readonly thumbMime?: string;
}

export const isVaultMetadata = (value: unknown): value is VaultMetadata => {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Partial<VaultMetadata>;
  return (
    candidate.v === 1 &&
    typeof candidate.mid === 'string' &&
    typeof candidate.name === 'string' &&
    typeof candidate.mime === 'string' &&
    (candidate.kind === 'photo' || candidate.kind === 'video' || candidate.kind === 'file') &&
    typeof candidate.width === 'number' &&
    typeof candidate.height === 'number' &&
    typeof candidate.takenAt === 'number' &&
    typeof candidate.size === 'number'
  );
};

const hasMagic = (bytes: Uint8Array): boolean =>
  MAGIC.every((byte, index) => bytes[index] === byte);

const hasSealedMagic = (bytes: Uint8Array): boolean =>
  bytes.byteLength >= MAGIC_SEALED.byteLength &&
  MAGIC_SEALED.every((byte, index) => bytes[index] === byte);

class Vault {
  private vaultKey: Uint8Array | null = null;
  private vaultPassphrase: string | null = null;
  /**
   * The passphrase the person actually typed. A reset vault keeps deriving its
   * keys from the original passphrase (`vaultPassphrase`), but quick unlock has
   * to replay the new one, because only that opens the stored wrapper.
   */
  private entryPassphrase: string | null = null;
  private publicUploadKey: Uint8Array | null = null;
  private readonly channelKeys = new Map<string, Uint8Array[]>();

  get isUnlocked(): boolean {
    return this.vaultKey !== null;
  }

  get canEncrypt(): boolean {
    return this.vaultKey !== null || this.publicUploadKey !== null;
  }

  /** 32-byte X25519 public key for zero-knowledge background uploads. */
  getPublicUploadKeyB64(): string | null {
    if (!this.vaultKey) return null;
    return toBase64Url(deriveSealedKeypair(this.vaultKey).publicKey);
  }

  /** Arms encrypt-only mode for a background worker without any decryption key. */
  setPublicUploadKeyB64(pubB64: string): boolean {
    try {
      const bytes = fromBase64Url(pubB64);
      if (bytes.byteLength !== 32) return false;
      this.publicUploadKey = bytes;
      return true;
    } catch {
      return false;
    }
  }

  /** The passphrase behind the current key, used to derive other channels' keys. */
  get currentPassphrase(): string | null {
    return this.vaultPassphrase;
  }

  /** What to keep behind the fingerprint prompt so a later unlock still works. */
  get currentEntryPassphrase(): string | null {
    return this.entryPassphrase;
  }

  /**
   * The material quick unlock saves: the derived key itself, so reopening skips
   * PBKDF2 entirely, plus the passphrase channel keys derive from.
   */
  quickUnlockRecord(): { keyB64: string; passphrase: string; entry: string } | null {
    if (!this.vaultKey || !this.vaultPassphrase || !this.entryPassphrase) return null;
    return {
      keyB64: toBase64Url(this.vaultKey),
      passphrase: this.vaultPassphrase,
      entry: this.entryPassphrase,
    };
  }

  /** Reopens from that record, rejecting a key that no longer matches the vault. */
  restoreQuickUnlock(
    record: { readonly keyB64: string; readonly passphrase: string; readonly entry: string | null },
    verifierB64: string,
  ): boolean {
    try {
      const key = fromBase64Url(record.keyB64);
      if (key.byteLength !== 32 || !verifierB64.startsWith(VERIFIER_PREFIX)) return false;
      const plain = openGcm(key, fromBase64Url(verifierB64.slice(VERIFIER_PREFIX.length)));
      if (new TextDecoder().decode(plain) !== VERIFIER_PLAINTEXT) return false;
      this.vaultKey = key;
      this.vaultPassphrase = record.passphrase;
      this.entryPassphrase = record.entry;
      return true;
    } catch {
      return false;
    }
  }

  private requireKey(): Uint8Array {
    if (!this.vaultKey) throw new Error('Unlock the vault first.');
    return this.vaultKey;
  }

  keyFor(channelId?: string): Uint8Array {
    if (channelId) {
      const first = this.channelKeys.get(channelId)?.[0];
      if (first) return first;
    }
    return this.requireKey();
  }

  private keysFor(channelId?: string): Uint8Array[] {
    const keys: Uint8Array[] = [];
    const seen = (candidate: Uint8Array): boolean =>
      keys.some(
        (existing) =>
          existing.byteLength === candidate.byteLength &&
          existing.every((byte, index) => byte === candidate[index]),
      );
    if (channelId) {
      for (const entry of this.channelKeys.get(channelId) ?? []) {
        if (!seen(entry)) keys.push(entry);
      }
    }
    const primary = this.requireKey();
    if (!seen(primary)) keys.push(primary);
    return keys;
  }

  private addChannelKey(channelId: string, key: Uint8Array): void {
    const existing = this.channelKeys.get(channelId) ?? [];
    if (
      existing.some(
        (entry) =>
          entry.byteLength === key.byteLength &&
          entry.every((byte, index) => byte === key[index]),
      )
    ) {
      return;
    }
    this.channelKeys.set(channelId, [...existing, key]);
  }

  private openWithAnyKey(
    channelId: string | undefined,
    opener: (key: Uint8Array) => Uint8Array,
  ): Uint8Array {
    const keys = this.keysFor(channelId);
    let lastError: unknown;
    for (const key of keys) {
      try {
        return opener(key);
      } catch (failure) {
        lastError = failure;
      }
    }
    throw lastError instanceof Error ? lastError : new Error('Could not decrypt with available keys.');
  }

  hasKeyFor(channelId: string): boolean {
    return this.vaultKey !== null && (this.channelKeys.get(channelId)?.length ?? 0) > 0;
  }

  async unlock(
    passphrase: string,
    options: {
      saltB64?: string;
      verifierB64?: string;
      passphraseWrap?: PassphraseWrap;
      onProgress?: (fraction: number) => void;
    } = {},
  ): Promise<{ saltB64: string; verifierB64: string }> {
    const salt = options.saltB64 ? fromBase64Url(options.saltB64) : randomBytes(SALT_BYTES);
    if (salt.byteLength !== SALT_BYTES) throw new Error('Invalid vault salt.');

    // A reset vault opens with the new passphrase, which unwraps the original
    // one so legacy per-channel keys still derive exactly as before.
    const effective = options.passphraseWrap
      ? await unwrapPassphrase(passphrase, options.passphraseWrap)
      : passphrase;
    const key = await deriveKey(effective, salt, { onProgress: options.onProgress });
    if (options.verifierB64) {
      const verifier = options.verifierB64;
      if (!verifier.startsWith(VERIFIER_PREFIX)) throw new Error('Invalid vault verifier.');
      // A wrong passphrase fails the GCM tag check; report it in plain words
      // instead of the cipher library's "invalid tag" message.
      let plain: Uint8Array;
      try {
        plain = openGcm(key, fromBase64Url(verifier.slice(VERIFIER_PREFIX.length)));
      } catch {
        throw new Error('That passphrase does not unlock this vault. Check it and try again.');
      }
      if (new TextDecoder().decode(plain) !== VERIFIER_PLAINTEXT) {
        throw new Error('That passphrase does not unlock this vault. Check it and try again.');
      }
      this.vaultKey = key;
      this.vaultPassphrase = effective;
      this.entryPassphrase = passphrase;
      return { saltB64: toBase64Url(salt), verifierB64: verifier };
    }

    this.vaultKey = key;
    this.vaultPassphrase = effective;
    this.entryPassphrase = passphrase;
    return { saltB64: toBase64Url(salt), verifierB64: this.sealVerifier(key) };
  }

  /** Builds the 24 words that encode this vault's key (web-compatible). */
  async createRecovery(saltB64: string): Promise<{ words: string; recovery: VaultRecovery }> {
    if (!this.vaultPassphrase) throw new Error('Unlock the vault first.');
    return createRecovery(this.vaultPassphrase, saltB64);
  }

  /** Opens the vault from its 24 words, without asking for the passphrase. */
  async unlockWithRecovery(
    words: string,
    recovery: VaultRecovery,
    saltB64: string,
    verifierB64: string,
  ): Promise<{ saltB64: string; verifierB64: string }> {
    const salt = fromBase64Url(saltB64);
    if (salt.byteLength !== SALT_BYTES) throw new Error('Invalid vault salt.');
    const { key, passphrase } = await recoverVaultKey(words, recovery, verifierB64);
    this.vaultKey = key;
    this.vaultPassphrase = passphrase;
    // The words are a one-off recovery, not something to replay silently.
    this.entryPassphrase = null;
    return { saltB64, verifierB64 };
  }

  /** Seals the current passphrase under a new one, for the recovery reset. */
  async createPassphraseWrap(
    newPassphrase: string,
    onProgress?: (fraction: number) => void,
  ): Promise<PassphraseWrap> {
    if (!this.vaultPassphrase) throw new Error('Unlock the vault first.');
    const wrapped = await wrapPassphrase(this.vaultPassphrase, newPassphrase, onProgress);
    // From here on the new passphrase is the one that opens the vault.
    this.entryPassphrase = newPassphrase;
    return wrapped;
  }

  sealVerifier(key: Uint8Array = this.requireKey()): string {
    const sealed = sealGcm(key, utf8ToBytes(VERIFIER_PLAINTEXT));
    return `${VERIFIER_PREFIX}${toBase64Url(sealed)}`;
  }

  /** The currently unlocked passphrase, used to publish vault headers. */
  get passphrase(): string | null {
    return this.vaultPassphrase;
  }

  /** Tries the already-unlocked passphrase against a channel's published header. */
  async syncChannelHeader(
    channelId: string,
    saltB64: string,
    verifierB64: string,
    passphraseWrap?: PassphraseWrap,
  ): Promise<boolean> {
    if (!this.vaultPassphrase) return false;
    try {
      const salt = fromBase64Url(saltB64);
      if (salt.byteLength !== SALT_BYTES) return false;
      const effective = passphraseWrap
        ? await unwrapPassphrase(this.vaultPassphrase, passphraseWrap)
        : this.vaultPassphrase;
      const key = await deriveKey(effective, salt);
      if (!verifierB64.startsWith(VERIFIER_PREFIX)) return false;
      const plain = openGcm(key, fromBase64Url(verifierB64.slice(VERIFIER_PREFIX.length)));
      if (new TextDecoder().decode(plain) !== VERIFIER_PLAINTEXT) return false;
      this.addChannelKey(channelId, key);
      return true;
    } catch {
      return false;
    }
  }

  async unlockChannel(
    channelId: string,
    passphrase: string,
    saltB64: string,
    verifierB64: string,
    passphraseWrap?: PassphraseWrap,
  ): Promise<void> {
    const salt = fromBase64Url(saltB64);
    if (salt.byteLength !== SALT_BYTES) throw new Error('That channel publishes an invalid salt.');
    const effective = passphraseWrap
      ? await unwrapPassphrase(passphrase, passphraseWrap)
      : passphrase;
    const key = await deriveKey(effective, salt);
    let plain: Uint8Array;
    try {
      plain = openGcm(key, fromBase64Url(verifierB64.slice(VERIFIER_PREFIX.length)));
    } catch {
      throw new Error('That passphrase does not unlock this channel.');
    }
    if (new TextDecoder().decode(plain) !== VERIFIER_PLAINTEXT) {
      throw new Error('That passphrase does not unlock this channel.');
    }
    this.addChannelKey(channelId, key);
  }

  encryptBytes(bytes: Uint8Array, channelId?: string): Uint8Array {
    if (this.vaultKey) {
      const sealed = sealGcm(this.keyFor(channelId), bytes);
      return concatBytes(MAGIC, sealed);
    }
    if (this.publicUploadKey) {
      const sealed = sealWithPublicKey(this.publicUploadKey, bytes);
      return concatBytes(MAGIC_SEALED, sealed);
    }
    throw new Error('Unlock the vault first.');
  }

  decryptBytes(payload: Uint8Array, channelId?: string): Uint8Array {
    if (hasSealedMagic(payload)) {
      const sealed = payload.subarray(MAGIC_SEALED.byteLength);
      return this.openWithAnyKey(channelId, (key) =>
        openWithPrivateKey(deriveSealedKeypair(key).privateKey, sealed),
      );
    }
    if (payload.byteLength <= MAGIC.byteLength + IV_BYTES || !hasMagic(payload)) {
      throw new Error('This document is not a PicPocket file.');
    }
    const raw = payload.subarray(MAGIC.byteLength);
    return this.openWithAnyKey(channelId, (key) => openGcm(key, raw));
  }

  /**
   * One slice of a packed bundle: the same AEAD envelope without the leading
   * magic, because the bundle index already records the bounds. The web worker
   * seals slices this way, so reading them needs its own opener.
   */
  decryptPacked(payload: Uint8Array, channelId?: string): Uint8Array {
    if (payload.byteLength <= IV_BYTES) {
      throw new Error('Packed slice is truncated.');
    }
    return this.openWithAnyKey(channelId, (key) => openGcm(key, payload));
  }

  /** Database chunks and the manifest use the same envelope as media bytes. */
  encryptChunk(bytes: Uint8Array, channelId?: string): Uint8Array {
    return this.encryptBytes(bytes, channelId);
  }

  decryptChunk(bytes: Uint8Array, channelId?: string): Uint8Array {
    return this.decryptBytes(bytes, channelId);
  }

  encryptMeta(meta: VaultMetadata, channelId?: string): string {
    const plain = utf8ToBytes(JSON.stringify(meta));
    if (this.vaultKey) {
      if (plain.byteLength > 700) throw new Error('Vault metadata is too large for a caption.');
      const sealed = sealGcm(this.keyFor(channelId), plain);
      return `${META_PREFIX}${toBase64Url(sealed)}`;
    }
    if (this.publicUploadKey) {
      if (plain.byteLength > 550) throw new Error('Vault metadata is too large for a caption.');
      const sealed = sealWithPublicKey(this.publicUploadKey, plain);
      return `${META_SEALED_PREFIX}${toBase64Url(sealed)}`;
    }
    throw new Error('Unlock the vault first.');
  }

  decryptMeta(caption: string, channelId?: string): VaultMetadata {
    let plain: Uint8Array;
    if (caption.startsWith(META_SEALED_PREFIX)) {
      const raw = fromBase64Url(caption.slice(META_SEALED_PREFIX.length));
      plain = this.openWithAnyKey(channelId, (key) =>
        openWithPrivateKey(deriveSealedKeypair(key).privateKey, raw),
      );
    } else if (caption.startsWith(META_PREFIX)) {
      const raw = fromBase64Url(caption.slice(META_PREFIX.length));
      plain = this.openWithAnyKey(channelId, (key) => openGcm(key, raw));
    } else {
      throw new Error('Not a PicPocket metadata caption.');
    }
    const parsed: unknown = JSON.parse(new TextDecoder().decode(plain));
    if (!isVaultMetadata(parsed)) throw new Error('Vault metadata is malformed.');
    return parsed;
  }

  lock(): void {
    this.vaultKey = null;
    this.vaultPassphrase = null;
    this.entryPassphrase = null;
    this.publicUploadKey = null;
    this.channelKeys.clear();
  }
}

export const vault = new Vault();
