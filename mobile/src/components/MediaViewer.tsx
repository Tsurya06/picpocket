/**
 * Full-screen photo/video viewer backed by a native horizontal FlatList (for
 * UI-thread swipe smoothness) plus per-page pinch-to-zoom, pan, and double-tap
 * zoom, 0ms cached thumbnail display, and 280ms debounced HD decryption.
 */
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Animated,
  FlatList,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type GestureResponderEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { useVideoPlayer, VideoView } from 'expo-video';
import Feather from '@expo/vector-icons/Feather';
import { describeTelegramError } from '../lib/telegram/errors';
import {
  getCachedOriginalUri,
  getCachedThumbnailUri,
  loadOriginalFile,
  loadThumbnailUri,
  saveFileToDocuments,
  type OriginalFile,
} from '../lib/media/files';
import type { MediaItem } from '../lib/media/types';
import { radius, space, useStyles, type Palette } from '../theme';

const MAX_SCALE = 4;
const DOUBLE_TAP_SCALE = 2.4;

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

const formatBytes = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
};

const formatDate = (value: number): string =>
  new Date(value).toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

function VideoStage({ uri }: { readonly uri: string }): React.JSX.Element {
  const player = useVideoPlayer(uri, (instance) => {
    instance.loop = true;
    instance.play();
  });
  return <VideoView player={player} style={videoStyles.video} nativeControls contentFit="contain" />;
}

interface Loaded {
  readonly loading: boolean;
  readonly file: OriginalFile | null;
  readonly error: string | null;
}

const emptyLoaded: Loaded = { loading: false, file: null, error: null };

/**
 * Photos open instantly from the locally-decrypted preview cache (no automatic
 * multi-MB download/decrypt on swipe). Full HD original is decrypted on demand
 * when the user taps Save (or HD), and videos/files load when opened.
 */
function useOriginal(item: MediaItem, current: boolean, forceHd: boolean): Loaded {
  const needsLoad = !item.localOnly && (item.kind !== 'photo' || forceHd);
  const [state, setState] = useState<Loaded>(() => {
    if (item.localOnly && item.localUri) {
      return { loading: false, file: { uri: item.localUri, mimeType: item.mimeType }, error: null };
    }
    const cached = getCachedOriginalUri(item);
    return cached
      ? { loading: false, file: cached, error: null }
      : { ...emptyLoaded, loading: current && needsLoad };
  });

  const [prevKey, setPrevKey] = useState(`${item.id}:${current ? 1 : 0}:${forceHd ? 1 : 0}`);
  const nextKey = `${item.id}:${current ? 1 : 0}:${forceHd ? 1 : 0}`;
  if (prevKey !== nextKey) {
    setPrevKey(nextKey);
    const cached = getCachedOriginalUri(item);
    setState(
      cached
        ? { loading: false, file: cached, error: null }
        : { ...emptyLoaded, loading: current && needsLoad },
    );
  }

  useEffect(() => {
    if (!current || !needsLoad || state.file !== null) return;
    let alive = true;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void loadOriginalFile(item, undefined, { signal: controller.signal })
        .then((file) => {
          if (alive) setState({ loading: false, file, error: null });
        })
        .catch((failure: unknown) => {
          if (!alive || controller.signal.aborted) return;
          setState({
            loading: false,
            file: null,
            error: failure instanceof Error ? failure.message : 'Could not open this item.',
          });
        });
    }, 180);
    return () => {
      alive = false;
      clearTimeout(timer);
      controller.abort();
    };
  }, [current, item, needsLoad, state.file]);

  return state;
}

interface TouchPoint {
  readonly pageX: number;
  readonly pageY: number;
}

interface PinchBase {
  readonly distance: number;
  readonly scale: number;
  readonly midX: number;
  readonly midY: number;
  readonly offsetX: number;
  readonly offsetY: number;
}

