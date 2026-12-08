/**
 * Vault tab: edge-to-edge encrypted photo timeline with a pill search bar,
 * top-right vault/profile avatar switcher, and long-press multi-select.
 */
import {
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  memo,
  type JSX,
} from 'react';
import {
  ActivityIndicator,
  Alert,
  Animated,
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import { Image } from 'expo-image';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Feather from '@expo/vector-icons/Feather';
import { ChannelVaultBanner } from '../components/ChannelVaultBanner';
import { describeTelegramError } from '../lib/telegram/errors';
import { DateFilter } from '../components/DateFilter';
import { MediaViewer } from '../components/MediaViewer';
import { deleteMediaItems } from '../lib/media/deletion';
import type { DeleteProgress } from '../lib/media/deleteRunner';
import {
  getCachedThumbnailUri,
  loadOriginalFile,
  loadThumbnailUri,
  prefetchThumbnails,
  saveFileToDocuments,
} from '../lib/media/files';
import {
  buildRows,
  groupTimeline,
  humanDayLabel,
  monthLabel,
  GALLERY_GAP,
  type GalleryRow,
} from '../lib/media/grouping';
import type { MediaItem } from '../lib/media/types';
import { useGridZoom } from '../lib/media/useGridZoom';
import { useLibrary } from '../state/LibraryProvider';
import { useVault } from '../state/VaultProvider';
import { radius, space, useStyles, useTheme, type Palette } from '../theme';
import { Button, Notice, ProgressBar, Screen } from '../ui';

const MAX_SELECTED_FILES = 500;

const dayKeyOf = (timestamp: number): string => {
  const date = new Date(timestamp);
  return `d${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
};

const monthKeyOf = (timestamp: number): string => {
  const date = new Date(timestamp);
  return `m${date.getFullYear()}-${date.getMonth()}`;
};

const formatBytes = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
};

const duration = (seconds?: number): string => {
  if (!seconds || !Number.isFinite(seconds)) return '';
  const total = Math.max(0, Math.round(seconds));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
};

const describe = (failure: unknown): string => describeTelegramError(failure);

const initialOf = (name: string): string => name.trim().charAt(0).toUpperCase() || 'V';

const sharedShimmerPulse = new Animated.Value(0.35);
let shimmerSubscribers = 0;
let shimmerLoop: Animated.CompositeAnimation | null = null;

function ShimmerTile(): JSX.Element {
  const styles = useStyles(createStyles);

  useEffect(() => {
    shimmerSubscribers += 1;
    if (shimmerSubscribers === 1) {
      sharedShimmerPulse.setValue(0.35);
      shimmerLoop = Animated.loop(
        Animated.sequence([
          Animated.timing(sharedShimmerPulse, {
            toValue: 0.85,
            duration: 650,
            useNativeDriver: true,
          }),
          Animated.timing(sharedShimmerPulse, {
            toValue: 0.35,
            duration: 650,
            useNativeDriver: true,
          }),
        ]),
      );
      shimmerLoop.start();
    }
    return () => {
      shimmerSubscribers = Math.max(0, shimmerSubscribers - 1);
      if (shimmerSubscribers === 0 && shimmerLoop) {
        shimmerLoop.stop();
        shimmerLoop = null;
      }
    };
  }, []);

  return <Animated.View style={[styles.shimmer, { opacity: sharedShimmerPulse }]} />;
}

const MediaTile = memo(function MediaTile({
  item,
  width,
  height,
  selected,
  selecting,
  online,
  onOpen,
  onLongPress,
  onToggleSelect,
}: {
  item: MediaItem;
  width: number;
  height: number;
  selected: boolean;
  selecting: boolean;
  online: boolean;
  onOpen: (item: MediaItem) => void;
  onLongPress: (item: MediaItem) => void;
  onToggleSelect: (item: MediaItem) => void;
}): JSX.Element {
  const styles = useStyles(createStyles);
  const { palette } = useTheme();
  const [uri, setUri] = useState<string | null>(() => getCachedThumbnailUri(item));
  const [failed, setFailed] = useState(false);
  const longPressed = useRef(false);

  const [prevId, setPrevId] = useState(item.id);
  if (prevId !== item.id) {
    setPrevId(item.id);
    setUri(getCachedThumbnailUri(item));
    setFailed(false);
  }

  useEffect(() => {
    if (uri || !item.hasThumb) return;
    let alive = true;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    const attempt = (allowRetry: boolean): void => {
      void loadThumbnailUri(item)
        .then((next) => {
          if (!alive) return;
          if (next) {
            setUri(next);
            setFailed(false);
          } else {
            setFailed(true);
          }
        })
        .catch(() => {
          if (!alive) return;
          if (allowRetry && online) {
            retryTimer = setTimeout(() => attempt(false), 1500);
          } else {
            setFailed(true);
          }
        });
    };
    attempt(true);
    return () => {
      alive = false;
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [item, online, uri]);

  return (
    <Pressable
      style={({ pressed }) => [styles.tile, { width, height, opacity: pressed ? 0.85 : 1 }]}
      delayLongPress={450}
      onPressIn={() => {
        longPressed.current = false;
      }}
      onLongPress={() => {
        longPressed.current = true;
        onLongPress(item);
      }}
      onPress={() => {
        if (longPressed.current) {
          longPressed.current = false;
          return;
        }
        if (selecting) onToggleSelect(item);
        else onOpen(item);
      }}
      accessibilityRole="button"
      accessibilityLabel={`${item.kind} ${item.fileName}`}
      accessibilityState={{ selected }}
    >
      {uri ? (
        <Image
          source={{ uri }}
          recyclingKey={item.id}
          cachePolicy="memory-disk"
          contentFit="cover"
          allowDownscaling
          transition={0}
          style={styles.tileImage}
        />
      ) : item.hasThumb && !failed ? (
        <ShimmerTile />
      ) : (
        <View style={styles.tileFallback}>
          <Feather
            name={item.kind === 'file' ? 'file-text' : item.kind === 'video' ? 'film' : 'image'}
            size={20}
            color={palette.muted}
          />
        </View>
      )}

      {selected ? (
        <>
          <View style={styles.selectedRing} />
          <View style={styles.checkBadge}>
            <Feather name="check" size={13} color={palette.accentInk} />
          </View>
        </>
      ) : null}

      {item.kind === 'video' ? (
        <View style={styles.tileBadge}>
          <Feather name="play" size={10} color="#ffffff" />
          {item.duration ? <Text style={styles.tileBadgeText}>{duration(item.duration)}</Text> : null}
        </View>
      ) : null}
    </Pressable>
  );
});

function GroupCheck({
  label,
  state,
  onPress,
}: {
  label: string;
  state: { total: number; selected: number } | undefined;
  onPress: () => void;
}): JSX.Element {
  const styles = useStyles(createStyles);
  const { palette } = useTheme();
  if (!state || state.total === 0) return <View style={styles.checkButton} />;
  const all = state.selected === state.total;
  const some = state.selected > 0 && !all;
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityState={{ checked: all }}
      accessibilityLabel={`Select all photos from ${label}`}
      onPress={onPress}
      hitSlop={8}
      style={styles.checkButton}
    >
      <Feather
        name={all ? 'check-circle' : 'circle'}
        size={18}
        color={all || some ? palette.accent : palette.muted}
      />
    </Pressable>
  );
}

export const VaultScreen = memo(function VaultScreen(): JSX.Element {
  const { selectedChannels, channel, account, avatarUri, offline, retryConnection } = useVault();
  const { enabled, vaults, timeline, localLibrary, setPickerOpen } = useLibrary();
  const { palette } = useTheme();
  const styles = useStyles(createStyles);
  const insets = useSafeAreaInsets();
  const { width: windowWidth } = useWindowDimensions();

  const channelKey = selectedChannels.map((entry) => entry.id).join('|');
  const [query, setQuery] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState<string | null>(null);
  const [deleteProgress, setDeleteProgress] = useState<DeleteProgress | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [viewerId, setViewerId] = useState<string | null>(null);
  const deleteAbort = useRef<AbortController | null>(null);
  const prefetchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rowsRef = useRef<GalleryRow[]>([]);

  useEffect(() => {
    if (!note) return;
    const timer = setTimeout(() => setNote(null), 5000);
    return () => clearTimeout(timer);
  }, [note]);

  const [prevChannelKey, setPrevChannelKey] = useState(channelKey);
  if (prevChannelKey !== channelKey) {
    setPrevChannelKey(channelKey);
    setSelectedIds(new Set());
    setViewerId(null);
    setNote(null);
    setLocalError(null);
  }

  const selecting = selectedIds.size > 0;
  const items = timeline.items;
  const dateFilterActive = Boolean(dateFrom || dateTo);
  const filtering = query.trim().length > 0 || dateFilterActive;

  const deferredQuery = useDeferredValue(query);
  const deferredDateFrom = useDeferredValue(dateFrom);
  const deferredDateTo = useDeferredValue(dateTo);

  const visible = useMemo(() => {
    const needle = deferredQuery.trim().toLowerCase();
    const fromMs = deferredDateFrom ? new Date(`${deferredDateFrom}T00:00:00`).getTime() : null;
    const toMs = deferredDateTo ? new Date(`${deferredDateTo}T23:59:59.999`).getTime() : null;
    if (!needle && fromMs === null && toMs === null) return items;
    return items.filter((item) => {
      if (fromMs !== null && Number.isFinite(fromMs) && item.takenAt < fromMs) return false;
      if (toMs !== null && Number.isFinite(toMs) && item.takenAt > toMs) return false;
      if (!needle) return true;
      return `${item.fileName} ${item.caption ?? ''} ${item.channelTitle}`
        .toLowerCase()
        .includes(needle);
    });
  }, [deferredDateFrom, deferredDateTo, items, deferredQuery]);

  const rowWidth = Math.max(1, windowWidth);
  const [tileScale, setTileScale] = useState(1);
  const tileScaleRef = useRef(tileScale);
  const vaultListRef = useRef<FlatList<GalleryRow>>(null);
  const pendingZoom = useRef<{ settled: number; focalY: number; offset: number } | null>(null);

  const boundedTileScale = useCallback(
    (value: number): number => Math.min(2.2, Math.max(0.55, value)),
    [],
  );
  const snappedTileScale = useCallback(
    (value: number): number => Math.round(boundedTileScale(value) * 20) / 20,
    [boundedTileScale],
  );

  const vaultZoom = useGridZoom({
    minScale: 0.5,
    maxScale: 2.2,
    snap: (factor) => snappedTileScale(tileScaleRef.current * factor) / tileScaleRef.current,
    commit: (settled, anchor) => {
      const next = snappedTileScale(tileScaleRef.current * settled);
      pendingZoom.current = { settled, focalY: anchor.focalY, offset: anchor.offset };
      tileScaleRef.current = next;
      setTileScale(next);
    },
  });

  useLayoutEffect(() => {
    const pending = pendingZoom.current;
    if (!pending) return;
    pendingZoom.current = null;
    vaultZoom.reset();
    const next = (pending.offset + pending.focalY) * pending.settled - pending.focalY;
    if (Math.abs(next - pending.offset) > 2) {
      vaultListRef.current?.scrollToOffset({ offset: Math.max(0, next), animated: false });
    }
  });

  const baseRows = useMemo<GalleryRow[]>(
    () => buildRows(groupTimeline(visible), rowWidth, tileScale),
    [rowWidth, tileScale, visible],
  );

  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());

  const rows = useMemo<GalleryRow[]>(() => {
    if (collapsed.size === 0) return baseRows;
    const out: GalleryRow[] = [];
    let monthClosed = false;
    for (const row of baseRows) {
      if (row.kind === 'month') {
        monthClosed = collapsed.has(monthKeyOf(row.takenAt));
        out.push(row);
        continue;
      }
      if (monthClosed) continue;
      if (row.kind === 'day') {
        out.push(row);
        continue;
      }
      const at = row.boxes[0]?.item.takenAt;
      if (at !== undefined && collapsed.has(dayKeyOf(at))) continue;
      out.push(row);
    }
    return out;
  }, [baseRows, collapsed]);

  useEffect(() => {
    rowsRef.current = rows;
  }, [rows]);

  const toggleCollapsed = useCallback((key: string) => {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const groupSelection = useMemo(() => {
    const days = new Map<string, { total: number; selected: number }>();
    const months = new Map<string, { total: number; selected: number }>();
    for (const item of visible) {
      const day = dayKeyOf(item.takenAt);
      const month = monthKeyOf(item.takenAt);
      const dayEntry = days.get(day) ?? { total: 0, selected: 0 };
      const monthEntry = months.get(month) ?? { total: 0, selected: 0 };
      dayEntry.total += 1;
      monthEntry.total += 1;
      if (selectedIds.has(item.id)) {
        dayEntry.selected += 1;
        monthEntry.selected += 1;
      }
      days.set(day, dayEntry);
      months.set(month, monthEntry);
    }
    return { days, months };
  }, [selectedIds, visible]);

  const viewerIndex = useMemo(
    () => (viewerId ? visible.findIndex((item) => item.id === viewerId) : -1),
    [viewerId, visible],
  );

  const [prevViewerMissing, setPrevViewerMissing] = useState(false);
  const viewerMissing = Boolean(viewerId && viewerIndex === -1);
  if (prevViewerMissing !== viewerMissing) {
    setPrevViewerMissing(viewerMissing);
    if (viewerMissing) setViewerId(null);
  }

  const selectedItems = useMemo(
    () => visible.filter((item) => selectedIds.has(item.id)),
    [selectedIds, visible],
  );
  const selectedBytes = useMemo(
    () => selectedItems.reduce((sum, item) => sum + item.size, 0),
    [selectedItems],
  );

  const [viewabilityConfig] = useState(() => ({ itemVisiblePercentThreshold: 10 }));
  const [onViewableItemsChanged] = useState(
    () =>
      ({ viewableItems }: { viewableItems: { item: GalleryRow }[] }) => {
        if (prefetchTimer.current) clearTimeout(prefetchTimer.current);
        prefetchTimer.current = setTimeout(() => {
          const list = rowsRef.current;
          if (list.length === 0) return;
          let first = list.length;
          let last = -1;
          const visibleKeys = new Set(viewableItems.map((entry) => entry.item.key));
          for (let index = 0; index < list.length; index += 1) {
            const row = list[index];
            if (row && visibleKeys.has(row.key)) {
              if (index < first) first = index;
              if (index > last) last = index;
            }
          }
          if (last < first) return;
          const from = Math.max(0, first - 4);
          const to = Math.min(list.length - 1, last + 8);
          const upcoming: MediaItem[] = [];
          for (let index = from; index <= to; index += 1) {
            const row = list[index];
            if (row?.kind === 'items') {
              for (const box of row.boxes) upcoming.push(box.item);
            }
          }
          if (upcoming.length > 0) prefetchThumbnails(upcoming);
        }, 150);
      },
  );

  useEffect(
    () => () => {
      if (prefetchTimer.current) clearTimeout(prefetchTimer.current);
    },
    [],
  );

  const clearSelection = useCallback(() => setSelectedIds(new Set()), []);

  const toggleSelected = useCallback((item: MediaItem) => {
    setLocalError(null);
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(item.id)) next.delete(item.id);
      else if (next.size < MAX_SELECTED_FILES) next.add(item.id);
      else setLocalError(`Select up to ${MAX_SELECTED_FILES} items at a time.`);
      return next;
    });
  }, []);

  const startSelection = useCallback((item: MediaItem) => {
    setLocalError(null);
    setSelectedIds((current) => {
      if (current.has(item.id)) return current;
      if (current.size >= MAX_SELECTED_FILES) return current;
      const next = new Set(current);
      next.add(item.id);
      return next;
    });
  }, []);

  const allVisibleSelected =
    visible.length > 0 && visible.slice(0, MAX_SELECTED_FILES).every((item) => selectedIds.has(item.id));

  const toggleAllVisible = useCallback(() => {
    if (allVisibleSelected) {
      clearSelection();
      return;
    }
    setLocalError(null);
    setSelectedIds(new Set(visible.slice(0, MAX_SELECTED_FILES).map((item) => item.id)));
  }, [allVisibleSelected, clearSelection, visible]);

  const toggleGroupSelection = useCallback(
    (takenAt: number, scope: 'day' | 'month') => {
      const keyOf = scope === 'day' ? dayKeyOf : monthKeyOf;
      const key = keyOf(takenAt);
      const ids = visible.filter((item) => keyOf(item.takenAt) === key).map((item) => item.id);
      if (ids.length === 0) return;
      setLocalError(null);
      setSelectedIds((current) => {
        const next = new Set(current);
        if (ids.every((id) => next.has(id))) {
          for (const id of ids) next.delete(id);
          return next;
        }
        for (const id of ids) {
          if (next.size >= MAX_SELECTED_FILES) break;
          next.add(id);
        }
        return next;
      });
    },
    [visible],
  );

  const removeItems = useCallback(
    async (
      entries: readonly MediaItem[],
      options: {
        onProgress?: (progress: DeleteProgress) => void;
        signal?: AbortSignal;
      } = {},
    ): Promise<boolean> => {
      if (entries.length === 0) return false;
      const result = await deleteMediaItems(entries, items, options);
      if (result.cancelled) {
        setNote('Deletion cancelled — nothing was removed.');
        return false;
      }
      timeline.removeItems(result.removeIds);
      timeline.updateItems(result.updatedItems);
      localLibrary.markUnuploaded(entries);
      localLibrary.refresh();
      if (items.length - result.removeIds.length < 20 && timeline.hasMore) {
        void timeline.loadMore();
      }
      setNote(
        `Deleted ${result.removeIds.length} item${result.removeIds.length === 1 ? '' : 's'} from the channel.`,
      );
      return true;
    },
    [items, localLibrary, timeline],
  );

  const confirmDelete = useCallback(() => {
    if (selectedItems.length === 0 || bulkBusy) return;
    Alert.alert(
      `Delete ${selectedItems.length} item${selectedItems.length === 1 ? '' : 's'}?`,
      'They are removed from the channel for everyone and cannot be restored.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: () => {
            const controller = new AbortController();
            deleteAbort.current = controller;
            setLocalError(null);
            setBulkBusy(`Deleting ${selectedItems.length}…`);
            setDeleteProgress({
              phase: 'preparing',
              done: 0,
              total: selectedItems.length,
              canCancel: true,
            });
            void removeItems(selectedItems, {
              signal: controller.signal,
              onProgress: setDeleteProgress,
            })
              .then((completed) => {
                if (completed) clearSelection();
              })
              .catch((failure: unknown) => setLocalError(describe(failure)))
              .finally(() => {
                deleteAbort.current = null;
                setDeleteProgress(null);
                setBulkBusy(null);
              });
          },
        },
      ],
    );
  }, [bulkBusy, clearSelection, removeItems, selectedItems]);

  const downloadSelected = useCallback(async () => {
    if (selectedItems.length === 0 || bulkBusy) return;
    setLocalError(null);
    setBulkBusy(`Downloading 1 of ${selectedItems.length}…`);
    try {
      let usedPublic = false;
      for (let index = 0; index < selectedItems.length; index += 1) {
        const entry = selectedItems[index];
        if (!entry) continue;
        setBulkBusy(`Downloading ${index + 1} of ${selectedItems.length}…`);
        const file = await loadOriginalFile(entry);
        const saved = await saveFileToDocuments(file.uri, entry.fileName, entry.mimeType);
        usedPublic = saved.publicFolder;
      }
      setNote(
        usedPublic
          ? `Saved ${selectedItems.length} file${selectedItems.length === 1 ? '' : 's'} to Downloads/PicPocket.`
          : `Saved ${selectedItems.length} file${selectedItems.length === 1 ? '' : 's'} in app storage (rebuild APK for Downloads/PicPocket).`,
      );
      clearSelection();
    } catch (failure) {
      setLocalError(describe(failure));
    } finally {
      setBulkBusy(null);
    }
  }, [bulkBusy, clearSelection, selectedItems]);

  const openViewer = useCallback((item: MediaItem) => setViewerId(item.id), []);
  const error = localError ?? timeline.error;

  const vaultName =
    selectedChannels.length > 1
      ? `${selectedChannels.length} vaults`
      : (channel?.title ?? account?.displayName ?? 'Vault');
  const avatarLetter = initialOf(vaultName);
  const syncing =
    !offline &&
    (account === null || timeline.loading || (vaults.states.size > 0 && !vaults.settled));

  const {
    hostRef: vaultZoomHostRef,
    style: vaultZoomStyle,
    onLayout: vaultZoomOnLayout,
    panHandlers: vaultZoomPanHandlers,
    zooming: vaultZooming,
    onScroll: vaultZoomOnScroll,
  } = vaultZoom;

  return (
    <Screen style={styles.screen}>
      <View style={[styles.topBar, { paddingTop: insets.top + 8 }]}>
        <View style={styles.searchPill}>
          <Feather name="search" size={16} color={palette.muted} />
          <TextInput
            style={styles.searchInput}
            value={query}
            onChangeText={setQuery}
            placeholder="Search your photos"
            placeholderTextColor={palette.muted}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="search"
          />
          {query ? (
            <Pressable
              accessibilityLabel="Clear search"
              hitSlop={8}
              onPress={() => setQuery('')}
            >
              <Feather name="x" size={16} color={palette.muted} />
            </Pressable>
          ) : null}
          <DateFilter
            from={dateFrom}
            to={dateTo}
            onChange={(from, to) => {
              setDateFrom(from);
              setDateTo(to);
              clearSelection();
            }}
          />
        </View>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Switch vault (${vaultName})`}
          onPress={() => setPickerOpen(true)}
          style={({ pressed }) => [styles.avatarButton, pressed && { opacity: 0.7 }]}
        >
          {avatarUri ? (
            <Image source={{ uri: avatarUri }} style={styles.avatarImage} />
          ) : (
            <Text style={styles.avatarText}>{avatarLetter}</Text>
          )}
          {syncing ? <View style={styles.syncDot} /> : null}
        </Pressable>
      </View>

      <Animated.View
        ref={vaultZoomHostRef}
        style={[styles.listFill, vaultZoomStyle]}
        onLayout={vaultZoomOnLayout}
        {...vaultZoomPanHandlers}
      >
        <FlatList
          ref={vaultListRef}
          data={rows}
          keyExtractor={(row) => row.key}
          style={styles.listFill}
          contentContainerStyle={styles.list}
          extraData={`${selectedIds.size}:${account !== null ? 1 : 0}`}
          initialNumToRender={12}
          maxToRenderPerBatch={10}
          updateCellsBatchingPeriod={16}
          windowSize={11}
          scrollEnabled={!vaultZooming}
          onScroll={vaultZoomOnScroll}
          scrollEventThrottle={16}
          viewabilityConfig={viewabilityConfig}
          onViewableItemsChanged={onViewableItemsChanged}
          onEndReachedThreshold={0.4}
          onEndReached={() => {
            if (!timeline.loadingMore && timeline.hasMore) void timeline.loadMore();
          }}
          ListHeaderComponent={
            offline ||
            error ||
            note ||
            vaults.lockedIds.length > 0 ||
            (vaults.settled && timeline.skipped > 0) ? (
              <View style={styles.header}>
                {offline ? (
                  <>
                    <Notice tone="info">
                      You are offline. Showing saved photos — reconnecting automatically.
                    </Notice>
                    <View style={styles.offlineRetry}>
                      <Button
                        label="Reconnect now"
                        variant="secondary"
                        small
                        onPress={() => void retryConnection()}
                      />
                    </View>
                  </>
                ) : null}
                {error ? <Notice tone="error">{error}</Notice> : null}
                {note ? <Notice tone="success">{note}</Notice> : null}

                <ChannelVaultBanner
                  channels={vaults.lockedIds.map((id) => ({
                    id,
                    title: selectedChannels.find((entry) => entry.id === id)?.title ?? 'Channel',
                  }))}
                  candidates={selectedChannels.map((entry) => ({ id: entry.id, title: entry.title }))}
                  settled={vaults.settled}
                  skipped={timeline.skipped}
                  error={vaults.error}
                  onUnlock={vaults.unlock}
                />
              </View>
            ) : undefined
          }
          renderItem={({ item: row }) => {
            if (row.kind === 'month') {
              return (
                <View style={styles.monthRow}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`${monthLabel(row.takenAt)}, ${collapsed.has(monthKeyOf(row.takenAt)) ? 'collapsed' : 'expanded'}`}
                    onPress={() => toggleCollapsed(monthKeyOf(row.takenAt))}
                    hitSlop={6}
                    style={styles.groupToggle}
                  >
                    <Text style={styles.monthLabel}>{monthLabel(row.takenAt)}</Text>
                    <Feather
                      name={collapsed.has(monthKeyOf(row.takenAt)) ? 'chevron-right' : 'chevron-down'}
                      size={15}
                      color={palette.muted}
                    />
                  </Pressable>
                  <View style={styles.groupSpacer} />
                  {selecting ? (
                    <GroupCheck
                      label={monthLabel(row.takenAt)}
                      state={groupSelection.months.get(monthKeyOf(row.takenAt))}
                      onPress={() => toggleGroupSelection(row.takenAt, 'month')}
                    />
                  ) : null}
                </View>
              );
            }
            if (row.kind === 'day') {
              return (
                <View style={styles.dayRow}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`${humanDayLabel(row.takenAt)}, ${collapsed.has(dayKeyOf(row.takenAt)) ? 'collapsed' : 'expanded'}`}
                    onPress={() => toggleCollapsed(dayKeyOf(row.takenAt))}
                    hitSlop={6}
                    style={styles.groupToggle}
                  >
                    <Text style={styles.dayLabel}>{humanDayLabel(row.takenAt)}</Text>
                  </Pressable>
                  <View style={styles.groupSpacer} />
                  {selecting ? (
                    <GroupCheck
                      label={humanDayLabel(row.takenAt)}
                      state={groupSelection.days.get(dayKeyOf(row.takenAt))}
                      onPress={() => toggleGroupSelection(row.takenAt, 'day')}
                    />
                  ) : null}
                </View>
              );
            }
            return (
              <View style={[styles.tileRow, { height: row.height }]}>
                {row.boxes.map((box, boxIndex) => (
                  <View
                    key={box.item.id}
                    style={{
                      width: box.width,
                      height: row.height,
                      marginRight: boxIndex === row.boxes.length - 1 ? 0 : GALLERY_GAP,
                    }}
                  >
                    <MediaTile
                      item={box.item}
                      width={box.width}
                      height={row.height}
                      selected={selectedIds.has(box.item.id)}
                      selecting={selecting}
                      online={account !== null}
                      onOpen={openViewer}
                      onLongPress={startSelection}
                      onToggleSelect={toggleSelected}
                    />
                  </View>
                ))}
              </View>
            );
          }}
          ListEmptyComponent={
            timeline.loading || (account === null && enabled && items.length === 0) ? (
              <View style={styles.center}>
                <ActivityIndicator color={palette.accent} />
                <Text style={styles.empty}>
                  {offline
                    ? 'You are offline. Photos you have opened before will appear here.'
                    : account === null
                      ? 'Connecting to Telegram…'
                      : 'Reading the channel…'}
                </Text>
              </View>
            ) : (
              <View style={styles.center}>
                <Feather
                  name={!enabled ? 'folder' : filtering ? 'search' : 'image'}
                  size={24}
                  color={palette.muted}
                />
                <Text style={styles.empty}>
                  {!enabled
                    ? 'Choose your vault channel to see your encrypted photos here.'
                    : filtering
                      ? 'No item matches your search and date filters.'
                      : timeline.skipped > 0
                        ? 'These photos use a different passphrase. Unlock them above.'
                        : 'This vault is empty. Switch to On Phone to back up folders.'}
                </Text>
                {filtering ? (
                  <Button
                    label="Clear filters"
                    variant="secondary"
                    small
                    onPress={() => {
                      setQuery('');
                      setDateFrom('');
                      setDateTo('');
                    }}
                  />
                ) : !enabled ? (
                  <Button
                    label="Select channel"
                    variant="secondary"
                    small
                    onPress={() => setPickerOpen(true)}
                  />
                ) : null}
              </View>
            )
          }
          ListFooterComponent={
            <View style={styles.footer}>
              {timeline.loadingMore ? <ActivityIndicator color={palette.accent} /> : null}
              {!timeline.loadingMore && timeline.hasMore && items.length > 0 ? (
                <Button
                  label="Load older"
                  variant="secondary"
                  small
                  onPress={() => void timeline.loadMore()}
                />
              ) : null}
              {!timeline.hasMore && items.length > 0 ? (
                <Text style={styles.endText}>That is the whole channel.</Text>
              ) : null}
            </View>
          }
        />
      </Animated.View>

      {selecting ? (
        deleteProgress ? (
          <View style={styles.bulkBar}>
            <View style={styles.bulkProgress}>
              <ProgressBar
                fraction={deleteProgress.done / Math.max(1, deleteProgress.total)}
                label={
                  deleteProgress.phase === 'preparing'
                    ? `Checking ${deleteProgress.done} of ${deleteProgress.total}…`
                    : `Deleting ${deleteProgress.done} of ${deleteProgress.total}…`
                }
              />
              <Text style={styles.bulkHint}>
                {deleteProgress.canCancel
                  ? 'Cancel now and nothing is removed.'
                  : 'Deleting — this part cannot be undone.'}
              </Text>
            </View>
            {deleteProgress.canCancel ? (
              <Button
                label="Cancel"
                variant="secondary"
                small
                onPress={() => deleteAbort.current?.abort()}
              />
            ) : null}
          </View>
        ) : (
          <View style={styles.bulkBar}>
            <Pressable
              accessibilityLabel="Cancel selection"
              onPress={clearSelection}
              style={styles.bulkClose}
            >
              <Feather name="x" size={17} color={palette.muted} />
            </Pressable>
            <Text style={styles.bulkText} numberOfLines={1}>
              {bulkBusy ?? `${selectedItems.length} selected · ${formatBytes(selectedBytes)}`}
            </Text>
            <Button
              label={allVisibleSelected ? 'None' : 'All'}
              variant="secondary"
              small
              disabled={bulkBusy !== null}
              onPress={toggleAllVisible}
            />
            <Button
              label="Download"
              variant="secondary"
              small
              disabled={bulkBusy !== null}
              onPress={() => void downloadSelected()}
            />
            <Button
              label="Delete"
              variant="danger"
              small
              disabled={bulkBusy !== null}
              onPress={confirmDelete}
            />
          </View>
        )
      ) : null}

      {viewerId !== null && viewerIndex >= 0 ? (
        <MediaViewer
          items={visible}
          index={viewerIndex}
          onIndexChange={(next) => setViewerId(visible[next]?.id ?? null)}
          onClose={() => setViewerId(null)}
          onDelete={async (item) => {
            await removeItems([item]);
          }}
        />
      ) : null}
    </Screen>
  );
});

