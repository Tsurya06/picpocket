/**
 * Two-phase deletion engine for media that may share packed bundles.
 *
 * Phase 1 (`preparing`) only does reversible work: the encrypted bundle index
 * is read and, when some entries survive, a replacement index is uploaded as a
 * new message. Nothing is removed yet, so cancelling here rolls back by
 * deleting the replacement index — the old index still lists every file.
 *
 * Phase 2 (`deleting`) is the commit: messages are removed and the old index
 * is dropped. Cancelling is no longer possible once it starts.
 *
 * The Telegram, crypto and decoding details live in an injected adapter, so
 * this module is pure and testable. The web and mobile apps keep identical
 * copies of this file; a test fails if they drift apart.
 */

export interface DeleteSlice {
  readonly bundleMessageId: number;
  readonly byteOffset: number;
  readonly byteLength: number;
}

export interface DeleteBundleEntry {
  readonly origin: DeleteSlice;
  readonly thumb: DeleteSlice | null;
  readonly meta: unknown;
}

export interface DeleteBundleIndex {
  readonly v: 1;
  readonly bundleId: string;
  readonly channelId: string;
  readonly bundleMessageId: number;
  readonly entries: readonly DeleteBundleEntry[];
}

/** The subset of a gallery item the engine needs. */
export interface DeletableItem {
  readonly id: string;
  readonly channelId: string;
  readonly messageId: number;
  readonly thumbMessageId?: number;
  readonly packed?: DeleteSlice & { readonly bundleIndexMessageId: number };
}

export interface DeleteAdapter {
  deleteMessages(channelId: string, messageIds: readonly number[]): Promise<void>;
  /** Downloads, decrypts and validates a bundle index; throws when unusable. */
  readIndex(channelId: string, messageId: number): Promise<DeleteBundleIndex>;
  /** Seals and uploads a replacement index, returning its message id. */
  writeIndex(
    channelId: string,
    index: DeleteBundleIndex,
    remaining: readonly DeleteBundleEntry[],
  ): Promise<number>;
}

export type DeletePhase = 'preparing' | 'deleting';

export interface DeleteProgress {
  readonly phase: DeletePhase;
  readonly done: number;
  readonly total: number;
  /** True only in `preparing`: aborting now fully rolls the deletion back. */
  readonly canCancel: boolean;
}

export interface ReindexedItem {
  readonly itemId: string;
  readonly bundleIndexMessageId: number;
  readonly hasThumb: boolean;
  readonly thumb: DeleteSlice | null;
}

export interface DeleteOutcome {
  readonly status: 'done' | 'cancelled';
  readonly removeIds: readonly string[];
  readonly updated: readonly ReindexedItem[];
}

interface BundleGroup<Item extends DeletableItem> {
  readonly channelId: string;
  readonly bundleMessageId: number;
  readonly indexMessageId: number;
  readonly items: Item[];
}

interface PendingIndex {
  readonly group: BundleGroup<DeletableItem>;
  readonly index: DeleteBundleIndex;
  readonly remaining: readonly DeleteBundleEntry[];
  newIndexId: number;
}

const sliceKey = (slice: DeleteSlice): string =>
  `${slice.bundleMessageId}:${slice.byteOffset}:${slice.byteLength}`;

const isAbort = (error: unknown): boolean =>
  error instanceof Error && (error.name === 'AbortError' || error.message === 'Aborted');