const ViewerPage = memo(function ViewerPage({
  item,
  width,
  height,
  current,
  forceHd,
  onToggleChrome,
  onZoomChange,
}: {
  readonly item: MediaItem;
  readonly width: number;
  readonly height: number;
  readonly current: boolean;
  readonly forceHd: boolean;
  readonly onToggleChrome: () => void;
  readonly onZoomChange: (zoomed: boolean) => void;
}): React.JSX.Element {
  const styles = useStyles(createStyles);
  const { loading, file, error } = useOriginal(item, current, forceHd);
  const [thumbUri, setThumbUri] = useState<string | null>(() => getCachedThumbnailUri(item));

  const [prevId, setPrevId] = useState(item.id);
  if (prevId !== item.id) {
    setPrevId(item.id);
    setThumbUri(getCachedThumbnailUri(item));
  }

  useEffect(() => {
    if (thumbUri) return;
    let alive = true;
    void loadThumbnailUri(item)
      .then((uri) => {
        if (alive && uri) setThumbUri(uri);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [item, thumbUri]);

  const [zoomScale] = useState(() => new Animated.Value(1));
  const [zoomX] = useState(() => new Animated.Value(0));
  const [zoomY] = useState(() => new Animated.Value(0));
  const scaleRef = useRef(1);
  const offsetRef = useRef({ x: 0, y: 0 });
  const dragStartRef = useRef({ x: 0, y: 0 });
  const panOriginRef = useRef({ x: 0, y: 0 });
  const pinchRef = useRef<PinchBase | null>(null);
  const lastTapRef = useRef(0);
  const tapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const movedRef = useRef(false);

  const resetZoom = useCallback(() => {
    scaleRef.current = 1;
    offsetRef.current = { x: 0, y: 0 };
    zoomScale.setValue(1);
    zoomX.setValue(0);
    zoomY.setValue(0);
    onZoomChange(false);
  }, [onZoomChange, zoomScale, zoomX, zoomY]);

  useEffect(() => {
    if (!current) resetZoom();
  }, [current, resetZoom]);

  useEffect(
    () => () => {
      if (tapTimerRef.current) clearTimeout(tapTimerRef.current);
    },
    [],
  );

  const maxOffset = useCallback(
    (scale: number) => ({
      x: (width * (scale - 1)) / 2,
      y: (height * (scale - 1)) / 2,
    }),
    [height, width],
  );

  const handleTap = useCallback(() => {
    const now = Date.now();
    if (now - lastTapRef.current < 280) {
      lastTapRef.current = 0;
      if (tapTimerRef.current) {
        clearTimeout(tapTimerRef.current);
        tapTimerRef.current = null;
      }
      if (item.kind !== 'photo') return;
      if (scaleRef.current > 1.02) {
        resetZoom();
      } else {
        scaleRef.current = DOUBLE_TAP_SCALE;
        offsetRef.current = { x: 0, y: 0 };
        zoomScale.setValue(DOUBLE_TAP_SCALE);
        zoomX.setValue(0);
        zoomY.setValue(0);
        onZoomChange(true);
      }
      return;
    }
    lastTapRef.current = now;
    tapTimerRef.current = setTimeout(() => {
      tapTimerRef.current = null;
      onToggleChrome();
    }, 230);
  }, [item.kind, onToggleChrome, onZoomChange, resetZoom, zoomScale, zoomX, zoomY]);

  const startPinch = (a: TouchPoint, b: TouchPoint): void => {
    pinchRef.current = {
      distance: Math.max(1, Math.hypot(a.pageX - b.pageX, a.pageY - b.pageY)),
      scale: scaleRef.current,
      midX: (a.pageX + b.pageX) / 2,
      midY: (a.pageY + b.pageY) / 2,
      offsetX: offsetRef.current.x,
      offsetY: offsetRef.current.y,
    };
    movedRef.current = true;
    onZoomChange(true);
  };

  const onTouchStart = (event: GestureResponderEvent): void => {
    if (item.kind !== 'photo') return;
    const [a, b] = event.nativeEvent.touches;
    if (a && b) {
      startPinch(a, b);
      return;
    }
    if (a) {
      movedRef.current = false;
      panOriginRef.current = { x: a.pageX, y: a.pageY };
      dragStartRef.current = { ...offsetRef.current };
    }
  };

  const onTouchMove = (event: GestureResponderEvent): void => {
    if (item.kind !== 'photo') return;
    const [a, b] = event.nativeEvent.touches;
    if (a && b) {
      if (!pinchRef.current) startPinch(a, b);
      const base = pinchRef.current;
      if (!base) return;
      const distance = Math.max(1, Math.hypot(a.pageX - b.pageX, a.pageY - b.pageY));
      const next = clamp(base.scale * (distance / base.distance), 1, MAX_SCALE);
      scaleRef.current = next;
      zoomScale.setValue(next);
      if (next <= 1.02) {
        offsetRef.current = { x: 0, y: 0 };
        zoomX.setValue(0);
        zoomY.setValue(0);
        return;
      }
      const bounds = maxOffset(next);
      const midX = (a.pageX + b.pageX) / 2;
      const midY = (a.pageY + b.pageY) / 2;
      const nextOffset = {
        x: clamp(base.offsetX + (midX - base.midX), -bounds.x, bounds.x),
        y: clamp(base.offsetY + (midY - base.midY), -bounds.y, bounds.y),
      };
      offsetRef.current = nextOffset;
      zoomX.setValue(nextOffset.x);
      zoomY.setValue(nextOffset.y);
      return;
    }

    pinchRef.current = null;
    if (!a) return;
    const dx = a.pageX - panOriginRef.current.x;
    const dy = a.pageY - panOriginRef.current.y;
    if (!movedRef.current && (Math.abs(dx) > 6 || Math.abs(dy) > 6)) {
      movedRef.current = true;
    }
    if (scaleRef.current <= 1.02) return;
    const bounds = maxOffset(scaleRef.current);
    const nextOffset = {
      x: clamp(dragStartRef.current.x + dx, -bounds.x, bounds.x),
      y: clamp(dragStartRef.current.y + dy, -bounds.y, bounds.y),
    };
    offsetRef.current = nextOffset;
    zoomX.setValue(nextOffset.x);
    zoomY.setValue(nextOffset.y);
  };

  const onTouchEnd = (event: GestureResponderEvent): void => {
    if (item.kind !== 'photo') {
      onToggleChrome();
      return;
    }
    const [a, b] = event.nativeEvent.touches;
    if (a && b) {
      startPinch(a, b);
      return;
    }
    if (pinchRef.current) {
      pinchRef.current = null;
      if (scaleRef.current <= 1.02) {
        resetZoom();
      } else {
        onZoomChange(true);
      }
      if (a) {
        panOriginRef.current = { x: a.pageX, y: a.pageY };
        dragStartRef.current = { ...offsetRef.current };
      }
      return;
    }
    if (a) return;
    if (!movedRef.current) {
      handleTap();
    }
  };

  const displayUri = file?.uri ?? thumbUri;

  return (
    <View
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onTouchEnd={onTouchEnd}
      style={[styles.page, { width, height }]}
    >
      {item.kind === 'photo' && displayUri ? (
        <Animated.Image
          source={{ uri: displayUri }}
          fadeDuration={0}
          style={{
            width,
            height,
            transform: [{ translateX: zoomX }, { translateY: zoomY }, { scale: zoomScale }],
          }}
          resizeMode="contain"
        />
      ) : null}

      {loading && (item.kind !== 'photo' || !displayUri) ? (
        <View style={styles.center}>
          <ActivityIndicator color="#ffffff" />
        </View>
      ) : null}

      {error && !displayUri ? (
        <View style={styles.center}>
          <Feather name="image" size={26} color="rgba(255,255,255,0.6)" />
          <Text style={styles.status}>{error}</Text>
        </View>
      ) : null}

      {file && item.kind === 'video' && current ? <VideoStage uri={file.uri} /> : null}

      {file && item.kind === 'file' ? (
        <View style={styles.fileCard}>
          <Feather name="file" size={30} color="#ffffff" />
          <Text style={styles.fileName}>{item.fileName}</Text>
          <Text style={styles.status}>
            {item.mimeType || 'application/octet-stream'} · {formatBytes(item.size)}
          </Text>
        </View>
      ) : null}
    </View>
  );
});

export interface MediaViewerProps {
  readonly items: readonly MediaItem[];
  readonly index: number;
  readonly onIndexChange: (index: number) => void;
  readonly onClose: () => void;
  readonly onDelete: (item: MediaItem) => Promise<void>;
  readonly onUpload?: (item: MediaItem) => void;
}

export function MediaViewer({
  items,
  index,
  onIndexChange,
  onClose,
  onDelete,
  onUpload,
}: MediaViewerProps): React.JSX.Element | null {
  const styles = useStyles(createStyles);
  const { width, height } = useWindowDimensions();
  const item = items[index] ?? null;
  const [chromeVisible, setChromeVisible] = useState(true);
  const [zoomed, setZoomed] = useState(false);
  const [hdIds, setHdIds] = useState<ReadonlySet<string>>(() => new Set());
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [infoOpen, setInfoOpen] = useState(false);
  const listRef = useRef<FlatList<MediaItem>>(null);

  const [prevIndex, setPrevIndex] = useState(index);
  if (prevIndex !== index) {
    setPrevIndex(index);
    setZoomed(false);
    setNote(null);
    setError(null);
  }

  const toggleChrome = useCallback(() => {
    setChromeVisible((current) => !current);
  }, []);

  const onScrollEnd = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      const page = Math.round(event.nativeEvent.contentOffset.x / Math.max(1, width));
      if (page >= 0 && page < items.length && page !== index) {
        onIndexChange(page);
      }
    },
    [index, items.length, onIndexChange, width],
  );

  if (!item) return null;

  const save = async (): Promise<void> => {
    setError(null);
    setNote('Saving…');
    try {
      const file = await loadOriginalFile(item);
      setHdIds((current) => (current.has(item.id) ? current : new Set(current).add(item.id)));
      const saved = await saveFileToDocuments(file.uri, item.fileName, item.mimeType);
      setNote(
        saved.publicFolder
          ? 'Saved to Downloads/PicPocket.'
          : 'Saved in app storage (rebuild APK for Downloads/PicPocket).',
      );
    } catch (failure) {
      setNote(null);
      setError(describeTelegramError(failure, 'Could not save this file.'));
    }
  };

  const confirmDelete = (): void => {
    Alert.alert(
      'Delete from channel?',
      `Remove "${item.fileName}" from Telegram? This cannot be undone.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: () => {
            onClose();
            void onDelete(item).catch(() => undefined);
          },
        },
      ],
    );
  };

  return (
    <Modal
      visible
      animationType="none"
      onRequestClose={onClose}
      statusBarTranslucent
      navigationBarTranslucent
      presentationStyle="overFullScreen"
    >
      <View style={styles.stage}>
        <FlatList
          ref={listRef}
          data={items}
          horizontal
          scrollEnabled={!zoomed}
          snapToInterval={width}
          snapToAlignment="start"
          decelerationRate="fast"
          disableIntervalMomentum
          showsHorizontalScrollIndicator={false}
          initialScrollIndex={Math.max(0, index)}
          getItemLayout={(_, itemIndex) => ({
            length: width,
            offset: width * itemIndex,
            index: itemIndex,
          })}
          keyExtractor={(entry) => entry.id}
          onMomentumScrollEnd={onScrollEnd}
          windowSize={3}
          initialNumToRender={1}
          maxToRenderPerBatch={2}
          removeClippedSubviews
          extraData={`${index}:${hdIds.size}`}
          renderItem={({ item: pageItem, index: pageIndex }) => (
            <ViewerPage
              item={pageItem}
              width={width}
              height={height}
              current={pageIndex === index}
              forceHd={hdIds.has(pageItem.id)}
              onToggleChrome={toggleChrome}
              onZoomChange={setZoomed}
            />
          )}
        />

        {chromeVisible ? (
          <>
            <View style={styles.header}>
              <Pressable accessibilityLabel="Close" onPress={onClose} style={styles.iconButton}>
                <Feather name="arrow-left" size={20} color="#ffffff" />
              </Pressable>
              <View style={styles.headerText}>
                <Text style={styles.name} numberOfLines={1}>
                  {item.fileName}
                </Text>
                <Text style={styles.sub} numberOfLines={1}>
                  {item.channelTitle} · {formatDate(item.takenAt)} · {formatBytes(item.size)}
                </Text>
              </View>
            </View>

            <View style={styles.footer}>
              <Text style={styles.sub} numberOfLines={1}>
                {item.source === 'vault'
                  ? 'Encrypted in your channel'
                  : 'Stored as normal Telegram media'}
              </Text>
              {item.caption ? (
                <Text style={styles.caption} numberOfLines={3}>
                  {item.caption}
                </Text>
              ) : null}
              {note ? <Text style={styles.note}>{note}</Text> : null}
              {error ? <Text style={styles.error}>{error}</Text> : null}
              <View style={styles.actions}>
                {!item.localOnly && item.kind === 'photo' && !hdIds.has(item.id) && !getCachedOriginalUri(item) ? (
                  <Pressable
                    onPress={() =>
                      setHdIds((current) => {
                        const next = new Set(current);
                        next.add(item.id);
                        return next;
                      })
                    }
                    style={styles.action}
                  >
                    <Feather name="maximize-2" size={15} color="#ffffff" />
                    <Text style={styles.actionLabel}>HD</Text>
                  </Pressable>
                ) : null}
                {item.localOnly && onUpload ? (
                  <Pressable
                    onPress={() => {
                      onUpload(item);
                      onClose();
                    }}
                    style={styles.action}
                  >
                    <Feather name="upload-cloud" size={16} color="#ffffff" />
                    <Text style={styles.actionLabel}>Upload</Text>
                  </Pressable>
                ) : null}
                {!item.localOnly ? (
                  <Pressable onPress={() => void save()} style={styles.action}>
                    <Feather name="download" size={16} color="#ffffff" />
                    <Text style={styles.actionLabel}>Save</Text>
                  </Pressable>
                ) : null}
                <Pressable onPress={() => setInfoOpen((v) => !v)} style={styles.action}>
                  <Feather name="info" size={16} color="#ffffff" />
                  <Text style={styles.actionLabel}>Info</Text>
                </Pressable>
                <Pressable onPress={confirmDelete} style={styles.action}>
                  <Feather name="trash-2" size={16} color="#ffffff" />
                  <Text style={styles.actionLabel}>Delete</Text>
                </Pressable>
                <Text style={styles.counter}>
                  {index + 1} / {items.length}
                </Text>
              </View>
            </View>
            {infoOpen ? (
              <Pressable style={styles.infoBackdrop} onPress={() => setInfoOpen(false)}>
                <Pressable style={styles.infoCard} onPress={() => undefined}>
                  <View style={styles.infoHeader}>
                    <Text style={styles.infoTitle}>Details</Text>
                    <Pressable hitSlop={8} onPress={() => setInfoOpen(false)}>
                      <Feather name="x" size={18} color="#ffffff" />
                    </Pressable>
                  </View>
                  <Text style={styles.infoRow}>
                    <Text style={styles.infoLabel}>Date: </Text>
                    {new Date(item.takenAt).toLocaleString()}
                  </Text>
                  <Text style={styles.infoRow} numberOfLines={2}>
                    <Text style={styles.infoLabel}>Name: </Text>
                    {item.fileName}
                  </Text>
                  {item.width > 0 && item.height > 0 ? (
                    <Text style={styles.infoRow}>
                      <Text style={styles.infoLabel}>Resolution: </Text>
                      {item.width} × {item.height}
                    </Text>
                  ) : null}
                  <Text style={styles.infoRow}>
                    <Text style={styles.infoLabel}>Size: </Text>
                    {item.size > 0 ? formatBytes(item.size) : 'Unknown'}
                  </Text>
                  <Text style={styles.infoRow}>
                    <Text style={styles.infoLabel}>Type: </Text>
                    {item.mimeType || item.kind}
                  </Text>
                  <Text style={styles.infoRow}>
                    <Text style={styles.infoLabel}>Backup: </Text>
                    {item.localOnly
                      ? 'On this phone only (Not backed up)'
                      : item.source === 'vault'
                        ? 'Encrypted in Telegram Vault'
                        : 'Stored in Telegram'}
                  </Text>
                </Pressable>
              </Pressable>
            ) : null}
          </>
        ) : null}
      </View>
    </Modal>
  );
}

const videoStyles = StyleSheet.create({
  video: { width: '100%', height: '100%' },
});

const createStyles = (colors: Palette) =>
  StyleSheet.create({
    stage: { flex: 1, backgroundColor: '#0b0c0f' },
    page: { alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
    center: { position: 'absolute', alignItems: 'center', gap: space(3), paddingHorizontal: space(6) },
    status: { color: 'rgba(255,255,255,0.7)', fontSize: 12, textAlign: 'center' },
    header: {
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      flexDirection: 'row',
      alignItems: 'center',
      gap: space(3),
      paddingTop: space(12),
      paddingHorizontal: space(4),
      paddingBottom: space(4),
      backgroundColor: 'rgba(11,12,15,0.72)',
    },
    headerText: { flex: 1 },
    name: { color: '#ffffff', fontSize: 14, fontWeight: '600' },
    sub: { color: 'rgba(255,255,255,0.6)', fontSize: 11, marginTop: 2 },
    iconButton: {
      width: 40,
      height: 40,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: radius.pill,
      backgroundColor: 'rgba(255,255,255,0.12)',
    },
    footer: {
      position: 'absolute',
      left: 0,
      right: 0,
      bottom: 0,
      paddingHorizontal: space(4),
      paddingTop: space(4),
      paddingBottom: space(8),
      gap: space(2),
      backgroundColor: 'rgba(11,12,15,0.72)',
    },
    caption: { color: 'rgba(255,255,255,0.8)', fontSize: 12, lineHeight: 17 },
    note: { color: colors.success, fontSize: 11 },
    error: { color: colors.danger, fontSize: 11 },
    actions: { flexDirection: 'row', alignItems: 'center', gap: space(2), flexWrap: 'wrap' },
    action: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: space(2),
      paddingVertical: space(2),
      paddingHorizontal: space(3),
      borderRadius: radius.pill,
      backgroundColor: 'rgba(255,255,255,0.12)',
    },
    actionLabel: { color: '#ffffff', fontSize: 12, fontWeight: '600' },
    counter: {
      marginLeft: 'auto',
      color: 'rgba(255,255,255,0.7)',
      fontSize: 12,
      backgroundColor: 'rgba(255,255,255,0.12)',
      paddingHorizontal: space(3),
      paddingVertical: space(1.5),
      borderRadius: radius.pill,
      overflow: 'hidden',
    },
    fileCard: {
      alignItems: 'center',
      gap: space(3),
      padding: space(6),
      borderRadius: radius.lg,
      backgroundColor: 'rgba(255,255,255,0.06)',
      maxWidth: '90%',
    },
    fileName: { color: '#ffffff', fontSize: 14, fontWeight: '500', textAlign: 'center' },
    infoBackdrop: {
      ...StyleSheet.absoluteFill,
      backgroundColor: 'rgba(0,0,0,0.55)',
      justifyContent: 'flex-end',
      padding: space(4),
    },
    infoCard: {
      backgroundColor: '#16181d',
      borderRadius: radius.lg,
      padding: space(4),
      gap: space(2),
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: 'rgba(255,255,255,0.14)',
    },
    infoHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginBottom: space(1),
    },
    infoTitle: { color: '#ffffff', fontSize: 16, fontWeight: '600' },
    infoRow: { color: '#e5e7eb', fontSize: 13, lineHeight: 19 },
    infoLabel: { color: 'rgba(255,255,255,0.55)', fontWeight: '500' },
  });
