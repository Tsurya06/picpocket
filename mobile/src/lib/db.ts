/** Small SQLite layer: settings, WhatsApp file index, backup bookkeeping. */
import * as SQLite from 'expo-sqlite';

export interface WhatsAppFileRow {
  readonly path: string;
  readonly signature: string;
  readonly category: string;
  readonly size: number;
  readonly lastModified: number;
  readonly messageId?: number;
}

export interface FolderFileRow {
  readonly path: string;
  readonly signature: string;
  readonly kind: string;
  readonly size: number;
  readonly modifiedAt: number;
  readonly messageId?: number;
  readonly uploadedAt: number;
  /** Set when the upload was deleted, so it is not silently uploaded again. */
  readonly deletedAt?: number;
}

export interface BackupRow {
  readonly dbSignature: string | null;
  readonly dbName: string | null;
  readonly dbPath: string | null;
  readonly dbInfo: string | null;
  readonly mediaCount: number;
  readonly totalBytes: number;
  readonly updatedAt: number;
}

let dbPromise: Promise<SQLite.SQLiteDatabase> | null = null;

const open = async (): Promise<SQLite.SQLiteDatabase> => {
  dbPromise ??= (async () => {
    const db = await SQLite.openDatabaseAsync('picpocket.db');
    await db.execAsync(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS whatsapp_files (
        channelId TEXT NOT NULL,
        path TEXT NOT NULL,
        signature TEXT NOT NULL,
        category TEXT NOT NULL,
        size INTEGER NOT NULL,
        lastModified INTEGER NOT NULL,
        messageId INTEGER,
        PRIMARY KEY (channelId, path)
      );
      CREATE TABLE IF NOT EXISTS folder_files (
        folderUri TEXT NOT NULL,
        channelId TEXT NOT NULL,
        path TEXT NOT NULL,
        signature TEXT NOT NULL,
        kind TEXT NOT NULL,
        size INTEGER NOT NULL,
        modifiedAt INTEGER NOT NULL,
        messageId INTEGER,
        uploadedAt INTEGER NOT NULL,
        PRIMARY KEY (folderUri, channelId, path)
      );
      CREATE TABLE IF NOT EXISTS channel_keys (
        channelId TEXT PRIMARY KEY NOT NULL,
        saltB64 TEXT NOT NULL,
        verifierB64 TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS timeline_cache (
        channelId TEXT PRIMARY KEY NOT NULL,
        payload TEXT NOT NULL,
        updatedAt INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS whatsapp_backups (
        channelId TEXT PRIMARY KEY NOT NULL,
        dbSignature TEXT,
        dbName TEXT,
        dbPath TEXT,
        dbInfo TEXT,
        mediaCount INTEGER NOT NULL DEFAULT 0,
        totalBytes INTEGER NOT NULL DEFAULT 0,
        updatedAt INTEGER NOT NULL
      );
    `);
    // Older builds have no tombstone column; adding it once is enough.
    try {
      await db.execAsync('ALTER TABLE folder_files ADD COLUMN deletedAt INTEGER');
    } catch {
      // Already present.
    }
    return db;
  })();
  return dbPromise;
};

export async function getSetting(key: string): Promise<string | null> {
  const db = await open();
  const row = await db.getFirstAsync<{ value: string }>(
    'SELECT value FROM settings WHERE key = ?',
    key,
  );
  return row?.value ?? null;
}

export async function setSetting(key: string, value: string): Promise<void> {
  const db = await open();
  await db.runAsync(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    key,
    value,
  );
}

export async function removeSetting(key: string): Promise<void> {
  const db = await open();
  await db.runAsync('DELETE FROM settings WHERE key = ?', key);
}

export async function getJsonSetting<T>(key: string): Promise<T | null> {
  const raw = await getSetting(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export async function setJsonSetting(key: string, value: unknown): Promise<void> {
  await setSetting(key, JSON.stringify(value));
}

export interface ChannelKeyRow {
  readonly channelId: string;
  readonly saltB64: string;
  readonly verifierB64: string;
}

/** Header of a channel sealed with another passphrase, remembered for the unlock prompt. */
export async function getChannelKeyRow(channelId: string): Promise<ChannelKeyRow | null> {
  const db = await open();
  return db.getFirstAsync<ChannelKeyRow>(
    'SELECT channelId, saltB64, verifierB64 FROM channel_keys WHERE channelId = ?',
    channelId,
  );
}

export async function putChannelKeyRow(row: ChannelKeyRow): Promise<void> {
  const db = await open();
  await db.runAsync(
    `INSERT INTO channel_keys (channelId, saltB64, verifierB64) VALUES (?, ?, ?)
     ON CONFLICT(channelId) DO UPDATE SET
       saltB64 = excluded.saltB64, verifierB64 = excluded.verifierB64`,
    row.channelId,
    row.saltB64,
    row.verifierB64,
  );
}

export interface TimelineCacheCursor {
  readonly id: number;
  readonly date: number;
}

export interface TimelineCacheData<T> {
  readonly items: T[];
  readonly next?: TimelineCacheCursor | null;
}

/** Last successfully decoded pages + oldest cursor, so the gallery opens offline. */
export async function saveTimelineCache(
  channelId: string,
  items: readonly unknown[],
  next?: TimelineCacheCursor | null,
): Promise<void> {
  const db = await open();
  await db.runAsync(
    `INSERT INTO timeline_cache (channelId, payload, updatedAt) VALUES (?, ?, ?)
     ON CONFLICT(channelId) DO UPDATE SET payload = excluded.payload, updatedAt = excluded.updatedAt`,
    channelId,
    JSON.stringify({ items, next: next ?? null }),
    Date.now(),
  );
}

export async function loadTimelineCache<T>(channelId: string): Promise<TimelineCacheData<T>> {
  const db = await open();
  const row = await db.getFirstAsync<{ payload: string }>(
    'SELECT payload FROM timeline_cache WHERE channelId = ?',
    channelId,
  );
  if (!row) return { items: [] };
  try {
    const parsed: unknown = JSON.parse(row.payload);
    if (Array.isArray(parsed)) {
      return { items: parsed as T[] };
    }
    if (parsed && typeof parsed === 'object' && 'items' in parsed) {
      const obj = parsed as { items?: unknown; next?: unknown };
      const items = Array.isArray(obj.items) ? (obj.items as T[]) : [];
      const rawNext = obj.next;
      const next =
        rawNext &&
        typeof rawNext === 'object' &&
        typeof (rawNext as { id?: unknown }).id === 'number' &&
        typeof (rawNext as { date?: unknown }).date === 'number'
          ? (rawNext as TimelineCacheCursor)
          : rawNext === null
            ? null
            : undefined;
      return next !== undefined ? { items, next } : { items };
    }
    return { items: [] };
  } catch {
    return { items: [] };
  }
}

export async function deleteTimelineCache(channelId?: string): Promise<void> {
  const db = await open();
  if (channelId) {
    await db.runAsync('DELETE FROM timeline_cache WHERE channelId = ?', channelId);
    return;
  }
  await db.runAsync('DELETE FROM timeline_cache');
}

/** Wipes every local table. Telegram channels are untouched. */
export async function resetAllData(): Promise<void> {
  const db = await open();
  await db.execAsync(`
    DELETE FROM settings;
    DELETE FROM whatsapp_files;
    DELETE FROM folder_files;
    DELETE FROM channel_keys;
    DELETE FROM whatsapp_backups;
    DELETE FROM timeline_cache;
  `);
}

export async function listWhatsAppFiles(channelId: string): Promise<WhatsAppFileRow[]> {
  const db = await open();
  const rows = await db.getAllAsync<{
    path: string;
    signature: string;
    category: string;
    size: number;
    lastModified: number;
    messageId: number | null;
  }>('SELECT * FROM whatsapp_files WHERE channelId = ?', channelId);
  return rows.map((row) => ({
    path: row.path,
    signature: row.signature,
    category: row.category,
    size: row.size,
    lastModified: row.lastModified,
    ...(row.messageId !== null ? { messageId: row.messageId } : {}),
  }));
}

export async function putWhatsAppFile(
  channelId: string,
  row: WhatsAppFileRow,
): Promise<void> {
  const db = await open();
  await db.runAsync(
    `INSERT INTO whatsapp_files (channelId, path, signature, category, size, lastModified, messageId)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(channelId, path) DO UPDATE SET
       signature = excluded.signature, category = excluded.category, size = excluded.size,
       lastModified = excluded.lastModified, messageId = excluded.messageId`,
    channelId,
    row.path,
    row.signature,
    row.category,
    row.size,
    row.lastModified,
    row.messageId ?? null,
  );
}

export async function deleteWhatsAppFiles(channelId: string): Promise<void> {
  const db = await open();
  await db.runAsync('DELETE FROM whatsapp_files WHERE channelId = ?', channelId);
}

export async function listFolderFiles(
  folderUri: string,
  channelId: string,
): Promise<FolderFileRow[]> {
  const db = await open();
  const rows = await db.getAllAsync<{
    path: string;
    signature: string;
    kind: string;
    size: number;
    modifiedAt: number;
    messageId: number | null;
    uploadedAt: number;
    deletedAt: number | null;
  }>('SELECT * FROM folder_files WHERE folderUri = ? AND channelId = ?', folderUri, channelId);
  return rows.map((row) => ({
    path: row.path,
    signature: row.signature,
    kind: row.kind,
    size: row.size,
    modifiedAt: row.modifiedAt,
    ...(row.messageId !== null ? { messageId: row.messageId } : {}),
    uploadedAt: row.uploadedAt,
    ...(row.deletedAt !== null ? { deletedAt: row.deletedAt } : {}),
  }));
}

export async function putFolderFile(
  folderUri: string,
  channelId: string,
  row: FolderFileRow,
): Promise<void> {
  const db = await open();
  await db.runAsync(
    `INSERT INTO folder_files
       (folderUri, channelId, path, signature, kind, size, modifiedAt, messageId, uploadedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(folderUri, channelId, path) DO UPDATE SET
       signature = excluded.signature, kind = excluded.kind, size = excluded.size,
       modifiedAt = excluded.modifiedAt, messageId = excluded.messageId,
       uploadedAt = excluded.uploadedAt, deletedAt = NULL`,
    folderUri,
    channelId,
    row.path,
    row.signature,
    row.kind,
    row.size,
    row.modifiedAt,
    row.messageId ?? null,
    row.uploadedAt,
  );
}

/** Forgets one folder's index, so the next sync uploads everything again. */
export async function clearFolderFiles(folderUri: string): Promise<void> {
  const db = await open();
  await db.runAsync('DELETE FROM folder_files WHERE folderUri = ?', folderUri);
}

/**
 * Marks index rows whose uploads were deleted from the channel.
 *
 * The row stays (so the same file is not uploaded again behind the user's
 * back) but it no longer claims to be in the channel. Forgetting the folder is
 * the explicit way to upload everything again.
 */
export async function markFolderFilesDeletedByMessageIds(
  channelId: string,
  messageIds: readonly number[],
): Promise<void> {
  if (messageIds.length === 0) return;
  const db = await open();
  const placeholders = messageIds.map(() => '?').join(', ');
  await db.runAsync(
    `UPDATE folder_files SET deletedAt = ?
     WHERE channelId = ? AND messageId IN (${placeholders})`,
    Date.now(),
    channelId,
    ...messageIds,
  );
}

/** Removes index rows whose messages were deleted directly in Telegram. */
export async function deleteFolderFilesByMessageIds(
  channelId: string,
  messageIds: readonly number[],
): Promise<void> {
  if (messageIds.length === 0) return;
  const db = await open();
  const placeholders = messageIds.map(() => '?').join(', ');
  await db.runAsync(
    `DELETE FROM folder_files
     WHERE channelId = ? AND messageId IN (${placeholders}) AND deletedAt IS NULL`,
    channelId,
    ...messageIds,
  );
}

export async function getBackupRow(channelId: string): Promise<BackupRow | null> {
  const db = await open();
  const row = await db.getFirstAsync<{
    dbSignature: string | null;
    dbName: string | null;
    dbPath: string | null;
    dbInfo: string | null;
    mediaCount: number;
    totalBytes: number;
    updatedAt: number;
  }>('SELECT * FROM whatsapp_backups WHERE channelId = ?', channelId);
  if (!row) return null;
  return {
    dbSignature: row.dbSignature,
    dbName: row.dbName,
    dbPath: row.dbPath,
    dbInfo: row.dbInfo,
    mediaCount: row.mediaCount,
    totalBytes: row.totalBytes,
    updatedAt: row.updatedAt,
  };
}

export async function saveBackupRow(channelId: string, row: BackupRow): Promise<void> {
  const db = await open();
  await db.runAsync(
    `INSERT INTO whatsapp_backups
       (channelId, dbSignature, dbName, dbPath, dbInfo, mediaCount, totalBytes, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(channelId) DO UPDATE SET
       dbSignature = excluded.dbSignature, dbName = excluded.dbName, dbPath = excluded.dbPath,
       dbInfo = excluded.dbInfo, mediaCount = excluded.mediaCount,
       totalBytes = excluded.totalBytes, updatedAt = excluded.updatedAt`,
    channelId,
    row.dbSignature,
    row.dbName,
    row.dbPath,
    row.dbInfo,
    row.mediaCount,
    row.totalBytes,
    row.updatedAt,
  );
}
