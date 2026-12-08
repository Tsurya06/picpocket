/**
 * Telegram façade for the mobile vault.
 *
 * The session is memory-only inside mtcute; the caller exports it and stores
 * the sealed string, exactly like the web app does.
 */
import { InputMedia, MemoryStorage } from '@mtcute/core';
import { TelegramClient } from '@mtcute/core/client.js';
import { Platform } from 'react-native';
import { File, Paths } from 'expo-file-system';
import type { Chat, Message } from '@mtcute/core';
import { cryptoProvider } from './cryptoProvider';
import { RnWebSocketTransport } from './transport';
import {
  CHANNEL_HEADER_PREFIX,
  isBackupCaption,
  isBackupManifestCaption,
  isBundleCaption,
  isMetaCaption,
  parseBundleIndexCaption,
  parseThumbCaption,
} from './captions';
import {
  channelDescriptionCaption,
  channelHeaderCaption,
  parseChannelHeader,
  savedVaultHeaderCaption,
  type ChannelHeader,
} from './channelHeader';
import { describeFloodWait } from './floodWait';
import {
  LIBRARY_SYNC_PREFIX,
  librarySyncCaption,
  parseLibrarySettings,
  type LibrarySettings,
} from './librarySync';

export interface TelegramCredentials {
  readonly apiId: number;
  readonly apiHash: string;
}

export interface TelegramAccount {
  readonly id: string;
  readonly displayName: string;
  readonly username?: string;
}

export interface ChannelSummary {
  readonly id: string;
  readonly title: string;
  readonly username?: string;
  readonly kind: 'channel' | 'group' | 'supergroup';
  readonly isCreator: boolean;
  readonly isAdmin: boolean;
}

export interface TimelineOffset {
  readonly id: number;
  readonly date: number;
}

/** Raw, still-encrypted media descriptor, same fields as the web timeline. */
export interface RemoteMediaDescriptor {
  readonly channelId: string;
  readonly channelTitle: string;
  readonly messageId: number;
  readonly date: number;
  readonly fileName: string;
  readonly mimeType: string;
  readonly size: number;
  readonly width: number;
  readonly height: number;
  readonly duration?: number;
  readonly kind: 'photo' | 'video' | 'file';
  readonly vaultCaption: string | null;
  readonly hasThumb: boolean;
}

/** One history page, already split like the web app splits it. */
export interface ChannelMediaBatch {
  readonly channelId: string;
  readonly channelTitle: string;
  readonly descriptors: readonly RemoteMediaDescriptor[];
  readonly thumbs: readonly { readonly mid: string; readonly messageId: number }[];
  readonly bundles: readonly { readonly messageId: number; readonly bundleId: string }[];
  readonly next?: TimelineOffset;
}

export interface UploadDirectInput {
  readonly channelId: string;
  readonly bytes: Uint8Array;
  readonly fileName: string;
  readonly fileMime: string;
  readonly kind: 'photo' | 'video' | 'file';
  readonly width?: number;
  readonly height?: number;
  readonly duration?: number;
  readonly caption?: string;
  readonly signal?: AbortSignal;
  readonly onProgress?: (fraction: number) => void;
  readonly onFloodWait?: (seconds: number) => void;
}

export interface UploadInput {
  readonly channelId: string;
  readonly bytes: Uint8Array;
  readonly fileName: string;
  readonly caption?: string;
  readonly signal?: AbortSignal;
  readonly onProgress?: (fraction: number) => void;
  readonly onFloodWait?: (seconds: number) => void;
}

const FALLBACK_MODEL = 'Android Device';
const APP_VERSION = '1.0.0 (mobile)';

const toPeerId = (channelId: string): string | number =>
  /^-?\d+$/.test(channelId.trim()) ? Number(channelId.trim()) : channelId.trim();

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** mtcute reconnects silently, so a dead network would spin forever otherwise. */
const CONNECT_TIMEOUT_MS = 45_000;

/** Same page size and range limits as the web client. */
const MEDIA_PAGE_SIZE = 60;
const RANGE_ALIGNMENT = 4096;
const RANGE_CHUNK_BYTES = 1024 * 1024;

const withTimeout = async <T,>(work: Promise<T>, ms: number, message: string): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(message)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
};

