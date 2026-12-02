/**
 * Background run for the WhatsApp backup: same folder scan and upload engine as
 * the WhatsApp tab, woken by Android's WorkManager through the shared
 * expo-background-task worker.
 *
 * The chat database and the vault session are sealed with the passphrase, so a
 * run can only upload while the vault is unlocked in memory. When Android
 * starts a fresh process the run leaves a note and the next unlocked app open
 * catches up.
 */
import { Directory } from 'expo-file-system';
import { getJsonSetting, getSetting, setSetting } from '../db';
import { vault } from '../crypto/vault';
import { telegramService } from '../telegram/service';
import { isSyncDue, normalizeSyncTime, DEFAULT_SYNC_TIME } from '../schedule';
import { defineBackgroundTask, setBackgroundTaskEnabled } from '../background/worker';
import { scanWhatsAppDirectory } from './scan';
import { syncWhatsAppBackup } from './sync';
import { normalizeMediaSelection } from './types';

export const WHATSAPP_SYNC_TASK = 'picpocket-whatsapp-sync';

const LAST_NOTE_KEY = 'whatsappLastNote';

async function readLastSyncAt(): Promise<number | null> {
  const raw = await getSetting('lastSyncAt');
  const value = raw ? Number(raw) : null;
  return value !== null && Number.isFinite(value) ? value : null;
}

const channelIdFor = async (): Promise<string | null> => {
  const channels = await getJsonSetting<{ id?: unknown }[]>('channels');
  const first = Array.isArray(channels) ? channels[0] : null;
  return first && typeof first.id === 'string' ? first.id : null;
};

async function runWhatsAppBackgroundSync(): Promise<'success' | 'failed'> {
  if ((await getSetting('autoSync')) !== '1') return 'success';
  const time = normalizeSyncTime((await getSetting('syncTime')) ?? DEFAULT_SYNC_TIME);
  if (!isSyncDue(await readLastSyncAt(), time)) return 'success';

  if (!vault.isUnlocked || !telegramService.isConnected) {
    await setSetting(
      LAST_NOTE_KEY,
      'Background backup skipped while locked — open PicPocket and unlock it to back up.',
    );
    return 'success';
  }

  const folder = await getJsonSetting<{ uri?: unknown }>('folder');
  const folderUri = folder && typeof folder.uri === 'string' ? folder.uri : null;
  if (!folderUri) return 'success';
  const channelId = await channelIdFor();
  if (!channelId) return 'success';
  const media = normalizeMediaSelection(await getJsonSetting('media'));

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15 * 60 * 1000);
  try {
    const scan = await scanWhatsAppDirectory(new Directory(folderUri), {
      signal: controller.signal,
    });
    if (!scan.latestDatabase) {
      await setSetting(
        LAST_NOTE_KEY,
        'Background backup skipped: no msgstore database found in the saved WhatsApp folder.',
      );
      return 'success';
    }
    const result = await syncWhatsAppBackup({
      channelId,
      scan,
      media,
      signal: controller.signal,
    });
    await setSetting('lastSyncAt', String(Date.now()));
    await setSetting(
      LAST_NOTE_KEY,
      `Background backup: ${result.uploadedMedia} new media, ${
        result.databaseUploaded ? 'chat database uploaded' : 'chat database unchanged'
      }.`,
    );
    return 'success';
  } catch (failure) {
    await setSetting(
      LAST_NOTE_KEY,
      failure instanceof Error
        ? `Background backup failed: ${failure.message}`
        : 'Background backup failed.',
    );
    return 'failed';
  } finally {
    clearTimeout(timeout);
  }
}

/** Must run in the global scope, before Expo Router mounts. */
export function defineWhatsAppBackgroundTask(): void {
  defineBackgroundTask(WHATSAPP_SYNC_TASK, runWhatsAppBackgroundSync);
}

export async function setWhatsAppBackgroundSyncEnabled(enabled: boolean): Promise<boolean> {
  defineWhatsAppBackgroundTask();
  return setBackgroundTaskEnabled(WHATSAPP_SYNC_TASK, enabled);
}

export { LAST_NOTE_KEY as WHATSAPP_LAST_NOTE_KEY };
