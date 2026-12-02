import { describe, expect, it } from 'vitest';
import { mergeTimelineItems } from '../mobile/src/lib/media/merge';
import type { MediaItem } from '../mobile/src/lib/media/types';

const item = (id: string, channelId: string, takenAt: number): MediaItem =>
  ({
    id,
    channelId,
    channelTitle: channelId,
    messageId: takenAt,
    kind: 'photo',
    source: 'vault',
    takenAt,
    fileName: `${id}.jpg`,
    mimeType: 'image/jpeg',
    size: 10,
    width: 1,
    height: 1,
    hasThumb: false,
  }) as MediaItem;

describe('timeline merge', () => {
  it('drops items Telegram no longer returns on a reload', () => {
    const cached = [item('a', 'c1', 3), item('b', 'c1', 2)];
    const fresh = [item('a', 'c1', 3)];
    expect(mergeTimelineItems(cached, fresh, 'replace').map((entry) => entry.id)).toEqual(['a']);
  });

  it('keeps cached items of a channel whose page failed', () => {
    const cached = [item('a', 'c1', 3), item('x', 'c2', 2)];
    const fresh = [item('b', 'c1', 4)];
    expect(mergeTimelineItems(cached, fresh, 'replace', ['c2']).map((entry) => entry.id)).toEqual([
      'b',
      'x',
    ]);
  });

  it('merges older pages during load more', () => {
    const current = [item('a', 'c1', 5), item('b', 'c1', 4)];
    const older = [item('c', 'c1', 1)];
    expect(mergeTimelineItems(current, older, 'merge').map((entry) => entry.id)).toEqual([
      'a',
      'b',
      'c',
    ]);
  });

  it('updates a changed item instead of duplicating it', () => {
    const current = [item('a', 'c1', 1)];
    const fresh = [{ ...item('a', 'c1', 9) }];
    const merged = mergeTimelineItems(current, fresh, 'replace');
    expect(merged).toHaveLength(1);
    expect(merged[0]?.takenAt).toBe(9);
  });
});
