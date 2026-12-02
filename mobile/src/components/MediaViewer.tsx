/**
 * Full screen photo/video/file viewer, modelled on the web lightbox: swipe to
 * move between items, arrows, pinch or double-tap zoom, save original, delete
 * from the channel, download progress.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Animated,
  Image,
  Modal,
  PanResponder,
  Pressable,
  StyleSheet,
  Text,
  View,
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
const SWIPE_THRESHOLD = 70;
const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

function VideoStage({ uri }: { uri: string }): React.JSX.Element {
  const player = useVideoPlayer(uri, (instance) => {
    instance.loop = false;
    instance.play();
  });
  return <VideoView player={player} style={videoStyles.video} nativeControls contentFit="contain" />;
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
  const item = items[index] ?? null;
  const [file, setFile] = useState<OriginalFile | null>(null);
  const [progress, setProgress] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });

  const itemId = item?.id ?? null;
  const pan = useRef(new Animated.Value(0)).current;
  const scaleRef = useRef(1);
  const offsetRef = useRef({ x: 0, y: 0 });
  const dragStartRef = useRef({ x: 0, y: 0 });
  const pinchRef = useRef<{ distance: number; scale: number } | null>(null);
  const lastTapRef = useRef(0);

  const applyScale = (next: number): void => {
    const value = clamp(next, 1, MAX_SCALE);
    scaleRef.current = value;
    setScale(value);
    if (value <= 1) {
      offsetRef.current = { x: 0, y: 0 };
      setOffset({ x: 0, y: 0 });
    }
  };

  useEffect(() => {
    if (!item) return;
    let alive = true;
    setFile(null);
    setError(null);
    setNote(null);
    setProgress(0);
    setLoading(true);
    setScale(1);
    scaleRef.current = 1;
    setOffset({ x: 0, y: 0 });
    offsetRef.current = { x: 0, y: 0 };
    pan.setValue(0);
    void loadOriginalFile(item, (fraction) => {
      if (alive) setProgress(fraction);
    })
      .then((result) => {
        if (!alive) return;
        setFile(result);
        setLoading(false);
      })
      .catch((failure: unknown) => {
        if (!alive) return;
        setError(failure instanceof Error ? failure.message : 'Could not open this item.');
        setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [item, itemId, pan]);

  // Warm the neighbours so the next swipe is instant.
  useEffect(() => {
    for (const next of [items[index + 1], items[index - 1], items[index + 2]]) {
      if (next) void loadOriginalFile(next).catch(() => undefined);
    }
  }, [index, items]);

  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => false,
        onMoveShouldSetPanResponder: (event, gesture) => {
          if (event.nativeEvent.touches.length >= 2) return true;
          if (scaleRef.current > 1) return Math.abs(gesture.dx) > 2 || Math.abs(gesture.dy) > 2;
          return Math.abs(gesture.dx) > 8 && Math.abs(gesture.dx) > Math.abs(gesture.dy);
        },
        onPanResponderGrant: (event) => {
          dragStartRef.current = { ...offsetRef.current };
          const touches = event.nativeEvent.touches;
          if (touches.length >= 2) {
            const [a, b] = touches;
            if (a && b) {
              pinchRef.current = {
                distance: Math.hypot(a.pageX - b.pageX, a.pageY - b.pageY),
                scale: scaleRef.current,
              };
            }
          }
        },
        onPanResponderMove: (event, gesture) => {
          const touches = event.nativeEvent.touches;
          if (touches.length >= 2) {
            const [a, b] = touches;
            if (!a || !b) return;
            const distance = Math.hypot(a.pageX - b.pageX, a.pageY - b.pageY);
            if (!pinchRef.current) {
              pinchRef.current = { distance, scale: scaleRef.current };
              return;
            }
            applyScale(pinchRef.current.scale * (distance / pinchRef.current.distance));
            return;
          }
          if (pinchRef.current) return;
          if (scaleRef.current > 1) {
            const next = {
              x: dragStartRef.current.x + gesture.dx,
              y: dragStartRef.current.y + gesture.dy,
            };
            offsetRef.current = next;
            setOffset(next);
          } else {
            pan.setValue(gesture.dx);
          }
        },
        onPanResponderRelease: (_event, gesture) => {
          pinchRef.current = null;
          if (scaleRef.current > 1) return;
          if (
            Math.abs(gesture.dx) > SWIPE_THRESHOLD &&
            Math.abs(gesture.dx) > Math.abs(gesture.dy) * 1.2
          ) {
            const direction = gesture.dx < 0 ? 1 : -1;
            const target = index + direction;
            if (target >= 0 && target < items.length) {
              Animated.timing(pan, {
                toValue: direction > 0 ? -420 : 420,
                duration: 120,
                useNativeDriver: true,
              }).start(() => onIndexChange(target));
              return;
            }
          }
          Animated.spring(pan, { toValue: 0, useNativeDriver: true, bounciness: 3 }).start();
        },
        onPanResponderTerminate: () => {
          pinchRef.current = null;
          pan.setValue(0);
        },
      }),
    [index, items.length, onIndexChange, pan],
  );

  if (!item) return null;

  const save = async (): Promise<void> => {
    if (!file) return;
    try {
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

  const onPhotoTap = (): void => {
    const now = Date.now();
    if (now - lastTapRef.current < 280) {
      lastTapRef.current = 0;
      if (scaleRef.current > 1) applyScale(1);
      else applyScale(2.2);
      return;
    }
    lastTapRef.current = now;
  };

  const zoomed = scale > 1;
  const hasPrev = index > 0;
  const hasNext = index < items.length - 1;

  return (
    <Modal visible animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <View style={styles.stage}>
        <View style={styles.header}>
          <View style={styles.headerText}>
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

        <View style={styles.body} {...responder.panHandlers}>
          {loading ? (
            <View style={styles.center}>
              <ActivityIndicator color="#ffffff" />
              <Text style={styles.status}>
                {item.source === 'vault' ? 'Downloading & decrypting…' : 'Downloading…'}{' '}
                {Math.round(progress * 100)}%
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
            <Animated.View
              style={[styles.photoWrap, { transform: [{ translateX: pan }] }]}
            >
              <Pressable onPress={onPhotoTap} style={styles.photoTap}>
                <Image
                  source={{ uri: file.uri }}
                  style={[
                    styles.photo,
                    {
                      transform: [
                        { translateX: offset.x },
                        { translateY: offset.y },
                        { scale },
                      ],
                    },
                  ]}
                  resizeMode="contain"
                />
              </Pressable>
            </Animated.View>
          ) : null}

          {file && item.kind === 'video' ? <VideoStage uri={file.uri} /> : null}

          {file && item.kind === 'file' ? (
            <View style={styles.fileCard}>
              <Feather name="file" size={30} color="#ffffff" />
              <Text style={styles.fileName}>{item.fileName}</Text>
              <Text style={styles.status}>
                {item.mimeType || 'application/octet-stream'} · {formatBytes(item.size)}
              </Text>
            </View>
          ) : null}

          {hasPrev && !zoomed ? (
            <Pressable
              accessibilityLabel="Previous"
              onPress={() => onIndexChange(index - 1)}
              style={[styles.arrow, styles.arrowLeft]}
            >
              <Feather name="chevron-left" size={22} color="#ffffff" />
            </Pressable>
          ) : null}
          {hasNext && !zoomed ? (
            <Pressable
              accessibilityLabel="Next"
              onPress={() => onIndexChange(index + 1)}
              style={[styles.arrow, styles.arrowRight]}
            >
              <Feather name="chevron-right" size={22} color="#ffffff" />
            </Pressable>
          ) : null}
        </View>

        <View style={styles.footer}>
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
          <View style={styles.actions}>
            {item.kind === 'photo' ? (
              <View style={styles.zoomGroup}>
                <Pressable
                  accessibilityLabel="Zoom out"
                  onPress={() => applyScale(scale - 0.5)}
                  style={styles.zoomButton}
                >
                  <Feather name="zoom-out" size={15} color="#ffffff" />
                </Pressable>
                <Pressable
                  accessibilityLabel="Zoom in"
                  onPress={() => applyScale(scale + 0.5)}
                  style={styles.zoomButton}
                >
                  <Feather name="zoom-in" size={15} color="#ffffff" />
                </Pressable>
                <Pressable accessibilityLabel="Reset zoom" onPress={() => applyScale(1)} style={styles.zoomButton}>
                  <Feather name="maximize-2" size={14} color="#ffffff" />
                </Pressable>
              </View>
            ) : null}
            <Pressable onPress={() => void save()} disabled={!file} style={styles.action}>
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
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: space(3),
      paddingTop: space(14),
      paddingHorizontal: space(4),
      paddingBottom: space(3),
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
    },
    body: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: space(2),
      overflow: 'hidden',
    },
    center: { alignItems: 'center', gap: space(3) },
    status: { color: 'rgba(255,255,255,0.7)', fontSize: 12, textAlign: 'center' },
    photoWrap: { width: '100%', height: '100%' },
    photoTap: { flex: 1 },
    photo: { width: '100%', height: '100%' },
    caption: { color: 'rgba(255,255,255,0.8)', fontSize: 12, lineHeight: 17 },
    fileCard: {
      alignItems: 'center',
      gap: space(3),
      padding: space(6),
      borderRadius: radius.lg,
      backgroundColor: 'rgba(255,255,255,0.06)',
      maxWidth: '90%',
    },
    fileName: { color: '#ffffff', fontSize: 14, fontWeight: '500', textAlign: 'center' },
    arrow: {
      position: 'absolute',
      top: '50%',
      width: 40,
      height: 40,
      marginTop: -20,
      borderRadius: radius.pill,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: 'rgba(0,0,0,0.45)',
    },
    arrowLeft: { left: space(2) },
    arrowRight: { right: space(2) },
    footer: {
      paddingHorizontal: space(4),
      paddingTop: space(3),
      paddingBottom: space(8),
      gap: space(2),
    },
    note: { color: colors.success, fontSize: 11 },
    actions: { flexDirection: 'row', alignItems: 'center', gap: space(2), flexWrap: 'wrap' },
    zoomGroup: { flexDirection: 'row', alignItems: 'center', gap: space(1.5) },
    zoomButton: {
      width: 34,
      height: 34,
      borderRadius: radius.pill,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: 'rgba(255,255,255,0.1)',
    },
    action: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: space(2),
      paddingVertical: space(2),
      paddingHorizontal: space(3),
      borderRadius: radius.pill,
      backgroundColor: 'rgba(255,255,255,0.1)',
    },
    actionLabel: { color: '#ffffff', fontSize: 12, fontWeight: '600' },
    counter: {
      marginLeft: 'auto',
      color: 'rgba(255,255,255,0.7)',
      fontSize: 12,
      backgroundColor: 'rgba(255,255,255,0.1)',
      paddingHorizontal: space(3),
      paddingVertical: space(1.5),
      borderRadius: radius.pill,
      overflow: 'hidden',
    },
  });
