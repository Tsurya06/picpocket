/**
 * Full screen photo/video viewer that behaves like a phone gallery: the pages
 * sit side by side, so swiping drags the next photo in with your finger instead
 * of sliding one picture off an empty stage. Pinch or double-tap to zoom, tap
 * once to hide everything but the photo. Videos and files keep their own
 * controls and can still be swiped between.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Animated,
  Image,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type GestureResponderEvent,
} from 'react-native';
import { useVideoPlayer, VideoView } from 'expo-video';
import Feather from '@expo/vector-icons/Feather';
import { loadOriginalFile, saveFileToDocuments, type OriginalFile } from '../lib/media/files';
import type { MediaItem } from '../lib/media/types';
import { radius, space, useStyles, type Palette } from '../theme';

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

const MAX_SCALE = 4;
const DOUBLE_TAP_SCALE = 2.4;
const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

function VideoStage({ uri }: { uri: string }): React.JSX.Element {
  const player = useVideoPlayer(uri, (instance) => {
    instance.loop = false;
    instance.play();
  });
  return <VideoView player={player} style={videoStyles.video} nativeControls contentFit="contain" />;
}

interface Loaded {
  readonly loading: boolean;
  readonly file: OriginalFile | null;
  readonly error: string | null;
  readonly progress: number;
}

const emptyLoaded: Loaded = { loading: false, file: null, error: null, progress: 0 };

/** Downloads (and decrypts) one item, once per id, showing progress only where asked. */
function useOriginal(item: MediaItem, live: boolean): Loaded {
  const [state, setState] = useState<Loaded>({ ...emptyLoaded, loading: true });
  // Becoming the visible page must not re-run the load (and flash a spinner):
  // only the progress reporting follows the `live` flag.
  const liveRef = useRef(live);
  useEffect(() => {
    liveRef.current = live;
  }, [live]);

  const [prevItem, setPrevItem] = useState(item);
  if (prevItem !== item) {
    setPrevItem(item);
    setState({ ...emptyLoaded, loading: true });
  }

  useEffect(() => {
    let alive = true;
    // Closing the viewer mid-download cancels the decrypt that would otherwise
    // run on the JS thread for a file nobody is going to look at.
    const controller = new AbortController();
    void loadOriginalFile(
      item,
      (fraction) => {
        if (alive && liveRef.current) {
          setState((current) => ({ ...current, progress: fraction }));
        }
      },
      { signal: controller.signal },
    )
      .then((file) => {
        if (alive) setState({ loading: false, file, error: null, progress: 1 });
      })
      .catch((failure: unknown) => {
        if (!alive) return;
        setState({
          loading: false,
          file: null,
          error: failure instanceof Error ? failure.message : 'Could not open this item.',
          progress: 0,
        });
      });
    return () => {
      alive = false;
      controller.abort();
    };
  }, [item]);

  return state;
}

interface Zoom {
  readonly scale: Animated.Value;
  readonly x: Animated.Value;
  readonly y: Animated.Value;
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

type GestureMode = 'idle' | 'swipe' | 'pan' | 'pinch';

interface Gesture {
  mode: GestureMode;
  startX: number;
  startY: number;
  lastX: number;
  lastTime: number;
  startTime: number;
  moved: boolean;
  velocity: number;
}

const idleGesture: Gesture = {
  mode: 'idle',
  startX: 0,
  startY: 0,
  lastX: 0,
  lastTime: 0,
  startTime: 0,
  moved: false,
  velocity: 0,
};

interface PageProps {
  readonly item: MediaItem;
  readonly left: number;
  readonly width: number;
  readonly height: number;
  readonly current: boolean;
  readonly zoom: Zoom;
}

function ViewerPage({ item, left, width, height, current, zoom }: PageProps): React.JSX.Element {
  const styles = useStyles(createStyles);
  const { loading, file, error, progress } = useOriginal(item, current);

  return (
    <View style={[styles.page, { left, width, height }]}>
      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator color="#ffffff" />
          <Text style={styles.status}>
            {item.source === 'vault' ? 'Downloading & decrypting…' : 'Downloading…'}
            {progress > 0 ? ` ${Math.round(progress * 100)}%` : ''}
          </Text>
        </View>
      ) : null}

      {error ? (
        <View style={styles.center}>
          <Feather name="image" size={26} color="rgba(255,255,255,0.6)" />
          <Text style={styles.status}>{error}</Text>
        </View>
      ) : null}

