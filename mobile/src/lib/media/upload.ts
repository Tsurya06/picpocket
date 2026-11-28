/**
 * Picks photos/videos from the phone and uploads them in the same sealed format
 * the web app writes: a `TGP1M:` metadata caption, an optional `TGP1T:` preview
 * document and the encrypted origin as a `.bin` document.
 */
import * as ImagePicker from 'expo-image-picker';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { File } from 'expo-file-system';
import { vault, type VaultMetadata } from '../crypto/vault';
import { telegramService } from '../telegram/service';
import { thumbCaptionFor } from '../telegram/captions';

const THUMB_EDGE = 512;
const THUMB_QUALITY = 0.8;
const MAX_CAPTION_LENGTH = 120;
const MAX_NAME_LENGTH = 120;
const PAUSE_BETWEEN_UPLOADS_MS = 1200;
const MAX_IN_MEMORY_BYTES = 100 * 1024 * 1024;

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

const trimCaption = (caption: string | undefined): string | undefined => {
  if (!caption) return undefined;
  const trimmed = caption.trim().slice(0, MAX_CAPTION_LENGTH);
  return trimmed.length > 0 ? trimmed : undefined;
};

export interface PickResult {
  readonly assets: readonly ImagePicker.ImagePickerAsset[];
}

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

export interface UploadProgress {
  readonly total: number;
  readonly completed: number;
  readonly currentName: string;
  /** 0..1 for the file currently uploading. */
  readonly fraction: number;
}

export interface UploadSummary {
  readonly uploaded: number;
  readonly failed: readonly { readonly name: string; readonly reason: string }[];
}

export async function uploadAssets(
  channelId: string,
  assets: readonly ImagePicker.ImagePickerAsset[],
  onProgress: (progress: UploadProgress) => void,
): Promise<UploadSummary> {
  const failed: { name: string; reason: string }[] = [];
  let uploaded = 0;

  for (let index = 0; index < assets.length; index += 1) {
    const asset = assets[index];
    if (!asset) continue;
    const isVideo = asset.type === 'video';
    const name = trimName(
      asset.fileName ?? `${isVideo ? 'video' : 'photo'}-${Date.now()}-${index}.${isVideo ? 'mp4' : 'jpg'}`,
    );
    onProgress({ total: assets.length, completed: uploaded, currentName: name, fraction: 0 });

    try {
      // The whole file is sealed in memory on the phone, so a huge video would
      // crash before Telegram ever sees it.
      if ((asset.fileSize ?? 0) > MAX_IN_MEMORY_BYTES) {
        throw new Error('Files above 100 MB must be uploaded from the web app.');
      }
      const bytes = new Uint8Array(await new File(asset.uri).arrayBuffer());
      const mime = asset.mimeType ?? (isVideo ? 'video/mp4' : 'image/jpeg');
      const thumb = isVideo ? null : await makeThumbnail(asset.uri);

      const meta: VaultMetadata = {
        v: 1,
        mid: randomId(),
        name,
        mime,
        kind: isVideo ? 'video' : 'photo',
        width: asset.width ?? 0,
        height: asset.height ?? 0,
        takenAt: Date.now(),
        size: bytes.byteLength,
        ...(thumb ? { thumbMime: 'image/jpeg' } : {}),
      };

      const caption = vault.encryptMeta(meta, channelId);

      if (thumb) {
        onProgress({
          total: assets.length,
          completed: uploaded,
          currentName: name,
          fraction: 0.04,
        });
        await telegramService.uploadEncrypted({
          channelId,
          bytes: vault.encryptBytes(thumb, channelId),
          fileName: `${meta.mid}.preview.bin`,
          caption: thumbCaptionFor(meta.mid),
        });
      }

      await telegramService.uploadEncrypted({
        channelId,
        bytes: vault.encryptBytes(bytes, channelId),
        fileName: `${meta.mid}.bin`,
        caption,
        onProgress: (fraction) =>
          onProgress({
            total: assets.length,
            completed: uploaded,
            currentName: name,
            fraction: 0.1 + fraction * 0.9,
          }),
      });

      uploaded += 1;
      onProgress({ total: assets.length, completed: uploaded, currentName: name, fraction: 1 });
      if (index + 1 < assets.length) await sleep(PAUSE_BETWEEN_UPLOADS_MS);
    } catch (failure) {
      failed.push({
        name,
        reason: failure instanceof Error ? failure.message : 'Upload failed.',
      });
    }
  }

  return { uploaded, failed };
}

export { trimCaption };