export async function runDelete<Item extends DeletableItem>(
  items: readonly Item[],
  allItems: readonly Item[],
  adapter: DeleteAdapter,
  options: { readonly onProgress?: (progress: DeleteProgress) => void; readonly signal?: AbortSignal } = {},
): Promise<DeleteOutcome> {
  const total = items.length;
  if (total === 0) return { status: 'done', removeIds: [], updated: [] };

  const signal = options.signal;
  const emit = (phase: DeletePhase, done: number, canCancel: boolean): void => {
    options.onProgress?.({ phase, done, total, canCancel });
  };

  const removeIds = new Set<string>();
  const standalone = new Map<string, DeletableItem[]>();
  const groups = new Map<string, BundleGroup<DeletableItem>>();

  for (const item of items) {
    removeIds.add(item.id);
    if (!item.packed) {
      const bucket = standalone.get(item.channelId) ?? [];
      bucket.push(item);
      standalone.set(item.channelId, bucket);
      continue;
    }
    const key = `${item.channelId}:${item.packed.bundleMessageId}`;
    const group = groups.get(key);
    if (group) {
      group.items.push(item);
    } else {
      groups.set(key, {
        channelId: item.channelId,
        bundleMessageId: item.packed.bundleMessageId,
        indexMessageId: item.packed.bundleIndexMessageId,
        items: [item],
      });
    }
  }

  const emptyBundles: BundleGroup<DeletableItem>[] = [];
  const staleGroups: BundleGroup<DeletableItem>[] = [];
  const pending: PendingIndex[] = [];

  const rollback = async (): Promise<void> => {
    await Promise.all(
      pending.map((entry) =>
        adapter.deleteMessages(entry.group.channelId, [entry.newIndexId]).catch(() => undefined),
      ),
    );
    pending.length = 0;
  };

  emit('preparing', 0, true);
  let prepared = 0;

  try {
    for (const group of groups.values()) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

      const index = await adapter.readIndex(group.channelId, group.indexMessageId);
      if (index.channelId !== group.channelId || index.bundleMessageId !== group.bundleMessageId) {
        throw new Error('The bundle index does not match this item; nothing was deleted.');
      }

      const selected = new Set(
        group.items.flatMap((item) => (item.packed ? [sliceKey(item.packed)] : [])),
      );
      const remaining = index.entries.filter((entry) => !selected.has(sliceKey(entry.origin)));

      if (remaining.length === index.entries.length) {
        // The local row came from an older index and is already gone.
        staleGroups.push(group);
      } else if (remaining.length === 0) {
        emptyBundles.push(group);
      } else {
        const newIndexId = await adapter.writeIndex(group.channelId, index, remaining);
        pending.push({ group, index, remaining, newIndexId });
      }

      prepared = Math.min(total, prepared + group.items.length);
      emit('preparing', prepared, true);
    }
  } catch (error) {
    await rollback();
    if (isAbort(error) || signal?.aborted) {
      return { status: 'cancelled', removeIds: [], updated: [] };
    }
    throw error;
  }

  if (signal?.aborted) {
    await rollback();
    return { status: 'cancelled', removeIds: [], updated: [] };
  }

  // Committing: everything below is irreversible.
  const updated: ReindexedItem[] = [];
  let deleted = 0;
  emit('deleting', 0, false);

  for (const [channelId, bucket] of standalone) {
    const ids = [
      ...new Set(
        bucket.flatMap((item) =>
          item.thumbMessageId === undefined
            ? [item.messageId]
            : [item.messageId, item.thumbMessageId],
        ),
      ),
    ];
    await adapter.deleteMessages(channelId, ids);
    deleted = Math.min(total, deleted + bucket.length);
    emit('deleting', deleted, false);
  }

  for (const group of emptyBundles) {
    await adapter.deleteMessages(group.channelId, [group.bundleMessageId, group.indexMessageId]);
    for (const sibling of allItems) {
      if (
        sibling.channelId === group.channelId &&
        sibling.packed?.bundleMessageId === group.bundleMessageId
      ) {
        removeIds.add(sibling.id);
      }
    }
    deleted = Math.min(total, deleted + group.items.length);
    emit('deleting', deleted, false);
  }

  for (const entry of pending) {
    // The replacement index is durable; the old one is only a stale pointer.
    await adapter
      .deleteMessages(entry.group.channelId, [entry.group.indexMessageId])
      .catch(() => undefined);

    for (const remainingEntry of entry.remaining) {
      const existing = allItems.find(
        (candidate) =>
          candidate.channelId === entry.group.channelId &&
          candidate.packed?.bundleMessageId === entry.group.bundleMessageId &&
          candidate.packed.byteOffset === remainingEntry.origin.byteOffset &&
          candidate.packed.byteLength === remainingEntry.origin.byteLength,
      );
      if (!existing) continue;
      updated.push({
        itemId: existing.id,
        bundleIndexMessageId: entry.newIndexId,
        hasThumb: remainingEntry.thumb !== null,
        thumb: remainingEntry.thumb,
      });
    }

    deleted = Math.min(total, deleted + entry.group.items.length);
    emit('deleting', deleted, false);
  }

  for (const group of staleGroups) {
    deleted = Math.min(total, deleted + group.items.length);
    emit('deleting', deleted, false);
  }

  return { status: 'done', removeIds: [...removeIds], updated };
}