/** Telegram flood limits pause the whole flow instead of failing the backup. */
async function withFloodWait<T>(run: () => Promise<T>, onWait?: (seconds: number) => void): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await run();
    } catch (error) {
      const match = /FLOOD_WAIT_(\d+)/i.exec(errorMessage(error));
      if (!match || attempt >= 3) throw error;
      const seconds = Math.min(Number(match[1] ?? 0), 120);
      onWait?.(seconds);
      await sleep(seconds * 1000);
    }
  }
}

const rnPlatform = {
  beforeExit: () => () => undefined,
  log: () => undefined,
  getDefaultLogLevel: () => null,
  getDeviceModel: () => `${Platform.OS} device`,
  normalizeFile: (file: unknown) => ({ file }),
};

class TelegramService {
  private client: TelegramClient | null = null;
  /** The client whose socket is already open, so login does not reconnect. */
  private preparedClient: TelegramClient | null = null;
  private account: TelegramAccount | null = null;
  private readonly chats = new Map<string, Chat>();
  private pendingPhone: { phone: string; phoneCodeHash: string } | null = null;

  get isConnected(): boolean {
    return this.client !== null;
  }

  get currentAccount(): TelegramAccount | null {
    return this.account;
  }

  /** Downloads and caches the signed-in user's small Telegram profile picture. */
  async getMyAvatarUri(): Promise<string | null> {
    const client = this.client;
    if (!client) return null;
    try {
      const me = await client.getMe();
      const photo = me.photo;
      if (!photo) return null;
      const fileName = `tg-avatar-${me.id}.jpg`;
      const target = new File(Paths.cache, fileName);
      if (target.exists) return target.uri;
      const bytes = await withFloodWait(() => client.downloadAsBuffer(photo.small));
      target.create({ intermediates: true, overwrite: true });
      await target.write(bytes);
      return target.uri;
    } catch {
      return null;
    }
  }

  private requireClient(): TelegramClient {
    if (!this.client) throw new Error('Telegram is not connected yet.');
    return this.client;
  }

  private createClient(credentials: TelegramCredentials): TelegramClient {
    this.dispose();
    this.preparedClient = null;
    const client = new TelegramClient({
      apiId: credentials.apiId,
      apiHash: credentials.apiHash,
      storage: new MemoryStorage(),
      crypto: cryptoProvider,
      transport: new RnWebSocketTransport() as never,
      platform: rnPlatform as never,
      initConnectionOptions: {
        deviceModel: FALLBACK_MODEL,
        systemVersion: Platform.Version ? String(Platform.Version) : '1.0',
        appVersion: APP_VERSION,
        langCode: 'en',
        systemLangCode: 'en',
        langPack: 'web',
      },
    } as never);
    this.client = client;
    return client;
  }

  private mapAccount(user: { id: string | number; displayName: string; username?: string | null }): TelegramAccount {
    return {
      id: String(user.id),
      displayName: user.displayName || 'Telegram user',
      ...(user.username ? { username: user.username } : {}),
    };
  }

  dispose(): void {
    const client = this.client;
    this.client = null;
    this.preparedClient = null;
    this.account = null;
    this.chats.clear();
    this.pendingPhone = null;
    if (client) void client.destroy().catch(() => undefined);
  }

  /**
   * Opens the socket while the user is still typing the number. Best effort:
   * a failure here is retried by `sendCode`, which reports the real error.
   */
  async prepare(credentials: TelegramCredentials): Promise<void> {
    await this.connectedClient(credentials);
  }

  private async connectedClient(credentials: TelegramCredentials): Promise<TelegramClient> {
    const client = this.client ?? this.createClient(credentials);
    if (this.preparedClient === client) return client;
    await withTimeout(
      client.connect(),
      CONNECT_TIMEOUT_MS,
      'Could not reach Telegram. Check the internet connection and try again.',
    );
    this.preparedClient = client;
    return client;
  }

  /** Sends the login code; returns true when the number is already signed in. */
  async sendCode(
    credentials: TelegramCredentials,
    phone: string,
  ): Promise<{ authorized: boolean }> {
    const client = await this.connectedClient(credentials);
    const sent = await client.sendCode({ phone }).catch((error: unknown) => {
      // Never sleep silently for minutes: tell the user why it is slow.
      const friendly = describeFloodWait(error);
      throw friendly ? new Error(friendly) : error;
    });
    if (!('phoneCodeHash' in sent)) {
      this.account = this.mapAccount(sent);
      return { authorized: true };
    }
    this.pendingPhone = { phone, phoneCodeHash: sent.phoneCodeHash };
    return { authorized: false };
  }

