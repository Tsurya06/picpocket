/**
 * Picks photos/videos from the phone and uploads them either sealed in the
 * web-compatible vault format or as normal Telegram media (direct mode).
 *
 * Vault format: a `TGP1M:` metadata caption, an optional `TGP1T:` preview
 * document and the encrypted original as a `.bin` document.
 */
import * as ImagePicker from 'expo-image-picker';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { File } from 'expo-file-system';
import { vault, type VaultMetadata } from '../crypto/vault';
import { telegramService } from '../telegram/service';
import { thumbCaptionFor } from '../telegram/captions';
import { resolveMediaTakenAt } from './exifDate';

const THUMB_EDGE = 512;
const THUMB_QUALITY = 0.8;
const MAX_NAME_LENGTH = 120;
const PAUSE_BETWEEN_UPLOADS_MS = 1200;
/** The encrypted file is sealed in memory, so a bigger upload would run out of RAM. */
const MAX_IN_MEMORY_BYTES = 100 * 1024 * 1024;
const HEIC_NAME = /\.(?:heic|heif)$/i;

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

const randomId = (): string => {
  const bytes = new Uint8Array(8);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
};

const trimName = (name: string): string => {
  if (name.length <= MAX_NAME_LENGTH) return name;
  const dot = name.lastIndexOf('.');
  const extension = dot > 0 && name.length - dot <= 12 ? name.slice(dot) : '';
  return `${name.slice(0, Math.max(1, MAX_NAME_LENGTH - extension.length))}${extension}`;
};

const fallbackName = (isVideo: boolean, index: number): string => {
  const stamp = `${Date.now()}-${index}`;
  return isVideo ? `video-${stamp}.mp4` : `photo-${stamp}.jpg`;
};

export async function pickMedia(): Promise<readonly ImagePicker.ImagePickerAsset[]> {
  const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
  if (!permission.granted) {
    throw new Error('PicPocket needs access to your photos to upload them.');
  }
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images', 'videos'],
    allowsMultipleSelection: true,
    selectionLimit: 30,
    quality: 1,
    exif: true,
  });
  return result.canceled ? [] : result.assets;
}

const makeThumbnail = async (uri: string): Promise<Uint8Array | null> => {
  try {
    const context = ImageManipulator.manipulate(uri).resize({ width: THUMB_EDGE });
    const image = await context.renderAsync();
    const saved = await image.saveAsync({ format: SaveFormat.JPEG, compress: THUMB_QUALITY });
    return new Uint8Array(await new File(saved.uri).arrayBuffer());
  } catch {
    // A preview is nice to have; the photo still uploads without one.
    return null;
  }
};

/** HEIC/HEIF cannot be shown by every Telegram client, so it becomes JPEG. */
const convertHeic = async (uri: string): Promise<string | null> => {
  try {
    const image = await ImageManipulator.manipulate(uri).renderAsync();
    const saved = await image.saveAsync({ format: SaveFormat.JPEG, compress: 0.92 });
    return saved.uri;
  } catch {
    return null;
  }
};

/**
 * Losslessly drops EXIF/XMP/comment segments from a JPEG. This is what the web
 * worker does to photos before sealing them, so GPS data never leaves the phone.
 */
