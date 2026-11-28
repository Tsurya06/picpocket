/**
 * Full screen photo/video/file viewer, modelled on the web lightbox: swipe-free
 * arrows, save original, delete from the channel, download progress.
 */
import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  Modal,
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

  const itemId = item?.id ?? null;

  useEffect(() => {
    if (!item) return;
    let alive = true;
    setFile(null);
    setError(null);
    setNote(null);
    setProgress(0);
    setLoading(true);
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
  }, [item, itemId]);

  // Warm the neighbour so the next arrow is instant.
  useEffect(() => {
    const next = items[index + 1];
    if (next) void loadOriginalFile(next).catch(() => undefined);
  }, [index, items]);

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
    if (item.packed) {
      Alert.alert(
        'Packed in a bundle',
        'This item lives inside an encrypted bundle. Remove it from the web app, which rewrites the bundle index.',
      );
      return;
    }
    Alert.alert(
      'Delete from the channel?',
      `This removes the message for everyone in #${item.channelTitle}. It cannot be undone.`,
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

        <View style={styles.body}>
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
            <Image source={{ uri: file.uri }} style={styles.photo} resizeMode="contain" />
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

          {hasPrev ? (
            <Pressable
              accessibilityLabel="Previous"
              onPress={() => onIndexChange(index - 1)}
              style={[styles.arrow, styles.arrowLeft]}
            >
              <Feather name="chevron-left" size={22} color="#ffffff" />
            </Pressable>
          ) : null}
          {hasNext ? (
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
          {note ? <Text style={styles.note}>{note}</Text> : null}
          <View style={styles.actions}>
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
    body: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: space(2) },
    center: { alignItems: 'center', gap: space(3) },
    status: { color: 'rgba(255,255,255,0.7)', fontSize: 12, textAlign: 'center' },
    photo: { width: '100%', height: '100%' },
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
    actions: { flexDirection: 'row', alignItems: 'center', gap: space(3) },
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
