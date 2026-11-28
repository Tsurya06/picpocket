/**
 * The channel timeline as a hook: pages from every selected channel, merged
 * newest first, with the skipped count for items sealed by another vault.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { fetchTimelinePage } from '../lib/media/timeline';
import type { MediaItem } from '../lib/media/types';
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
}): PhotoTimelineApi {
  const { channelIds, enabled } = options;
  const key = useMemo(() => [...channelIds].sort().join('|'), [channelIds]);
  const ids = useMemo(() => (key.length === 0 ? [] : key.split('|')), [key]);

  const [items, setItems] = useState<MediaItem[]>([]);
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

  const apply = useCallback((results: readonly PageResult[]) => {
    const incoming: MediaItem[] = [];
    let firstError: string | null = null;
    let missing = 0;

    for (const result of results) {
      incoming.push(...result.items);
      missing += result.skipped;
      if (result.error && !firstError) firstError = result.error;
      cursors.current.set(result.channelId, result.next ?? null);
    }

    setItems((current) => {
      const merged = new Map(current.map((item) => [item.id, item]));
      for (const item of incoming) merged.set(item.id, item);
      return [...merged.values()].sort((a, b) => b.takenAt - a.takenAt);
    });
    setSkipped((current) => current + missing);
    setHasMore([...cursors.current.values()].some((cursor) => cursor !== null));
    if (firstError) setError(firstError);
  }, []);

  useEffect(() => {
    if (!enabled || ids.length === 0) {
      generation.current += 1;
      cursors.current = new Map();
      setItems([]);
      setSkipped(0);
      setLoading(false);
      setLoadingMore(false);
      setHasMore(false);
      setError(null);
      return;
    }

    const current = generation.current + 1;
    generation.current = current;
    cursors.current = new Map();
    busy.current = true;
    setItems([]);
    setSkipped(0);
    setLoading(true);
    setLoadingMore(false);
    setHasMore(false);
    setError(null);

    void (async () => {
      const results = await Promise.all(ids.map((id) => fetchPage(id)));
      if (generation.current !== current) return;
      apply(results);
      busy.current = false;
      setLoading(false);
    })();
    // `ids` is derived from the sorted channel key, so the key is the real dep.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apply, enabled, fetchPage, key, reloadToken]);

  const loadMore = useCallback(async () => {
    if (!enabled || busy.current) return;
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
  }, [apply, enabled, fetchPage]);

  const reload = useCallback(async () => {
    setReloadToken((value) => value + 1);
  }, []);

  const removeItems = useCallback((removing: readonly string[]) => {
    if (removing.length === 0) return;
    const set = new Set(removing);
    setItems((current) => current.filter((item) => !set.has(item.id)));
  }, []);

  const updateItems = useCallback((updates: readonly MediaItem[]) => {
    if (updates.length === 0) return;
    const byId = new Map(updates.map((item) => [item.id, item]));
    setItems((current) => current.map((item) => byId.get(item.id) ?? item));
  }, []);

  return {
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
  };
}
