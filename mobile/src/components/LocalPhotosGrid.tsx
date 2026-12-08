/**
 * Grid of what is on this phone, from the folders the user picked.
 *
 * Tapping a photo opens it (never uploads). Photos that are not in the vault
 * carry a small upload badge; tapping that badge uploads that one photo, and
 * the header button uploads everything pending. Photos already in the vault
 * have no badge, exactly like Google Photos.
 *
 * Pinch changes how many photos fit in a row without re-rendering anything
 * until the fingers lift (see useGridZoom).
 */
import { memo, useLayoutEffect, useMemo, useRef, useState, type JSX } from 'react';
import {
  ActivityIndicator,
  Animated,
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Image } from 'expo-image';
import Feather from '@expo/vector-icons/Feather';
import { space, useStyles, useTheme, type Palette } from '../theme';
import { GALLERY_GAP } from '../lib/media/grouping';
import { useGridZoom } from '../lib/media/useGridZoom';
import { Button } from '../ui';
import type { LocalPhoto } from '../lib/folders/useLocalLibrary';

interface Props {
  readonly items: readonly LocalPhoto[];
  readonly loading: boolean;
  readonly error: string | null;
  readonly uploadingId: string | null;
  readonly hasFolders: boolean;
  readonly hasChannel: boolean;
  readonly onRefresh: () => void;
  readonly onUpload: (photo: LocalPhoto) => void;
  readonly onPreview: (photo: LocalPhoto) => void;
  readonly onAddFolder: () => void;
}

const GAP = GALLERY_GAP;
const MIN_COLUMNS = 2;
const MAX_COLUMNS = 6;
/** Each pinch step is at most one column, so the snap is a small nudge. */
const clampColumns = (value: number): number =>
  Math.min(MAX_COLUMNS, Math.max(MIN_COLUMNS, value));

interface Row {
  readonly id: string;
  /** `null` pads the row so the last row keeps the same tile width. */
  readonly photos: readonly (LocalPhoto | null)[];
}

/* Memoized so stopping the list for a pinch does not re-render every tile. */
const Tile = memo(function Tile({
  photo,
  uploading,
  onUpload,
  onPreview,
}: {
  photo: LocalPhoto;
  uploading: boolean;
  onUpload: (photo: LocalPhoto) => void;
  onPreview: (photo: LocalPhoto) => void;
}): JSX.Element {
  const styles = useStyles(createStyles);
  const { palette } = useTheme();
  const [broken, setBroken] = useState(false);
  const isVideo = photo.file.kind === 'video';

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${photo.file.name}${photo.uploaded ? ', backed up' : ', not backed up'}`}
      onPress={() => onPreview(photo)}
      style={({ pressed }) => [styles.tile, pressed ? styles.tilePressed : null]}
    >
      {isVideo || broken ? (
        <View style={styles.videoBox}>
          <Feather name={isVideo ? 'film' : 'image'} size={20} color={palette.muted} />
        </View>
      ) : (
        <Image
          source={{ uri: photo.file.file.uri }}
          style={styles.image}
          contentFit="cover"
          recyclingKey={photo.id}
          cachePolicy="memory-disk"
          allowDownscaling
          transition={0}
          onError={() => setBroken(true)}
        />
      )}

      {/* Like Google Photos: only a not-backed-up photo carries a badge, and
          tapping the badge (not the photo) is what uploads it. Backed-up photos
          are left clean. */}
      {uploading ? (
        <View style={styles.badge}>
          <ActivityIndicator size="small" color="#ffffff" />
        </View>
      ) : !photo.uploaded ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Upload ${photo.file.name}`}
          hitSlop={8}
          onPress={() => onUpload(photo)}
          style={styles.badge}
        >
          <Feather name="upload-cloud" size={13} color="#ffffff" />
        </Pressable>
      ) : null}
    </Pressable>
  );
});

