/**
 * Android background runs for folder sync (WorkManager through
 * expo-background-task). The system decides the exact moment, so this worker
 * only checks "is a scheduled run due?" and then uploads.
 *
 * The Telegram session and the vault are sealed with the passphrase, so a run
 * can only upload while the vault is unlocked in memory. If Android started a
 * fresh process, the run records "unlock needed" and the next app open does the
 * work instead of failing.
 */
import { getJsonSetting, getSetting } from '../db';
import { vault } from '../crypto/vault';
import { telegramService } from './../telegram/service';
import { isFolderSyncDue } from './schedule';
import { loadFolderSyncSettings, patchFolderSyncSettings } from './settings';
import { describeFolderSyncResult, syncFolder } from './sync';
import type { FolderSyncSettings } from './types';

export const FOLDER_SYNC_TASK = 'picpocket-folder-sync';

type BackgroundModules = {
  readonly BackgroundTask: typeof import('expo-background-task');
  readonly TaskManager: typeof import('expo-task-manager');
};

/** Expo Go bundles both; a build without them must not crash the app. */
const loadBackgroundModules = (): BackgroundModules | null => {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const TaskManager = require('expo-task-manager') as typeof import('expo-task-manager');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const BackgroundTask = require('expo-background-task') as typeof import('expo-background-task');
    return { BackgroundTask, TaskManager };
  } catch {
    return null;
  }
};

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

async function runBackgroundSync(): Promise<'success' | 'failed'> {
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

let defined = false;

/** Must run in the global scope, before Expo Router mounts. */
export function defineFolderSyncBackgroundTask(): void {
  if (defined) return;
  const modules = loadBackgroundModules();
  if (!modules) return;
  try {
    modules.TaskManager.defineTask(FOLDER_SYNC_TASK, async () => {
      try {
        const outcome = await runBackgroundSync();
        return outcome === 'success'
          ? modules.BackgroundTask.BackgroundTaskResult.Success
          : modules.BackgroundTask.BackgroundTaskResult.Failed;
      } catch {
        return modules.BackgroundTask.BackgroundTaskResult.Failed;
      }
    });
    defined = true;
  } catch {
    // A build without the native module keeps working in the foreground.
  }
}

/** Returns false when this build cannot schedule background work at all. */
export async function setBackgroundSyncEnabled(enabled: boolean): Promise<boolean> {
  const modules = loadBackgroundModules();
  if (!modules) return false;
  try {
    if (!enabled) {
      await modules.BackgroundTask.unregisterTaskAsync(FOLDER_SYNC_TASK);
      return true;
    }
    defineFolderSyncBackgroundTask();
    // The real schedule (time / weekday) is checked inside the worker; this is
    // only how often Android is allowed to wake it.
    await modules.BackgroundTask.registerTaskAsync(FOLDER_SYNC_TASK, { minimumInterval: 60 });
    return true;
  } catch {
    return false;
  }
}

/** True when the app can currently be woken up by Android to keep syncing. */
export function backgroundSyncSupported(): boolean {
  return loadBackgroundModules() !== null;
}
