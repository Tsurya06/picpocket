/**
 * Folder sync: scan the picked folder, upload only files that are new or
 * changed, and remember what was uploaded so the next run skips it.
 *
 * Photos and videos go through the same uploader as the FAB (so encryption,
 * thumbnails, HEIC conversion and EXIF stripping match). Everything else is
 * uploaded as an encrypted document, or as a normal Telegram file in direct
 * mode.
 */
import { Directory } from 'expo-file-system';
import { vault, type VaultMetadata } from '../crypto/vault';
import { listFolderFiles, putFolderFile } from '../db';
import { uploadAssets, type UploadAssetInput } from '../media/upload';
import { resolveMediaTakenAt } from '../media/exifDate';
import { isNetworkError } from '../telegram/errors';
import { telegramService } from '../telegram/service';
import { readFileFacts, scanFolder } from './scan';
import type {
  FolderFile,
  FolderRef,
  FolderSyncProgress,
  FolderSyncResult,
  FolderUploaded,
} from './types';

const PAUSE_BETWEEN_UPLOADS_MS = 400;

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

const abortIfNeeded = (signal: AbortSignal | undefined): void => {
  if (signal?.aborted) throw new DOMException('Folder sync cancelled.', 'AbortError');
};

const randomId = (): string => {
  try {
    return crypto.randomUUID().replace(/-/g, '').slice(0, 20);
  } catch {
    return `${Date.now().toString(16)}${Math.random().toString(16).slice(2, 10)}`;
  }
};

export interface FolderSyncOptions {
  readonly channelId: string;
  /** Every folder to back up, in the order the user picked them. */
  readonly folders: readonly FolderRef[];
  readonly encrypt: boolean;
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: FolderSyncProgress) => void;
  readonly onUploaded?: (item: FolderUploaded) => void;
  /**
   * Stats every file instead of trusting the index. Automatic runs stay fast
   * (one listing, no per-file calls); a manual "Sync now" verifies everything.
   */
  readonly deep?: boolean;
  /**
   * Read before every folder and every file, so removing a folder stops its
   * uploads immediately instead of finishing the snapshot the run started with.
   */
  readonly isFolderWanted?: (folderUri: string) => boolean;
}

interface OneFolderOptions {
  readonly channelId: string;
  readonly folderUri: string;
  readonly encrypt: boolean;
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: FolderSyncProgress) => void;
  readonly onUploaded?: (item: FolderUploaded) => void;
  readonly deep?: boolean;
  readonly isFolderWanted?: (folderUri: string) => boolean;
}

/** Photos and videos share the picker uploader, so the vault format stays identical. */
async function uploadPhotoOrVideo(
  entry: FolderFile,
  options: OneFolderOptions,
  onFraction: (fraction: number) => void,
): Promise<{ messageId: number; thumbMessageId?: number; takenAt: number }> {
  const asset: UploadAssetInput = {
    uri: entry.file.uri,
    width: 0,
    height: 0,
    type: entry.kind === 'video' ? 'video' : 'image',
    fileName: entry.name,
    fileSize: entry.size,
    mimeType: entry.mime,
    modifiedAt: entry.modifiedAt,
  };
  const summary = await uploadAssets(options.channelId, [asset], {
    encrypt: options.encrypt,
    ...(options.signal ? { signal: options.signal } : {}),
    onProgress: (progress) => onFraction(progress.fraction),
  });
  if (summary.uploaded === 0) {
    throw new Error(summary.failed[0]?.reason ?? 'Upload failed.');
  }
  const uploadedItem = summary.uploadedItems[0];
  return {
    messageId: summary.messageIds[0] ?? 0,
    ...(uploadedItem?.thumbMessageId !== undefined
      ? { thumbMessageId: uploadedItem.thumbMessageId }
      : {}),
    takenAt: uploadedItem?.takenAt ?? (entry.modifiedAt || Date.now()),
  };
}

