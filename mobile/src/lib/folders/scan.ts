/**
 * Walks any folder the user picked (Camera, Download, DCIM …) through Android's
 * Storage Access Framework, the same way the WhatsApp backup walks its folder.
 * `list()` already returns each file's size, so a large folder is read without a
 * round trip per file.
 */
import { Directory, File } from 'expo-file-system';
import { kindForFile, mimeForFile, shouldSkipName } from './classify';
import type { FolderFile, FolderScan } from './types';

const MAX_FILES = 20_000;
const MAX_DEPTH = 12;
const YIELD_EVERY = 300;
/** Sealing happens in memory, so bigger files cannot be uploaded from the app. */
export const MAX_FOLDER_FILE_BYTES = 100 * 1024 * 1024;

export interface FolderScanProgress {
  readonly files: number;
  readonly directories: number;
  readonly path: string;
}

export interface FolderScanOptions {
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: FolderScanProgress) => void;
}

const abortIfNeeded = (signal: AbortSignal | undefined, message: string): void => {
  if (signal?.aborted) throw new DOMException(message, 'AbortError');
};

const yieldToUi = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

export async function scanFolder(root: Directory, options: FolderScanOptions = {}): Promise<FolderScan> {
  const files: FolderFile[] = [];
  let skipped = 0;
  let tooLarge = 0;
  let directories = 0;
  let sinceYield = 0;

  const walk = async (directory: Directory, prefix: string, depth: number): Promise<void> => {
    if (depth > MAX_DEPTH || files.length >= MAX_FILES) return;
    abortIfNeeded(options.signal, 'Folder scan cancelled.');
    directories += 1;

    let entries: (Directory | File)[];
    try {
      entries = directory.list();
    } catch (error) {
      if (depth === 0) {
        throw new Error(
          'Android no longer allows reading that folder. Tap Choose and pick the folder again.',
        );
      }
      void error;
      skipped += 1;
      return;
    }

    for (const entry of entries) {
      if (files.length >= MAX_FILES) return;
      const name = entry.name;
      if (shouldSkipName(name)) {
        skipped += 1;
        continue;
      }

      if (entry instanceof Directory) {
        await walk(entry, `${prefix}${name}/`, depth + 1);
        continue;
      }

      const size = typeof entry.size === 'number' ? entry.size : 0;
      if (size > MAX_FOLDER_FILE_BYTES) {
        tooLarge += 1;
        continue;
      }

      const kind = kindForFile(name);
      const modifiedAt = typeof entry.modificationTime === 'number' ? entry.modificationTime : 0;
      files.push({
        file: entry,
        name,
        path: `${prefix}${name}`,
        size,
        kind,
        mime: mimeForFile(name, kind),
        signature: `${size}:${modifiedAt}`,
        modifiedAt,
      });

      sinceYield += 1;
      if (sinceYield >= YIELD_EVERY) {
        sinceYield = 0;
        options.onProgress?.({ files: files.length, directories, path: prefix });
        await yieldToUi();
        abortIfNeeded(options.signal, 'Folder scan cancelled.');
      }
    }

    options.onProgress?.({ files: files.length, directories, path: prefix });
  };

  await walk(root, '', 0);
  abortIfNeeded(options.signal, 'Folder scan cancelled.');

  return {
    rootName: root.name || 'Folder',
    files,
    totalBytes: files.reduce((sum, entry) => sum + entry.size, 0),
    skipped,
    tooLarge,
  };
}
