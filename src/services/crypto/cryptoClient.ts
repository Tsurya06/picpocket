import type { RequestMap, WorkerRequest, WorkerRequestType, WorkerResponse } from '../../types/worker';
import type { PassphraseWrap, VaultRecovery } from '../../types/media';

/** Generous: PBKDF2 with 600k iterations still finishes well inside this. */
const WORKER_TIMEOUT_MS = 60_000;

type Pending = {
  resolve: (value: RequestMap[WorkerRequestType]['response']) => void;
  reject: (reason: Error) => void;
};

/**
 * Promise-based, fully typed handle to the crypto worker.
 * The AES key lives inside the worker; this class only ever sees ciphertext or
 * explicitly requested plaintext bytes.
 */
class CryptoWorkerClient {
  private readonly worker: Worker;
  private readonly pending = new Map<number, Pending>();
  private nextId = 1;
  private unlocked = false;

  constructor() {
    this.worker = new Worker(new URL('../../workers/crypto.worker.ts', import.meta.url), {
      type: 'module',
      name: 'vault-crypto',
    });
    this.worker.addEventListener('message', (event: MessageEvent<WorkerResponse>) => {
      const response = event.data;
      const entry = this.pending.get(response.id);
      if (!entry) return;
      this.pending.delete(response.id);
      if (response.ok) {
        entry.resolve(response.response);
      } else {
        entry.reject(new Error(response.error));
      }
    });
    this.worker.addEventListener('error', (event) => {
      const reason = new Error(event.message || 'The crypto worker crashed.');
      for (const entry of this.pending.values()) entry.reject(reason);
      this.pending.clear();
    });
  }

  private request<K extends WorkerRequestType>(
    type: K,
    payload: RequestMap[K]['payload'],
  ): Promise<RequestMap[K]['response']> {
    const id = this.nextId;
    this.nextId += 1;
    const message = { id, type, payload } as WorkerRequest;
    return new Promise<RequestMap[K]['response']>((resolve, reject) => {
      // A worker that crashed (or was recycled by the browser) never answers,
      // which used to leave the viewer on "Downloading & decrypting…" forever.
      const timer = setTimeout(() => {
        if (!this.pending.delete(id)) return;
        reject(new Error('The crypto worker stopped responding. Reload the page and try again.'));
      }, WORKER_TIMEOUT_MS);
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value as RequestMap[K]['response']);
        },
        reject: (reason) => {
          clearTimeout(timer);
          reject(reason);
        },
      });
      this.worker.postMessage(message);
    });
  }

  get isUnlocked(): boolean {
    return this.unlocked;
  }

  async unlock(
    passphrase: string,
    options?: { salt?: string; verifier?: string; passphraseWrap?: PassphraseWrap },
  ): Promise<{ salt: string; verifier: string }> {
    const result = await this.request('unlock', {
      passphrase,
      salt: options?.salt,
      verifier: options?.verifier,
      passphraseWrap: options?.passphraseWrap,
    });
    this.unlocked = true;
    return result;
  }

  async lock(): Promise<void> {
    await this.request('lock', undefined);
    this.unlocked = false;
  }

  /** Creates a 24-word recovery phrase for the currently unlocked passphrase. */
  async createRecovery(salt: string): Promise<{ words: string; recovery: VaultRecovery }> {
    return this.request('createRecovery', { salt });
  }

  /** Unlocks the vault with a 24-word phrase instead of the passphrase. */
  async unlockWithRecovery(
    words: string,
    recovery: VaultRecovery,
    salt: string,
    verifier: string,
  ): Promise<{ salt: string; verifier: string }> {
    const result = await this.request('unlockWithRecovery', {
      words,
      recovery,
      salt,
      verifier,
    });
    this.unlocked = true;
    return result;
  }

  async wrapPassphrase(passphrase: string): Promise<PassphraseWrap> {
    const result = await this.request('wrapPassphrase', { passphrase });
    return result.passphraseWrap;
  }

  prepareMedia(input: {
    data: ArrayBuffer;
    mime: string;
    name: string;
    lastModified: number;
  }): Promise<RequestMap['prepareMedia']['response']> {
    return this.request('prepareMedia', input);
  }

  encryptMeta(
    meta: RequestMap['encryptMeta']['payload']['meta'],
    channelId?: string,
  ): Promise<string> {
    return this.request('encryptMeta', { meta, ...(channelId ? { channelId } : {}) }).then(
      (result) => result.caption,
    );
  }

  decryptMeta(
    caption: string,
    channelId?: string,
  ): Promise<RequestMap['decryptMeta']['response']['meta']> {
    return this.request('decryptMeta', { caption, ...(channelId ? { channelId } : {}) }).then(
      (result) => result.meta,
    );
  }

  encryptBytes(data: ArrayBuffer, channelId?: string): Promise<ArrayBuffer> {
    return this.request('encryptBytes', { data, ...(channelId ? { channelId } : {}) }).then(
      (result) => result.data,
    );
  }

  /** Encrypts one bounded chunk; the caller streams the source file. */
  encryptChunk(data: ArrayBuffer): Promise<ArrayBuffer> {
    return this.request('encryptChunk', { data }).then((result) => result.data);
  }

  decryptBytes(data: ArrayBuffer, channelId?: string): Promise<ArrayBuffer> {
    return this.request('decryptBytes', { data, ...(channelId ? { channelId } : {}) }).then(
      (result) => result.data,
    );
  }

  encryptThumb(data: ArrayBuffer, channelId?: string): Promise<ArrayBuffer> {
    return this.request('encryptThumb', { data, ...(channelId ? { channelId } : {}) }).then(
      (result) => result.data,
    );
  }

  /** Encrypts every item separately, then concatenates them into one bundle. */
  packBundle(
    items: readonly ArrayBuffer[],
    channelId?: string,
  ): Promise<RequestMap['packBundle']['response']> {
    return this.request('packBundle', { items: [...items], ...(channelId ? { channelId } : {}) });
  }

  /** Transcodes HEIC/HEIF bytes to JPEG inside the worker. */
  convertHeic(data: ArrayBuffer): Promise<{ data: ArrayBuffer; mime: string }> {
    return this.request('convertHeic', { data });
  }

  /** Decrypts exactly one packed slice (`[IV][ciphertext+tag]`). */
  decryptPacked(data: ArrayBuffer, channelId?: string): Promise<ArrayBuffer> {
    return this.request('decryptPacked', { data, ...(channelId ? { channelId } : {}) }).then(
      (result) => result.data,
    );
  }

  /**
   * Tries the already-unlocked primary passphrase against a channel header.
   * Returns true when the same vault owns that channel and the key is cached.
   */
  async syncChannelHeader(channelId: string, salt: string, verifier: string): Promise<boolean> {
    const result = await this.request('syncChannelHeader', { channelId, salt, verifier });
    return result.matched;
  }

  /** Derives and caches a channel key from a passphrase entered for it. */
  async unlockChannel(
    channelId: string,
    passphrase: string,
    salt: string,
    verifier: string,
  ): Promise<void> {
    await this.request('unlockChannel', { channelId, passphrase, salt, verifier });
  }
}

export const cryptoClient = new CryptoWorkerClient();
