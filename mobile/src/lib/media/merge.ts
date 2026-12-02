/**
 * How a freshly fetched timeline page is folded into what is on screen.
 *
 * A reload must REPLACE the first page: merging kept items that Telegram no
 * longer returns (deleted on the web or another phone, or deleted right here),
 * so they survived every refresh. A "load older" page must MERGE, because the
 * older items are still valid below the ones already shown.
 *
 * Channels whose page failed keep their cached items, so the gallery still
 * opens offline instead of going empty.
 */
import type { MediaItem } from './types';

export type MergeMode = 'merge' | 'replace';

export function mergeTimelineItems(
  current: readonly MediaItem[],
  incoming: readonly MediaItem[],
  mode: MergeMode,
  keepChannels: readonly string[] = [],
): MediaItem[] {
  const kept =
    mode === 'merge'
      ? current
      : current.filter((item) => keepChannels.includes(item.channelId));
  const merged = new Map(kept.map((item) => [item.id, item]));
  for (const item of incoming) merged.set(item.id, item);
  return [...merged.values()].sort((a, b) => b.takenAt - a.takenAt);
}