export function LocalPhotosGrid({
  items,
  loading,
  error,
  uploadingId,
  hasFolders,
  hasChannel,
  onRefresh,
  onUpload,
  onPreview,
  onAddFolder,
}: Props): JSX.Element {
  const styles = useStyles(createStyles);
  const { palette } = useTheme();

  const [columns, setColumns] = useState(3);
  const [pulling, setPulling] = useState(false);
  const [prevLoading, setPrevLoading] = useState(loading);
  if (prevLoading !== loading) {
    setPrevLoading(loading);
    if (!loading && pulling) setPulling(false);
  }
  const columnsRef = useRef(columns);
  const listRef = useRef<FlatList<Row>>(null);
  /** The layout swap that follows the snap animation, applied in one frame. */
  const settledLayout = useRef<{ settled: number; focalY: number; offset: number } | null>(null);

  const zoom = useGridZoom({
    minScale: 0.45,
    maxScale: 2.5,
    snap: (factor) => {
      const from = columnsRef.current;
      const next = clampColumns(Math.round(from / factor));
      return from / next;
    },
    commit: (settled, anchor) => {
      const next = clampColumns(Math.round(columnsRef.current / settled));
      settledLayout.current = { settled, focalY: anchor.focalY, offset: anchor.offset };
      columnsRef.current = next;
      setColumns(next);
    },
  });

  /*
   * Resetting the transform in the same frame the new rows render keeps the
   * swap invisible: the old grid at `settled` looks exactly like the new one.
   * The scroll offset is moved by the same ratio so the pinch stays put.
   */
  useLayoutEffect(() => {
    const pendingLayout = settledLayout.current;
    if (!pendingLayout) return;
    settledLayout.current = null;
    zoom.reset();
    const { settled, focalY, offset } = pendingLayout;
    const next = (offset + focalY) * settled - focalY;
    if (Math.abs(next - offset) > 1) {
      listRef.current?.scrollToOffset({ offset: Math.max(0, next), animated: false });
    }
  });

  /*
   * Rows of `columns` photos. Chunking by hand (instead of FlatList's
   * numColumns) means a new column count is a plain data change: the list keeps
   * its scroll position and never has to be remounted.
   */
  const rows = useMemo<Row[]>(() => {
    const out: Row[] = [];
    for (let start = 0; start < items.length; start += columns) {
      const photos: (LocalPhoto | null)[] = items.slice(start, start + columns);
      while (photos.length < columns) photos.push(null);
      out.push({ id: `r${start}`, photos });
    }
    return out;
  }, [columns, items]);

  const header = error ? (
    <View style={styles.header}>
      <Text style={styles.error}>{error}</Text>
    </View>
  ) : undefined;

  const {
    hostRef: zoomHostRef,
    style: zoomStyle,
    onLayout: zoomOnLayout,
    panHandlers: zoomPanHandlers,
    zooming,
    onScroll: zoomOnScroll,
  } = zoom;

  return (
    /* Rasterize the scaled grid as one layer instead of redrawing every tile
       on each pinch frame: that is what keeps the zoom on the GPU. */
    <Animated.View
      ref={zoomHostRef}
      renderToHardwareTextureAndroid
      style={[styles.list, zoomStyle]}
      onLayout={zoomOnLayout}
      {...zoomPanHandlers}
    >
      <FlatList
        ref={listRef}
        data={rows}
        keyExtractor={(row) => row.id}
        style={styles.listFill}
        contentContainerStyle={styles.content}
        initialNumToRender={6}
        maxToRenderPerBatch={6}
        windowSize={7}
        removeClippedSubviews={false}
        scrollEnabled={!zooming}
        onScroll={zoomOnScroll}
        scrollEventThrottle={16}
        refreshControl={
          <RefreshControl
            refreshing={pulling || (loading && items.length === 0)}
            onRefresh={() => {
              setPulling(true);
              onRefresh();
            }}
            tintColor={palette.accent}
          />
        }
        ListHeaderComponent={header}
        renderItem={({ item: row }) => (
          <View style={styles.row}>
            {row.photos.map((photo, index) =>
              photo ? (
                <Tile
                  key={photo.id}
                  photo={photo}
                  uploading={uploadingId === photo.id}
                  onUpload={onUpload}
                  onPreview={onPreview}
                />
              ) : (
                <View key={`pad-${row.id}-${index}`} style={styles.filler} />
              ),
            )}
          </View>
        )}
        ListEmptyComponent={
          loading ? (
            <View />
          ) : (
            <View style={styles.empty}>
              <Feather name="image" size={26} color={palette.muted} />
              <Text style={styles.emptyTitle}>
                {!hasFolders
                  ? 'Show photos from a folder'
                  : !hasChannel
                    ? 'Pick a vault channel first'
                    : 'Nothing in these folders yet'}
              </Text>
              <Text style={styles.emptyText}>
                {!hasFolders
                  ? 'Pick Camera or Download and the phone’s photos show up here, even before they are uploaded.'
                  : !hasChannel
                    ? 'Choose one in Settings, then come back: photos already on the phone will be listed here without uploading them.'
                    : 'Photos you add to the folder appear here.'}
              </Text>
              {!hasFolders ? (
                <Button label="Add folder" small variant="secondary" onPress={onAddFolder} />
              ) : null}
            </View>
          )
        }
      />
    </Animated.View>
  );
}

const createStyles = (colors: Palette) =>
  StyleSheet.create({
    list: { flex: 1 },
    listFill: { flex: 1 },
    content: { paddingBottom: 104, flexGrow: 1 },
    row: { flexDirection: 'row', gap: GAP, marginBottom: GAP },
    header: { paddingHorizontal: space(4), paddingTop: space(1), paddingBottom: space(2) },
    error: { fontSize: 12, color: colors.danger },
    filler: { flex: 1 },
    tile: {
      flex: 1,
      aspectRatio: 1,
      borderRadius: 1,
      overflow: 'hidden',
      backgroundColor: colors.elevated,
    },
    tilePressed: { opacity: 0.75 },
    image: { width: '100%', height: '100%' },
    videoBox: { flex: 1, alignItems: 'center', justifyContent: 'center' },
    badge: {
      position: 'absolute',
      right: 4,
      bottom: 4,
      width: 26,
      height: 26,
      borderRadius: 13,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: 'rgba(0,0,0,0.60)',
    },
    empty: { alignItems: 'center', gap: space(2), paddingHorizontal: space(8), paddingTop: space(12) },
    emptyTitle: { fontSize: 15, fontWeight: '600', color: colors.ink, textAlign: 'center' },
    emptyText: { fontSize: 12, lineHeight: 18, color: colors.muted, textAlign: 'center' },
  });