  /** Throws `PASSWORD_NEEDED` through the returned flag when 2FA is on. */
  async submitCode(code: string): Promise<{ passwordNeeded: boolean }> {
    if (!this.pendingPhone) throw new Error('Request a login code first.');
    const client = this.requireClient();
    const { phone, phoneCodeHash } = this.pendingPhone;
    try {
      const user = await client
        .signIn({ phone, phoneCodeHash, phoneCode: code })
        .catch((error: unknown) => {
          const friendly = describeFloodWait(error);
          throw friendly ? new Error(friendly) : error;
        });
      this.account = this.mapAccount(user);
      return { passwordNeeded: false };
    } catch (error) {
      const message = errorMessage(error);
      if (/SESSION_PASSWORD_NEEDED|PASSWORD_REQUIRED/i.test(message)) {
        return { passwordNeeded: true };
      }
      throw error;
    }
  }

  async submitPassword(password: string): Promise<void> {
    const client = this.requireClient();
    const user = await withFloodWait(() => client.checkPassword({ password }));
    this.account = this.mapAccount(user);
  }

  /**
   * QR login, same flow as the web app: the link is shown as a QR code and is
   * scanned by Telegram on another device.
   */
  async startQrLogin(
    credentials: TelegramCredentials,
    onUrl: (url: string, expiresAt: number) => void,
    options: { signal?: AbortSignal; onScanned?: () => void } = {},
  ): Promise<TelegramAccount> {
    const client = this.createClient(credentials);
    await withTimeout(
      client.connect(),
      CONNECT_TIMEOUT_MS,
      'Could not reach Telegram. Check the internet connection and try again.',
    );
    const user = await client.signInQr({
      onUrlUpdated: (url, expires) => onUrl(url, expires.getTime()),
      ...(options.onScanned ? { onQrScanned: options.onScanned } : {}),
      ...(options.signal ? { abortSignal: options.signal } : {}),
    });
    this.account = this.mapAccount(user);
    return this.account;
  }

  async exportSession(): Promise<string> {
    return this.requireClient().exportSession();
  }

  async connectWithSession(
    credentials: TelegramCredentials,
    session: string,
  ): Promise<TelegramAccount> {
    const client = this.createClient(credentials);
    await client.importSession(session);
    await withTimeout(
      client.connect(),
      CONNECT_TIMEOUT_MS,
      'Could not reach Telegram. Check the internet connection and try again.',
    );
    const user = await client.getMe();
    this.account = this.mapAccount(user);
    return this.account;
  }

  private async resolveChat(channelId: string): Promise<Chat> {
    const cached = this.chats.get(channelId);
    if (cached) return cached;
    const chat = await withFloodWait(() => this.requireClient().getChat(toPeerId(channelId)));
    this.chats.set(String(chat.id), chat);
    this.chats.set(channelId, chat);
    return chat;
  }

  async listChannels(): Promise<ChannelSummary[]> {
    const client = this.requireClient();
    const summaries: ChannelSummary[] = [];
    await withFloodWait(async () => {
      for await (const dialog of client.iterDialogs({ limit: 200, archived: 'keep' })) {
        const peer = dialog.peer;
        if (peer.type !== 'chat') continue;
        if (peer.chatType === 'community' || peer.chatType === 'monoforum') continue;
        this.chats.set(String(peer.id), peer);
        summaries.push({
          id: String(peer.id),
          title: peer.title,
          ...(peer.username ? { username: peer.username } : {}),
          kind:
            peer.chatType === 'supergroup' || peer.chatType === 'gigagroup'
              ? 'supergroup'
              : peer.chatType === 'group'
                ? 'group'
                : 'channel',
          isCreator: peer.isCreator,
          isAdmin: peer.isAdmin,
        });
      }
    });
    return summaries.sort((a, b) => a.title.localeCompare(b.title));
  }

