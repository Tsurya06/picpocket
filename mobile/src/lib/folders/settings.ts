import { getJsonSetting, setJsonSetting } from '../db';
import { normalizeSyncTime, DEFAULT_SYNC_TIME } from '../schedule';
import type { FolderSchedule } from './schedule';
import type { FolderRef, FolderSyncSettings } from './types';

export const FOLDER_SYNC_KEY = 'folderSync';

export const DEFAULT_FOLDER_SYNC_SETTINGS: FolderSyncSettings = {
  folders: [],
  autoSync: false,
  instantUpload: false,
  paused: false,
  schedule: 'daily',
  weekday: 0,
  time: DEFAULT_SYNC_TIME,
  lastSyncAt: null,
  autoSyncSince: null,
  lastNote: null,
  lastBackgroundAt: null,
};

const normalizeSchedule = (value: unknown): FolderSchedule =>
  value === 'weekly' ? 'weekly' : 'daily';

/** Reads the saved folder-sync settings, filling in anything an older build missed. */
export async function loadFolderSyncSettings(): Promise<FolderSyncSettings> {
  let saved: Partial<FolderSyncSettings> | null = null;
  try {
    saved = await getJsonSetting<Partial<FolderSyncSettings>>(FOLDER_SYNC_KEY);
  } catch {
    saved = null;
  }
  // Older builds stored a single `folder`; it becomes the first entry.
  const legacy = (saved as { folder?: unknown } | null)?.folder;
  const both = [
    ...(Array.isArray(saved?.folders) ? saved.folders : []),
    ...(legacy && typeof legacy === 'object' ? [legacy] : []),
  ];
  const folders: FolderRef[] = [];
  for (const entry of both as { uri?: unknown; name?: unknown }[]) {
    if (typeof entry?.uri !== 'string' || entry.uri.length === 0) continue;
    if (folders.some((known) => known.uri === entry.uri)) continue;
    folders.push({
      uri: entry.uri,
      name: typeof entry.name === 'string' && entry.name.length > 0 ? entry.name : 'Folder',
    });
  }
  return {
    folders,
    autoSync: saved?.autoSync === true,
    instantUpload: saved?.instantUpload === true,
    paused: saved?.paused === true,
    schedule: normalizeSchedule(saved?.schedule),
    weekday:
      typeof saved?.weekday === 'number' && saved.weekday >= 0 && saved.weekday <= 6
        ? Math.round(saved.weekday)
        : 0,
    time: normalizeSyncTime(typeof saved?.time === 'string' ? saved.time : DEFAULT_SYNC_TIME),
    lastSyncAt: typeof saved?.lastSyncAt === 'number' ? saved.lastSyncAt : null,
    autoSyncSince:
      typeof saved?.autoSyncSince === 'number' ? saved.autoSyncSince : null,
    lastNote: typeof saved?.lastNote === 'string' ? saved.lastNote : null,
    lastBackgroundAt:
      typeof saved?.lastBackgroundAt === 'number' ? saved.lastBackgroundAt : null,
  };
}

export async function saveFolderSyncSettings(settings: FolderSyncSettings): Promise<void> {
  await setJsonSetting(FOLDER_SYNC_KEY, settings);
}

export async function patchFolderSyncSettings(
  patch: Partial<FolderSyncSettings>,
): Promise<FolderSyncSettings> {
  const next = { ...(await loadFolderSyncSettings()), ...patch };
  await saveFolderSyncSettings(next);
  return next;
}