const stripJpegMetadata = (bytes: Uint8Array): Uint8Array => {
  if (bytes.byteLength < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return bytes;
  const keep: Uint8Array[] = [bytes.subarray(0, 2)];
  let offset = 2;
  let complete = false;
  while (offset + 3 < bytes.byteLength) {
    if (bytes[offset] !== 0xff) return bytes;
    const marker = bytes[offset + 1] ?? 0;
    // Start of scan: everything after this is image data, keep it all.
    if (marker === 0xda) {
      keep.push(bytes.subarray(offset));
      complete = true;
      break;
    }
    // Standalone markers (RSTn, SOI, EOI, TEM) have no length field.
    if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      keep.push(bytes.subarray(offset, offset + 2));
      offset += 2;
      continue;
    }
    const length = ((bytes[offset + 2] ?? 0) << 8) | (bytes[offset + 3] ?? 0);
    if (length < 2 || offset + 2 + length > bytes.byteLength) return bytes;
    const segment = bytes.subarray(offset, offset + 2 + length);
    // APP1..APP15 (0xE1..0xEF) and COM (0xFE) carry metadata. Keep APP0 (JFIF).
    const metadata = (marker >= 0xe1 && marker <= 0xef) || marker === 0xfe;
    if (!metadata) keep.push(segment);
    offset += 2 + length;
  }

  if (!complete) return bytes;
  const total = keep.reduce((sum, part) => sum + part.byteLength, 0);
  if (total === bytes.byteLength) return bytes;
  const output = new Uint8Array(total);
  let written = 0;
  for (const part of keep) {
    output.set(part, written);
    written += part.byteLength;
  }
  return output;
};

/**
 * Losslessly drops PNG text/EXIF/time chunks, the same metadata the web worker
 * removes before sealing an image.
 */
const stripPngMetadata = (bytes: Uint8Array): Uint8Array => {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.byteLength < 8 || signature.some((byte, index) => bytes[index] !== byte)) {
    return bytes;
  }
  const drop = new Set(['eXIf', 'tEXt', 'zTXt', 'iTXt', 'tIME']);
  const keep: Uint8Array[] = [bytes.subarray(0, 8)];
  let offset = 8;
  let complete = false;
  while (offset + 12 <= bytes.byteLength) {
    const length =
      ((bytes[offset] ?? 0) << 24) |
      ((bytes[offset + 1] ?? 0) << 16) |
      ((bytes[offset + 2] ?? 0) << 8) |
      (bytes[offset + 3] ?? 0);
    const end = offset + 12 + length;
    if (length < 0 || end > bytes.byteLength) return bytes;
    const type = String.fromCharCode(
      bytes[offset + 4] ?? 0,
      bytes[offset + 5] ?? 0,
      bytes[offset + 6] ?? 0,
      bytes[offset + 7] ?? 0,
    );
    if (!drop.has(type)) keep.push(bytes.subarray(offset, end));
    offset = end;
    if (type === 'IEND') {
      complete = true;
      break;
    }
  }
  if (!complete) return bytes;
  const total = keep.reduce((sum, part) => sum + part.byteLength, 0);
  if (total === bytes.byteLength) return bytes;
  const output = new Uint8Array(total);
  let written = 0;
  for (const part of keep) {
    output.set(part, written);
    written += part.byteLength;
  }
  return output;
};

/** WebP stores EXIF/XMP in RIFF chunks; drop them and fix the RIFF size. */
const stripWebpMetadata = (bytes: Uint8Array): Uint8Array => {
  const tag = (offset: number, length: number): string =>
    String.fromCharCode(...Array.from(bytes.subarray(offset, offset + length)));
  if (bytes.byteLength < 16 || tag(0, 4) !== 'RIFF' || tag(8, 4) !== 'WEBP') return bytes;

  const chunks: Uint8Array[] = [];
  let offset = 12;
  while (offset + 8 <= bytes.byteLength) {
    const type = tag(offset, 4);
    const length =
      (bytes[offset + 4] ?? 0) |
      ((bytes[offset + 5] ?? 0) << 8) |
      ((bytes[offset + 6] ?? 0) << 16) |
      ((bytes[offset + 7] ?? 0) << 24);
    const end = offset + 8 + length + (length % 2);
    if (end > bytes.byteLength) return bytes;
    if (type !== 'EXIF' && type !== 'XMP ') chunks.push(bytes.subarray(offset, end));
    offset = end;
  }

  const bodySize = chunks.reduce((sum, part) => sum + part.byteLength, 0);
  const output = new Uint8Array(12 + bodySize);
  output.set(bytes.subarray(0, 12), 0);
  const riffSize = bodySize + 4;
  output[4] = riffSize & 0xff;
  output[5] = (riffSize >>> 8) & 0xff;
  output[6] = (riffSize >>> 16) & 0xff;
  output[7] = (riffSize >>> 24) & 0xff;
  let written = 12;
  for (const part of chunks) {
    output.set(part, written);
    written += part.byteLength;
  }
  return output;
};

