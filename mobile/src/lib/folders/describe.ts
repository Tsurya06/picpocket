/**
 * The one short line the folder-sync card and the background task show after a
 * run. Kept free of native imports (expo-file-system, Telegram) so the counters
 * can be unit-tested.
 */
import type { FolderSyncResult } from './types';

const formatBytes = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
};

export function describeFolderSyncResult(result: FolderSyncResult): string {
  const parts: string[] = [];
  if (result.uploaded > 0) parts.push(`${result.uploaded} uploaded (${formatBytes(result.bytes)})`);
  if (result.skipped > 0) parts.push(`${result.skipped} already uploaded`);
  if (result.failed > 0) {
    parts.push(`${result.failed} failed${result.failedName ? ` (${result.failedName})` : ''}`);
  }
  if (result.tooLarge > 0) parts.push(`${result.tooLarge} over 100 MB skipped`);
  // Nothing uploaded, skipped, failed or too large: the scan really found nothing.
  if (parts.length === 0) return 'No files found in the selected folder.';
  return parts.join(' · ');
}