const createStyles = (colors: Palette) =>
  StyleSheet.create({
    screen: { padding: 0 },
    topBar: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      paddingHorizontal: 14,
      paddingBottom: 10,
      backgroundColor: colors.bg,
    },
    searchPill: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      height: 44,
      paddingHorizontal: 14,
      borderRadius: 999,
      backgroundColor: colors.surface,
    },
    searchInput: {
      flex: 1,
      fontSize: 15,
      color: colors.ink,
      paddingVertical: 0,
    },
    avatarButton: {
      width: 38,
      height: 38,
      borderRadius: 19,
      overflow: 'hidden',
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.surface,
    },
    avatarImage: {
      width: 38,
      height: 38,
    },
    avatarText: {
      fontSize: 14,
      fontWeight: '500',
      color: colors.ink,
    },
    syncDot: {
      position: 'absolute',
      right: 1,
      bottom: 1,
      width: 8,
      height: 8,
      borderRadius: 4,
      backgroundColor: colors.accent,
      borderWidth: 1.5,
      borderColor: colors.bg,
    },
    listFill: { flex: 1 },
    list: { paddingBottom: 104 },
    header: { gap: space(2.5), paddingHorizontal: 16, paddingTop: space(2), paddingBottom: space(2) },
    offlineRetry: { alignItems: 'flex-start' },
    monthRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      paddingHorizontal: 16,
      paddingTop: 22,
      paddingBottom: 8,
    },
    groupToggle: { flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1 },
    groupSpacer: { flex: 1 },
    checkButton: {
      width: 32,
      height: 32,
      alignItems: 'center',
      justifyContent: 'center',
    },
    monthLabel: { fontSize: 17, fontWeight: '500', color: colors.ink },
    dayRow: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: 16,
      paddingTop: 10,
      paddingBottom: 6,
    },
    dayLabel: {
      fontSize: 11,
      fontWeight: '500',
      color: colors.muted,
      textTransform: 'uppercase',
      letterSpacing: 0.7,
    },
    tileRow: { flexDirection: 'row', alignItems: 'flex-start', marginBottom: GALLERY_GAP },
    tile: {
      borderRadius: 1,
      overflow: 'hidden',
      backgroundColor: colors.surface,
    },
    tileImage: { width: '100%', height: '100%' },
    shimmer: { flex: 1, backgroundColor: 'rgba(255, 255, 255, 0.08)' },
    tileFallback: { flex: 1, alignItems: 'center', justifyContent: 'center' },
    selectedRing: {
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      borderRadius: 1,
      borderWidth: 2,
      borderColor: colors.accent,
    },
    checkBadge: {
      position: 'absolute',
      left: 6,
      top: 6,
      width: 22,
      height: 22,
      borderRadius: 11,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.accent,
    },
    tileBadge: {
      position: 'absolute',
      right: 6,
      bottom: 6,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 3,
      backgroundColor: 'rgba(0,0,0,0.55)',
      paddingHorizontal: 5,
      paddingVertical: 2,
      borderRadius: radius.pill,
    },
    tileBadgeText: { color: '#ffffff', fontSize: 9, fontWeight: '600' },
    center: { alignItems: 'center', gap: space(3), paddingVertical: space(12), paddingHorizontal: 24 },
    empty: { fontSize: 13, color: colors.muted, textAlign: 'center', lineHeight: 19 },
    footer: { alignItems: 'center', justifyContent: 'center', height: 68 },
    endText: { fontSize: 11, color: colors.muted },
    bulkBar: {
      position: 'absolute',
      left: space(3),
      right: space(3),
      bottom: 84,
      flexDirection: 'row',
      alignItems: 'center',
      gap: space(2),
      padding: space(2.5),
      borderRadius: radius.md,
      backgroundColor: colors.surface,
    },
    bulkClose: {
      width: 34,
      height: 34,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: radius.pill,
    },
    bulkText: { flex: 1, fontSize: 12, fontWeight: '500', color: colors.ink },
    bulkProgress: { flex: 1 },
    bulkHint: { marginTop: space(1.5), fontSize: 10, color: colors.muted },
  });
