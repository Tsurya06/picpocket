/**
 * Reads one page of a channel and turns it into gallery items exactly like the
 * web timeline does: sealed metadata is decrypted, packed bundle indexes are
 * downloaded and opened, and items sealed with another key are counted instead
 * of breaking the page.
 */
import { vault } from '../crypto/vault';
import { bytesToUtf8 } from '../encoding';
import { telegramService, type TimelineOffset } from '../telegram/service';
import { isMediaBundleIndex, type MediaItem } from './types';

export interface TimelinePage {
  readonly items: MediaItem[];
  readonly next?: TimelineOffset;
  readonly skipped: number;
}

interface PackedGroup {
  readonly indexMessageId: number;
  readonly bundleMessageId: number;
  readonly items: MediaItem[];
}

/**
 * Unsealing a page is CPU work on the JS thread. Handing control back to the
 * event loop every few items keeps taps and scrolling responsive while a
 * channel loads.
 */
const yieldToUi = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
const YIELD_EVERY = 8;

export async function fetchTimelinePage(
  channelId: string,
  offset?: TimelineOffset,
): Promise<TimelinePage> {
  const batch = await telegramService.fetchMediaBatch(
    channelId,
    offset ? { offset } : {},
  );
  const thumbByMid = new Map(batch.thumbs.map((thumb) => [thumb.mid, thumb.messageId]));
  let skipped = 0;

  const decoded: MediaItem[] = [];
  for (let index = 0; index < batch.descriptors.length; index += 1) {
    const descriptor = batch.descriptors[index];
    if (!descriptor) continue;
    if (index > 0 && index % YIELD_EVERY === 0) await yieldToUi();
    const base = {
      id: `${descriptor.channelId}:${descriptor.messageId}`,
      channelId: descriptor.channelId,
      channelTitle: descriptor.channelTitle,
      messageId: descriptor.messageId,
      kind: descriptor.kind,
      source: descriptor.vaultCaption ? ('vault' as const) : ('direct' as const),
      takenAt: descriptor.date,
      fileName: descriptor.fileName,
      mimeType: descriptor.mimeType,
      size: descriptor.size,
      width: descriptor.width,
      height: descriptor.height,
      hasThumb: descriptor.hasThumb,
      ...(descriptor.duration !== undefined ? { duration: descriptor.duration } : {}),
    };

    if (!descriptor.vaultCaption) {
      decoded.push(base);
      continue;
    }

    try {
      const meta = vault.decryptMeta(descriptor.vaultCaption, descriptor.channelId);
      const thumbMessageId = thumbByMid.get(meta.mid);
      decoded.push({
        ...base,
        kind: meta.kind,
        width: meta.width,
        height: meta.height,
        takenAt: meta.takenAt,
        fileName: meta.name,
        mimeType: meta.mime,
        size: meta.size,
        hasThumb: thumbMessageId !== undefined,
        ...(meta.duration !== undefined ? { duration: meta.duration } : {}),
        ...(meta.caption ? { caption: meta.caption } : {}),
        ...(meta.thumbMime ? { thumbMime: meta.thumbMime } : {}),
        ...(thumbMessageId !== undefined ? { thumbMessageId } : {}),
      });
    } catch {
      // Sealed with a key this vault does not have; never break the grid.
      skipped += 1;
    }
  }

  const groups: PackedGroup[] = [];
  // Bundle indexes are independent; download them together instead of one
  // Telegram round trip after another.
  const indexes = await Promise.all(
    batch.bundles.map(async (ref) => {
      try {
        const sealed = await telegramService.downloadOriginal(batch.channelId, ref.messageId);
        return { ref, plain: vault.decryptBytes(sealed, batch.channelId) };
      } catch {
        return null;
      }
    }),
  );
  for (const entry of indexes) {
    if (!entry) {
      skipped += 1;
      continue;
    }
    const ref = entry.ref;
    try {
      const parsed: unknown = JSON.parse(bytesToUtf8(entry.plain));
      if (!isMediaBundleIndex(parsed) || parsed.channelId !== batch.channelId) continue;

      groups.push({
        indexMessageId: ref.messageId,
        bundleMessageId: parsed.bundleMessageId,
        items: parsed.entries.map((entry) => ({
          id: `${batch.channelId}:b${parsed.bundleMessageId}:${entry.origin.byteOffset}`,
          channelId: batch.channelId,
          channelTitle: batch.channelTitle,
          messageId: parsed.bundleMessageId,
          kind: entry.meta.kind,
          source: 'vault' as const,
          takenAt: entry.meta.takenAt,
          fileName: entry.meta.name,
          mimeType: entry.meta.mime,
          size: entry.meta.size,
          width: entry.meta.width,
          height: entry.meta.height,
          hasThumb: entry.thumb !== null,
          packed: {
            ...entry.origin,
            bundleIndexMessageId: ref.messageId,
          },
          ...(entry.meta.duration !== undefined ? { duration: entry.meta.duration } : {}),
          ...(entry.meta.caption ? { caption: entry.meta.caption } : {}),
          ...(entry.meta.thumbMime ? { thumbMime: entry.meta.thumbMime } : {}),
          ...(entry.thumb ? { packedThumb: entry.thumb } : {}),
        })),
      });
    } catch {
      skipped += 1;
    }
  }

  // A rewritten bundle can leave two indexes behind: the newest one wins.
  const newest = new Map<number, PackedGroup>();
  for (const group of groups) {
    const current = newest.get(group.bundleMessageId);
    if (!current || group.indexMessageId > current.indexMessageId) {
      newest.set(group.bundleMessageId, group);
    }
  }

  const items = [...decoded, ...[...newest.values()].flatMap((group) => group.items)].sort(
    (a, b) => b.takenAt - a.takenAt,
  );

  return {
    items,
    skipped,
    ...(batch.next ? { next: batch.next } : {}),
  };
}