  async createChannel(title: string): Promise<ChannelSummary> {
    const chat = await withFloodWait(() =>
      this.requireClient().createChannel({
        title: title.trim(),
        description: 'Encrypted media vault created by PicPocket.',
      }),
    );
    this.chats.set(String(chat.id), chat);
    return {
      id: String(chat.id),
      title: chat.title,
      kind: 'channel',
      isCreator: true,
      isAdmin: true,
    };
  }

  async getHistory(channelId: string, limit = 60): Promise<Message[]> {
    const chat = await this.resolveChat(channelId);
    const page = await withFloodWait(() => this.requireClient().getHistory(chat.inputPeer, { limit }));
    return [...page];
  }

  /**
   * One page of channel history split into vault descriptors, sealed previews
   * and packed-bundle indexes, exactly like the web app's fetchMediaBatch.
   */
  async fetchMediaBatch(
    channelId: string,
    params: { readonly offset?: TimelineOffset } = {},
  ): Promise<ChannelMediaBatch> {
    const client = this.requireClient();
    const chat = await this.resolveChat(channelId);

    return withFloodWait(async () => {
      const page = await client.getHistory(chat.inputPeer, {
        limit: MEDIA_PAGE_SIZE,
        ...(params.offset ? { offset: params.offset } : {}),
      });

      const descriptors: RemoteMediaDescriptor[] = [];
      const thumbs: { mid: string; messageId: number }[] = [];
      const bundles: { messageId: number; bundleId: string }[] = [];

      for (const message of page) {
        const caption = message.text;
        if (isBackupCaption(caption)) continue;
        const media = message.media;
        if (!media) continue;

        if (media.type === 'document') {
          const bundleIndex = parseBundleIndexCaption(caption);
          if (bundleIndex) {
            bundles.push({ messageId: message.id, bundleId: bundleIndex.bundleId });
            continue;
          }
          if (isBundleCaption(caption)) continue;

          const thumbId = parseThumbCaption(caption);
          if (thumbId) {
            thumbs.push({ mid: thumbId, messageId: message.id });
            continue;
          }

          if (isMetaCaption(caption)) {
            descriptors.push({
              channelId,
              channelTitle: chat.title,
              messageId: message.id,
              date: message.date.getTime(),
              fileName: `vault_${message.id}.bin`,
              mimeType: 'application/octet-stream',
              size: media.fileSize ?? 0,
              width: 0,
              height: 0,
              kind: 'file',
              vaultCaption: caption,
              hasThumb: false,
            });
            continue;
          }

          descriptors.push({
            channelId,
            channelTitle: chat.title,
            messageId: message.id,
            date: message.date.getTime(),
            fileName: media.fileName ?? `document_${message.id}`,
            mimeType: media.mimeType,
            size: media.fileSize ?? 0,
            width: 0,
            height: 0,
            kind: 'file',
            vaultCaption: null,
            hasThumb: media.thumbnails.length > 0,
          });
          continue;
        }

        if (media.type === 'photo') {
          descriptors.push({
            channelId,
            channelTitle: chat.title,
            messageId: message.id,
            date: message.date.getTime(),
            fileName: `photo_${message.id}.jpg`,
            mimeType: 'image/jpeg',
            size: media.fileSize ?? 0,
            width: media.width,
            height: media.height,
            kind: 'photo',
            vaultCaption: null,
            hasThumb: media.thumbnails.length > 0,
          });
          continue;
        }

        if (media.type === 'video') {
          descriptors.push({
            channelId,
            channelTitle: chat.title,
            messageId: message.id,
            date: message.date.getTime(),
            fileName: media.fileName ?? `video_${message.id}.mp4`,
            mimeType: media.mimeType,
            size: media.fileSize ?? 0,
            width: media.width,
            height: media.height,
            duration: media.duration,
            kind: 'video',
            vaultCaption: null,
            hasThumb: media.thumbnails.length > 0,
          });
        }
      }

      return {
        channelId,
        channelTitle: chat.title,
        descriptors,
        thumbs,
        bundles,
        ...(page.next ? { next: { id: page.next.id, date: page.next.date } } : {}),
      };
    });
  }

  async findBackupManifests(channelId: string): Promise<number[]> {
    const messages = await this.getHistory(channelId, 100);
    return messages
      .filter((message) => isBackupManifestCaption(message.text))
      .map((message) => message.id);
  }

