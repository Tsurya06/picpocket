/**
 * Deletes media without destroying the other items packed into the same
 * bundle: the encrypted index is rewritten and uploaded as a new message.
 * Same behaviour, same runner and same rollback as the web app.
 */
import { vault } from '../crypto/vault';
import { markFolderFilesDeletedByMessageIds } from '../db';
import { forgetLocalLibrary } from '../folders/useLocalLibrary';
import { bytesToUtf8, utf8ToBytes } from '../encoding';
import { bundleIndexCaption } from '../telegram/captions';
import { telegramService } from '../telegram/service';
import {
  isMediaBundleIndex,
  type MediaBundleEntry,
  type MediaItem,
  type PackedSlice,
} from './types';
import {
  runDelete,
  type DeleteAdapter,
  type DeleteBundleEntry,
  type DeleteProgress,
  type DeleteSlice,
} from './deleteRunner';

export interface DeleteOptions {
  readonly onProgress?: (progress: DeleteProgress) => void;
  readonly signal?: AbortSignal;
}

export interface DeleteResult {
  readonly removeIds: readonly string[];
  /** Surviving items whose bundle index message changed. */
  readonly updatedItems: readonly MediaItem[];
  /** True when the user cancelled before anything was committed. */
  readonly cancelled: boolean;
}

const adapter: DeleteAdapter = {
  deleteMessages: (channelId, messageIds) =>
    telegramService.deleteMessages(channelId, [...messageIds]),

  readIndex: async (channelId, messageId) => {
    const sealedIndex = await telegramService.downloadOriginal(channelId, messageId);
    const parsed: unknown = JSON.parse(bytesToUtf8(vault.decryptBytes(sealedIndex, channelId)));
    if (!isMediaBundleIndex(parsed)) {
      throw new Error('The bundle index could not be read; nothing was deleted.');
    }
    return parsed;
  },

  writeIndex: async (channelId, index, remaining) => {
    const sealedNext = vault.encryptBytes(
      utf8ToBytes(
        JSON.stringify({
          ...index,
          createdAt: Date.now(),
          entries: remaining as readonly MediaBundleEntry[],
        }),
      ),
      channelId,
    );
    return telegramService.uploadEncrypted({
      channelId,
      bytes: sealedNext,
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
  packed: { ...slice } as PackedSlice & { readonly bundleIndexMessageId: number },
  ...(thumb ? { packedThumb: thumb } : { packedThumb: undefined }),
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

  // These messages no longer exist, so the folder index must stop claiming
  // they do. The row is kept as a tombstone: deleting a photo must not make
  // the next automatic sync upload it again.
  const deletedByChannel = new Map<string, number[]>();
  for (const item of items) {
    const ids = [item.messageId, item.thumbMessageId].filter(
      (id): id is number => typeof id === 'number',
    );
    if (ids.length === 0) continue;
    const list = deletedByChannel.get(item.channelId) ?? [];
    list.push(...ids);
    deletedByChannel.set(item.channelId, list);
  }
  for (const [channelId, ids] of deletedByChannel) {
    await markFolderFilesDeletedByMessageIds(channelId, ids).catch(() => undefined);
  }
  forgetLocalLibrary();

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

/**
 * Deletes any orphaned `.preview.bin` messages left in a channel when the user
 * empties it completely (for example from older failed/interrupted uploads).
 */
export async function sweepOrphanChannelPreviews(channelId: string): Promise<void> {
  if (!telegramService.isConnected) return;
  let offset = undefined;
  const orphanIds: number[] = [];
  for (let pageIndex = 0; pageIndex < 5; pageIndex += 1) {
    const batch = await telegramService.fetchMediaBatch(channelId, offset ? { offset } : {});
    if (batch.descriptors.length > 0 || batch.bundles.length > 0) return;
    for (const thumb of batch.thumbs) orphanIds.push(thumb.messageId);
    if (!batch.next) break;
    offset = batch.next;
  }
  if (orphanIds.length > 0) {
    await telegramService.deleteMessages(channelId, orphanIds);
  }
}