async function uploadDocument(
  entry: FolderFile,
  options: OneFolderOptions,
  onFraction: (fraction: number) => void,
): Promise<{ messageId: number; takenAt: number }> {
  if (!telegramService.isConnected) throw new Error('Telegram is not connected. Unlock PicPocket first.');
  const bytes = new Uint8Array(await entry.file.arrayBuffer());
  const takenAt = resolveMediaTakenAt({
    bytes,
    fileName: entry.name,
    modifiedAt: entry.modifiedAt,
  });
  onFraction(0.05);
  if (!options.encrypt) {
    const messageId = await telegramService.uploadDirect({
      channelId: options.channelId,
      bytes,
      fileName: entry.name,
      fileMime: entry.mime,
      kind: 'file',
      ...(options.signal ? { signal: options.signal } : {}),
      onProgress: (fraction) => onFraction(0.05 + fraction * 0.95),
    });
    return { messageId, takenAt };
  }
  const meta: VaultMetadata = {
    v: 1,
    mid: randomId(),
    name: entry.name,
    mime: entry.mime,
    kind: 'file',
    width: 0,
    height: 0,
    takenAt,
    size: bytes.byteLength,
  };
  const messageId = await telegramService.uploadEncrypted({
    channelId: options.channelId,
    bytes: vault.encryptBytes(bytes, options.channelId),
    fileName: `${meta.mid}.bin`,
    caption: vault.encryptMeta(meta, options.channelId),
    ...(options.signal ? { signal: options.signal } : {}),
    onProgress: (fraction) => onFraction(0.05 + fraction * 0.95),
  });
  return { messageId, takenAt };
}

