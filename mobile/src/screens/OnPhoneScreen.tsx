/**
 * "On Phone" tab: flat header, single 48px status strip, and edge-to-edge
 * 3-column local photo grid with a modal Backup Settings sheet.
 */
import { memo, useCallback, useEffect, useState, type JSX } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Feather from '@expo/vector-icons/Feather';
import { BackupSettingsSheet } from '../components/BackupSettingsSheet';
import { LocalPhotoPreview } from '../components/LocalPhotoPreview';
import { LocalPhotosGrid } from '../components/LocalPhotosGrid';
import type { LocalPhoto } from '../lib/folders/useLocalLibrary';
import { useLibrary } from '../state/LibraryProvider';
import { useVault } from '../state/VaultProvider';
import { useStyles, useTheme, type Palette } from '../theme';

export const OnPhoneScreen = memo(function OnPhoneScreen({
  active = true,
}: {
  readonly active?: boolean;
}): JSX.Element {
  const { channel } = useVault();
  const { folderSync, localLibrary, activatePhoneLibrary } = useLibrary();
  const { palette } = useTheme();
  const styles = useStyles(createStyles);
  const insets = useSafeAreaInsets();

  const [sheetOpen, setSheetOpen] = useState(false);
  const [previewId, setPreviewId] = useState<string | null>(null);

  useEffect(() => {
    // The pager may mount this page while it is still sliding in; wait until it
    // is the visible tab before scanning folders and decoding thumbnails.
    if (!active) return;
    activatePhoneLibrary();
  }, [activatePhoneLibrary, active]);

  const { settings, busy, progress, resume, stop, syncNow, chooseFolder } = folderSync;
  const handlePreview = useCallback((photo: LocalPhoto) => setPreviewId(photo.id), []);
  const handleAddFolder = useCallback(() => void chooseFolder(), [chooseFolder]);
  const folderCount = settings.folders.length;
  const folderNames =
    folderCount === 0
      ? 'No folders'
      : folderCount === 1
        ? (settings.folders[0]?.name ?? 'Folder')
        : `${settings.folders[0]?.name ?? 'Folder'} +${folderCount - 1}`;

  const uploadingLocal = localLibrary.uploadingId !== null || localLibrary.batchProgress !== null;
  const activeBusy = busy || uploadingLocal;
  const pending = localLibrary.pending;

  const uploadDone =
    progress && progress.total > 0
      ? progress.done
      : localLibrary.batchProgress
        ? localLibrary.batchProgress.done
        : 0;
  const uploadTotal =
    progress && progress.total > 0
      ? progress.total
      : localLibrary.batchProgress
        ? localLibrary.batchProgress.total
        : 0;
  const uploadFraction =
    uploadTotal > 0
      ? Math.min(1, (uploadDone + (progress?.fraction ?? 0)) / uploadTotal)
      : 0;
  const uploadPercent = Math.round(uploadFraction * 100);

  const dotColor = settings.paused
    ? '#F59E0B'
    : settings.autoSync || activeBusy
      ? palette.success
      : palette.muted;

  const stripText =
    folderCount === 0
      ? 'No folder selected · Tap to add'
      : activeBusy && uploadTotal > 0
        ? `Uploading ${Math.min(uploadDone, uploadTotal)}/${uploadTotal} · ${uploadPercent}%`
        : activeBusy
          ? `${folderNames} · Syncing…`
          : settings.paused
            ? `${folderNames} · Paused${pending > 0 ? ` · ${pending} to upload` : ''}`
            : settings.autoSync
              ? `${folderNames} · Active${pending > 0 ? ` · ${pending} to upload` : ''}`
              : `${folderNames}${pending > 0 ? ` · ${pending} to upload` : ' · Up to date'}`;

  const actionLabel = activeBusy
    ? 'Stop'
    : settings.paused
      ? 'Resume'
      : pending > 0
        ? 'Upload all'
        : folderCount > 0
          ? 'Sync'
          : 'Add';

  const onActionPress = (): void => {
    if (folderCount === 0) {
      void chooseFolder();
      return;
    }
    if (uploadingLocal) {
      localLibrary.stop();
      return;
    }
    if (busy) {
      stop();
      return;
    }
    if (settings.paused) {
      resume();
      return;
    }
    if (pending > 0) {
      localLibrary.uploadAll();
      return;
    }
    syncNow();
  };

  return (
    <View style={[styles.screen, { paddingTop: insets.top + 8 }]}>
      <View style={styles.topBar}>
        <Text style={styles.title}>On Phone</Text>
        <View style={styles.actions}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Add folder"
            hitSlop={8}
            onPress={() => void chooseFolder()}
            style={({ pressed }) => [styles.iconBtn, pressed && { opacity: 0.6 }]}
          >
            <Feather name="folder-plus" size={20} color={palette.ink} />
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Backup settings"
            hitSlop={8}
            onPress={() => setSheetOpen(true)}
            style={({ pressed }) => [styles.iconBtn, pressed && { opacity: 0.6 }]}
          >
            <Feather name="sliders" size={20} color={palette.ink} />
          </Pressable>
        </View>
      </View>

      <View style={styles.stripWrap}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Open backup settings"
          onPress={() => setSheetOpen(true)}
          style={styles.strip}
        >
          <View style={styles.stripLeft}>
            <View style={[styles.dot, { backgroundColor: dotColor }]} />
            <Text style={styles.stripText} numberOfLines={1}>
              {stripText}
            </Text>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={actionLabel}
            hitSlop={8}
            onPress={(event) => {
              event.stopPropagation();
              onActionPress();
            }}
            style={({ pressed }) => [styles.stripAction, pressed && { opacity: 0.6 }]}
          >
            <Text style={styles.stripActionText}>{actionLabel}</Text>
          </Pressable>
          {activeBusy && uploadTotal > 0 ? (
            <View style={styles.stripProgressTrack}>
              <View style={[styles.stripProgressFill, { width: `${uploadPercent}%` }]} />
            </View>
          ) : null}
        </Pressable>
      </View>

      <LocalPhotosGrid
        items={localLibrary.items}
        loading={localLibrary.loading}
        error={localLibrary.error}
        uploadingId={localLibrary.uploadingId}
        hasFolders={folderCount > 0}
        hasChannel={channel !== null}
        onRefresh={localLibrary.refresh}
        onUpload={localLibrary.upload}
        onPreview={handlePreview}
        onAddFolder={handleAddFolder}
      />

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
          if (localLibrary.uploadingId !== null) localLibrary.stop();
          setPreviewId(null);
        }}
      />

      <BackupSettingsSheet
        visible={sheetOpen}
        controller={folderSync}
        onClose={() => setSheetOpen(false)}
      />
    </View>
  );
});

