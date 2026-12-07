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
import {
  readBackgroundPassphrase,
  readBackgroundSession,
  readStayUnlockedRecord,
} from '../crypto/quickUnlock';
import { fromBase64, bytesToUtf8 } from '../encoding';
import { appCredentials } from '../telegram/appCredentials';
import { telegramService } from '../telegram/service';
import {
  backgroundSupported,
  defineBackgroundTask,
  setBackgroundTaskEnabled,
} from '../background/worker';
import { isFolderSyncDue, nextScheduledAt } from './schedule';
import { loadFolderSyncSettings, patchFolderSyncSettings } from './settings';
import { describeFolderSyncResult } from './describe';
import { syncFolder } from './sync';
import type { FolderSyncSettings } from './types';
import { NativeIge } from '../../../modules/native-ige';

export const FOLDER_SYNC_TASK = 'picpocket-folder-sync';

const channelIdFor = async (): Promise<string | null> => {
  try {
    const channels = await getJsonSetting<{ id?: unknown }[]>('channels');
    const first = Array.isArray(channels) ? channels[0] : null;
    if (first && typeof first.id === 'string') return first.id;
    const single = await getSetting('channel');
    return single || null;
  } catch {
    return null;
  }
};

const isDue = (settings: FolderSyncSettings): boolean =>
  isFolderSyncDue({
    autoSync: settings.autoSync,
    paused: settings.paused,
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
      if ((await getSetting('stayUnlocked')) === '1') {
        const profile = await getJsonSetting<StoredProfile>('vaultProfile');
        if (profile?.saltB64 && profile?.verifierB64) {
          const stayRecord = await readStayUnlockedRecord();
          const restored = stayRecord
            ? vault.restoreQuickUnlock(stayRecord, profile.verifierB64)
            : false;
          if (!restored) {
            const passphrase = await readBackgroundPassphrase();
            if (passphrase) {
              await vault.unlock(passphrase, {
                saltB64: profile.saltB64,
                verifierB64: profile.verifierB64,
                ...(profile.passphraseWrap ? { passphraseWrap: profile.passphraseWrap } : {}),
              });
            }
          }
        }
      }

      if (vault.isUnlocked) {
        if (telegramService.isConnected) return true;
        const sealed = await getSetting('session');
        if (!sealed) return false;
        const session = bytesToUtf8(vault.decryptBytes(fromBase64(sealed)));
        await telegramService.connectWithSession(appCredentials, session);
        return true;
      }

      // Zero-knowledge public-key upload mode: only the 32-byte X25519 public
      // key is used (no decryption key in memory).
      const pubB64 = await getSetting('backgroundUploadPubKey');
      const bgSession = await readBackgroundSession();
      if (!pubB64 || !bgSession || !vault.setPublicUploadKeyB64(pubB64)) return false;
      if (!telegramService.isConnected) {
        await telegramService.connectWithSession(appCredentials, bgSession);
      }
      return true;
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
  const mediaTriggered = NativeIge?.consumeMediaTrigger() ?? false;
  if (NativeIge?.isSyncPaused()) {
    if (!settings.paused) await patchFolderSyncSettings({ paused: true });
    return 'success';
  }
  if (settings.folders.length === 0 || !settings.autoSync) return 'success';
  if (!mediaTriggered && !isDue(settings)) return 'success';
  if (mediaTriggered && settings.paused) return 'success';

  if (!vault.canEncrypt || !telegramService.isConnected) {
    if (!(await unlockForBackground())) {
      await patchFolderSyncSettings({
        lastBackgroundAt: Date.now(),
        lastNote:
          'Background check ran while locked — open PicPocket once so the upload key can be saved.',
      });
      return 'success';
    }
  }

  const channelId = await channelIdFor();
  if (!channelId) return 'success';
  const encrypt = (await getSetting('encryptUploads')) !== '0';

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10 * 60 * 1000);
  NativeIge?.showSyncNotification('Background backup started', 'Checking folders…', 0, 0, false);
  try {
    const result = await syncFolder({
      channelId,
      folders: settings.folders,
      encrypt,
      signal: controller.signal,
      onProgress: (progress) => {
        if (NativeIge?.isSyncPaused()) {
          controller.abort();
          return;
        }
        if (progress.phase === 'uploading' && progress.total > 0) {
          NativeIge?.showSyncNotification(
            `Backing up (${Math.min(progress.done + 1, progress.total)}/${progress.total})`,
            progress.currentName || 'Uploading…',
            progress.done,
            progress.total,
            false,
          );
        }
      },
    });
    if (NativeIge?.isSyncPaused()) {
      await patchFolderSyncSettings({
        paused: true,
        lastBackgroundAt: Date.now(),
        lastNote: 'Backup paused from notification.',
      });
      return 'success';
    }
    NativeIge?.hideSyncNotification();
    const completedAt = Date.now();
    await patchFolderSyncSettings({
      lastSyncAt: completedAt,
      lastBackgroundAt: completedAt,
      lastNote: describeFolderSyncResult(result),
    });
    if (settings.autoSync && !settings.paused) {
      NativeIge?.scheduleSyncAt(
        nextScheduledAt(settings.schedule, settings.weekday, settings.time, completedAt),
      );
    }
    return 'success';
  } catch (failure) {
    if (NativeIge?.isSyncPaused() || controller.signal.aborted) {
      if (NativeIge?.isSyncPaused()) {
        await patchFolderSyncSettings({
          paused: true,
          lastBackgroundAt: Date.now(),
          lastNote: 'Backup paused from notification.',
        });
      } else {
        NativeIge?.hideSyncNotification();
      }
      return 'success';
    }
    NativeIge?.hideSyncNotification();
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

export async function setFolderSyncBackgroundEnabled(
  enabled: boolean,
  _instantUpload = enabled,
  nextTriggerAtMs?: number,
): Promise<boolean> {
  defineFolderSyncBackgroundTask();
  NativeIge?.setMediaObserverEnabled(enabled);
  if (enabled && typeof nextTriggerAtMs === 'number' && Number.isFinite(nextTriggerAtMs)) {
    NativeIge?.scheduleSyncAt(nextTriggerAtMs);
  } else if (!enabled) {
    NativeIge?.cancelScheduledSync();
  }
  return setBackgroundTaskEnabled(FOLDER_SYNC_TASK, enabled);
}

/** True when the app can currently be woken up by Android to keep syncing. */
export function backgroundSyncSupported(): boolean {
  return backgroundSupported();
}
