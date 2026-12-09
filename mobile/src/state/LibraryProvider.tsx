/**
 * Shared state for the Vault, On Phone, and Settings tabs so switching tabs
 * in the bottom bar never resets timelines, folder scans, or uploads.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { AppState } from 'react-native';
import { ChannelPickerModal } from '../components/ChannelPickerModal';
import { useChannelVaults } from '../hooks/useChannelVaults';
import { usePhotoTimeline } from '../hooks/usePhotoTimeline';
import { useFolderSync, type FolderSyncController } from '../lib/folders/useFolderSync';
import { useLocalLibrary, type LocalLibrary } from '../lib/folders/useLocalLibrary';
import type { FolderUploaded } from '../lib/folders/types';
import { optimisticMediaItem } from '../lib/media/optimistic';
import { useVault } from './VaultProvider';

interface LibraryContextValue {
  readonly enabled: boolean;
  readonly vaults: ReturnType<typeof useChannelVaults>;
  readonly timeline: ReturnType<typeof usePhotoTimeline>;
  readonly folderSync: FolderSyncController;
  readonly localLibrary: LocalLibrary;
  readonly pickerOpen: boolean;
  readonly setPickerOpen: (open: boolean) => void;
  readonly activatePhoneLibrary: () => void;
}

const LibraryContext = createContext<LibraryContextValue | null>(null);

export function LibraryProvider({ children }: { children: ReactNode }): React.JSX.Element {
  const { selectedChannels, channel, account, encryptUploads, refreshChannels } = useVault();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [phoneActive, setPhoneActive] = useState(false);

  const channelIds = useMemo(
    () => selectedChannels.map((entry) => entry.id),
    [selectedChannels],
  );
  const enabled = channelIds.length > 0;

  const handleChannelsGone = useCallback(() => {
    void refreshChannels();
  }, [refreshChannels]);

  const vaults = useChannelVaults({ channelIds, enabled, online: account !== null });
  const timeline = usePhotoTimeline({
    channelIds,
    enabled,
    online: account !== null,
    onChannelsGone: handleChannelsGone,
  });
  const reloadTimeline = timeline.reload;

  const lastForegroundSyncRef = useRef(0);
  useEffect(() => {
    if (account === null) return;
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      const now = Date.now();
      if (now - lastForegroundSyncRef.current < 30_000) return;
      lastForegroundSyncRef.current = now;
      void reloadTimeline();
    });
    return () => {
      subscription.remove();
    };
  }, [account, reloadTimeline]);

  const timelineSkipped = timeline.skipped;
  const handledVaultVersion = useRef(0);
  useEffect(() => {
    if (vaults.version <= handledVaultVersion.current) return;
    handledVaultVersion.current = vaults.version;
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
            ...(entry.thumbMessageId !== undefined
              ? { thumbMessageId: entry.thumbMessageId }
              : {}),
            name: entry.name,
            mime: entry.mime,
            kind: entry.kind,
            size: entry.size,
            takenAt: entry.takenAt ?? (entry.modifiedAt || Date.now()),
            hasThumb: entry.kind !== 'video',
            source: encryptUploads ? 'vault' : 'direct',
            localUri: entry.uri,
          }),
        ),
      );
    },
    [channel, encryptUploads, insertItems],
  );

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
    enabled: phoneActive && selectedChannels.length > 0,
    onUploaded: (photo, messageId, takenAt, thumbMessageId) => {
      if (!channel) return;
      timeline.insertItems([
        optimisticMediaItem(channel, {
          messageId,
          ...(thumbMessageId !== undefined ? { thumbMessageId } : {}),
          name: photo.file.name,
          mime: photo.file.mime,
          kind: photo.file.kind === 'video' ? 'video' : 'photo',
          size: photo.file.size,
          takenAt: takenAt ?? (photo.file.modifiedAt || Date.now()),
          hasThumb: photo.file.kind !== 'video',
          source: encryptUploads ? 'vault' : 'direct',
          localUri: photo.file.file.uri,
        }),
      ]);
    },
  });

  const activatePhoneLibrary = useCallback(() => {
    setPhoneActive(true);
  }, []);

  const { reconcileVaultItems } = localLibrary;
  useEffect(() => {
    if (
      account === null ||
      !channel ||
      timeline.loading ||
      timeline.loadingMore ||
      localLibrary.loading ||
      localLibrary.items.length === 0
    ) {
      return;
    }
    const vaultIds = new Set<number>();
    let minMessageId: number | null = null;
    for (const item of timeline.items) {
      if (item.channelId !== channel.id) continue;
      vaultIds.add(item.messageId);
      if (minMessageId === null || item.messageId < minMessageId) {
        minMessageId = item.messageId;
      }
    }
    reconcileVaultItems(vaultIds, minMessageId, !timeline.hasMore);
  }, [
    account,
    channel,
    localLibrary.items.length,
    localLibrary.loading,
    reconcileVaultItems,
    timeline.hasMore,
    timeline.items,
    timeline.loading,
    timeline.loadingMore,
  ]);

  const value = useMemo<LibraryContextValue>(
    () => ({
      enabled,
      vaults,
      timeline,
      folderSync,
      localLibrary,
      pickerOpen,
      setPickerOpen,
      activatePhoneLibrary,
    }),
    [
      activatePhoneLibrary,
      enabled,
      folderSync,
      localLibrary,
      pickerOpen,
      timeline,
      vaults,
    ],
  );

  return (
    <LibraryContext.Provider value={value}>
      {children}
      <ChannelPickerModal visible={pickerOpen} onClose={() => setPickerOpen(false)} />
    </LibraryContext.Provider>
  );
}

export function useLibrary(): LibraryContextValue {
  const ctx = useContext(LibraryContext);
  if (!ctx) throw new Error('useLibrary must be used inside LibraryProvider.');
  return ctx;
}