export interface UploadProgress {
  readonly total: number;
  readonly completed: number;
  readonly currentName: string;
  /** 0..1 for the file currently uploading. */
  readonly fraction: number;
}

export interface UploadedItem {
  readonly messageId: number;
  readonly thumbMessageId?: number;
  readonly name: string;
  readonly mime: string;
  readonly kind: 'photo' | 'video' | 'file';
  readonly size: number;
  readonly width: number;
  readonly height: number;
  readonly duration?: number;
  readonly takenAt: number;
  readonly hasThumb: boolean;
  readonly source: 'vault' | 'direct';
  /** The local file, usable as its own thumbnail before anything downloads. */
  readonly localUri: string;
}

export interface UploadSummary {
  readonly uploaded: number;
  readonly failed: readonly { readonly name: string; readonly reason: string }[];
  readonly cancelled: number;
  /** Message id per uploaded item, so folder sync can track what it created. */
  readonly messageIds: readonly number[];
  /** Enough detail to show the new photo at the top of the grid right away. */
  readonly uploadedItems: readonly UploadedItem[];
}

export interface UploadOptions {
  /** False posts normal Telegram media, exactly like the web "direct" mode. */
  readonly encrypt: boolean;
  readonly signal?: AbortSignal;
  readonly onProgress: (progress: UploadProgress) => void;
}

interface PreparedAsset {
  readonly uri: string;
  readonly name: string;
  readonly mime: string;
  readonly isVideo: boolean;
}

const prepareAsset = async (
  asset: ImagePicker.ImagePickerAsset,
  index: number,
): Promise<PreparedAsset> => {
  const isVideo = asset.type === 'video';
  let name = trimName(asset.fileName ?? fallbackName(isVideo, index));
  let mime = asset.mimeType ?? (isVideo ? 'video/mp4' : 'image/jpeg');
  let uri = asset.uri;

  if (!isVideo && (HEIC_NAME.test(name) || /hei[cf]/i.test(mime))) {
    const converted = await convertHeic(uri);
    if (converted) {
      uri = converted;
      name = name.replace(HEIC_NAME, '.jpg');
      mime = 'image/jpeg';
    }
  }
  return { uri, name, mime, isVideo };
};

export type UploadAssetInput = ImagePicker.ImagePickerAsset & {
  readonly modifiedAt?: number;
};