  async findChannelHeader(
    channelId: string,
  ): Promise<{ messageId: number; header: ChannelHeader } | null> {
    const messages = await this.getHistory(channelId, 100);
    for (const message of messages) {
      const header = parseChannelHeader(message.text);
      if (header) return { messageId: message.id, header };
    }
    return null;
  }

  /**
   * O(1) header lookup: reads the channel's pinned message and description
   * without scanning message history.
   */
  async getChannelFastHeaders(channelId: string): Promise<{
    headers: { messageId: number; header: ChannelHeader }[];
    pinnedHeader: ChannelHeader | null;
    bioHeader: ChannelHeader | null;
    pinnedMessageId: number | null;
  }> {
    const client = this.requireClient();
    const chat = await this.resolveChat(channelId);
    const full = await withFloodWait(() => client.getFullChat(chat.inputPeer)).catch(() => null);
    if (!full) {
      return { headers: [], pinnedHeader: null, bioHeader: null, pinnedMessageId: null };
    }

    const bioHeader = parseChannelHeader(full.bio);
    const pinnedMessageId = full.pinnedMsgId ?? null;
    let pinnedHeader: ChannelHeader | null = null;
    if (pinnedMessageId !== null) {
      const [pinned] = await withFloodWait(() =>
        client.getMessages(chat.inputPeer, [pinnedMessageId]),
      ).catch(() => [null]);
      pinnedHeader = parseChannelHeader(pinned?.text);
    }

    const seen = new Set<string>();
    const headers: { messageId: number; header: ChannelHeader }[] = [];
    if (pinnedHeader && pinnedMessageId !== null) {
      seen.add(`${pinnedHeader.saltB64}:${pinnedHeader.verifierB64}`);
      headers.push({ messageId: pinnedMessageId, header: pinnedHeader });
    }
    if (bioHeader) {
      const key = `${bioHeader.saltB64}:${bioHeader.verifierB64}`;
      if (!seen.has(key)) {
        seen.add(key);
        headers.push({ messageId: 0, header: bioHeader });
      }
    }

    return { headers, pinnedHeader, bioHeader, pinnedMessageId };
  }

  /**
   * Every distinct header in a channel. Checks O(1) pinned + description first,
   * then searches history when needed.
   */
  async findChannelHeaders(
    channelId: string,
    limit = 200,
  ): Promise<{ messageId: number; header: ChannelHeader }[]> {
    const chat = await this.resolveChat(channelId);
    const [fast, searched, history] = await Promise.all([
      this.getChannelFastHeaders(channelId).catch(() => ({
        headers: [],
        pinnedHeader: null,
        bioHeader: null,
        pinnedMessageId: null,
      })),
      withFloodWait(() =>
        this.requireClient().searchMessages({
          chatId: chat.inputPeer,
          query: CHANNEL_HEADER_PREFIX.replace(/:$/, ''),
          limit: 50,
        }),
      ).catch(() => []),
      this.getHistory(channelId, limit).catch(() => []),
    ]);
    const seen = new Set<string>();
    const headers: { messageId: number; header: ChannelHeader }[] = [];
    for (const entry of fast.headers) {
      const key = `${entry.header.saltB64}:${entry.header.verifierB64}`;
      if (seen.has(key)) continue;
      seen.add(key);
      headers.push(entry);
    }
    for (const message of [...searched, ...history]) {
      const header = parseChannelHeader(message.text);
      if (!header) continue;
      const key = `${header.saltB64}:${header.verifierB64}`;
      if (seen.has(key)) continue;
      seen.add(key);
      headers.push({ messageId: message.id, header });
    }
    return headers;
  }

