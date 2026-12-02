/**
 * Walks any folder the user picked (Camera, Download, DCIM …) through Android's
 * Storage Access Framework.
 *
 * Two things make this work on real phones:
 * - expo's `list()` reports every SAF child as a folder (it resolves children
 *   through the tree root), so the type can never be trusted.
 * - Asking whether a child is a file through `File.exists` relies on the
 *   single-document uri, which not every provider answers for.
 *
 * So each child is tested by actually opening it (`getInfoAsync`), which is the
 * same read the uploader needs. If a folder lists nothing through `list()`, the
 * legacy SAF listing is tried before calling the folder empty.
 */
import { Directory, File } from 'expo-file-system';
import { getInfoAsync, readDirectoryAsync } from 'expo-file-system/legacy';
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

/** True when the entry can be opened as a file. Opening is what uploading needs. */
const canReadAsFile = async (uri: string): Promise<boolean> => {
  try {
    const info = await getInfoAsync(uri);
    return info.exists === true && info.isDirectory !== true;
  } catch {
    return false;
  }
};

/**
 * Child uris of one folder. `list()` first (fast, one query); when a provider
 * hands back nothing, the legacy SAF listing gets a chance before we call the
 * folder empty.
 */
const listChildUris = async (directory: Directory, depth: number): Promise<string[]> => {
  try {
    const listed = directory.list();
    if (listed.length > 0) return listed.map((entry) => entry.uri);
  } catch {
    if (depth === 0) {
      throw new Error(
        'Android no longer allows reading that folder. Tap Change and pick the folder again.',
      );
    }
  }
  try {
    return await readDirectoryAsync(directory.uri);
  } catch {
    return [];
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

  const addFile = async (uri: string, name: string, prefix: string): Promise<void> => {
    const file = new File(uri);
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
  const walk = async (directoryUri: string, prefix: string, depth: number): Promise<boolean> => {
    if (depth > MAX_DEPTH || files.length >= MAX_FILES) return true;
    abortIfNeeded(options.signal, 'Folder scan cancelled.');

    const key = directoryUri.replace(/\/+$/, '');
    if (visited.has(key)) return false;
    visited.add(key);
    directories += 1;

    const children = await listChildUris(new Directory(key), depth);
    for (const childUri of children) {
      if (files.length >= MAX_FILES) return true;
      entries += 1;

      // The uri only carries the encoded document id, so read the real name from it.
      const name = fileNameOf(childUri) ?? childUri.split('/').filter(Boolean).pop() ?? 'item';
      if (shouldSkipName(name)) {
        skipped += 1;
        continue;
      }

      const single = documentUriOf(childUri);
      if (single === null) {
        // A plain path (iOS, or a copied file): ask the path itself.
        const fileUri = childUri.replace(/\/+$/, '');
        if (await canReadAsFile(fileUri)) {
          await addFile(fileUri, name, prefix);
          continue;
        }
        const listed = await walk(fileUri, `${prefix}${name}/`, depth + 1);
        if (!listed) unreadable += 1;
        continue;
      }

      if (await canReadAsFile(single)) {
        await addFile(single, name, prefix);
        continue;
      }

      const folderUri = folderTreeUriOf(childUri);
      if (folderUri === null) {
        unreadable += 1;
        continue;
      }
      const listed = await walk(folderUri, `${prefix}${name}/`, depth + 1);
      if (!listed) unreadable += 1;
    }

    options.onProgress?.({ files: files.length, directories, path: prefix });
    return true;
  };

  await walk(root.uri, '', 0);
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
