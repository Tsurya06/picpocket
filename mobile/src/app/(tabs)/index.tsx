/**
 * Photos tab: the channel timeline, decrypted on the phone, with upload.
 * Mirrors the web gallery: 3-column grid, filters, pull to refresh, viewer.
 */
import { useCallback, useEffect, useMemo, useState, type JSX } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Image,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import Feather from '@expo/vector-icons/Feather';
import { useVault } from '../../state/VaultProvider';
import { fetchTimelinePage } from '../../lib/media/timeline';
import { loadThumbnailUri } from '../../lib/media/files';
import { pickMedia, uploadAssets, type UploadProgress } from '../../lib/media/upload';
import { telegramService, type TimelineOffset } from '../../lib/telegram/service';
import type { MediaItem } from '../../lib/media/types';
import { MediaViewer } from '../../components/MediaViewer';
import { Button, Chip, Notice, ProgressBar, Screen } from '../../ui';
import { radius, space, useStyles, useTheme, type Palette } from '../../theme';

type Filter = 'all' | 'photo' | 'video' | 'file';

const duration = (seconds: number | undefined): string => {
  if (!seconds) return '';
  const total = Math.round(seconds);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
};

function MediaTile({
  item,
  onPress,
}: {
  item: MediaItem;
  onPress: () => void;
}): JSX.Element {
  const styles = useStyles(createStyles);
  const { palette } = useTheme();
  const [uri, setUri] = useState<string | null>(null);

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
    <Pressable style={styles.tile} onPress={onPress}>
      {uri ? (
        <Image source={{ uri }} style={styles.tileImage} resizeMode="cover" />
      ) : (
        <View style={styles.tileFallback}>
          {item.kind === 'file' ? (
            <Feather name="file-text" size={20} color={palette.muted} />
          ) : (
            <Feather
              name={item.kind === 'video' ? 'film' : 'image'}
              size={20}
              color={palette.muted}
            />
          )}
        </View>
      )}
      {item.kind === 'video' ? (
        <View style={styles.tileBadge}>
          <Feather name="play" size={10} color="#ffffff" />
          {item.duration ? <Text style={styles.tileBadgeText}>{duration(item.duration)}</Text> : null}
        </View>
      ) : null}
      {item.source === 'vault' ? (
        <View style={styles.lockDot}>
          <Feather name="lock" size={9} color="#ffffff" />
        </View>
      ) : null}
    </Pressable>
  );
}