export async function uploadAssets(
  channelId: string,
  assets: readonly UploadAssetInput[],
  options: UploadOptions,
): Promise<UploadSummary> {
  const failed: { name: string; reason: string }[] = [];
  const messageIds: number[] = [];
  const uploadedItems: UploadedItem[] = [];
  let uploaded = 0;
  let cancelled = 0;
  const total = assets.length;
  const report = (name: string, fraction: number): void =>
    options.onProgress({ total, completed: uploaded, currentName: name, fraction });

  for (let index = 0; index < assets.length; index += 1) {
    const asset = assets[index];
    if (!asset) continue;
    if (options.signal?.aborted) {
      cancelled += assets.length - index;
      break;
    }

    const prepared = await prepareAsset(asset, index);
    const { name, mime, isVideo, uri } = prepared;
    report(name, 0);

    try {
      if ((asset.fileSize ?? 0) > MAX_IN_MEMORY_BYTES) {
        throw new Error('Files above 100 MB must be uploaded from the web app.');
      }
      let bytes: Uint8Array = new Uint8Array(await new File(uri).arrayBuffer());
      const takenAt = resolveMediaTakenAt({
        bytes,
        fileName: name,
        exif: asset.exif as Record<string, unknown> | null | undefined,
        modifiedAt: asset.modifiedAt,
      });

      if (!isVideo) {
        if (/jpe?g/i.test(mime)) bytes = stripJpegMetadata(bytes);
        else if (/png/i.test(mime)) bytes = stripPngMetadata(bytes);
        else if (/webp/i.test(mime)) bytes = stripWebpMetadata(bytes);
      }
      // Yield a frame after reading/stripping so UI gestures stay responsive during uploads.
      await sleep(0);
      report(name, 0.05);
      const originalSize = bytes.byteLength;

      if (!options.encrypt) {
        const messageId = await telegramService.uploadDirect({
          channelId,
          bytes,
          fileName: name,
          fileMime: mime,
          kind: isVideo ? 'video' : 'photo',
          ...(asset.width ? { width: asset.width } : {}),
          ...(asset.height ? { height: asset.height } : {}),
          ...(asset.duration ? { duration: Math.round(asset.duration / 1000) } : {}),
          ...(options.signal ? { signal: options.signal } : {}),
          onProgress: (fraction) => report(name, 0.05 + fraction * 0.95),
        });
        messageIds.push(messageId);
        uploadedItems.push({
          messageId,
          name,
          mime,
          kind: isVideo ? 'video' : 'photo',
          size: originalSize,
          width: asset.width ?? 0,
          height: asset.height ?? 0,
          ...(asset.duration ? { duration: Math.round(asset.duration / 1000) } : {}),
          takenAt,
          hasThumb: !isVideo,
          source: 'direct',
          localUri: uri,
        });
      } else {
        const thumb = isVideo ? null : await makeThumbnail(uri);
        const meta: VaultMetadata = {
          v: 1,
          mid: randomId(),
          name,
          mime,
          kind: isVideo ? 'video' : 'photo',
          width: asset.width ?? 0,
          height: asset.height ?? 0,
          takenAt,
          size: bytes.byteLength,
          ...(asset.duration ? { duration: Math.round(asset.duration / 1000) } : {}),
          ...(thumb ? { thumbMime: 'image/jpeg' } : {}),
        };

        let thumbMessageId: number | undefined;
        if (thumb) {
          report(name, 0.08);
          await sleep(0);
          thumbMessageId = await telegramService.uploadEncrypted({
            channelId,
            bytes: vault.encryptBytes(thumb, channelId),
            fileName: `${meta.mid}.preview.bin`,
            caption: thumbCaptionFor(meta.mid),
          });
        }

        let messageId: number;
        try {
          await sleep(0);
          const sealedBody = vault.encryptBytes(bytes, channelId);
          await sleep(0);
          messageId = await telegramService.uploadEncrypted({
            channelId,
            bytes: sealedBody,
            fileName: `${meta.mid}.bin`,
            caption: vault.encryptMeta(meta, channelId),
            onProgress: (fraction) => report(name, 0.15 + fraction * 0.85),
          });
        } catch (err) {
          if (thumbMessageId !== undefined) {
            void telegramService.deleteMessages(channelId, [thumbMessageId]).catch(() => undefined);
          }
          throw err;
        }
        messageIds.push(messageId);
        uploadedItems.push({
          messageId,
          ...(thumbMessageId !== undefined ? { thumbMessageId } : {}),
          name,
          mime,
          kind: isVideo ? 'video' : 'photo',
          size: originalSize,
          width: asset.width ?? 0,
          height: asset.height ?? 0,
          ...(meta.duration ? { duration: meta.duration } : {}),
          takenAt: meta.takenAt,
          hasThumb: thumb !== null,
          source: 'vault',
          localUri: uri,
        });
      }

      uploaded += 1;
      report(name, 1);
      if (index + 1 < assets.length) await sleep(PAUSE_BETWEEN_UPLOADS_MS);
    } catch (failure) {
      if (options.signal?.aborted) {
        cancelled += 1;
        break;
      }
      failed.push({
        name,
        reason: failure instanceof Error ? failure.message : 'Upload failed.',
      });
    }
  }

  return { uploaded, failed, cancelled, messageIds, uploadedItems };
}
