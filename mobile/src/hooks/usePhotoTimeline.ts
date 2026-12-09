/**
 * The channel timeline as a hook: pages from every selected channel, merged
 * newest first, with the skipped count for items sealed by another vault.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { mergeTimelineItems, type MergeMode } from '../lib/media/merge';
import { fetchTimelinePage } from '../lib/media/timeline';
import type { MediaItem } from '../lib/media/types';
import { loadTimelineCache, saveTimelineCache } from '../lib/db';
import { describeTelegramError, isChannelGoneError } from '../lib/telegram/errors';
import type { TimelineOffset } from '../lib/telegram/service';

export interface PhotoTimelineApi {
  readonly items: readonly MediaItem[];
  readonly loading: boolean;
  readonly loadingMore: boolean;
  readonly error: string | null;
  readonly hasMore: boolean;
  /** Items the current pages could not decrypt yet. */
  readonly skipped: number;
  readonly loadMore: () => Promise<void>;
  readonly reload: () => Promise<void>;
  readonly removeItems: (ids: readonly string[]) => void;
  readonly updateItems: (items: readonly MediaItem[]) => void;
  /** Puts freshly uploaded items on top without refetching the channel. */
  readonly insertItems: (items: readonly MediaItem[]) => void;
}

interface PageResult {
  readonly channelId: string;
  readonly items: MediaItem[];
  readonly next?: TimelineOffset;
  readonly skipped: number;
  readonly error?: string;
  readonly channelGone?: boolean;
}