  /** Every distinct vault header across Saved Messages and channels, used after a reinstall. */
  async findAllVaultHeaders(): Promise<ChannelHeader[]> {
    const client = this.requireClient();
    const [saved, global] = await Promise.all([
      withFloodWait(() =>
        client.searchMessages({
          chatId: 'me',
          query: CHANNEL_HEADER_PREFIX.replace(/:$/, ''),
          limit: 20,
        }),
      ).catch(() => []),
      withFloodWait(() =>
        client.searchGlobal({
          query: CHANNEL_HEADER_PREFIX.replace(/:$/, ''),
          limit: 50,
        }),
      ).catch(() => []),
    ]);
    const seen = new Set<string>();
    const headers: ChannelHeader[] = [];
    for (const message of [...saved, ...global]) {
      const header = parseChannelHeader(message.text);
      if (!header) continue;
      const key = `${header.saltB64}:${header.verifierB64}:${Boolean(header.passphraseWrap)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      headers.push(header);
    }
    return headers;
  }

  /**
   * Mirrors the user's primary vault header to Telegram Saved Messages ("me")
   * with a clear warning so deleting all channels still preserves vault recovery.
   */
  async publishSavedVaultHeader(header: ChannelHeader): Promise<void> {
    const client = this.requireClient();
    const existing = await withFloodWait(() =>
      client.searchMessages({
        chatId: 'me',
        query: CHANNEL_HEADER_PREFIX.replace(/:$/, ''),
        limit: 20,
      }),
    ).catch(() => []);
    const alreadySaved = existing.some((message) => {
      const parsed = parseChannelHeader(message.text);
      if (!parsed) return false;
      return (
        parsed.saltB64 === header.saltB64 &&
        parsed.verifierB64 === header.verifierB64 &&
        Boolean(parsed.recovery) === Boolean(header.recovery) &&
        JSON.stringify(parsed.passphraseWrap ?? null) ===
          JSON.stringify(header.passphraseWrap ?? null)
      );
    });
    if (alreadySaved) return;
    const message = await withFloodWait(() =>
      client.sendText('me', savedVaultHeaderCaption(header)),
    );
    await withFloodWait(() =>
      client.pinMessage({ chatId: 'me', message: message.id, notify: false }),
    ).catch(() => undefined);
  }

  /** Finds a vault header anywhere in the account, used after a reinstall. */
  async findAnyVaultHeader(): Promise<{ channelId: string; header: ChannelHeader } | null> {
    const results = await withFloodWait(() =>
      this.requireClient().searchGlobal({
        query: CHANNEL_HEADER_PREFIX.replace(/:$/, ''),
        limit: 50,
      }),
    );
    for (const message of results) {
      const header = parseChannelHeader(message.text);
      if (!header) continue;
      const peerId = message.chat?.id;
      if (peerId === undefined) continue;
      return { channelId: String(peerId), header };
    }
    return null;
  }

  async publishChannelHeader(channelId: string, header: ChannelHeader): Promise<number> {
    const client = this.requireClient();
    const chat = await this.resolveChat(channelId);
    const message = await withFloodWait(() =>
      client.sendText(chat.inputPeer, channelHeaderCaption(header)),
    );
    await withFloodWait(() =>
      client.pinMessage({ chatId: chat.inputPeer, message: message.id, notify: false }),
    ).catch(() => undefined);
    await this.syncChannelDescription(channelId, header).catch(() => undefined);
    return message.id;
  }

  /**
   * Mirrors the header into the channel's About/Description (if not already
   * present) so clearing chat messages does not lose the vault key.
   */
  async syncChannelDescription(channelId: string, header: ChannelHeader): Promise<void> {
    const client = this.requireClient();
    const chat = await this.resolveChat(channelId);
    const full = await withFloodWait(() => client.getFullChat(chat.inputPeer)).catch(() => null);
    const existing = parseChannelHeader(full?.bio);
    if (
      existing &&
      existing.saltB64 === header.saltB64 &&
      existing.verifierB64 === header.verifierB64
    ) {
      return;
    }
    await withFloodWait(() =>
      client.setChatDescription(chat.inputPeer, channelDescriptionCaption(header)),
    );
  }

  /**
   * Silently repairs missing pinned message or channel description when an
   * unlocked device detects that one copy was deleted.
   */
  async healChannelHeader(
    channelId: string,
    header: ChannelHeader,
    existingMessageId?: number,
  ): Promise<void> {
    const client = this.requireClient();
    const chat = await this.resolveChat(channelId);
    const fast = await this.getChannelFastHeaders(channelId).catch(() => null);
    if (!fast) return;

    const matches = (candidate: ChannelHeader | null): boolean =>
      Boolean(
        candidate &&
          candidate.saltB64 === header.saltB64 &&
          candidate.verifierB64 === header.verifierB64,
      );

    if (!matches(fast.pinnedHeader)) {
      if (existingMessageId && existingMessageId > 0) {
        await withFloodWait(() =>
          client.pinMessage({ chatId: chat.inputPeer, message: existingMessageId, notify: false }),
        ).catch(async () => {
          const msg = await withFloodWait(() =>
            client.sendText(chat.inputPeer, channelHeaderCaption(header)),
          );
          await withFloodWait(() =>
            client.pinMessage({ chatId: chat.inputPeer, message: msg.id, notify: false }),
          ).catch(() => undefined);
        });
      } else {
        const msg = await withFloodWait(() =>
          client.sendText(chat.inputPeer, channelHeaderCaption(header)),
        );
        await withFloodWait(() =>
          client.pinMessage({ chatId: chat.inputPeer, message: msg.id, notify: false }),
        ).catch(() => undefined);
      }
    }

    if (!matches(fast.bioHeader)) {
      await withFloodWait(() =>
        client.setChatDescription(chat.inputPeer, channelDescriptionCaption(header)),
      ).catch(() => undefined);
    }
  }

  /** Newest library selection published by any signed-in device. */
  async findLibrarySettings(): Promise<LibrarySettings | null> {
    const results = await withFloodWait(() =>
      this.requireClient().searchGlobal({
        query: LIBRARY_SYNC_PREFIX.replace(/:$/, ''),
        limit: 50,
      }),
    );
    let newest: LibrarySettings | null = null;
    for (const message of results) {
      const settings = parseLibrarySettings(message.text);
      if (!settings) continue;
      if (!newest || settings.updatedAt > newest.updatedAt) newest = settings;
    }
    return newest;
  }

  /** Publishes the channel selection so the browser and phone share a library. */
  async publishLibrarySettings(
    channelId: string,
    settings: LibrarySettings,
  ): Promise<number> {
    const chat = await this.resolveChat(channelId);
    const message = await withFloodWait(() =>
      this.requireClient().sendText(chat.inputPeer, librarySyncCaption(settings)),
    );
    return message.id;
  }

  async uploadEncrypted(input: UploadInput): Promise<number> {
    const client = this.requireClient();
    const chat = await this.resolveChat(input.channelId);
    const uploaded = await client.uploadFile({
      file: input.bytes,
      fileName: input.fileName,
      fileMime: 'application/octet-stream',
      partSize: 512,
      progressCallback: (done: number, total: number) => {
        input.onProgress?.(total > 0 ? done / total : 0);
      },
      ...(input.signal ? { abortSignal: input.signal } : {}),
    });
    const message = await withFloodWait(
      () =>
        client.sendMedia(
          chat.inputPeer,
          InputMedia.document(uploaded, {
            fileName: input.fileName,
            fileMime: 'application/octet-stream',
          }),
          input.caption ? { caption: input.caption } : {},
        ),
      input.onFloodWait,
    );
    return message.id;
  }

  /**
   * Direct (unencrypted) upload, like the web's "direct uploads" mode: the
   * bytes are posted as a normal Telegram photo, video or document.
   */
  async uploadDirect(input: UploadDirectInput): Promise<number> {
    const client = this.requireClient();
    const chat = await this.resolveChat(input.channelId);
    const uploaded = await client.uploadFile({
      file: input.bytes,
      fileName: input.fileName,
      fileMime: input.fileMime,
      partSize: 512,
      progressCallback: (done: number, total: number) => {
        input.onProgress?.(total > 0 ? done / total : 0);
      },
      ...(input.signal ? { abortSignal: input.signal } : {}),
    });

    const media =
      input.kind === 'photo'
        ? InputMedia.photo(uploaded)
        : input.kind === 'video'
          ? InputMedia.video(uploaded, {
              ...(input.width ? { width: input.width } : {}),
              ...(input.height ? { height: input.height } : {}),
              ...(input.duration ? { duration: input.duration } : {}),
            })
          : InputMedia.document(uploaded, {
              fileName: input.fileName,
              fileMime: input.fileMime,
            });

    const message = await withFloodWait(
      () =>
        client.sendMedia(
          chat.inputPeer,
          media,
          input.caption ? { caption: input.caption } : {},
        ),
      input.onFloodWait,
    );
    return message.id;
  }

  async downloadOriginal(
    channelId: string,
    messageId: number,
    options: { signal?: AbortSignal; onProgress?: (fraction: number) => void } = {},
  ): Promise<Uint8Array> {
    const client = this.requireClient();
    const chat = await this.resolveChat(channelId);
    const [message] = await client.getMessages(chat.inputPeer, [messageId]);
    if (!message?.media) throw new Error('This message has no downloadable file.');
    return withFloodWait(() =>
      client.downloadAsBuffer(message.media as never, {
        partSize: 512,
        progressCallback: (done: number, total: number) => {
          options.onProgress?.(total > 0 ? done / total : 0);
        },
        ...(options.signal ? { abortSignal: options.signal } : {}),
      }),
    );
  }

  /** Telegram's thumbnails for direct media, or our sealed preview document. */
  async downloadThumb(
    channelId: string,
    messageId: number,
    thumbMessageId?: number,
  ): Promise<{ bytes: Uint8Array; encrypted: boolean }> {
    const client = this.requireClient();
    const chat = await this.resolveChat(channelId);
    const [message] = await client.getMessages(chat.inputPeer, [thumbMessageId ?? messageId]);
    const media = message?.media;
    if (!media) throw new Error('This message has no preview.');

    if (thumbMessageId !== undefined) {
      const bytes = await withFloodWait(() => client.downloadAsBuffer(media as never));
      return { bytes, encrypted: true };
    }

    const thumbnails = 'thumbnails' in media ? media.thumbnails : [];
    const thumb = thumbnails[thumbnails.length - 1];
    if (!thumb) throw new Error('No preview was stored for this message.');
    const bytes = await withFloodWait(() => client.downloadAsBuffer(thumb as never));
    return { bytes, encrypted: false };
  }

  /**
   * Exact byte slice of a packed bundle. Telegram rejects chunk reads that are
   * not 4 KB aligned and inside one 1 MB block, so the loop respects both.
   */
  async downloadRange(
    channelId: string,
    messageId: number,
    byteOffset: number,
    byteLength: number,
    options: { onProgress?: (fraction: number) => void; signal?: AbortSignal } = {},
  ): Promise<Uint8Array> {
    if (byteLength <= 0) throw new Error('The requested media slice is empty.');
    const client = this.requireClient();
    const chat = await this.resolveChat(channelId);
    const [message] = await client.getMessages(chat.inputPeer, [messageId]);
    const media = message?.media;
    if (!media) throw new Error('This message has no downloadable bundle.');

    const output = new Uint8Array(byteLength);
    let written = 0;
    let cursor = Math.floor(byteOffset / RANGE_ALIGNMENT) * RANGE_ALIGNMENT;
    const end = byteOffset + byteLength;
    const fileSize = 'fileSize' in media ? media.fileSize : undefined;

    while (written < byteLength) {
      if (fileSize !== undefined && cursor >= fileSize) break;
      const remaining = end - cursor;
      const nextBlock = (Math.floor(cursor / RANGE_CHUNK_BYTES) + 1) * RANGE_CHUNK_BYTES;
      const withinBlock = nextBlock - cursor;
      const desired = Math.ceil(remaining / RANGE_ALIGNMENT) * RANGE_ALIGNMENT;
      const limit = Math.min(withinBlock, desired);
      const part = await withFloodWait(() =>
        client.downloadChunk({
          location: media as never,
          offset: cursor,
          limit,
          ...(options.signal ? { abortSignal: options.signal } : {}),
        }),
      );
      if (part.byteLength === 0) break;

      const from = Math.max(byteOffset, cursor);
      const to = Math.min(end, cursor + part.byteLength);
      if (to > from) {
        output.set(part.subarray(from - cursor, to - cursor), written);
        written += to - from;
      }
      cursor += limit;
      options.onProgress?.(Math.min(1, written / byteLength));
    }

    if (written !== byteLength) throw new Error('The bundle slice was shorter than expected.');
    return output;
  }

  async deleteMessages(channelId: string, ids: readonly number[]): Promise<void> {
    if (ids.length === 0) return;
    const chat = await this.resolveChat(channelId);
    const client = this.requireClient();
    for (let i = 0; i < ids.length; i += 100) {
      const batch = ids.slice(i, i + 100);
      await withFloodWait(() => client.deleteMessagesById(chat.inputPeer, batch));
    }
  }
}

export const telegramService = new TelegramService();
