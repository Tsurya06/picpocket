import type { MediaItem } from '../../types/media';
import { isMediaBundleIndex, type MediaBundleEntry } from '../../types/bundle';
import { cryptoClient } from '../crypto/cryptoClient';
import { bundleIndexCaption } from '../telegram/captions';
import { telegramService } from '../telegram/mtprotoClient';
import {
  runDelete,
  type DeleteAdapter,
  type DeleteBundleEntry,
  type DeleteProgress,
  type DeleteSlice,
} from './deleteRunner';

/**
 * Deletes media without destroying the other items sharing a packed bundle.
 *
 * A bundle document is immutable ciphertext, so removing one entry means
 * rewriting its encrypted index and uploading that index as a new message.
 * `deleteRunner` splits this into a reversible prepare phase (upload the new
 * index, cancel = delete it again) and an irreversible commit phase, which is
 * what lets the UI show progress and offer a real rollback.
 */

export interface DeleteOptions {
  readonly onProgress?: (progress: DeleteProgress) => void;
  readonly signal?: AbortSignal;
}

export interface DeleteResult {
  readonly removeIds: readonly string[];
  /** Surviving items whose `bundleIndexMessageId` changed. */
  readonly updatedItems: readonly MediaItem[];
  /** True when the user cancelled before anything was committed. */
  readonly cancelled: boolean;
}

const adapter: DeleteAdapter = {
  deleteMessages: (channelId, messageIds) =>
    telegramService.deleteMessages(channelId, [...messageIds]),

  readIndex: async (channelId, messageId) => {
    const download = await telegramService.downloadOriginal(channelId, messageId);
    const plaintext = await cryptoClient.decryptBytes(download.bytes, channelId);
    const parsed: unknown = JSON.parse(new TextDecoder().decode(plaintext));
    if (!isMediaBundleIndex(parsed)) {
      throw new Error('The bundle index could not be read; nothing was deleted.');
    }
    return parsed;
  },

  writeIndex: async (channelId, index, remaining) => {
    const nextIndex = {
      ...index,
      createdAt: Date.now(),
      entries: remaining as readonly MediaBundleEntry[],
    };
    const encoded = new TextEncoder().encode(JSON.stringify(nextIndex));
    const sealed = await cryptoClient.encryptBytes(
      encoded.buffer.slice(
        encoded.byteOffset,
        encoded.byteOffset + encoded.byteLength,
      ) as ArrayBuffer,
      channelId,
    );
    return telegramService.uploadEncrypted({
      channelId,
      bytes: sealed,
      fileName: `index_${index.bundleId}.enc`,
      caption: bundleIndexCaption(index.bundleId),
    });
  },
};

const withPack = (
  item: MediaItem,
  slice: DeleteSlice & { readonly bundleIndexMessageId: number },
  thumb: DeleteBundleEntry['thumb'],
): MediaItem => ({
  ...item,
  hasThumb: thumb !== null,
  packed: { ...slice },
  packedThumb: thumb ?? undefined,
});

export async function deleteMediaItems(
  items: readonly MediaItem[],
  allItems: readonly MediaItem[],
  options: DeleteOptions = {},
): Promise<DeleteResult> {
  const outcome = await runDelete(items, allItems, adapter, options);
  if (outcome.status === 'cancelled') {
    return { removeIds: [], updatedItems: [], cancelled: true };
  }

  const updatedItems: MediaItem[] = [];
  for (const update of outcome.updated) {
    const existing = allItems.find((item) => item.id === update.itemId);
    if (!existing?.packed) continue;
    updatedItems.push(
      withPack(
        existing,
        { ...existing.packed, bundleIndexMessageId: update.bundleIndexMessageId },
        update.thumb,
      ),
    );
  }

  return { removeIds: outcome.removeIds, updatedItems, cancelled: false };
}
