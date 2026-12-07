/**
 * The channel timeline as a hook: pages from every selected channel, merged
 * newest first, with the skipped count for items sealed by another vault.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { mergeTimelineItems, type MergeMode } from '../lib/media/merge';
import { fetchTimelinePage } from '../lib/media/timeline';
import type { MediaItem } from '../lib/media/types';
import { loadTimelineCache, saveTimelineCache } from '../lib/db';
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
}

const describe = (failure: unknown): string =>
  failure instanceof Error && failure.message ? failure.message : 'Could not read this channel.';

export function usePhotoTimeline(options: {
  readonly channelIds: readonly string[];
  readonly enabled: boolean;
  /** False while Telegram is still connecting: paint cache, skip the network. */
  readonly online: boolean;
}): PhotoTimelineApi {
  const { channelIds, enabled, online } = options;
  const key = useMemo(() => [...channelIds].sort().join('|'), [channelIds]);
  const ids = useMemo(() => (key.length === 0 ? [] : key.split('|')), [key]);

  const [items, setItems] = useState<MediaItem[]>([]);
  /** Mirrors `items` so a page can be cached without another state read. */
  const itemsRef = useRef<MediaItem[]>([]);
  /** How many items per channel are kept for an offline first paint. */
  const CACHE_LIMIT = 300;

  const commitItems = useCallback((updater: (current: MediaItem[]) => MediaItem[]): MediaItem[] => {
    const next = updater(itemsRef.current);
    itemsRef.current = next;
    setItems(next);
    return next;
  }, []);
  /**
   * Caching a page means `JSON.stringify` of a few hundred items plus a SQLite
   * write. Running that inside the fetch handler stalls the frame that paints
   * the new grid, so it is queued behind the current interaction instead.
   */
  const scheduleCacheWrite = useCallback(
    (channelId: string, cached: readonly MediaItem[]): void => {
      setTimeout(() => {
        void saveTimelineCache(channelId, cached).catch(() => undefined);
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

  const fetchPage = useCallback(
    async (channelId: string, cursor?: TimelineOffset): Promise<PageResult> => {
      try {
        const page = await fetchTimelinePage(channelId, cursor);
        return { channelId, items: page.items, skipped: page.skipped, ...(page.next ? { next: page.next } : {}) };
      } catch (failure) {
        return { channelId, items: [], skipped: 0, error: describe(failure) };
      }
    },
    [],
  );

  const apply = useCallback((results: readonly PageResult[], mode: MergeMode = 'merge') => {
    const incoming: MediaItem[] = [];
    const failedChannels: string[] = [];
    let firstError: string | null = null;
    let missing = 0;

    for (const result of results) {
      for (const item of result.items) {
        if (!removedIds.current.has(item.id)) incoming.push(item);
      }
      missing += result.skipped;
      if (result.error) {
        failedChannels.push(result.channelId);
        if (!firstError) firstError = result.error;
      }
      cursors.current.set(result.channelId, result.next ?? null);
    }

    const next = commitItems((current) =>
      mergeTimelineItems(current, incoming, mode, failedChannels),
    );

    // Keep the newest page per channel so the gallery opens offline.
    for (const result of results) {
      const cached = next
        .filter((item) => item.channelId === result.channelId)
        .slice(0, CACHE_LIMIT);
      scheduleCacheWrite(result.channelId, cached);
    }
    setSkipped((current) => (mode === 'merge' ? current + missing : missing));
    setHasMore([...cursors.current.values()].some((cursor) => cursor !== null));
    if (firstError) setError(firstError);
  }, [commitItems, scheduleCacheWrite]);

  useEffect(() => {
    const cameOnline = online && !wasOnline.current;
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
    cursors.current = new Map();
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
      setLoading(true);
      setLoadingMore(false);
      setHasMore(false);
      setError(null);
      if (channelChanged) {
        const cached = await Promise.all(
          ids.map(async (id) => ({ id, items: await loadTimelineCache<MediaItem>(id) })),
        );
        if (generation.current !== current) return;
        const offline = cached
          .flatMap((entry) => entry.items)
          .sort((a, b) => b.takenAt - a.takenAt);
        if (offline.length > 0) commitItems(() => offline);
      }
      // Mark the channel set as painted only after the cache read, so an
      // interrupted first read (Telegram connecting mid-load) still gets its
      // cache paint from the next run instead of being skipped.
      lastKey.current = key;

      // The gallery was already painted from disk while the socket opened.
      // Do not hit the network just because Telegram came up; the silent
      // periodic/foreground refresh fetches new pages without replacing the
      // cached view the user is looking at.
      if (cameOnline && itemsRef.current.length > 0) {
        busy.current = false;
        setLoading(false);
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
      // Replace, not merge: anything Telegram no longer returns was deleted.
      apply(results, 'replace');
      busy.current = false;
      setLoading(false);
    })();
    // `ids` is derived from the sorted channel key, so the key is the real dep.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apply, enabled, fetchPage, key, online, reloadToken]);

  const loadMore = useCallback(async () => {
    if (!enabled || !online || busy.current) return;
    const pending = [...cursors.current.entries()].filter(([, cursor]) => cursor !== null);
    if (pending.length === 0) return;

    const current = generation.current;
    busy.current = true;
    setLoadingMore(true);
    try {
      const results = await Promise.all(
        pending.map(([channelId, cursor]) => fetchPage(channelId, cursor ?? undefined)),
      );
      if (generation.current !== current) return;
      apply(results);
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
    },
    [],
  );

  const removeItems = useCallback((removing: readonly string[]) => {
    if (removing.length === 0) return;
    for (const id of removing) removedIds.current.add(id);
    const set = new Set(removing);
    const next = commitItems((current) => current.filter((item) => !set.has(item.id)));
    for (const id of ids) {
      scheduleCacheWrite(id, next.filter((item) => item.channelId === id).slice(0, CACHE_LIMIT));
    }
  }, [CACHE_LIMIT, commitItems, ids, scheduleCacheWrite]);

  const updateItems = useCallback((updates: readonly MediaItem[]) => {
    if (updates.length === 0) return;
    const byId = new Map(updates.map((item) => [item.id, item]));
    const next = commitItems((current) => current.map((item) => byId.get(item.id) ?? item));
    for (const id of ids) {
      scheduleCacheWrite(id, next.filter((item) => item.channelId === id).slice(0, CACHE_LIMIT));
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
