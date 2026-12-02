import { describe, expect, it } from 'vitest';
import {
  runDelete,
  type DeleteAdapter,
  type DeleteBundleEntry,
  type DeleteBundleIndex,
  type DeleteProgress,
  type DeletableItem,
} from '../src/services/media/deleteRunner';

interface Item extends DeletableItem {
  readonly packed?: DeleteDeletablePacked;
}

interface DeleteDeletablePacked {
  readonly bundleMessageId: number;
  readonly byteOffset: number;
  readonly byteLength: number;
  readonly bundleIndexMessageId: number;
}

const entry = (offset: number, withThumb = true): DeleteBundleEntry => ({
  origin: { bundleMessageId: 10, byteOffset: offset, byteLength: 100 },
  thumb: withThumb ? { bundleMessageId: 10, byteOffset: offset + 1000, byteLength: 50 } : null,
  meta: { mid: `m-${offset}` },
});

const index = (entries: readonly DeleteBundleEntry[]): DeleteBundleIndex => ({
  v: 1,
  bundleId: 'bundle-1',
  channelId: 'chan',
  bundleMessageId: 10,
  entries,
});

const packedItem = (offset: number): Item => ({
  id: `chan:${offset}`,
  channelId: 'chan',
  messageId: offset,
  packed: {
    bundleMessageId: 10,
    byteOffset: offset,
    byteLength: 100,
    bundleIndexMessageId: 99,
  },
});

interface FakeState {
  readonly deleted: { channelId: string; ids: readonly number[] }[];
  readonly written: { channelId: string; remaining: readonly DeleteBundleEntry[] }[];
  nextIndexId: number;
  failRead: boolean;
}

const fakeAdapter = (current: DeleteBundleIndex, state: FakeState, onWrite?: () => void): DeleteAdapter => ({
  deleteMessages: async (channelId, ids) => {
    state.deleted.push({ channelId, ids: [...ids] });
  },
  readIndex: async () => {
    if (state.failRead) throw new Error('index unavailable');
    return current;
  },
  writeIndex: async (channelId, _index, remaining) => {
    state.written.push({ channelId, remaining: [...remaining] });
    state.nextIndexId += 1;
    onWrite?.();
    return state.nextIndexId;
  },
});

const freshState = (): FakeState => ({ deleted: [], written: [], nextIndexId: 500, failRead: false });

describe('runDelete', () => {
  it('does nothing when already cancelled', async () => {
    const state = freshState();
    const controller = new AbortController();
    controller.abort();
    const progress: DeleteProgress[] = [];

    const outcome = await runDelete([packedItem(0)], [], fakeAdapter(index([entry(0)]), state), {
      signal: controller.signal,
      onProgress: (next) => progress.push(next),
    });

    expect(outcome).toEqual({ status: 'cancelled', removeIds: [], updated: [] });
    expect(state.deleted).toEqual([]);
    expect(state.written).toEqual([]);
    expect(progress.at(-1)?.canCancel).toBe(true);
  });

  it('rolls back the uploaded index when cancelled during prepare', async () => {
    const state = freshState();
    const controller = new AbortController();
    const adapter = fakeAdapter(index([entry(0), entry(200)]), state, () => controller.abort());

    const outcome = await runDelete([packedItem(0)], [packedItem(0), packedItem(200)], adapter, {
      signal: controller.signal,
    });

    expect(outcome.status).toBe('cancelled');
    expect(outcome.removeIds).toEqual([]);
    // The replacement index is removed again; nothing else was deleted.
    expect(state.deleted).toEqual([{ channelId: 'chan', ids: [501] }]);
    expect(state.written).toHaveLength(1);
  });

  it('rewrites a bundle index and keeps the surviving entries', async () => {
    const state = freshState();
    const progress: DeleteProgress[] = [];
    const all = [packedItem(0), packedItem(200), packedItem(400)];

    const outcome = await runDelete([packedItem(0)], all, fakeAdapter(index([entry(0), entry(200), entry(400)]), state), {
      onProgress: (next) => progress.push(next),
    });

    expect(outcome.status).toBe('done');
    expect(outcome.removeIds).toEqual(['chan:0']);
    expect(state.written[0]?.remaining.map((item) => item.origin.byteOffset)).toEqual([200, 400]);
    expect(state.deleted).toEqual([{ channelId: 'chan', ids: [99] }]);
    expect(outcome.updated.map((item) => item.itemId)).toEqual(['chan:200', 'chan:400']);
    expect(outcome.updated[0]?.bundleIndexMessageId).toBe(501);
    expect(progress.at(-1)).toEqual({ phase: 'deleting', done: 1, total: 1, canCancel: false });
  });

  it('deletes the whole bundle when every entry is selected', async () => {
    const state = freshState();
    const all = [packedItem(0), packedItem(200)];
    const outcome = await runDelete(all, all, fakeAdapter(index([entry(0), entry(200)]), state));

    expect(outcome.status).toBe('done');
    expect([...outcome.removeIds].sort()).toEqual(['chan:0', 'chan:200']);
    expect(state.written).toEqual([]);
    expect(state.deleted).toEqual([{ channelId: 'chan', ids: [10, 99] }]);
  });

  it('deletes standalone messages together with their thumbnails', async () => {
    const state = freshState();
    const first: Item = { id: 'chan:1', channelId: 'chan', messageId: 1, thumbMessageId: 2 };
    const second: Item = { id: 'chan:3', channelId: 'chan', messageId: 3 };
    const progress: DeleteProgress[] = [];

    const outcome = await runDelete([first, second], [first, second], fakeAdapter(index([]), state), {
      onProgress: (next) => progress.push(next),
    });

    expect(outcome.removeIds).toEqual(['chan:1', 'chan:3']);
    expect(state.deleted).toEqual([{ channelId: 'chan', ids: [1, 2, 3] }]);
    const deleting = progress.filter((item) => item.phase === 'deleting');
    expect(deleting.at(-1)?.done).toBe(2);
    expect(deleting.at(-1)?.total).toBe(2);
  });

  it('keeps progress monotonic and finishes at the total', async () => {
    const state = freshState();
    const all = Array.from({ length: 4 }, (_, position) => packedItem(position * 200));
    const progress: DeleteProgress[] = [];

    await runDelete(all, all, fakeAdapter(index(all.map((_, position) => entry(position * 200))), state), {
      onProgress: (next) => progress.push(next),
    });

    // Each phase counts its own work: checking, then deleting.
    let previous = 0;
    let phase = progress[0]?.phase;
    for (const step of progress) {
      if (step.phase !== phase) {
        phase = step.phase;
        previous = 0;
      }
      expect(step.done).toBeGreaterThanOrEqual(previous);
      expect(step.total).toBe(4);
      expect(step.done).toBeLessThanOrEqual(step.total);
      previous = step.done;
    }
    expect(progress.at(-1)?.done).toBe(4);
  });

  it('ignores duplicate slices for the same entry', async () => {
    const state = freshState();
    const duplicated = [packedItem(0), packedItem(0)];
    const outcome = await runDelete(
      duplicated,
      duplicated,
      fakeAdapter(index([entry(0), entry(200)]), state),
    );

    expect(outcome.status).toBe('done');
    expect(state.written[0]?.remaining).toHaveLength(1);
  });

  it('rolls back and reports when the index cannot be read', async () => {
    const state = freshState();
    state.failRead = true;
    await expect(
      runDelete([packedItem(0)], [packedItem(0)], fakeAdapter(index([entry(0)]), state)),
    ).rejects.toThrow('index unavailable');
    expect(state.deleted).toEqual([]);
  });
});