export function usePhotoTimeline(options: {
  readonly channelIds: readonly string[];
  readonly enabled: boolean;
  /** False while Telegram is still connecting: paint cache, skip the network. */
  readonly online: boolean;
  readonly onChannelsGone?: (channelIds: readonly string[]) => void;
}): PhotoTimelineApi {
  const { channelIds, enabled, online, onChannelsGone } = options;
  const key = useMemo(() => [...channelIds].sort().join('|'), [channelIds]);
  const ids = useMemo(() => (key.length === 0 ? [] : key.split('|')), [key]);

  const [items, setItems] = useState<MediaItem[]>([]);
  /** Mirrors `items` so a page can be cached without another state read. */
  const itemsRef = useRef<MediaItem[]>([]);
  /** How many items per channel are kept in the local SQLite index. */
  const CACHE_LIMIT = 5000;

  const commitItems = useCallback((updater: (current: MediaItem[]) => MediaItem[]): MediaItem[] => {
    const next = updater(itemsRef.current);
    itemsRef.current = next;
    setItems(next);
    return next;
  }, []);
  /**
   * Caching a page means `JSON.stringify` of items plus a SQLite write.
   * Running that inside the fetch handler stalls the frame that paints
   * the new grid, so it is queued behind the current interaction instead.
   */
  const scheduleCacheWrite = useCallback(
    (channelId: string, cached: readonly MediaItem[], next?: TimelineOffset | null): void => {
      setTimeout(() => {
        void saveTimelineCache(channelId, cached, next).catch(() => undefined);
      }, 0);
    },
    [],
  );

  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [skipped, setSkipped] = useState(0);
  const [reloadToken, setReloadToken] = useState(0);
  /** Bumped by the delayed reconnect refresh so the cached grid is not cleared. */
  const [silentToken, setSilentToken] = useState(0);

  /** `null` means "no further pages" for that channel. */
  const cursors = useRef(new Map<string, TimelineOffset | null>());
  const generation = useRef(0);
  const busy = useRef(false);
  /** Whether the previous effect run had a Telegram socket. */
  const wasOnline = useRef(false);
  /** Which channel set the current items belong to. */
  const lastKey = useRef<string | null>(null);
  /**
   * Items deleted in this session. A page that was already downloading when
   * the delete committed must not put them back on screen or in the cache.
   * Cleared when a new fetch starts, which reads the post-delete channel.
   */
  const removedIds = useRef(new Set<string>());
  const reloadTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const silentTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** True for the effect run started by the reconnect timer. */
  const silentNext = useRef(false);

  const fetchPage = useCallback(
    async (channelId: string, cursor?: TimelineOffset): Promise<PageResult> => {
      try {
        const page = await fetchTimelinePage(channelId, cursor);
        return { channelId, items: page.items, skipped: page.skipped, ...(page.next ? { next: page.next } : {}) };
      } catch (failure) {
        return {
          channelId,
          items: [],
          skipped: 0,
          channelGone: isChannelGoneError(failure),
          error: describeTelegramError(failure, 'Could not read this channel.'),
        };
      }
    },
    [],
  );

  const apply = useCallback((
    results: readonly PageResult[],
    mode: MergeMode = 'merge',
    preserveExistingCursors = false,
  ) => {
    const incoming: MediaItem[] = [];
    const failedChannels: string[] = [];
    const goneChannels: string[] = [];
    let firstError: string | null = null;
    let missing = 0;

    for (const result of results) {
      if (result.channelGone) {
        goneChannels.push(result.channelId);
        if (!firstError && result.error) firstError = result.error;
        cursors.current.set(result.channelId, null);
        continue;
      }
      for (const item of result.items) {
        if (!removedIds.current.has(item.id)) incoming.push(item);
      }
      missing += result.skipped;
      if (result.error) {
        failedChannels.push(result.channelId);
        if (!firstError) firstError = result.error;
      }
      if (!preserveExistingCursors || !cursors.current.has(result.channelId)) {
        cursors.current.set(result.channelId, result.next ?? null);
      }
    }

    const goneSet = new Set(goneChannels);
    const next = commitItems((current) => {
      const merged = mergeTimelineItems(current, incoming, mode, failedChannels);
      return goneSet.size > 0 ? merged.filter((item) => !goneSet.has(item.channelId)) : merged;
    });

    // Keep the synced index per channel so the gallery opens offline and
    // resumes pagination from the oldest cached cursor instead of page 1.
    for (const result of results) {
      if (result.channelGone) {
        scheduleCacheWrite(result.channelId, [], null);
        continue;
      }
      const cached = next
        .filter((item) => item.channelId === result.channelId)
        .slice(0, CACHE_LIMIT);
      scheduleCacheWrite(result.channelId, cached, cursors.current.get(result.channelId) ?? null);
    }
    setSkipped((current) => (mode === 'merge' ? current + missing : missing));
    setHasMore([...cursors.current.values()].some((cursor) => cursor !== null));
    if (firstError) setError(firstError);
    if (goneChannels.length > 0) onChannelsGone?.(goneChannels);
  }, [commitItems, onChannelsGone, scheduleCacheWrite]);

  useEffect(() => {
    const cameOnline = online && !wasOnline.current;
    const silent = silentNext.current;
    silentNext.current = false;
    wasOnline.current = online;
    if (!enabled || ids.length === 0) {
      const resetGen = generation.current + 1;
      generation.current = resetGen;
      lastKey.current = null;
      cursors.current = new Map();
      void Promise.resolve().then(() => {
        if (generation.current !== resetGen) return;
        commitItems(() => []);
        setSkipped(0);
        setLoading(false);
        setLoadingMore(false);
        setHasMore(false);
        setError(null);
      });
      return;
    }

    const current = generation.current + 1;
    generation.current = current;
    if (!silent) cursors.current = new Map();
    busy.current = true;
    // A reload keeps the grid on screen; only a different channel set starts
    // from an empty list. Clearing here made one refresh look like several.
    const channelChanged = lastKey.current !== key;

    // Paint the last known page immediately on a fresh open, then refresh.
    void (async () => {
      if (channelChanged) {
        removedIds.current = new Set();
        commitItems(() => []);
        setSkipped(0);
      }
      if (!silent) {
        setLoading(true);
        setLoadingMore(false);
        setHasMore(false);
        setError(null);
      }
      if (channelChanged) {
        const cached = await Promise.all(
          ids.map(async (id) => ({ id, data: await loadTimelineCache<MediaItem>(id) })),
        );
        if (generation.current !== current) return;
        const offline = cached
          .flatMap((entry) => entry.data.items)
          .sort((a, b) => b.takenAt - a.takenAt);
        for (const entry of cached) {
          if (entry.data.next !== undefined) {
            cursors.current.set(entry.id, entry.data.next);
          }
        }
        if (offline.length > 0) commitItems(() => offline);
        setHasMore([...cursors.current.values()].some((cursor) => cursor !== null));
      }
      // Mark the channel set as painted only after the cache read, so an
      // interrupted first read (Telegram connecting mid-load) still gets its
      // cache paint from the next run instead of being skipped.
      lastKey.current = key;

      // The gallery was already painted from disk while the socket opened.
      // Do not block that first frame on the network: schedule one silent
      // merge refresh shortly after, so new photos arrive without a loader and
      // without replacing the cached pages the user is looking at.
      if (cameOnline && itemsRef.current.length > 0) {
        busy.current = false;
        setLoading(false);
        // The cache is already on screen. After a short beat, refresh the
        // first page in the background and MERGE it, so reconnecting never
        // blanks the gallery or drops the older cached pages.
        if (silentTimer.current) clearTimeout(silentTimer.current);
        silentTimer.current = setTimeout(() => {
          silentTimer.current = null;
          if (generation.current !== current) return;
          silentNext.current = true;
          setSilentToken((value) => value + 1);
        }, 900);
        return;
      }

      // No socket yet: stop after the cached paint. The effect runs again when
      // `online` flips, so the refresh needs no timer or retry loop.
      if (!online) {
        busy.current = false;
        setLoading(false);
        return;
      }

      const results = await Promise.all(ids.map((id) => fetchPage(id)));
      if (generation.current !== current) return;
      // A normal reload replaces the first page (so deletions disappear). The
      // reconnect refresh merges, because it must not drop cached older pages
      // or rewind the oldest pagination cursor back to page 1.
      apply(results, silent ? 'merge' : 'replace', silent);
      busy.current = false;
      setLoading(false);
    })();
    // `ids` is derived from the sorted channel key, so the key is the real dep.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apply, enabled, fetchPage, key, online, reloadToken, silentToken]);

  const loadMore = useCallback(async () => {
    if (!enabled || !online || busy.current) return;
    let pending = [...cursors.current.entries()].filter(([, cursor]) => cursor !== null);
    if (pending.length === 0) return;

    const current = generation.current;
    busy.current = true;
    setLoadingMore(true);
    try {
      const existingIds = new Set(itemsRef.current.map((item) => item.id));
      const collected: PageResult[] = [];
      const MAX_EMPTY_HOPS = 4;

      for (let hop = 0; hop < MAX_EMPTY_HOPS && pending.length > 0; hop += 1) {
        const results = await Promise.all(
          pending.map(([channelId, cursor]) => fetchPage(channelId, cursor ?? undefined)),
        );
        if (generation.current !== current) return;
        collected.push(...results);

        let gainedNew = false;
        const nextPending: [string, TimelineOffset | null][] = [];
        for (const result of results) {
          if (result.channelGone || result.error) continue;
          for (const item of result.items) {
            if (!removedIds.current.has(item.id) && !existingIds.has(item.id)) {
              existingIds.add(item.id);
              gainedNew = true;
            }
          }
          if (result.next) nextPending.push([result.channelId, result.next]);
        }
        pending = nextPending;
        if (gainedNew) break;
      }

      if (generation.current !== current) return;
      if (collected.length > 0) apply(collected);
    } finally {
      busy.current = false;
      if (generation.current === current) setLoadingMore(false);
    }
  }, [apply, enabled, fetchPage, online]);

  // Several things ask for a refresh at once (vault keys, an upload, pull to
  // refresh). Coalescing them into one fetch stops the grid reloading twice.
  const reload = useCallback(async () => {
    if (reloadTimer.current) return;
    reloadTimer.current = setTimeout(() => {
      reloadTimer.current = null;
      setReloadToken((value) => value + 1);
    }, 60);
  }, []);

  useEffect(
    () => () => {
      if (reloadTimer.current) clearTimeout(reloadTimer.current);
      if (silentTimer.current) clearTimeout(silentTimer.current);
    },
    [],
  );

  const removeItems = useCallback((removing: readonly string[]) => {
    if (removing.length === 0) return;
    for (const id of removing) removedIds.current.add(id);
    const set = new Set(removing);
    const next = commitItems((current) => current.filter((item) => !set.has(item.id)));
    for (const id of ids) {
      scheduleCacheWrite(
        id,
        next.filter((item) => item.channelId === id).slice(0, CACHE_LIMIT),
        cursors.current.get(id) ?? null,
      );
    }
  }, [CACHE_LIMIT, commitItems, ids, scheduleCacheWrite]);

  const updateItems = useCallback((updates: readonly MediaItem[]) => {
    if (updates.length === 0) return;
    const byId = new Map(updates.map((item) => [item.id, item]));
    const next = commitItems((current) => current.map((item) => byId.get(item.id) ?? item));
    for (const id of ids) {
      scheduleCacheWrite(
        id,
        next.filter((item) => item.channelId === id).slice(0, CACHE_LIMIT),
        cursors.current.get(id) ?? null,
      );
    }
  }, [CACHE_LIMIT, commitItems, ids, scheduleCacheWrite]);

  const insertItems = useCallback(
    (incoming: readonly MediaItem[]) => {
      if (incoming.length === 0) return;
      const next = commitItems((current) => mergeTimelineItems(current, incoming, 'merge'));
      for (const id of ids) {
        scheduleCacheWrite(
          id,
          next.filter((item) => item.channelId === id).slice(0, CACHE_LIMIT),
          cursors.current.get(id) ?? null,
        );
      }
    },
    [CACHE_LIMIT, commitItems, ids, scheduleCacheWrite],
  );

  return useMemo(
    () => ({
      items,
      loading,
      loadingMore,
      error,
      hasMore,
      skipped,
      loadMore,
      reload,
      removeItems,
      updateItems,
      insertItems,
    }),
    [
      error,
      hasMore,
      insertItems,
      items,
      loadMore,
      loading,
      loadingMore,
      reload,
      removeItems,
      skipped,
      updateItems,
    ],
  );
}
