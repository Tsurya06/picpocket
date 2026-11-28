/**
 * Photos tab: the channel timeline, decrypted on the phone, with upload.
 * Mirrors the web gallery: search, kind filters, multi-select with bulk
 * download/delete, pull to refresh, and the channel passphrase banner.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type JSX } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Image,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import Feather from '@expo/vector-icons/Feather';
import { useVault } from '../../state/VaultProvider';
import { useChannelVaults } from '../../hooks/useChannelVaults';
import { usePhotoTimeline } from '../../hooks/usePhotoTimeline';
import { ChannelVaultBanner } from '../../components/ChannelVaultBanner';
import { deleteMediaItems } from '../../lib/media/deletion';
import {
  loadOriginalFile,
  loadThumbnailUri,
  saveFileToDocuments,
} from '../../lib/media/files';
import { pickMedia, uploadAssets, type UploadProgress } from '../../lib/media/upload';
import type { MediaItem } from '../../lib/media/types';
import { MediaViewer } from '../../components/MediaViewer';
import { Button, Chip, Notice, ProgressBar, Screen } from '../../ui';
import { radius, space, useStyles, useTheme, type Palette } from '../../theme';

type Filter = 'all' | 'photo' | 'video' | 'file';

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

function MediaTile({
  item,
  selected,
  selecting,
  onPress,
  onLongPress,
}: {
  item: MediaItem;
  selected: boolean;
  selecting: boolean;
  onPress: () => void;
  onLongPress: () => void;
}): JSX.Element {
  const styles = useStyles(createStyles);
  const { palette } = useTheme();
  const [uri, setUri] = useState<string | null>(null);
  const longPressed = useRef(false);

  useEffect(() => {
    let alive = true;
    setUri(null);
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
      style={styles.tile}
      delayLongPress={450}
      onPressIn={() => {
        longPressed.current = false;
      }}
      onLongPress={() => {
        longPressed.current = true;
        onLongPress();
      }}
      onPress={() => {
        if (longPressed.current) {
          longPressed.current = false;
          return;
        }
        onPress();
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
}

export default function PhotosScreen(): JSX.Element {
  const { selectedChannels, channel, account } = useVault();
  const { palette } = useTheme();
  const styles = useStyles(createStyles);

  const channelIds = useMemo(
    () => selectedChannels.map((entry) => entry.id),
    [selectedChannels],
  );
  const channelKey = channelIds.join('|');
  const enabled = channelIds.length > 0;

  const vaults = useChannelVaults({ channelIds, enabled });
  const timeline = usePhotoTimeline({ channelIds, enabled });

  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const [uploading, setUploading] = useState<UploadProgress | null>(null);

  const selecting = selectedIds.size > 0;
  const items = timeline.items;

  // A channel that just opened changes which items can be read.
  useEffect(() => {
    if (vaults.version > 0) void timeline.reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vaults.version]);

  useEffect(() => {
    setSelectedIds(new Set());
    setViewerIndex(null);
    setNote(null);
    setLocalError(null);
  }, [channelKey]);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return items.filter((item) => {
      if (filter !== 'all' && item.kind !== filter) return false;
      if (!needle) return true;
      return `${item.fileName} ${item.caption ?? ''} ${item.channelTitle}`
        .toLowerCase()
        .includes(needle);
    });
  }, [filter, items, query]);

  useEffect(() => {
    setViewerIndex((current) => {
      if (current === null) return null;
      if (visible.length === 0) return null;
      return Math.min(current, visible.length - 1);
    });
  }, [visible.length]);

  const counts = useMemo(
    () => ({
      all: items.length,
      photo: items.filter((item) => item.kind === 'photo').length,
      video: items.filter((item) => item.kind === 'video').length,
      file: items.filter((item) => item.kind === 'file').length,
    }),
    [items],
  );

  const selectedItems = useMemo(
    () => visible.filter((item) => selectedIds.has(item.id)),
    [selectedIds, visible],
  );
  const selectedBytes = useMemo(
    () => selectedItems.reduce((sum, item) => sum + item.size, 0),
    [selectedItems],
  );

  const clearSelection = useCallback(() => setSelectedIds(new Set()), []);

  const toggleSelected = useCallback(
    (item: MediaItem) => {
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
    },
    [],
  );

  const startSelection = useCallback(
    (item: MediaItem) => {
      setLocalError(null);
      setSelectedIds((current) => new Set(current).add(item.id));
    },
    [],
  );

  const selectAll = useCallback(() => {
    setLocalError(null);
    const next = new Set(selectedIds);
    for (const item of visible) {
      if (next.size >= MAX_SELECTED_FILES) break;
      next.add(item.id);
    }
    setSelectedIds(next);
  }, [selectedIds, visible]);

  const removeItems = useCallback(
    async (entries: readonly MediaItem[]): Promise<void> => {
      if (entries.length === 0) return;
      const result = await deleteMediaItems(entries, items);
      timeline.removeItems(result.removeIds);
      timeline.updateItems(result.updatedItems);
      setNote(
        `Deleted ${result.removeIds.length} item${result.removeIds.length === 1 ? '' : 's'} from the channel.`,
      );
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
            setBulkBusy(`Deleting ${selectedItems.length}…`);
            void removeItems(selectedItems)
              .then(clearSelection)
              .catch((failure: unknown) => setLocalError(describe(failure)))
              .finally(() => setBulkBusy(null));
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
      setUploading({ total: assets.length, completed: 0, currentName: '', fraction: 0 });
      const result = await uploadAssets(channel.id, assets, setUploading);
      setUploading(null);
      if (result.uploaded > 0) {
        setNote(`${result.uploaded} item${result.uploaded === 1 ? '' : 's'} uploaded and encrypted.`);
        await timeline.reload();
      }
      if (result.failed.length > 0) {
        setLocalError(
          `${result.failed.length} could not upload — ${result.failed[0]?.reason ?? 'unknown error'}`,
        );
      }
    } catch (failure) {
      setUploading(null);
      setLocalError(describe(failure));
    }
  };

  const error = localError ?? timeline.error;
  const title =
    selectedChannels.length === 1
      ? (selectedChannels[0]?.title ?? 'Photos')
      : selectedChannels.length > 1
        ? `${selectedChannels.length} channels`
        : 'Photos';
  const subtitle = [
    `${visible.length} item${visible.length === 1 ? '' : 's'}`,
    timeline.skipped > 0 ? `${timeline.skipped} locked` : null,
    account ? `signed in as ${account.displayName}` : null,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <Screen style={styles.screen}>
      <FlatList
        data={visible}
        keyExtractor={(item) => item.id}
        numColumns={3}
        columnWrapperStyle={styles.column}
        contentContainerStyle={styles.list}
        extraData={selectedIds}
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
              <Button
                label="Upload"
                icon={<Feather name="upload" size={16} color={palette.accentInk} />}
                onPress={() => void upload()}
                disabled={!channel || uploading !== null}
              />
            </View>

            <View style={styles.searchRow}>
              <Feather name="search" size={16} color={palette.muted} />
              <TextInput
                style={styles.searchInput}
                value={query}
                onChangeText={setQuery}
                placeholder="Search your photos"
                placeholderTextColor={palette.muted}
                autoCapitalize="none"
                autoCorrect={false}
              />
              {query ? (
                <Pressable accessibilityLabel="Clear search" onPress={() => setQuery('')}>
                  <Feather name="x" size={15} color={palette.muted} />
                </Pressable>
              ) : null}
            </View>

            {uploading ? (
              <ProgressBar
                fraction={
                  uploading.total > 0
                    ? (uploading.completed + uploading.fraction) / uploading.total
                    : 0
                }
                label={`Uploading ${Math.min(uploading.completed + 1, uploading.total)}/${uploading.total} · ${uploading.currentName}`}
              />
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

            <View style={styles.filters}>
              <Chip label={`All ${counts.all}`} active={filter === 'all'} onPress={() => setFilter('all')} />
              <Chip
                label={`Photos ${counts.photo}`}
                active={filter === 'photo'}
                onPress={() => setFilter('photo')}
              />
              <Chip
                label={`Videos ${counts.video}`}
                active={filter === 'video'}
                onPress={() => setFilter('video')}
              />
              <Chip
                label={`Files ${counts.file}`}
                active={filter === 'file'}
                onPress={() => setFilter('file')}
              />
              {visible.length > 0 && selectedIds.size < MAX_SELECTED_FILES ? (
                <Pressable accessibilityLabel="Select all" onPress={selectAll} style={styles.selectAll}>
                  <Feather name="list" size={14} color={palette.muted} />
                </Pressable>
              ) : null}
            </View>
          </View>
        }
        renderItem={({ item, index }) => (
          <MediaTile
            item={item}
            selected={selectedIds.has(item.id)}
            selecting={selecting}
            onPress={() => {
              if (selecting) toggleSelected(item);
              else setViewerIndex(index);
            }}
            onLongPress={() => startSelection(item)}
          />
        )}
        ListEmptyComponent={
          timeline.loading ? (
            <View style={styles.center}>
              <ActivityIndicator color={palette.accent} />
              <Text style={styles.empty}>Reading the channel…</Text>
            </View>
          ) : (
            <View style={styles.center}>
              <Feather
                name={!enabled ? 'folder' : query ? 'search' : 'image'}
                size={24}
                color={palette.muted}
              />
              <Text style={styles.empty}>
                {!enabled
                  ? 'Choose your photo channels in Settings to see them here.'
                  : query
                    ? 'No item matches that search.'
                    : timeline.skipped > 0
                      ? 'These items are sealed with a channel passphrase. Unlock the channel above.'
                      : 'This library is empty. Upload a photo, or add it on the web app.'}
              </Text>
              {query ? (
                <Button label="Clear search" variant="secondary" small onPress={() => setQuery('')} />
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
      ) : null}

      {viewerIndex !== null ? (
        <MediaViewer
          items={visible}
          index={viewerIndex}
          onIndexChange={setViewerIndex}
          onClose={() => setViewerIndex(null)}
          onDelete={(item) => removeItems([item])}
        />
      ) : null}
    </Screen>
  );
}

const createStyles = (colors: Palette) =>
  StyleSheet.create({
    screen: { padding: 0 },
    list: { padding: space(4), paddingBottom: space(24) },
    header: { gap: space(3), marginBottom: space(3) },
    titleRow: { flexDirection: 'row', alignItems: 'center', gap: space(3) },
    headerText: { flex: 1, gap: 2 },
    title: { fontSize: 22, fontWeight: '600', color: colors.ink },
    subtitle: { fontSize: 12, color: colors.muted },
    searchRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: space(2),
      borderRadius: radius.pill,
      paddingHorizontal: space(3.5),
      backgroundColor: colors.surface,
      minHeight: 44,
    },
    searchInput: { flex: 1, fontSize: 14, color: colors.ink, paddingVertical: space(2) },
    filters: { flexDirection: 'row', flexWrap: 'wrap', gap: space(2), alignItems: 'center' },
    selectAll: {
      width: 34,
      height: 34,
      borderRadius: radius.pill,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.surface,
    },
    column: { gap: space(2) },
    tile: {
      flex: 1,
      aspectRatio: 1,
      borderRadius: radius.sm,
      overflow: 'hidden',
      backgroundColor: colors.surface,
      marginBottom: space(2),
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
  });
