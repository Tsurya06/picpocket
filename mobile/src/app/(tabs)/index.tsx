/**
 * Photos tab: the channel timeline, decrypted on the phone, with upload.
 * Mirrors the web gallery: search in the top bar, month/day sections with a
 * justified grid, date filter, encrypted or direct uploads, multi-select with
 * bulk download/delete, pull to refresh, and the channel passphrase banner.
 */
import { useCallback, useEffect, useMemo, useRef, useState, memo, type JSX } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Image,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  View,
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
import { buildRows, groupTimeline, GALLERY_GAP, type GalleryRow } from '../../lib/media/grouping';
import type { MediaItem } from '../../lib/media/types';
import { MediaViewer } from '../../components/MediaViewer';
import { Button, Notice, ProgressBar, Screen } from '../../ui';
import { radius, space, useStyles, useTheme, type Palette } from '../../theme';

const MAX_SELECTED_FILES = 100;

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
    <Pressable
      style={[styles.tile, { width, height }]}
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
    </Pressable>
  );
});

export default function PhotosScreen(): JSX.Element {
  const {
    selectedChannels,
    channel,
    account,
    encryptUploads,
    setEncryptUploads,
  } = useVault();
  const { palette } = useTheme();
  const styles = useStyles(createStyles);
  const router = useRouter();

  const channelIds = useMemo(
    () => selectedChannels.map((entry) => entry.id),
    [selectedChannels],
  );
  const channelKey = channelIds.join('|');
  const enabled = channelIds.length > 0;

  const vaults = useChannelVaults({ channelIds, enabled });
  const timeline = usePhotoTimeline({ channelIds, enabled });

  const [query, setQuery] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState<string | null>(null);
  const [deleteProgress, setDeleteProgress] = useState<DeleteProgress | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [viewerId, setViewerId] = useState<string | null>(null);
  const [uploading, setUploading] = useState<UploadProgress | null>(null);
  const [listWidth, setListWidth] = useState(0);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [firstVisibleRow, setFirstVisibleRow] = useState(0);
  const uploadAbort = useRef<AbortController | null>(null);
  const deleteAbort = useRef<AbortController | null>(null);

  const selecting = selectedIds.size > 0;
  const items = timeline.items;

  // A channel that just opened changes which items can be read. Only a new
  // version triggers a reload: the effect itself re-runs on every render.
  const handledVaultVersion = useRef(0);
  useEffect(() => {
    if (vaults.version <= handledVaultVersion.current) return;
    handledVaultVersion.current = vaults.version;
    void timeline.reload();
  }, [timeline.reload, vaults.version]);

  const handleFolderSynced = useCallback(() => {
    void timeline.reload();
  }, [timeline.reload]);

  useEffect(() => {
    setSelectedIds(new Set());
    setViewerId(null);
    setNote(null);
    setLocalError(null);
  }, [channelKey]);

  const dateFilterActive = Boolean(dateFrom || dateTo);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const fromMs = dateFrom ? new Date(`${dateFrom}T00:00:00`).getTime() : null;
    const toMs = dateTo ? new Date(`${dateTo}T23:59:59.999`).getTime() : null;
    return items.filter((item) => {
      if (fromMs !== null && Number.isFinite(fromMs) && item.takenAt < fromMs) return false;
      if (toMs !== null && Number.isFinite(toMs) && item.takenAt > toMs) return false;
      if (!needle) return true;
      return `${item.fileName} ${item.caption ?? ''} ${item.channelTitle}`
        .toLowerCase()
        .includes(needle);
    });
  }, [dateFrom, dateTo, items, query]);

  const rows = useMemo<GalleryRow[]>(
    () => buildRows(groupTimeline(visible), Math.max(1, listWidth - space(8))),
    [listWidth, visible],
  );

  const viewerIndex = useMemo(
    () => (viewerId ? visible.findIndex((item) => item.id === viewerId) : -1),
    [viewerId, visible],
  );

  useEffect(() => {
    if (viewerId && viewerIndex === -1) setViewerId(null);
  }, [viewerId, viewerIndex]);

  const selectedItems = useMemo(
    () => visible.filter((item) => selectedIds.has(item.id)),
    [selectedIds, visible],
  );
  const selectedBytes = useMemo(
    () => selectedItems.reduce((sum, item) => sum + item.size, 0),
    [selectedItems],
  );

  // Warm the previews just below the viewport so fast scrolling never waits on
  // a Telegram round trip for every tile.
  useEffect(() => {
    const batch: MediaItem[] = [];
    for (let index = firstVisibleRow; index < Math.min(rows.length, firstVisibleRow + 6); index += 1) {
      const row = rows[index];
      if (row?.kind === 'items') batch.push(...row.boxes.map((box) => box.item));
    }
    if (batch.length > 0) prefetchThumbnails(batch);
  }, [firstVisibleRow, rows]);

  const onViewableItemsChanged = useRef(
    (info: { viewableItems: { index?: number | undefined }[] }): void => {
      const first = info.viewableItems[0];
      if (first?.index !== undefined) setFirstVisibleRow(first.index);
    },
  ).current;
  const viewabilityConfig = useRef({ itemVisiblePercentThreshold: 10 }).current;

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
      setNote(
        `Deleted ${result.removeIds.length} item${result.removeIds.length === 1 ? '' : 's'} from the channel.`,
      );
      return true;
    },
    [items, timeline],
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
        await timeline.reload();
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
  const title =
    selectedChannels.length === 1
      ? (selectedChannels[0]?.title ?? 'Photos')
      : selectedChannels.length > 1
        ? `${selectedChannels.length} channels`
        : 'Photos';
  const subtitle = [
    `${visible.length} item${visible.length === 1 ? '' : 's'}${filtering ? ' matching your filters' : ''}`,
    timeline.skipped > 0 ? `${timeline.skipped} locked` : null,
    account ? `signed in as ${account.displayName}` : null,
  ]
    .filter(Boolean)
    .join(' · ');

  const vaultLabel =
    selectedChannels.length === 1
      ? (selectedChannels[0]?.title ?? 'Vault')
      : selectedChannels.length > 1
        ? `${selectedChannels.length} channels`
        : 'Vault';

  return (
    <Screen style={styles.screen}>
      <TopBar
        mode="photos"
        query={query}
        onQueryChange={setQuery}
        accountName={account?.displayName ?? 'Vault'}
        syncing={timeline.loading || (vaults.states.size > 0 && !vaults.settled) || uploading !== null}
        vaultLabel={vaultLabel}
        onOpenChannels={() => setPickerOpen(true)}
        onOpenSettings={() => router.push('/settings')}
      />

      <FlatList
        data={rows}
        keyExtractor={(row) => row.key}
        style={styles.listFill}
        contentContainerStyle={styles.list}
        extraData={selectedIds}
        onLayout={(event) => setListWidth(event.nativeEvent.layout.width)}
        initialNumToRender={8}
        maxToRenderPerBatch={6}
        updateCellsBatchingPeriod={40}
        windowSize={7}
        removeClippedSubviews
        viewabilityConfig={viewabilityConfig}
        onViewableItemsChanged={onViewableItemsChanged}
        refreshControl={
          <RefreshControl
            refreshing={timeline.loading}
            onRefresh={() => {
              vaults.recheck();
              void timeline.reload();
            }}
            tintColor={palette.accent}
          />
        }
        onEndReachedThreshold={0.6}
        onEndReached={() => void timeline.loadMore()}
        ListHeaderComponent={
          <View style={styles.header}>
            <View style={styles.titleRow}>
              <View style={styles.headerText}>
                <Text style={styles.title} numberOfLines={1}>
                  {title}
                </Text>
                <Text style={styles.subtitle} numberOfLines={2}>
                  {subtitle}
                </Text>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Sync channels"
                onPress={() => {
                  vaults.recheck();
                  void timeline.reload();
                }}
                style={styles.iconCircle}
              >
                {timeline.loading ? (
                  <ActivityIndicator size="small" color={palette.muted} />
                ) : (
                  <Feather name="refresh-cw" size={16} color={palette.muted} />
                )}
              </Pressable>
            </View>

            <View style={styles.controls}>
              <DateFilter
                from={dateFrom}
                to={dateTo}
                onChange={(from, to) => {
                  setDateFrom(from);
                  setDateTo(to);
                  clearSelection();
                }}
              />
              <Pressable
                accessibilityRole="switch"
                accessibilityState={{ checked: encryptUploads }}
                onPress={() => setEncryptUploads(!encryptUploads)}
                style={[styles.encryptChip, encryptUploads && styles.encryptChipOn]}
              >
                <Feather
                  name={encryptUploads ? 'lock' : 'unlock'}
                  size={12}
                  color={encryptUploads ? palette.success : palette.muted}
                />
                <Text style={[styles.encryptText, encryptUploads && { color: palette.success }]}>
                  {encryptUploads ? 'Encrypted uploads' : 'Direct uploads'}
                </Text>
              </Pressable>
              {visible.length > 0 && selectedIds.size < MAX_SELECTED_FILES ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Select all"
                  onPress={selectAll}
                  style={styles.iconCircle}
                >
                  <Feather name="check-square" size={15} color={palette.muted} />
                </Pressable>
              ) : null}
            </View>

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

            {error ? <Notice tone="error">{error}</Notice> : null}
            {note ? <Notice tone="success">{note}</Notice> : null}

            <FolderSyncCard
              channelId={channel?.id ?? null}
              encrypt={encryptUploads}
              onSynced={handleFolderSynced}
            />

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
                <Text style={styles.monthLabel}>{row.label}</Text>
                <Text style={styles.monthCount}>
                  {row.count} {row.count === 1 ? 'item' : 'items'}
                </Text>
              </View>
            );
          }
          if (row.kind === 'day') {
            return (
              <View style={styles.dayRow}>
                <Text style={styles.dayLabel}>{row.label}</Text>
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
          timeline.loading ? (
            <View style={styles.center}>
              <ActivityIndicator color={palette.accent} />
              <Text style={styles.empty}>Reading the channel…</Text>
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
                      ? 'These items are sealed with a channel passphrase. Unlock the channel above.'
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
          disabled={!channel || uploading !== null}
          onPress={() => void upload()}
          style={({ pressed }) => [
            styles.fab,
            { opacity: !channel || uploading !== null ? 0.5 : pressed ? 0.85 : 1 },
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
    titleRow: { flexDirection: 'row', alignItems: 'center', gap: space(3), paddingTop: space(1) },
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
      alignItems: 'baseline',
      gap: space(3),
      paddingTop: space(4),
      paddingBottom: space(1),
    },
    monthLabel: { fontSize: 17, fontWeight: '600', color: colors.ink },
    monthCount: { fontSize: 12, color: colors.muted },
    dayRow: { paddingVertical: space(1.5) },
    dayLabel: {
      fontSize: 11,
      fontWeight: '600',
      color: colors.muted,
      textTransform: 'uppercase',
      letterSpacing: 0.6,
    },
    tileRow: { flexDirection: 'row', alignItems: 'flex-start' },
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
