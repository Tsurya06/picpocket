/**
 * Local cache for gallery previews and originals, kept in the app cache folder
 * so a tile never talks to Telegram twice.
 */
import { Platform, ToastAndroid } from 'react-native';
import { Directory, File, Paths } from 'expo-file-system';
import { NativeIge } from '../../../modules/native-ige';
import { vault } from '../crypto/vault';
import { telegramService } from '../telegram/service';
import type { MediaItem } from './types';

const THUMB_DIR = 'pp-previews';
const ORIGIN_DIR = 'pp-originals';
const MAX_CONCURRENT = 6;

/** One download per preview, even when two tiles ask for the same item. */
const inFlightThumbs = new Map<string, Promise<string | null>>();
/**
 * Preview files already on disk. `File.exists` is a synchronous native call,
 * so remembering the answer keeps every mount and scroll prefetch off the
 * file-system bridge entirely.
 */
const readyThumbs = new Map<string, string>();

let active = 0;
const waiting: (() => void)[] = [];

const withSlot = async <T,>(task: () => Promise<T>): Promise<T> => {
  if (active >= MAX_CONCURRENT) {
    await new Promise<void>((resolve) => waiting.push(resolve));
  }
  active += 1;
  try {
    return await task();
  } finally {
    active -= 1;
    const next = waiting.shift();
    if (next) next();
  }
};

const dir = (base: Directory, name: string): Directory => {
  const folder = new Directory(base, name);
  if (!folder.exists) folder.create({ intermediates: true, idempotent: true });
  return folder;
};

// Creating/looking up the folder on every tile adds file-system work to each
// preview. Keep the handles once they exist; clearMediaCache drops them.
const folderCache = new Map<string, Directory>();
const cachedDir = (base: Directory, name: string): Directory => {
  const key = `${base.uri}/${name}`;
  const known = folderCache.get(key);
  if (known) return known;
  const folder = dir(base, name);
  folderCache.set(key, folder);
  return folder;
};

const safeName = (value: string): string => value.replace(/[^A-Za-z0-9._-]+/g, '-').slice(-80);

const extensionFor = (mime: string): string => {
  if (mime.includes('webp')) return '.webp';
  if (mime.includes('png')) return '.png';
  if (mime.includes('mp4')) return '.mp4';
  if (mime.includes('quicktime')) return '.mov';
  return '.jpg';
};

const writeFile = async (folder: Directory, name: string, bytes: Uint8Array): Promise<string> => {
  const file = new File(folder, name);
  if (file.exists) file.delete();
  file.create({ intermediates: true });
  await file.write(bytes);
  return file.uri;
};

export const thumbnailCacheId = (item: MediaItem): string =>
  item.packedThumb
    ? `p${item.packedThumb.bundleMessageId}-${item.packedThumb.byteOffset}`
    : `${item.messageId}`;

/**
 * Lets a file that was just uploaded stand in as its own thumbnail. The tile is
 * correct the moment the upload finishes, with no download from the channel.
 */
export function rememberLocalThumbnail(item: MediaItem, uri: string): void {
  readyThumbs.set(`${thumbnailCacheId(item)}${thumbExtension(item)}`, uri);
}

const thumbExtension = (item: MediaItem): string =>
  item.thumbMessageId === undefined && item.source === 'direct'
    ? '.jpg'
    : extensionFor(item.thumbMime ?? 'image/webp');

/** Synchronous cache lookup so ViewerPage paints on frame 0 without a blank flash. */
export function getCachedThumbnailUri(item: MediaItem): string | null {
  if (!item.hasThumb) return null;
  const name = `${thumbnailCacheId(item)}${thumbExtension(item)}`;
  const ready = readyThumbs.get(name);
  if (ready) return ready;
  const cached = new File(cachedDir(Paths.cache, THUMB_DIR), name);
  if (cached.exists) {
    readyThumbs.set(name, cached.uri);
    return cached.uri;
  }
  return null;
}

/** Synchronous cache lookup for already-downloaded originals. */
export function getCachedOriginalUri(item: MediaItem): OriginalFile | null {
  const name = `${safeName(item.id)}${extensionFor(item.mimeType)}`;
  const cached = new File(cachedDir(Paths.cache, ORIGIN_DIR), name);
  return cached.exists ? { uri: cached.uri, mimeType: item.mimeType } : null;
}

/** Preview image for one tile, or null when the item has none. */
export async function loadThumbnailUri(item: MediaItem): Promise<string | null> {
  if (!item.hasThumb) return null;
  const name = `${thumbnailCacheId(item)}${thumbExtension(item)}`;
  const ready = readyThumbs.get(name);
  if (ready) return ready;
  const cached = new File(cachedDir(Paths.cache, THUMB_DIR), name);
  if (cached.exists) {
    readyThumbs.set(name, cached.uri);
    return cached.uri;
  }

  const running = inFlightThumbs.get(name);
  if (running) return running;

  const task = withSlot(async () => {
    const rechecked = new File(cachedDir(Paths.cache, THUMB_DIR), name);
    if (!rechecked.exists) {
      let plain: Uint8Array;
      if (item.packedThumb) {
        const slice = item.packedThumb;
        const sealed = await telegramService.downloadRange(
          item.channelId,
          slice.bundleMessageId,
          slice.byteOffset,
          slice.byteLength,
        );
        plain = vault.decryptPacked(sealed, item.channelId);
      } else {
        const download = await telegramService.downloadThumb(
          item.channelId,
          item.messageId,
          item.thumbMessageId,
        );
        plain = download.encrypted
          ? vault.decryptBytes(download.bytes, item.channelId)
          : download.bytes;
      }

      const uri = await writeFile(cachedDir(Paths.cache, THUMB_DIR), name, plain);
      readyThumbs.set(name, uri);
      return uri;
    }
    readyThumbs.set(name, rechecked.uri);
    return rechecked.uri;
  }).finally(() => {
    inFlightThumbs.delete(name);
  });

  inFlightThumbs.set(name, task);
  return task;
}

