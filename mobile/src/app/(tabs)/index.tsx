/**
 * Photos tab: the channel timeline, decrypted on the phone, with upload.
 * Mirrors the web gallery: search in the top bar, month/day sections with a
 * justified grid, date filter, encrypted or direct uploads, multi-select with
 * bulk download/delete, background refresh, and the channel passphrase banner.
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
  type ComponentRef,
  type JSX,
} from 'react';
import {
  ActivityIndicator,
  Alert,
  Animated,
  AppState,
  FlatList,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { useRouter } from 'expo-router';
import Feather from '@expo/vector-icons/Feather';
import { useVault } from '../../state/VaultProvider';
import { useChannelVaults } from '../../hooks/useChannelVaults';
import { usePhotoTimeline } from '../../hooks/usePhotoTimeline';
import { ChannelVaultBanner } from '../../components/ChannelVaultBanner';
import { ChannelPickerModal } from '../../components/ChannelPickerModal';
import { DateFilter } from '../../components/DateFilter';
import { FolderSyncCard } from '../../components/FolderSyncCard';
import { LocalPhotosGrid } from '../../components/LocalPhotosGrid';
import { LocalPhotoPreview } from '../../components/LocalPhotoPreview';
import { useFolderSync } from '../../lib/folders/useFolderSync';
import { useLocalLibrary } from '../../lib/folders/useLocalLibrary';
import { TopBar } from '../../components/TopBar';
import { deleteMediaItems } from '../../lib/media/deletion';
import type { DeleteProgress } from '../../lib/media/deleteRunner';
import {
  loadOriginalFile,
  loadThumbnailUri,
  prefetchThumbnails,
  saveFileToDocuments,
} from '../../lib/media/files';
import { pickMedia, uploadAssets, type UploadProgress } from '../../lib/media/upload';
import {
  buildRows,
  groupTimeline,
  humanDayLabel,
  monthLabel,
  GALLERY_GAP,
  type GalleryRow,
} from '../../lib/media/grouping';
import type { MediaItem } from '../../lib/media/types';
import type { FolderUploaded } from '../../lib/folders/types';
import { MediaViewer } from '../../components/MediaViewer';
import { optimisticMediaItem } from '../../lib/media/optimistic';
import { useGridZoom } from '../../lib/media/useGridZoom';
import { Button, Notice, ProgressBar, Screen, Segmented } from '../../ui';
import { radius, space, useStyles, useTheme, type Palette } from '../../theme';

const MAX_SELECTED_FILES = 100;

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

/** Stable keys for collapsing a whole day or month, derived from its first item. */
const dayKeyOf = (timestamp: number): string => {
  const date = new Date(timestamp);
  return `d${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
};
const monthKeyOf = (timestamp: number): string => {
  const date = new Date(timestamp);
  return `m${date.getFullYear()}-${date.getMonth()}`;
};

const springTo = (value: Animated.Value, to: number): void => {
  Animated.spring(value, {
    toValue: to,
    useNativeDriver: true,
    speed: 32,
    bounciness: 8,
  }).start();
};

const formatBytes = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
};

const duration = (seconds: number | undefined): string => {
  if (!seconds) return '';
  const total = Math.round(seconds);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
};

const describe = (failure: unknown): string =>
  failure instanceof Error && failure.message ? failure.message : 'Something went wrong.';

interface TileProps {
  readonly item: MediaItem;
  readonly width: number;
  readonly height: number;
  readonly selected: boolean;
  readonly selecting: boolean;
  readonly onOpen: (item: MediaItem) => void;
  readonly onLongPress: (item: MediaItem) => void;
  readonly onToggleSelect: (item: MediaItem) => void;
}

const MediaTile = memo(function MediaTile({
  item,
  width,
  height,
  selected,
  selecting,
  onOpen,
  onLongPress,
  onToggleSelect,
}: TileProps): JSX.Element {
  const styles = useStyles(createStyles);
  const { palette } = useTheme();
  const [uri, setUri] = useState<string | null>(null);
  const longPressed = useRef(false);
  const [scale] = useState(() => new Animated.Value(1));

  useEffect(() => {
    let alive = true;
    void loadThumbnailUri(item)
      .then((next) => {
        if (alive) setUri(next);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [item]);

  return (
    <AnimatedPressable
      style={[styles.tile, { width, height, transform: [{ scale }] }]}
      delayLongPress={450}
      onPressIn={() => {
        longPressed.current = false;
        springTo(scale, 0.96);
      }}
      onPressOut={() => springTo(scale, 1)}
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
        <Image source={{ uri }} style={styles.tileImage} resizeMode="cover" />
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

      {item.source === 'vault' && !selecting ? (
        <View style={styles.lockDot}>
          <Feather name="lock" size={9} color="#ffffff" />
        </View>
      ) : null}
    </AnimatedPressable>
  );
});

/** The square checkbox on a date header: selects that whole day or month. */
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

export default function PhotosScreen(): JSX.Element {
  const {
    selectedChannels,
    channel,
    account,
    offline,
    retryConnection,
    encryptUploads,
  } = useVault();
  const { palette } = useTheme();
  const styles = useStyles(createStyles);
  const router = useRouter();
  const { width: windowWidth } = useWindowDimensions();

  const channelIds = useMemo(
    () => selectedChannels.map((entry) => entry.id),
    [selectedChannels],
  );
  const channelKey = channelIds.join('|');
  const enabled = channelIds.length > 0;

  // `account` is null until the Telegram handshake finishes; the hooks then
  // paint the saved cache first and only fetch once the socket is up.
  const vaults = useChannelVaults({ channelIds, enabled, online: account !== null });
  const timeline = usePhotoTimeline({ channelIds, enabled, online: account !== null });
  /** Stable, so the background timer is not rebuilt on every render. */
  const reloadTimeline = timeline.reload;

  /*
   * Keep the grid current without a pull gesture: a page every minute, and one
   * when the app comes back to the front, picks up uploads and deletes from
   * other devices. Existing tiles stay on screen while it runs.
   */
  useEffect(() => {
    if (account === null) return;
    const tick = (): void => {
      void reloadTimeline();
    };
    const timer = setInterval(tick, 60_000);
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') tick();
    });
    return () => {
      clearInterval(timer);
      subscription.remove();
    };
  }, [account, reloadTimeline]);

  const [query, setQuery] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState<string | null>(null);
  const [deleteProgress, setDeleteProgress] = useState<DeleteProgress | null>(null);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    if (!note) return;
    const timer = setTimeout(() => setNote(null), 5000);
    return () => clearTimeout(timer);
  }, [note]);
  const [localError, setLocalError] = useState<string | null>(null);
  const [viewerId, setViewerId] = useState<string | null>(null);
  const [uploading, setUploading] = useState<UploadProgress | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const uploadAbort = useRef<AbortController | null>(null);
  const deleteAbort = useRef<AbortController | null>(null);

  /*
   * Scrolling updates a ref, never state: re-rendering the whole grid on every
   * viewability change made each drag drop frames and delayed taps. The
   * preview prefetch is throttled instead, which is all this needed to do.
   */
  const prefetchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rowsRef = useRef<GalleryRow[]>([]);

  const selecting = selectedIds.size > 0;
  const items = timeline.items;

  // A channel that just opened changes which items can be read. Only a new
  // version triggers a reload: the effect itself re-runs on every render.
  const timelineSkipped = timeline.skipped;
  const handledVaultVersion = useRef(0);
  useEffect(() => {
    if (vaults.version <= handledVaultVersion.current) return;
    handledVaultVersion.current = vaults.version;
    // Cached items are already readable. Only a page that had to skip sealed
    // items needs a reload after a channel key becomes available.
    if (timelineSkipped > 0) void reloadTimeline();
  }, [reloadTimeline, timelineSkipped, vaults.version]);

  const { insertItems } = timeline;
  const handleFolderSynced = useCallback(
    (uploaded: readonly FolderUploaded[]) => {
      if (!channel || uploaded.length === 0) return;
      insertItems(
        uploaded.map((entry) =>
          optimisticMediaItem(channel, {
            messageId: entry.messageId,
            name: entry.name,
            mime: entry.mime,
            kind: entry.kind,
            size: entry.size,
            takenAt: entry.modifiedAt || Date.now(),
            hasThumb: entry.kind !== 'video',
            source: encryptUploads ? 'vault' : 'direct',
            localUri: entry.uri,
          }),
        ),
      );
    },
    [channel, encryptUploads, insertItems],
  );

  /** Vault = what the channel holds; Phone = files still sitting in the folders. */
  const [source, setSource] = useState<'vault' | 'phone'>('vault');
  /** The local photo open in the full-screen preview, by id. */
  const [previewId, setPreviewId] = useState<string | null>(null);


  const folderSync = useFolderSync({
    channelId: channel?.id ?? null,
    encrypt: encryptUploads,
    onSynced: handleFolderSynced,
  });

  const localLibrary = useLocalLibrary({
    folders: folderSync.settings.folders,
    channelId: channel?.id ?? null,
    encrypt: encryptUploads,
    revision: folderSync.settings.lastSyncAt ?? 0,
    // Listing folders costs native calls, so it happens when the tab is opened.
    enabled: source === 'phone' && selectedChannels.length > 0,
    onUploaded: (photo, messageId) => {
      if (!channel) return;
      timeline.insertItems([
        optimisticMediaItem(channel, {
          messageId,
          name: photo.file.name,
          mime: photo.file.mime,
          kind: photo.file.kind === 'video' ? 'video' : 'photo',
          size: photo.file.size,
          takenAt: photo.file.modifiedAt || Date.now(),
          hasThumb: photo.file.kind !== 'video',
          source: encryptUploads ? 'vault' : 'direct',
          localUri: photo.file.file.uri,
        }),
      ]);
    },
  });

  const [prevChannelKey, setPrevChannelKey] = useState(channelKey);
  if (prevChannelKey !== channelKey) {
    setPrevChannelKey(channelKey);
    setSelectedIds(new Set());
    setViewerId(null);
    setNote(null);
    setLocalError(null);
  }

  const dateFilterActive = Boolean(dateFrom || dateTo);

  /*
   * Filtering rebuilds the grouped rows. Deferring the inputs keeps the search
   * field and the date chips instant while React applies the filter in a
   * lower-priority pass.
   */
  const deferredQuery = useDeferredValue(query);
  const deferredDateFrom = useDeferredValue(dateFrom);
  const deferredDateTo = useDeferredValue(dateTo);

  const visible = useMemo(() => {
    const needle = deferredQuery.trim().toLowerCase();
    const fromMs = deferredDateFrom ? new Date(`${deferredDateFrom}T00:00:00`).getTime() : null;
    const toMs = deferredDateTo ? new Date(`${deferredDateTo}T23:59:59.999`).getTime() : null;
    return items.filter((item) => {
      if (fromMs !== null && Number.isFinite(fromMs) && item.takenAt < fromMs) return false;
      if (toMs !== null && Number.isFinite(toMs) && item.takenAt > toMs) return false;
      if (!needle) return true;
      return `${item.fileName} ${item.caption ?? ''} ${item.channelTitle}`
        .toLowerCase()
        .includes(needle);
    });
  }, [deferredDateFrom, deferredDateTo, items, deferredQuery]);

  /*
   * Before the list reports its layout, build rows for the window width minus
   * the list padding. Otherwise the very first paint used a 1px container and
   * the spacing looked wrong until something forced a re-layout.
   */
  const rowWidth = Math.max(1, windowWidth - space(8));

  /*
   * Pinch zoom on the justified grid: bigger tiles mean fewer per row. The
   * scale is a row-height multiplier, so the zoom works with the real aspect
   * ratios instead of a fixed column count.
   */
  const [tileScale, setTileScale] = useState(1);
  const tileScaleRef = useRef(tileScale);
  const vaultListRef = useRef<FlatList<GalleryRow>>(null);
  const pendingZoom = useRef<{ settled: number; focalY: number; offset: number } | null>(null);

  const boundedTileScale = useCallback(
    (value: number): number => Math.min(2.2, Math.max(0.55, value)),
    [],
  );
  /** Rounded so the released layout always lands on a repeatable size. */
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

  // Same trick as the phone grid: reset the transform in the frame the new rows
  // render, and move the scroll offset by the same ratio so nothing jumps.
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

  const pagerRef = useRef<ComponentRef<typeof ScrollView>>(null);

  const baseRows = useMemo<GalleryRow[]>(
    () => buildRows(groupTimeline(visible), rowWidth, tileScale),
    [rowWidth, tileScale, visible],
  );

  /** Collapsed days and months, by key. Empty means everything is open. */
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());

  /** Drops the tile rows of a collapsed day (or month), keeping its header. */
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

  const toggleCollapsed = useCallback((key: string) => {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  /** Per day/month: how many photos it has and how many are selected. */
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

  // The prefetch reads the current rows through a ref, so a scroll never needs
  // a state update to warm the previews below the viewport.
  useEffect(() => {
    rowsRef.current = rows;
  }, [rows]);

  // Warm the previews just below the viewport so fast scrolling never waits on
  // a Telegram round trip for every tile.
  const prefetchFromRow = useCallback((firstRow: number): void => {
    if (prefetchTimer.current) return;
    prefetchTimer.current = setTimeout(() => {
      prefetchTimer.current = null;
      const list = rowsRef.current;
      const batch: MediaItem[] = [];
      for (let index = firstRow; index < Math.min(list.length, firstRow + 6); index += 1) {
        const row = list[index];
        if (row?.kind === 'items') batch.push(...row.boxes.map((box) => box.item));
      }
      if (batch.length > 0) prefetchThumbnails(batch);
    }, 120);
  }, []);

  useEffect(
    () => () => {
      if (prefetchTimer.current) clearTimeout(prefetchTimer.current);
    },
    [],
  );

  const [onViewableItemsChanged] = useState(
    () => (info: { viewableItems: { index?: number | undefined }[] }): void => {
      const first = info.viewableItems[0];
      if (first?.index !== undefined) prefetchFromRow(first.index);
    },
  );
  const [viewabilityConfig] = useState(() => ({ itemVisiblePercentThreshold: 10 }));

  const clearSelection = useCallback(() => setSelectedIds(new Set()), []);

  const toggleSelected = useCallback((item: MediaItem) => {
    setLocalError(null);
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(item.id)) {
        next.delete(item.id);
        return next;
      }
      if (next.size >= MAX_SELECTED_FILES) {
        setLocalError(`You can select up to ${MAX_SELECTED_FILES} files at a time.`);
        return current;
      }
      next.add(item.id);
      return next;
    });
  }, []);

  const startSelection = useCallback((item: MediaItem) => {
    setLocalError(null);
    setSelectedIds((current) => new Set(current).add(item.id));
  }, []);

  const openViewer = useCallback((item: MediaItem) => setViewerId(item.id), []);

  const allVisibleSelected =
    visible.length > 0 && visible.every((item) => selectedIds.has(item.id));

  /** The bar's All/None: one tap covers whatever the filters currently show. */
  const toggleAllVisible = useCallback(() => {
    if (visible.length > 0 && visible.every((item) => selectedIds.has(item.id))) {
      clearSelection();
      return;
    }
    setLocalError(null);
    setSelectedIds(() => {
      const next = new Set<string>();
      for (const item of visible) {
        if (next.size >= MAX_SELECTED_FILES) break;
        next.add(item.id);
      }
      return next;
    });
  }, [clearSelection, selectedIds, visible]);

  /** The checkbox on a date header: takes that whole day (or month). */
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

  const selectAll = useCallback(() => {
    setLocalError(null);
    setSelectedIds((current) => {
      const next = new Set(current);
      for (const item of visible) {
        if (next.size >= MAX_SELECTED_FILES) break;
        next.add(item.id);
      }
      return next;
    });
  }, [visible]);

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
      localLibrary.refresh();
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
      for (let index = 0; index < selectedItems.length; index += 1) {
        const entry = selectedItems[index];
        if (!entry) continue;
        setBulkBusy(`Downloading ${index + 1} of ${selectedItems.length}…`);
        const file = await loadOriginalFile(entry);
        await saveFileToDocuments(file.uri, entry.fileName);
      }
      setNote(`Saved ${selectedItems.length} file${selectedItems.length === 1 ? '' : 's'} into the PicPocket folder.`);
      clearSelection();
    } catch (failure) {
      setLocalError(describe(failure));
    } finally {
      setBulkBusy(null);
    }
  }, [bulkBusy, clearSelection, selectedItems]);

  const upload = async (): Promise<void> => {
    if (!channel) {
      setLocalError('Pick a channel in Settings first.');
      return;
    }
    setLocalError(null);
    setNote(null);
    try {
      const assets = await pickMedia();
      if (assets.length === 0) return;
      const controller = new AbortController();
      uploadAbort.current = controller;
      setUploading({ total: assets.length, completed: 0, currentName: '', fraction: 0 });
      const result = await uploadAssets(channel.id, assets, {
        encrypt: encryptUploads,
        signal: controller.signal,
        onProgress: setUploading,
      });
      uploadAbort.current = null;
      setUploading(null);
      if (result.uploaded > 0) {
        setNote(
          `${result.uploaded} item${result.uploaded === 1 ? '' : 's'} uploaded ${
            encryptUploads ? 'and encrypted' : 'as Telegram media'
          }.`,
        );
        // Show them straight away, from the local file, instead of refetching
        // the whole channel just to see what we already know.
        timeline.insertItems(
          result.uploadedItems.map((facts) => optimisticMediaItem(channel, facts)),
        );
      }
      if (result.cancelled > 0) {
        setNote(`Upload cancelled. ${result.uploaded} finished, ${result.cancelled} skipped.`);
      }
      if (result.failed.length > 0) {
        setLocalError(
          `${result.failed.length} could not upload — ${result.failed[0]?.reason ?? 'unknown error'}`,
        );
      }
    } catch (failure) {
      uploadAbort.current = null;
      setUploading(null);
      setLocalError(describe(failure));
    }
  };

  const cancelUpload = (): void => {
    uploadAbort.current?.abort();
    uploadAbort.current = null;
  };

  const filtering = Boolean(query.trim() || dateFilterActive);
  const error = localError ?? timeline.error;


  const vaultLabel =
    selectedChannels.length === 1
      ? (selectedChannels[0]?.title ?? 'Vault')
      : selectedChannels.length > 1
        ? `${selectedChannels.length} channels`
        : 'Vault';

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
      <TopBar
        mode="photos"
        query={query}
        onQueryChange={setQuery}
        accountName={account?.displayName ?? 'Vault'}
        syncing={
          !offline &&
          (account === null ||
            timeline.loading ||
            (vaults.states.size > 0 && !vaults.settled) ||
            uploading !== null)
        }
        offline={offline}
        vaultLabel={vaultLabel}
        onOpenChannels={() => setPickerOpen(true)}
        onOpenSettings={() => router.push('/settings')}
      />

            <View style={styles.sourceRow}>
        <View style={styles.sourceSwitch}>
          <Segmented
            options={[
              { value: 'vault', label: 'In vault' },
              { value: 'phone', label: 'On phone' },
            ]}
            value={source}
            onChange={(value) => {
              setSource(value);
              clearSelection();
              pagerRef.current?.scrollTo({
                x: value === 'phone' ? windowWidth : 0,
                animated: true,
              });
            }}
          />
        </View>
        {source === 'vault' ? (
          <>
            {filtering ? <Text style={styles.count}>{visible.length}</Text> : null}
            <DateFilter
              from={dateFrom}
              to={dateTo}
              onChange={(from, to) => {
                setDateFrom(from);
                setDateTo(to);
                clearSelection();
              }}
            />
          </>
        ) : null}
      </View>

      <ScrollView
        ref={pagerRef}
        horizontal
        pagingEnabled
        showsHorizontalScrollIndicator={false}
        bounces={false}
        scrollEnabled={!vaultZooming}
        scrollEventThrottle={16}
        onMomentumScrollEnd={(event) => {
          const pageWidth = event.nativeEvent.layoutMeasurement.width || windowWidth;
          const nextSource: 'vault' | 'phone' =
            Math.round(event.nativeEvent.contentOffset.x / pageWidth) === 1 ? 'phone' : 'vault';
          if (nextSource !== source) {
            setSource(nextSource);
            clearSelection();
          }
        }}
        style={styles.pager}
      >
      <View style={[styles.pagerPage, { width: windowWidth }]}>
      <Animated.View
        ref={vaultZoomHostRef}
        renderToHardwareTextureAndroid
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
        extraData={selectedIds}
        initialNumToRender={8}
        maxToRenderPerBatch={6}
        updateCellsBatchingPeriod={40}
        windowSize={7}
        scrollEnabled={!vaultZooming}
        onScroll={vaultZoomOnScroll}
        scrollEventThrottle={16}
        viewabilityConfig={viewabilityConfig}
        onViewableItemsChanged={onViewableItemsChanged}
        onEndReachedThreshold={0.6}
        onEndReached={() => void timeline.loadMore()}
        ListHeaderComponent={
          <View style={styles.header}>
            {uploading ? (
              <View style={styles.uploadBox}>
                <ProgressBar
                  fraction={
                    uploading.total > 0
                      ? (uploading.completed + uploading.fraction) / uploading.total
                      : 0
                  }
                  label={`${encryptUploads ? 'Encrypting and uploading' : 'Uploading'} ${Math.min(
                    uploading.completed + 1,
                    uploading.total,
                  )}/${uploading.total} · ${uploading.currentName}`}
                />
                <Button label="Cancel" variant="secondary" small onPress={cancelUpload} />
              </View>
            ) : null}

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
                  <Text style={styles.monthCount}>
                    {row.count} {row.count === 1 ? 'item' : 'items'}
                  </Text>
                  <Feather
                    name={collapsed.has(monthKeyOf(row.takenAt)) ? 'chevron-right' : 'chevron-down'}
                    size={15}
                    color={palette.muted}
                  />
                </Pressable>
                <View style={styles.groupSpacer} />
                <GroupCheck
                  label={monthLabel(row.takenAt)}
                  state={groupSelection.months.get(monthKeyOf(row.takenAt))}
                  onPress={() => toggleGroupSelection(row.takenAt, 'month')}
                />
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
                  <Text style={styles.dayCount}>
                    {groupSelection.days.get(dayKeyOf(row.takenAt))?.total ?? 0}
                  </Text>
                  <Feather
                    name={collapsed.has(dayKeyOf(row.takenAt)) ? 'chevron-right' : 'chevron-down'}
                    size={13}
                    color={palette.muted}
                  />
                </Pressable>
                <View style={styles.groupSpacer} />
                <GroupCheck
                  label={humanDayLabel(row.takenAt)}
                  state={groupSelection.days.get(dayKeyOf(row.takenAt))}
                  onPress={() => toggleGroupSelection(row.takenAt, 'day')}
                />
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
                  ? 'Choose your photo channels in Settings to see them here.'
                  : filtering
                    ? 'No item matches your search and date filters.'
                    : timeline.skipped > 0
                      ? 'These photos use a different passphrase. Unlock them above.'
                      : 'This library is empty. Upload a photo, or add it on the web app.'}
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
                  label="Select channels"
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
      </View>
      <View style={[styles.pagerPage, { width: windowWidth }]}>
        <View style={styles.folderWrap}>
          <FolderSyncCard controller={folderSync} />
        </View>
        <LocalPhotosGrid
          items={localLibrary.items}
          loading={localLibrary.loading}
          error={localLibrary.error}
          uploadingId={localLibrary.uploadingId}
          pending={localLibrary.pending}
          hasFolders={folderSync.settings.folders.length > 0}
          hasChannel={channel !== null}
          busy={localLibrary.uploadingId !== null}
          onRefresh={localLibrary.refresh}
          onUpload={localLibrary.upload}
          onPreview={(photo) => setPreviewId(photo.id)}
          onUploadAll={localLibrary.uploadAll}
          onStop={localLibrary.stop}
          onAddFolder={() => void folderSync.chooseFolder()}
        />
      </View>
      </ScrollView>

      <LocalPhotoPreview
        items={localLibrary.items}
        index={
          previewId === null
            ? -1
            : localLibrary.items.findIndex((item) => item.id === previewId)
        }
        uploadingId={localLibrary.uploadingId}
        onIndexChange={(next) => setPreviewId(localLibrary.items[next]?.id ?? null)}
        onUpload={localLibrary.upload}
        onStop={localLibrary.stop}
        onClose={() => {
          // Leaving mid-upload cancels it instead of finishing work for a photo
          // nobody is looking at (this is what made the back gesture hitch).
          if (localLibrary.uploadingId !== null) localLibrary.stop();
          setPreviewId(null);
        }}
      />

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
            <Pressable accessibilityLabel="Cancel selection" onPress={clearSelection} style={styles.bulkClose}>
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
            <Button label="Delete" variant="danger" small disabled={bulkBusy !== null} onPress={confirmDelete} />
          </View>
        )
      ) : null}

      {!selecting ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Upload files"
          disabled={!channel || account === null || uploading !== null}
          onPress={() => void upload()}
          style={({ pressed }) => [
            styles.fab,
            {
              opacity:
                !channel || account === null || uploading !== null
                  ? 0.5
                  : pressed
                    ? 0.85
                    : 1,
            },
          ]}
        >
          <Feather name="plus" size={26} color={palette.accentInk} />
        </Pressable>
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

      <ChannelPickerModal visible={pickerOpen} onClose={() => setPickerOpen(false)} />
    </Screen>
  );
}

const createStyles = (colors: Palette) =>
  StyleSheet.create({
    screen: { padding: 0 },
    listFill: { flex: 1 },
    list: { paddingHorizontal: space(4), paddingBottom: space(24) },
    header: { gap: space(3), paddingTop: space(4), paddingBottom: space(2) },
    offlineRetry: { alignItems: 'flex-start' },
    titleRow: { flexDirection: 'row', alignItems: 'center', gap: space(2), paddingTop: space(1) },
    count: { fontSize: 12, color: colors.muted, paddingTop: 2 },
    titleSpacer: { flex: 1 },
    sourceRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: space(2),
      paddingHorizontal: space(4),
      paddingBottom: space(2),
    },
    sourceSwitch: { flex: 1 },
    pager: { flex: 1 },
    pagerPage: { flex: 1 },
    folderWrap: { paddingHorizontal: space(4), paddingBottom: space(2) },

    headerText: { flex: 1, gap: 2 },
    title: { fontSize: 26, fontWeight: '600', color: colors.ink },
    subtitle: { fontSize: 12, color: colors.muted },
    controls: { flexDirection: 'row', flexWrap: 'wrap', gap: space(2), alignItems: 'center' },
    iconCircle: {
      width: 34,
      height: 34,
      borderRadius: radius.pill,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.surface,
    },
    uploadBox: { flexDirection: 'row', alignItems: 'center', gap: space(3) },
    encryptChip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: space(1.5),
      paddingHorizontal: space(3),
      paddingVertical: space(2),
      borderRadius: radius.pill,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      backgroundColor: colors.elevated,
    },
    encryptChipOn: { borderColor: colors.success, backgroundColor: colors.successSoft },
    encryptText: { fontSize: 11, fontWeight: '500', color: colors.muted },
    monthRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: space(2),
      paddingTop: space(4),
      paddingBottom: space(1),
    },
    groupToggle: { flexDirection: 'row', alignItems: 'center', gap: space(2), flexShrink: 1 },
    groupSpacer: { flex: 1 },
    checkButton: {
      width: 32,
      height: 32,
      alignItems: 'center',
      justifyContent: 'center',
    },
    monthLabel: { fontSize: 17, fontWeight: '600', color: colors.ink },
    monthCount: { fontSize: 12, color: colors.muted },
    dayRow: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingTop: space(1.5),
      paddingBottom: space(0.5),
    },
    dayCount: { fontSize: 11, fontWeight: '500', color: colors.muted, opacity: 0.75 },
    dayLabel: {
      fontSize: 11,
      fontWeight: '600',
      color: colors.muted,
      textTransform: 'uppercase',
      letterSpacing: 0.6,
    },
    // Vertical gap matches the 4px between tiles, so rows are evenly spaced.
    tileRow: { flexDirection: 'row', alignItems: 'flex-start', marginBottom: GALLERY_GAP },
    tile: {
      borderRadius: radius.sm,
      overflow: 'hidden',
      backgroundColor: colors.surface,
    },
    tileImage: { width: '100%', height: '100%' },
    tileFallback: { flex: 1, alignItems: 'center', justifyContent: 'center' },
    selectedRing: {
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      borderRadius: radius.sm,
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
    lockDot: {
      position: 'absolute',
      left: 6,
      top: 6,
      width: 16,
      height: 16,
      borderRadius: 8,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: 'rgba(0,0,0,0.5)',
    },
    center: { alignItems: 'center', gap: space(3), paddingVertical: space(10) },
    empty: { fontSize: 12, color: colors.muted, textAlign: 'center', lineHeight: 18 },
    footer: { alignItems: 'center', gap: space(3), paddingVertical: space(4), minHeight: 48 },
    endText: { fontSize: 11, color: colors.muted },
    fab: {
      position: 'absolute',
      right: space(5),
      bottom: space(5),
      width: 56,
      height: 56,
      borderRadius: 28,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.accent,
      shadowColor: '#000000',
      shadowOpacity: 0.25,
      shadowRadius: 10,
      shadowOffset: { width: 0, height: 4 },
      elevation: 8,
    },
    bulkBar: {
      position: 'absolute',
      left: space(3),
      right: space(3),
      bottom: space(3),
      flexDirection: 'row',
      alignItems: 'center',
      gap: space(2),
      padding: space(2.5),
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      backgroundColor: colors.elevated,
      shadowColor: '#000000',
      shadowOpacity: 0.18,
      shadowRadius: 12,
      shadowOffset: { width: 0, height: 4 },
      elevation: 6,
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