async function syncOneFolder(options: OneFolderOptions): Promise<FolderSyncResult> {
  const report = options.onProgress ?? ((): void => undefined);
  const root = new Directory(options.folderUri);

  report({ phase: 'scanning', done: 0, total: 0, currentName: '', fraction: 0 });
  const rows = await listFolderFiles(options.folderUri, options.channelId);
  const known = new Map<string, { size: number; modifiedAt: number }>(
    rows.map((row) => [row.path, { size: row.size, modifiedAt: row.modifiedAt }]),
  );
  const scan = await scanFolder(root, {
    known,
    ...(options.deep === true ? { deep: true } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
    onProgress: (progress) =>
      report({
        phase: 'scanning',
        done: progress.files,
        total: 0,
        currentName: progress.path,
        fraction: 0,
      }),
  });

  const indexed = new Map(rows.map((row) => [row.path, row]));
  /*
   * Three cases per file: unknown or changed → upload; uploaded and deleted
   * from the vault earlier → leave it alone (a tombstone, not "already
   * uploaded"); uploaded and still there → skip.
   */
  const pending = scan.files.filter((entry) => {
    const row = indexed.get(entry.path);
    if (!row) return true;
    return row.signature !== entry.signature;
  });
  const stillThere = scan.files.length - pending.length;
  const removed = scan.files.filter((entry) => {
    const row = indexed.get(entry.path);
    return row !== undefined && row.signature === entry.signature && row.deletedAt !== undefined;
  }).length;
  const skipped = stillThere - removed;

  let uploaded = 0;
  let failed = 0;
  let bytes = 0;
  let failedName: string | null = null;
  let pausedOffline = false;
  const uploadedItems: FolderUploaded[] = [];

  for (let index = 0; index < pending.length; index += 1) {
    abortIfNeeded(options.signal);
    // The folder may have been removed while this run was working through it.
    if (options.isFolderWanted && !options.isFolderWanted(options.folderUri)) break;
    const entry = pending[index];
    if (!entry) continue;
    const reportFile = (fraction: number): void =>
      report({
        phase: 'uploading',
        done: index,
        total: pending.length,
        currentName: entry.name,
        fraction,
      });
    reportFile(0);

    try {
      const uploadedResult: { messageId: number; thumbMessageId?: number; takenAt: number } =
        entry.kind === 'file'
          ? await uploadDocument(entry, options, reportFile)
          : await uploadPhotoOrVideo(entry, options, reportFile);
      const { messageId, thumbMessageId, takenAt } = uploadedResult;
      await putFolderFile(options.folderUri, options.channelId, {
        path: entry.path,
        signature: entry.signature,
        kind: entry.kind,
        size: entry.size,
        modifiedAt: entry.modifiedAt,
        ...(messageId > 0 ? { messageId } : {}),
        uploadedAt: Date.now(),
      });
      uploaded += 1;
      bytes += entry.size;
      if (messageId > 0) {
        const item: FolderUploaded = {
          messageId,
          ...(thumbMessageId !== undefined ? { thumbMessageId } : {}),
          name: entry.name,
          mime: entry.mime,
          kind: entry.kind,
          size: entry.size,
          modifiedAt: entry.modifiedAt,
          takenAt,
          uri: entry.file.uri,
        };
        uploadedItems.push(item);
        options.onUploaded?.(item);
      }
    } catch (failure) {
      if (options.signal?.aborted) throw failure;
      if (isNetworkError(failure) || !telegramService.isConnected) {
        pausedOffline = true;
        break;
      }
      failed += 1;
      if (failedName === null) {
        failedName = failure instanceof Error ? failure.message : entry.name;
      }
    }

    report({
      phase: 'uploading',
      done: index + 1,
      total: pending.length,
      currentName: entry.name,
      fraction: 1,
    });
    if (index + 1 < pending.length) await sleep(PAUSE_BETWEEN_UPLOADS_MS);
  }

  return {
    uploaded,
    skipped,
    removed,
    failed,
    tooLarge: scan.tooLarge,
    bytes,
    failedName,
    found: scan.files.length,
    directories: scan.directories,
    entries: scan.entries,
    unreadable: scan.unreadable,
    uploadedItems,
    ...(pausedOffline ? { pausedOffline: true } : {}),
  };
}

interface ResultTotals {
  uploadedItems: FolderUploaded[];
  uploaded: number;
  skipped: number;
  removed: number;
  failed: number;
  tooLarge: number;
  bytes: number;
  failedName: string | null;
  found: number;
  directories: number;
  entries: number;
  unreadable: number;
  pausedOffline?: boolean;
}

const emptyTotals = (): ResultTotals => ({
  uploadedItems: [],
  uploaded: 0,
  skipped: 0,
  removed: 0,
  failed: 0,
  tooLarge: 0,
  bytes: 0,
  failedName: null,
  found: 0,
  directories: 0,
  entries: 0,
  unreadable: 0,
});

/** Runs every configured folder one after another and adds the counts up. */
export async function syncFolder(options: FolderSyncOptions): Promise<FolderSyncResult> {
  const total = emptyTotals();
  for (const folder of options.folders) {
    abortIfNeeded(options.signal);
    if (options.isFolderWanted && !options.isFolderWanted(folder.uri)) continue;
    const result = await syncOneFolder({
      channelId: options.channelId,
      folderUri: folder.uri,
      encrypt: options.encrypt,
      ...(options.deep === true ? { deep: true } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.onProgress ? { onProgress: options.onProgress } : {}),
      ...(options.onUploaded ? { onUploaded: options.onUploaded } : {}),
      ...(options.isFolderWanted ? { isFolderWanted: options.isFolderWanted } : {}),
    });
    total.uploaded += result.uploaded;
    total.skipped += result.skipped;
    total.removed += result.removed;
    total.failed += result.failed;
    total.tooLarge += result.tooLarge;
    total.bytes += result.bytes;
    total.found += result.found;
    total.directories += result.directories;
    total.entries += result.entries;
    total.unreadable += result.unreadable;
    total.uploadedItems.push(...result.uploadedItems);
    if (total.failedName === null && result.failedName !== null) total.failedName = result.failedName;
    if (result.pausedOffline) {
      total.pausedOffline = true;
      break;
    }
  }
  return total;
}

/** Uploads exactly one file the user tapped in the "On this phone" grid. */
export async function uploadFolderFile(options: {
  readonly channelId: string;
  readonly folderUri: string;
  readonly file: FolderFile;
  readonly encrypt: boolean;
  readonly signal?: AbortSignal;
  readonly onFraction?: (fraction: number) => void;
}): Promise<{ messageId: number; thumbMessageId?: number; takenAt: number }> {
  const onFraction = options.onFraction ?? ((): void => undefined);
  // Let the frame that started this upload paint before any heavy work: the
  // grid stayed frozen for a beat when a tap went straight into encryption.
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  if (options.signal?.aborted) throw new DOMException('Upload cancelled.', 'AbortError');
  // The "On phone" grid lists names only; read this one file's size and time
  // now, so the index row (and the next scan) sees a real signature.
  const facts = await readFileFacts(options.file.file.uri).catch(() => null);
  const file =
    facts && facts.size > 0
      ? {
          ...options.file,
          size: facts.size,
          modifiedAt: facts.modifiedAt || facts.takenAt || 0,
          signature: `${facts.size}:${facts.modifiedAt}`,
        }
      : options.file;
  const uploadedResult: { messageId: number; thumbMessageId?: number; takenAt: number } =
    file.kind === 'file'
      ? await uploadDocument(file, options, onFraction)
      : await uploadPhotoOrVideo(file, options, onFraction);
  const { messageId, thumbMessageId, takenAt } = uploadedResult;
  await putFolderFile(options.folderUri, options.channelId, {
    path: file.path,
    signature: file.signature,
    kind: file.kind,
    size: file.size,
    modifiedAt: file.modifiedAt,
    ...(messageId > 0 ? { messageId } : {}),
    uploadedAt: Date.now(),
  });
  return {
    messageId,
    ...(thumbMessageId !== undefined ? { thumbMessageId } : {}),
    takenAt,
  };
}
