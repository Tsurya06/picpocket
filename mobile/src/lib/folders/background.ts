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
import { vault, type PassphraseWrap } from '../crypto/vault';
import { readBackgroundPassphrase } from '../crypto/quickUnlock';
import { fromBase64, bytesToUtf8 } from '../encoding';
import { appCredentials } from '../telegram/appCredentials';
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

interface StoredProfile {
  readonly saltB64: string;
  readonly verifierB64: string;
  readonly passphraseWrap?: PassphraseWrap;
}

/**
 * A background run starts in a fresh process, so the key is not in memory.
 * When the user left "Stay unlocked on this phone" on, the stored key opens the
 * vault and the saved session, and the run can upload while nobody is around.
 */
const unlockForBackground = async (): Promise<boolean> => {
  try {
    if (!vault.isUnlocked) {
      if ((await getSetting('stayUnlocked')) !== '1') return false;
      const passphrase = await readBackgroundPassphrase();
      if (!passphrase) return false;
      const profile = await getJsonSetting<StoredProfile>('vaultProfile');
      if (!profile?.saltB64 || !profile.verifierB64) return false;
      await vault.unlock(passphrase, {
        saltB64: profile.saltB64,
        verifierB64: profile.verifierB64,
        ...(profile.passphraseWrap ? { passphraseWrap: profile.passphraseWrap } : {}),
      });
    }
    if (telegramService.isConnected) return true;
    const sealed = await getSetting('session');
    if (!sealed) return false;
    const session = bytesToUtf8(vault.decryptBytes(fromBase64(sealed)));
    await telegramService.connectWithSession(appCredentials, session);
    return true;
  } catch {
    return false;
  }
};

async function runFolderBackgroundSync(): Promise<'success' | 'failed'> {
  const settings = await loadFolderSyncSettings();
  if (settings.folders.length === 0 || !settings.autoSync || !isDue(settings)) return 'success';

  if (!vault.isUnlocked || !telegramService.isConnected) {
    if (!(await unlockForBackground())) {
      await patchFolderSyncSettings({
        lastBackgroundAt: Date.now(),
        lastNote:
          'Background check ran while locked — open PicPocket and unlock to upload (or turn on “Stay unlocked on this phone”).',
      });
      return 'success';
    }
  }

  const channelId = await channelIdFor();
  if (!channelId) return 'success';
  const encrypt = (await getSetting('encryptUploads')) !== '0';

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10 * 60 * 1000);
  try {
    const result = await syncFolder({
      channelId,
      folders: settings.folders,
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
