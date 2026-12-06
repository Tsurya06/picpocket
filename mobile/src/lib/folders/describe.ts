/**
 * The short lines the folder-sync card and the background task show after a run
 * or a check. Kept free of native imports (expo-file-system, Telegram) so the
 * counters can be unit-tested.
 */
import type { FolderScan, FolderSyncResult } from './types';

const formatBytes = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
};

const files = (count: number): string => `${count} file${count === 1 ? '' : 's'}`;

const folders = (count: number): string => `${count} folder${count === 1 ? '' : 's'}`;

export function describeFolderSyncResult(result: FolderSyncResult): string {
  if (result.found === 0) {
    if (result.entries > 0) {
      return `No files found — the folder listed ${result.entries} items, but none could be read as files.`;
    }
    return 'No files found in the selected folder.';
  }

  const parts: string[] = [];
  if (result.uploaded > 0) parts.push(`${result.uploaded} uploaded (${formatBytes(result.bytes)})`);
  if (result.skipped > 0) parts.push(`${result.skipped} already uploaded`);
  if (result.removed > 0) {
    parts.push(`${result.removed} deleted from the vault — forget the folder to upload again`);
  }
  if (result.failed > 0) {
    parts.push(`${result.failed} failed${result.failedName ? ` (${result.failedName})` : ''}`);
  }
  if (result.tooLarge > 0) parts.push(`${result.tooLarge} over 100 MB skipped`);
  if (result.unreadable > 0) parts.push(`${result.unreadable} unreadable`);
  return [`Found ${files(result.found)}`, ...(parts.length > 0 ? parts : ['nothing new'])].join(' · ');
}

/** What the scan alone saw, without uploading anything. */
export function describeFolderScan(scan: FolderScan): string {
  const seen = `checked ${folders(scan.directories)}, ${scan.entries} items`;
  if (scan.files.length === 0) {
    const trouble =
      scan.unreadable > 0
        ? `, ${scan.unreadable} unreadable`
        : scan.entries > 0
          ? ', none read as files'
          : '';
    return `Folder check: no files found (${seen}${trouble}).`;
  }
  return `Folder check: ${files(scan.files.length)} (${formatBytes(scan.totalBytes)}) found in ${folders(
    scan.directories,
  )}.`;
}