      {file && item.kind === 'photo' ? (
        current ? (
          <Animated.Image
            source={{ uri: file.uri }}
            style={[
              styles.image,
              { width, height, transform: [{ translateX: zoom.x }, { translateY: zoom.y }, { scale: zoom.scale }] },
            ]}
            resizeMode="contain"
          />
        ) : (
          <Image source={{ uri: file.uri }} style={[styles.image, { width, height }]} resizeMode="contain" />
        )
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
}

export interface MediaViewerProps {
  readonly items: readonly MediaItem[];
  readonly index: number;
  readonly onIndexChange: (index: number) => void;
  readonly onClose: () => void;
  readonly onDelete: (item: MediaItem) => Promise<void>;
}

export function MediaViewer({
  items,
  index,
  onIndexChange,
  onClose,
  onDelete,
}: MediaViewerProps): React.JSX.Element | null {
  const styles = useStyles(createStyles);
  const { width, height } = useWindowDimensions();
  const item = items[index] ?? null;
  const [chromeVisible, setChromeVisible] = useState(true);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  // The strip is scrolled with one animated value, so a page never has to be
  // re-mounted to move: pages are placed at their own index and only the strip
  // scrolls. That is what makes the neighbour follow the finger.
  const [scroll] = useState(() => new Animated.Value(index * width));
  const [zoomScale] = useState(() => new Animated.Value(1));
  const [zoomX] = useState(() => new Animated.Value(0));
  const [zoomY] = useState(() => new Animated.Value(0));
  const zoom = useMemo<Zoom>(
    () => ({ scale: zoomScale, x: zoomX, y: zoomY }),
    [zoomScale, zoomX, zoomY],
  );

  const scaleRef = useRef(1);
  const offsetRef = useRef({ x: 0, y: 0 });
  const dragStartRef = useRef({ x: 0, y: 0 });
  /** Where the strip actually sits, so grabbing it mid-animation never jumps. */
  const scrollBaseRef = useRef(index * width);
  const pinchRef = useRef<PinchBase | null>(null);
  /** Multi-touch is tracked from raw touch events: PanResponder drops fingers
   * that land after the gesture started, which is why pinch never fired. */
  const gestureRef = useRef<Gesture>({ ...idleGesture });
  const lastTapRef = useRef(0);
  const tapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const resetZoom = useCallback((): void => {
    scaleRef.current = 1;
    offsetRef.current = { x: 0, y: 0 };
    zoomScale.setValue(1);
    zoomX.setValue(0);
    zoomY.setValue(0);
  }, [zoomScale, zoomX, zoomY]);

  const [prevIndex, setPrevIndex] = useState(index);
  if (prevIndex !== index) {
    setPrevIndex(index);
    setNote(null);
    setError(null);
  }

  useEffect(() => {
    resetZoom();
    scrollBaseRef.current = index * width;
    scroll.setValue(index * width);
  }, [index, resetZoom, scroll, width]);

  useEffect(
    () => () => {
      if (tapTimerRef.current) clearTimeout(tapTimerRef.current);
    },
    [],
  );

  const maxOffset = useCallback(
    (scale: number): { x: number; y: number } => ({
      x: (width * (scale - 1)) / 2,
      y: (height * (scale - 1)) / 2,
    }),
    [height, width],
  );

  const toggleZoom = useCallback((): void => {
    if (scaleRef.current > 1) {
      resetZoom();
      return;
    }
    const bounds = maxOffset(DOUBLE_TAP_SCALE);
    offsetRef.current = { x: 0, y: 0 };
    scaleRef.current = DOUBLE_TAP_SCALE;
    zoomScale.setValue(DOUBLE_TAP_SCALE);
    zoomX.setValue(clamp(0, -bounds.x, bounds.x));
    zoomY.setValue(clamp(0, -bounds.y, bounds.y));
  }, [maxOffset, resetZoom, zoomScale, zoomX, zoomY]);

  const handleTap = useCallback((): void => {
    const now = Date.now();
    if (now - lastTapRef.current < 280) {
      lastTapRef.current = 0;
      if (tapTimerRef.current) {
        clearTimeout(tapTimerRef.current);
        tapTimerRef.current = null;
      }
      if (item?.kind === 'photo') toggleZoom();
      return;
    }
    lastTapRef.current = now;
    tapTimerRef.current = setTimeout(() => {
      tapTimerRef.current = null;
      setChromeVisible((current) => !current);
    }, 230);
  }, [item?.kind, toggleZoom]);

  const settle = useCallback(
    (dx: number, vx: number): void => {
      const fling = Math.abs(vx) > 0.35;
      const far = Math.abs(dx) > width * 0.22;
      const towardsNext = dx < 0;
      const target = towardsNext ? index + 1 : index - 1;
      if ((far || fling) && target >= 0 && target < items.length) {
        Animated.timing(scroll, {
          toValue: target * width,
          duration: 190,
          useNativeDriver: true,
        }).start(() => onIndexChange(target));
        return;
      }
      Animated.spring(scroll, {
        toValue: index * width,
        useNativeDriver: true,
        bounciness: 2,
        speed: 18,
      }).start();
    },
    [index, items.length, onIndexChange, scroll, width],
  );

  const beginSingleTouch = useCallback(
    (pageX: number, pageY: number): void => {
      dragStartRef.current = { ...offsetRef.current };
      const now = Date.now();
      gestureRef.current = {
        mode: scaleRef.current > 1 ? 'pan' : 'idle',
        startX: pageX,
        startY: pageY,
        lastX: pageX,
        lastTime: now,
        startTime: now,
        moved: false,
        velocity: 0,
      };
      scroll.stopAnimation((value) => {
        scrollBaseRef.current = typeof value === 'number' ? value : index * width;
      });
    },
    [index, scroll, width],
  );

  const startPinch = useCallback((a: TouchPoint, b: TouchPoint): void => {
    pinchRef.current = {
      distance: Math.max(1, Math.hypot(a.pageX - b.pageX, a.pageY - b.pageY)),
      scale: scaleRef.current,
      midX: (a.pageX + b.pageX) / 2,
      midY: (a.pageY + b.pageY) / 2,
      offsetX: offsetRef.current.x,
      offsetY: offsetRef.current.y,
    };
    gestureRef.current.mode = 'pinch';
    gestureRef.current.moved = true;
  }, []);

  const onTouchStart = (event: GestureResponderEvent): void => {
    const [a, b] = event.nativeEvent.touches;
    if (a && b) {
      startPinch(a, b);
      return;
    }
    if (a) beginSingleTouch(a.pageX, a.pageY);
  };

  const onTouchMove = (event: GestureResponderEvent): void => {
    const [a, b] = event.nativeEvent.touches;
    const gesture = gestureRef.current;

    // Two fingers: pinch to zoom, and drag the picture with the midpoint.
    if (a && b) {
      if (gesture.mode !== 'pinch' || !pinchRef.current) startPinch(a, b);
      const base = pinchRef.current;
      if (!base) return;
      const distance = Math.max(1, Math.hypot(a.pageX - b.pageX, a.pageY - b.pageY));
      const next = clamp(base.scale * (distance / base.distance), 1, MAX_SCALE);
      scaleRef.current = next;
      zoomScale.setValue(next);
      if (next <= 1) {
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
    const touch = a;
    if (!touch) return;

    const dx = touch.pageX - gesture.startX;
    const dy = touch.pageY - gesture.startY;
    const now = Date.now();
    gesture.velocity = (touch.pageX - gesture.lastX) / Math.max(1, now - gesture.lastTime);
    gesture.lastX = touch.pageX;
    gesture.lastTime = now;

    if (!gesture.moved && (Math.abs(dx) > 6 || Math.abs(dy) > 6)) {
      gesture.moved = true;
      if (gesture.mode === 'idle') gesture.mode = scaleRef.current > 1 ? 'pan' : 'swipe';
    }
    if (!gesture.moved) return;

    if (gesture.mode === 'pan' && scaleRef.current > 1) {
      const bounds = maxOffset(scaleRef.current);
      const next = {
        x: clamp(dragStartRef.current.x + dx, -bounds.x, bounds.x),
        y: clamp(dragStartRef.current.y + dy, -bounds.y, bounds.y),
      };
      offsetRef.current = next;
      zoomX.setValue(next.x);
      zoomY.setValue(next.y);
      return;
    }

    if (scaleRef.current > 1) return;

    // Drag the strip itself: the neighbouring photo moves in with the finger,
    // exactly like a native gallery.
    const min = Math.max(0, (index - 1) * width);
    const max = Math.min((items.length - 1) * width, (index + 1) * width);
    let next = scrollBaseRef.current - dx;
    if (next < min) next = min - (min - next) * 0.35;
    if (next > max) next = max + (next - max) * 0.35;
    scroll.setValue(next);
  };

  const onTouchEnd = (event: GestureResponderEvent): void => {
    const gesture = gestureRef.current;
    const [a, b] = event.nativeEvent.touches;

    if (a && b) {
      pinchRef.current = null;
      startPinch(a, b);
      return;
    }

    if (gesture.mode === 'pinch') {
      pinchRef.current = null;
      if (a) beginSingleTouch(a.pageX, a.pageY);
      else gesture.mode = 'idle';
      return;
    }

    // Another finger is still down: the gesture is not over yet.
    if (a) return;

    pinchRef.current = null;
    const lifted = event.nativeEvent.changedTouches[0];
    const dx = (lifted?.pageX ?? gesture.lastX) - gesture.startX;
    const wasMoved = gesture.moved;
    const velocity = gesture.velocity;
    const quick = Date.now() - gesture.startTime < 350;
    gestureRef.current = { ...idleGesture };

    if (!wasMoved && quick) {
      if (item?.kind === 'photo') handleTap();
      return;
    }
    if (scaleRef.current > 1) return;
    settle(dx, velocity);
  };

  const onTouchCancel = (): void => {
    pinchRef.current = null;
    gestureRef.current = { ...idleGesture };
    if (scaleRef.current <= 1) {
      Animated.spring(scroll, {
        toValue: index * width,
        useNativeDriver: true,
        bounciness: 0,
      }).start();
    }
  };

  if (!item) return null;

  const save = async (): Promise<void> => {
    setError(null);
    try {
      const file = await loadOriginalFile(item);
      const uri = await saveFileToDocuments(file.uri, item.fileName);
      setNote(`Saved to ${uri}`);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not save this file.');
    }
  };

  const confirmDelete = (): void => {
    Alert.alert(
      'Delete from the channel?',
      `This removes the item for everyone in “${item.channelTitle}”. It cannot be undone.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: () => {
            setDeleting(true);
            void onDelete(item)
              .catch((failure: unknown) =>
                setError(failure instanceof Error ? failure.message : 'Could not delete this item.'),
              )
              .finally(() => setDeleting(false));
          },
        },
      ],
    );
  };

  const pages: number[] = [];
  for (let offset = -1; offset <= 1; offset += 1) {
    const pageIndex = index + offset;
    if (pageIndex >= 0 && pageIndex < items.length) pages.push(pageIndex);
  }

  return (
    <Modal
      visible
      animationType="fade"
      onRequestClose={onClose}
      statusBarTranslucent
      navigationBarTranslucent
      presentationStyle="overFullScreen"
    >
      <View style={styles.stage}>
        <View
          style={styles.body}
          onTouchStart={onTouchStart}
          onTouchMove={onTouchMove}
          onTouchEnd={onTouchEnd}
          onTouchCancel={onTouchCancel}
        >
          <Animated.View
            style={[StyleSheet.absoluteFill, { transform: [{ translateX: Animated.multiply(scroll, -1) }] }]}
          >
            {pages.map((pageIndex) => {
              const pageItem = items[pageIndex];
              if (!pageItem) return null;
              return (
                <ViewerPage
                  key={pageItem.id}
                  item={pageItem}
                  left={pageIndex * width}
                  width={width}
                  height={height}
                  current={pageIndex === index}
                  zoom={zoom}
                />
              );
            })}
          </Animated.View>
        </View>

        {chromeVisible ? (
          <>
            <View style={styles.header} pointerEvents="box-none">
              <View style={styles.headerText} pointerEvents="none">
                <Text style={styles.name} numberOfLines={1}>
                  {item.fileName}
                </Text>
                <Text style={styles.sub} numberOfLines={1}>
                  {formatDate(item.takenAt)} · {item.channelTitle}
                </Text>
              </View>
              <Pressable accessibilityLabel="Close viewer" onPress={onClose} style={styles.iconButton}>
                <Feather name="x" size={21} color="#ffffff" />
              </Pressable>
            </View>

            <View style={styles.footer} pointerEvents="box-none">
              <Text style={styles.status}>
                {item.width > 0 ? `${item.width} × ${item.height} · ` : ''}
                {formatBytes(item.size)} ·{' '}
                {item.source === 'vault' ? 'Encrypted in Telegram' : 'Direct from channel'}
              </Text>
              {item.caption ? (
                <Text style={styles.caption} numberOfLines={3}>
                  {item.caption}
                </Text>
              ) : null}
              {note ? <Text style={styles.note}>{note}</Text> : null}
              {error ? <Text style={styles.error}>{error}</Text> : null}
              <View style={styles.actions}>
                <Pressable onPress={() => void save()} style={styles.action}>
                  <Feather name="download" size={16} color="#ffffff" />
                  <Text style={styles.actionLabel}>Save</Text>
                </Pressable>
                <Pressable onPress={confirmDelete} disabled={deleting} style={styles.action}>
                  <Feather name="trash-2" size={16} color="#ffffff" />
                  <Text style={styles.actionLabel}>{deleting ? 'Deleting…' : 'Delete'}</Text>
                </Pressable>
                <Text style={styles.counter}>
                  {index + 1} / {items.length}
                </Text>
              </View>
            </View>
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
    body: { flex: 1, overflow: 'hidden' },
    page: { position: 'absolute', top: 0, alignItems: 'center', justifyContent: 'center' },
    image: { position: 'absolute', top: 0, left: 0 },
    center: { alignItems: 'center', gap: space(3), paddingHorizontal: space(6) },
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
  });