/**
 * Starts previews for items that are about to scroll into view. Errors are
 * ignored: the tile retries when it actually mounts.
 */
export function prefetchThumbnails(items: readonly MediaItem[]): void {
  for (const item of items) {
    void loadThumbnailUri(item).catch(() => undefined);
  }
}

export interface OriginalFile {
  readonly uri: string;
  readonly mimeType: string;
}

/**
 * A packed slice has no magic prefix; a standalone upload does. Both carry the
 * same `[iv][ciphertext + tag]` inside.
 */
const openOriginal = (item: MediaItem, sealed: Uint8Array): Uint8Array => {
  if (item.packed) return vault.decryptPacked(sealed, item.channelId);
  if (item.source !== 'vault') return sealed;
  return vault.decryptBytes(sealed, item.channelId);
};

/** Full original, decrypted into the cache folder for viewing or saving. */
export async function loadOriginalFile(
  item: MediaItem,
  onProgress?: (fraction: number) => void,
  options: { readonly signal?: AbortSignal } = {},
): Promise<OriginalFile> {
  const name = `${safeName(item.id)}${extensionFor(item.mimeType)}`;
  const cached = new File(cachedDir(Paths.cache, ORIGIN_DIR), name);
  if (cached.exists) return { uri: cached.uri, mimeType: item.mimeType };

  let sealed: Uint8Array;
  if (item.packed) {
    sealed = await telegramService.downloadRange(
      item.channelId,
      item.packed.bundleMessageId,
      item.packed.byteOffset,
      item.packed.byteLength,
      onProgress ? { onProgress } : {},
    );
  } else {
    sealed = await telegramService.downloadOriginal(
      item.channelId,
      item.messageId,
      onProgress ? { onProgress } : {},
    );
  }

  // Opening a file is one synchronous AES pass. If the viewer was closed while
  // the download was in flight, skip it: there is nobody to show the result to
  // and it would freeze the frame for no reason.
  if (options.signal?.aborted) throw new DOMException('Cancelled.', 'AbortError');

  let plain: Uint8Array;
  try {
    plain = openOriginal(item, sealed);
  } catch (failure) {
    if (__DEV__) {
      console.log(
        `[media] open failed id=${item.id} packed=${String(Boolean(item.packed))} ` +
          `source=${item.source} sealed=${sealed.byteLength} size=${item.size} ` +
          `head=${Array.from(sealed.slice(0, 8)).join('.')} ` +
          `error=${failure instanceof Error ? failure.message : String(failure)}`,
      );
    }
    throw new Error('This item could not be decrypted on this phone.');
  }
  if (options.signal?.aborted) throw new DOMException('Cancelled.', 'AbortError');
  const uri = await writeFile(cachedDir(Paths.cache, ORIGIN_DIR), name, plain);
  return { uri, mimeType: item.mimeType };
}

/** Bytes currently held by preview and original caches. */
export async function mediaCacheStats(): Promise<{ entries: number; bytes: number }> {
  let entries = 0;
  let bytes = 0;
  for (const name of [THUMB_DIR, ORIGIN_DIR]) {
    const folder = new Directory(Paths.cache, name);
    if (!folder.exists) continue;
    for (const entry of folder.list()) {
      if (!(entry instanceof File)) continue;
      entries += 1;
      bytes += entry.size ?? 0;
    }
  }
  return { entries, bytes };
}

/** Drops every cached preview and original; they are re-downloaded on demand. */
export async function clearMediaCache(): Promise<void> {
  for (const name of [THUMB_DIR, ORIGIN_DIR]) {
    const folder = new Directory(Paths.cache, name);
    if (folder.exists) folder.delete();
  }
  folderCache.clear();
  inFlightThumbs.clear();
  readyThumbs.clear();
}

/** Copies a decrypted original into the app's documents so it survives cache clears. */
export async function saveFileToDocuments(
  sourceUri: string,
  fileName: string,
  mimeType = 'image/jpeg',
): Promise<{ path: string; publicFolder: boolean }> {
  const name = safeName(fileName);
  const safeMime = mimeType || 'application/octet-stream';

  if (Platform.OS === 'android' && typeof NativeIge?.saveToPublicFolder === 'function') {
    const saved = await NativeIge.saveToPublicFolder(sourceUri, name, safeMime);
    ToastAndroid.show('Saved to Downloads/PicPocket', ToastAndroid.SHORT);
    return { path: saved, publicFolder: true };
  }

  const source = new File(sourceUri);
  const bytes = new Uint8Array(await source.arrayBuffer());
  const saved = await writeFile(dir(Paths.document, 'PicPocket'), name, bytes);
  if (Platform.OS === 'android') {
    ToastAndroid.show('Saved in app storage (rebuild APK for Downloads/PicPocket)', ToastAndroid.SHORT);
  }
  return { path: saved, publicFolder: false };
}