export default function PhotosScreen(): JSX.Element {
  const { channel, account } = useVault();
  const { palette } = useTheme();
  const styles = useStyles(createStyles);

  const [items, setItems] = useState<MediaItem[]>([]);
  const [cursor, setCursor] = useState<TimelineOffset | undefined>(undefined);
  const [exhausted, setExhausted] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [skipped, setSkipped] = useState(0);
  const [filter, setFilter] = useState<Filter>('all');
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const [uploading, setUploading] = useState<UploadProgress | null>(null);

  const loadFirst = useCallback(async (): Promise<void> => {
    if (!channel) {
      setItems([]);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const page = await fetchTimelinePage(channel.id);
      setItems(page.items);
      setSkipped(page.skipped);
      setCursor(page.next);
      setExhausted(!page.next);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not read this channel.');
    } finally {
      setLoading(false);
    }
  }, [channel]);

  useEffect(() => {
    setItems([]);
    setCursor(undefined);
    setExhausted(false);
    setNote(null);
    void loadFirst();
  }, [loadFirst]);

  const loadMore = useCallback(async (): Promise<void> => {
    if (!channel || !cursor || loading || loadingMore) return;
    setLoadingMore(true);
    try {
      const page = await fetchTimelinePage(channel.id, cursor);
      setItems((current) => {
        const known = new Set(current.map((entry) => entry.id));
        const merged = [...current, ...page.items.filter((entry) => !known.has(entry.id))];
        return merged.sort((a, b) => b.takenAt - a.takenAt);
      });
      setSkipped((current) => current + page.skipped);
      setCursor(page.next);
      setExhausted(!page.next);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not load more items.');
    } finally {
      setLoadingMore(false);
    }
  }, [channel, cursor, loading, loadingMore]);

  const visible = useMemo(
    () => (filter === 'all' ? items : items.filter((item) => item.kind === filter)),
    [filter, items],
  );

  useEffect(() => {
    setViewerIndex((current) => {
      if (current === null) return null;
      if (visible.length === 0) return null;
      return Math.min(current, visible.length - 1);
    });
  }, [visible.length]);

  const upload = async (): Promise<void> => {
    if (!channel) {
      setError('Pick a vault channel in Settings first.');
      return;
    }
    setError(null);
    setNote(null);
    try {
      const assets = await pickMedia();
      if (assets.length === 0) return;
      setUploading({ total: assets.length, completed: 0, currentName: '', fraction: 0 });
      const result = await uploadAssets(channel.id, assets, setUploading);
      setUploading(null);
      if (result.uploaded > 0) {
        setNote(`${result.uploaded} item${result.uploaded === 1 ? '' : 's'} uploaded and encrypted.`);
        await loadFirst();
      }
      if (result.failed.length > 0) {
        setError(
          `${result.failed.length} could not upload — ${result.failed[0]?.reason ?? 'unknown error'}`,
        );
      }
    } catch (failure) {
      setUploading(null);
      setError(failure instanceof Error ? failure.message : 'Upload failed.');
    }
  };

  const remove = useCallback(async (item: MediaItem): Promise<void> => {
    const ids = [item.messageId];
    if (item.thumbMessageId !== undefined) ids.push(item.thumbMessageId);
    await telegramService.deleteMessages(item.channelId, ids);
    setItems((current) => current.filter((entry) => entry.id !== item.id));
    setNote('Deleted from the channel.');
  }, []);

  const counts = useMemo(
    () => ({
      all: items.length,
      photo: items.filter((item) => item.kind === 'photo').length,
      video: items.filter((item) => item.kind === 'video').length,
      file: items.filter((item) => item.kind === 'file').length,
    }),
    [items],
  );

  return (
    <Screen style={styles.screen}>
      <FlatList
        data={visible}
        keyExtractor={(item) => item.id}
        numColumns={3}
        columnWrapperStyle={styles.column}
        contentContainerStyle={styles.list}
        refreshControl={
          <RefreshControl refreshing={loading} onRefresh={() => void loadFirst()} tintColor={palette.accent} />
        }
        onEndReachedThreshold={0.6}
        onEndReached={() => void loadMore()}
        ListHeaderComponent={
          <View style={styles.header}>
            <View style={styles.titleRow}>
              <View style={styles.headerText}>
                <Text style={styles.title}>{channel ? channel.title : 'No channel selected'}</Text>
                <Text style={styles.subtitle}>
                  {account ? `Signed in as ${account.displayName}` : 'Pick a channel in Settings.'}
                  {items.length > 0 ? ` · ${items.length} item${items.length === 1 ? '' : 's'}` : ''}
                  {skipped > 0 ? ` · ${skipped} locked` : ''}
                </Text>
              </View>
              <Button
                label="Upload"
                icon={<Feather name="upload" size={16} color={palette.accentInk} />}
                onPress={() => void upload()}
                disabled={!channel || uploading !== null}
              />
            </View>

            {uploading ? (
              <ProgressBar
                fraction={
                  uploading.total > 0
                    ? (uploading.completed + uploading.fraction) / uploading.total
                    : 0
                }
                label={`Uploading ${uploading.completed + 1}/${uploading.total} · ${uploading.currentName}`}
              />
            ) : null}

            {error ? <Notice tone="error">{error}</Notice> : null}
            {note ? <Notice tone="success">{note}</Notice> : null}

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
              <Chip label={`Files ${counts.file}`} active={filter === 'file'} onPress={() => setFilter('file')} />
            </View>
          </View>
        }
        renderItem={({ item, index }) => (
          <MediaTile item={item} onPress={() => setViewerIndex(index)} />
        )}
        ListEmptyComponent={
          loading ? (
            <View style={styles.center}>
              <ActivityIndicator color={palette.accent} />
              <Text style={styles.empty}>Reading the channel…</Text>
            </View>
          ) : (
            <View style={styles.center}>
              <Feather name="image" size={24} color={palette.muted} />
              <Text style={styles.empty}>
                {channel
                  ? 'Nothing here yet. Upload a photo, or open the web app and refresh.'
                  : 'Choose a vault channel in Settings to see its photos.'}
              </Text>
            </View>
          )
        }
        ListFooterComponent={
          <View style={styles.footer}>
            {loadingMore ? <ActivityIndicator color={palette.accent} /> : null}
            {!loadingMore && !exhausted && items.length > 0 ? (
              <Button label="Load older" variant="secondary" small onPress={() => void loadMore()} />
            ) : null}
            {exhausted && items.length > 0 ? (
              <Text style={styles.endText}>That is the whole channel.</Text>
            ) : null}
          </View>
        }
      />

      {viewerIndex !== null ? (
        <MediaViewer
          items={visible}
          index={viewerIndex}
          onIndexChange={setViewerIndex}
          onClose={() => setViewerIndex(null)}
          onDelete={remove}
        />
      ) : null}
    </Screen>
  );
}

const createStyles = (colors: Palette) =>
  StyleSheet.create({
    screen: { padding: 0 },
    list: { padding: space(4), paddingBottom: space(12) },
    header: { gap: space(3), marginBottom: space(3) },
    titleRow: { flexDirection: 'row', alignItems: 'center', gap: space(3) },
    headerText: { flex: 1, gap: 2 },
    title: { fontSize: 22, fontWeight: '600', color: colors.ink },
    subtitle: { fontSize: 12, color: colors.muted },
    filters: { flexDirection: 'row', flexWrap: 'wrap', gap: space(2) },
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
  });
