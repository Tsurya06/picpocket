/**
 * Android background runs for folder sync. The system decides the exact
 * moment, so this worker only checks "is a scheduled run due?" and then uploads.
 *
 * The Telegram session and the vault are sealed with the passphrase, so a run
 * can only upload while the vault is unlocked in memory. If Android started a
 * fresh process, the run records "unlock needed" and the next app open does the
 * work instead of failing.
 */
import { getJsonSetting, getSetting } from '../db';
import { vault } from '../crypto/vault';
import { telegramService } from '../telegram/service';
import {
  backgroundSupported,
  defineBackgroundTask,
  setBackgroundTaskEnabled,
} from '../background/worker';
import { isFolderSyncDue } from './schedule';
import { loadFolderSyncSettings, patchFolderSyncSettings } from './settings';
import { describeFolderSyncResult } from './describe';
import { syncFolder } from './sync';
import type { FolderSyncSettings } from './types';

export const FOLDER_SYNC_TASK = 'picpocket-folder-sync';

const channelIdFor = async (): Promise<string | null> => {
  try {
    const channels = await getJsonSetting<{ id?: unknown }[]>('channels');
    const first = Array.isArray(channels) ? channels[0] : null;
    return first && typeof first.id === 'string' ? first.id : null;
  } catch {
    return null;
  }
};

const isDue = (settings: FolderSyncSettings): boolean =>
  isFolderSyncDue({
    autoSync: settings.autoSync,
    schedule: settings.schedule,
    weekday: settings.weekday,
    time: settings.time,
    lastSyncAt: settings.lastSyncAt,
    autoSyncSince: settings.autoSyncSince,
  });

async function runFolderBackgroundSync(): Promise<'success' | 'failed'> {
  const settings = await loadFolderSyncSettings();
  if (!settings.folder || !settings.autoSync || !isDue(settings)) return 'success';

  if (!vault.isUnlocked || !telegramService.isConnected) {
    await patchFolderSyncSettings({
      lastBackgroundAt: Date.now(),
      lastNote: 'Background check ran while locked — open PicPocket and unlock to upload.',
    });
    return 'success';
  }

  const channelId = await channelIdFor();
  if (!channelId) return 'success';
  const encrypt = (await getSetting('encryptUploads')) !== '0';

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10 * 60 * 1000);
  try {
    const result = await syncFolder({
      channelId,
      folderUri: settings.folder.uri,
      encrypt,
      signal: controller.signal,
    });
    await patchFolderSyncSettings({
      lastSyncAt: Date.now(),
      lastBackgroundAt: Date.now(),
      lastNote: describeFolderSyncResult(result),
    });
    return 'success';
  } catch (failure) {
    await patchFolderSyncSettings({
      lastBackgroundAt: Date.now(),
      lastNote:
        failure instanceof Error ? `Background sync failed: ${failure.message}` : 'Background sync failed.',
    });
    return 'failed';
  } finally {
    clearTimeout(timeout);
  }
}

/** Must run in the global scope, before Expo Router mounts. */
export function defineFolderSyncBackgroundTask(): void {
  defineBackgroundTask(FOLDER_SYNC_TASK, runFolderBackgroundSync);
}

export async function setFolderSyncBackgroundEnabled(enabled: boolean): Promise<boolean> {
  defineFolderSyncBackgroundTask();
  return setBackgroundTaskEnabled(FOLDER_SYNC_TASK, enabled);
}

/** True when the app can currently be woken up by Android to keep syncing. */
export function backgroundSyncSupported(): boolean {
  return backgroundSupported();
}