const createStyles = (colors: Palette) =>
  StyleSheet.create({
    screen: {
      flex: 1,
      backgroundColor: colors.bg,
    },
    topBar: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 16,
      paddingBottom: 10,
    },
    title: {
      fontSize: 22,
      fontWeight: '500',
      color: colors.ink,
    },
    actions: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
    },
    iconBtn: {
      width: 38,
      height: 38,
      borderRadius: 19,
      alignItems: 'center',
      justifyContent: 'center',
    },
    stripWrap: {
      paddingHorizontal: 12,
      paddingBottom: 8,
    },
    strip: {
      height: 48,
      borderRadius: 10,
      overflow: 'hidden',
      backgroundColor: colors.surface,
      paddingHorizontal: 14,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 10,
    },
    stripProgressTrack: {
      position: 'absolute',
      left: 0,
      right: 0,
      bottom: 0,
      height: 3,
      backgroundColor: 'rgba(255, 255, 255, 0.08)',
    },
    stripProgressFill: {
      height: '100%',
      backgroundColor: colors.accent,
    },
    stripLeft: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
    },
    dot: {
      width: 8,
      height: 8,
      borderRadius: 4,
    },
    stripText: {
      flex: 1,
      fontSize: 13,
      color: colors.ink,
    },
    stripAction: {
      paddingVertical: 6,
      paddingHorizontal: 4,
    },
    stripActionText: {
      fontSize: 13,
      fontWeight: '500',
      color: colors.accent,
    },
  });
