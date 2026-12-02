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
import type { ImagePickerAsset } from 'expo-image-picker';
import { vault, type VaultMetadata } from '../crypto/vault';
import { listFolderFiles, putFolderFile } from '../db';
import { uploadAssets } from '../media/upload';
import { telegramService } from '../telegram/service';
import { scanFolder } from './scan';
import type { FolderFile, FolderSyncProgress, FolderSyncResult } from './types';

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

const formatBytes = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
};

/** One short line the card and the background task can both show. */
export function describeFolderSyncResult(result: FolderSyncResult): string {
  const parts: string[] = [];
  if (result.uploaded > 0) parts.push(`${result.uploaded} uploaded (${formatBytes(result.bytes)})`);
  if (result.skipped > 0) parts.push(`${result.skipped} already uploaded`);
  if (result.failed > 0) {
    parts.push(`${result.failed} failed${result.failedName ? ` (${result.failedName})` : ''}`);
  }
  if (result.tooLarge > 0) parts.push(`${result.tooLarge} over 100 MB skipped`);
  // Scan found files but every one of them was already uploaded.
  if (result.skipped > 0) return 'Everything in this folder is already uploaded.';
  return 'No files found in the selected folder.';
}

export interface FolderSyncOptions {
  readonly channelId: string;
  readonly folderUri: string;
  readonly encrypt: boolean;
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: FolderSyncProgress) => void;
}

/** Photos and videos share the picker uploader, so the vault format stays identical. */
async function uploadPhotoOrVideo(
  entry: FolderFile,
  options: FolderSyncOptions,
  onFraction: (fraction: number) => void,
): Promise<number> {
  const asset: ImagePickerAsset = {
    uri: entry.file.uri,
    width: 0,
    height: 0,
    type: entry.kind === 'video' ? 'video' : 'image',
    fileName: entry.name,
    fileSize: entry.size,
    mimeType: entry.mime,
  };
  const summary = await uploadAssets(options.channelId, [asset], {
    encrypt: options.encrypt,
    ...(options.signal ? { signal: options.signal } : {}),
    onProgress: (progress) => onFraction(progress.fraction),
  });
  if (summary.uploaded === 0) {
    throw new Error(summary.failed[0]?.reason ?? 'Upload failed.');
  }
  // Folders have no message-id map here: the timeline reads the channel itself.
  return 0;
}

async function uploadDocument(
  entry: FolderFile,
  options: FolderSyncOptions,
  onFraction: (fraction: number) => void,
): Promise<number> {
  if (!telegramService.isConnected) throw new Error('Telegram is not connected. Unlock PicPocket first.');
  const bytes = new Uint8Array(await entry.file.arrayBuffer());
  onFraction(0.05);
  if (!options.encrypt) {
    return telegramService.uploadDirect({
      channelId: options.channelId,
      bytes,
      fileName: entry.name,
      fileMime: entry.mime,
      kind: 'file',
      ...(options.signal ? { signal: options.signal } : {}),
      onProgress: (fraction) => onFraction(0.05 + fraction * 0.95),
    });
  }
  const meta: VaultMetadata = {
    v: 1,
    mid: randomId(),
    name: entry.name,
    mime: entry.mime,
    kind: 'file',
    width: 0,
    height: 0,
    takenAt: entry.modifiedAt || Date.now(),
    size: bytes.byteLength,
  };
  return telegramService.uploadEncrypted({
    channelId: options.channelId,
    bytes: vault.encryptBytes(bytes, options.channelId),
    fileName: `${meta.mid}.bin`,
    caption: vault.encryptMeta(meta, options.channelId),
    ...(options.signal ? { signal: options.signal } : {}),
    onProgress: (fraction) => onFraction(0.05 + fraction * 0.95),
  });
}

export async function syncFolder(options: FolderSyncOptions): Promise<FolderSyncResult> {
  const report = options.onProgress ?? ((): void => undefined);
  const root = new Directory(options.folderUri);

  report({ phase: 'scanning', done: 0, total: 0, currentName: '', fraction: 0 });
  const scan = await scanFolder(root, {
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

  const known = new Map(
    (await listFolderFiles(options.folderUri, options.channelId)).map((row) => [row.path, row]),
  );
  const pending = scan.files.filter((entry) => known.get(entry.path)?.signature !== entry.signature);
  const skipped = scan.files.length - pending.length;

  let uploaded = 0;
  let failed = 0;
  let bytes = 0;
  let failedName: string | null = null;

  for (let index = 0; index < pending.length; index += 1) {
    abortIfNeeded(options.signal);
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
      const messageId =
        entry.kind === 'file'
          ? await uploadDocument(entry, options, reportFile)
          : await uploadPhotoOrVideo(entry, options, reportFile);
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
    } catch (failure) {
      if (options.signal?.aborted) throw failure;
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

  return { uploaded, skipped, failed, tooLarge: scan.tooLarge, bytes, failedName };
}
