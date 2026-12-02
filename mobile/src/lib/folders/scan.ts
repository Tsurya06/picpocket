/**
 * Walks any folder the user picked (Camera, Download, DCIM …) through Android's
 * Storage Access Framework, the same way the WhatsApp backup walks its folder.
 * `list()` already returns each file's size, so a large folder is read without
 * a round trip per file.
 *
 * The scan also counts what it saw (`entries`, `directories`, `unreadable`), so
 * an empty run can say whether the folder was really empty or whether entries
 * could not be read.
 */
import { Directory, File } from 'expo-file-system';
import { kindForFile, mimeForFile, shouldSkipName } from './classify';
import { documentUriOf, fileNameOf, folderTreeUriOf } from './uri';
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

/** True only for a real file, never for a folder wrapped as one. */
const isRealFile = (file: File): boolean => {
  try {
    return file.exists;
  } catch {
    return false;
  }
};

const safeSize = (file: File): number => {
  try {
    return typeof file.size === 'number' ? file.size : 0;
  } catch {
    return 0;
  }
};

const safeModifiedAt = (file: File): number => {
  try {
    const value = file.modificationTime;
    return typeof value === 'number' ? value : 0;
  } catch {
    return 0;
  }
};

export async function scanFolder(root: Directory, options: FolderScanOptions = {}): Promise<FolderScan> {
  const files: FolderFile[] = [];
  /** Guards against a provider that maps a child back onto a folder we already read. */
  const visited = new Set<string>();
  let skipped = 0;
  let tooLarge = 0;
  let directories = 0;
  let entries = 0;
  let unreadable = 0;
  let sinceYield = 0;

  const addFile = async (file: File, name: string, prefix: string): Promise<void> => {
    const size = safeSize(file);
    if (size > MAX_FOLDER_FILE_BYTES) {
      tooLarge += 1;
      return;
    }

    const kind = kindForFile(name);
    const modifiedAt = safeModifiedAt(file);
    files.push({
      file,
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
  };

  /** False when the folder could not be read at all (missing permission, loop). */
  const walk = async (directory: Directory, prefix: string, depth: number): Promise<boolean> => {
    if (depth > MAX_DEPTH || files.length >= MAX_FILES) return true;
    abortIfNeeded(options.signal, 'Folder scan cancelled.');

    const key = directory.uri.replace(/\/+$/, '');
    if (visited.has(key)) return false;
    visited.add(key);
    directories += 1;

    let items: (Directory | File)[];
    try {
      items = directory.list();
    } catch (error) {
      if (depth === 0) {
        throw new Error(
          'Android no longer allows reading that folder. Tap Choose and pick the folder again.',
        );
      }
      void error;
      return false;
    }

    for (const entry of items) {
      if (files.length >= MAX_FILES) return true;
      entries += 1;
      // The uri only carries the encoded document id, so read the real name from it.
      const name = fileNameOf(entry.uri) ?? entry.name;
      if (shouldSkipName(name)) {
        skipped += 1;
        continue;
      }

      const single = documentUriOf(entry.uri);
      if (single === null) {
        // A plain path (iOS, or a copied file): the class it came as is right.
        if (entry instanceof Directory) {
          await walk(entry, `${prefix}${name}/`, depth + 1);
          continue;
        }
        await addFile(entry, name, prefix);
        continue;
      }

      // Android SAF entries always come back as folders, so ask the single-document
      // form whether this entry is a real file before walking into it.
      const file = new File(single);
      if (isRealFile(file)) {
        await addFile(file, name, prefix);
        continue;
      }

      const folderUri = folderTreeUriOf(entry.uri);
      if (folderUri === null) {
        unreadable += 1;
        continue;
      }
      const listed = await walk(new Directory(folderUri), `${prefix}${name}/`, depth + 1);
      if (!listed) unreadable += 1;
    }

    options.onProgress?.({ files: files.length, directories, path: prefix });
    return true;
  };

  await walk(root, '', 0);
  abortIfNeeded(options.signal, 'Folder scan cancelled.');

  const scan: FolderScan = {
    rootName: fileNameOf(root.uri) ?? (root.name || 'Folder'),
    files,
    totalBytes: files.reduce((sum, entry) => sum + entry.size, 0),
    skipped,
    tooLarge,
    directories,
    entries,
    unreadable,
  };

  console.log('[folder-sync] scan', {
    root: scan.rootName,
    entries,
    directories,
    files: files.length,
    skipped,
    tooLarge,
    unreadable,
    sample: files.slice(0, 5).map((entry) => entry.path),
  });

  return scan;
}

/** Scan only, without uploading: used by the card's folder check. */
export async function checkFolder(
  folderUri: string,
  options: FolderScanOptions = {},
): Promise<FolderScan> {
  return scanFolder(new Directory(folderUri), options);
}
