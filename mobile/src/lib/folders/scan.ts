/**
 * Walks any folder the user picked (Camera, Download, DCIM …) through Android's
 * Storage Access Framework.
 *
 * What a real phone allows, and why this file looks the way it does:
 *
 * - The picker grants one folder as a "tree" uri. Android only authorises uris
 *   that keep that tree in front of them:
 *
 *       content://…/tree/<tree>/document/<child>
 *
 *   The bare single-document form (`content://…/document/<child>`) is *not*
 *   covered by the grant. The provider refuses the query and androidx reports
 *   "not a file, not a folder" without raising an error, so probing it always
 *   came back false and every entry looked like a folder.
 * - expo's `File`/`Directory` resolve every tree uri with
 *   `DocumentFile.fromTreeUri`, which only reads the tree part. Asked about a
 *   child, they answer for the picked folder itself: `Directory.list()` labels
 *   every child a folder and `new File(child).size` is the folder's size.
 * - The one question Android still answers per child through the granted tree
 *   uri is "can this be opened". `getInfoAsync` streams that uri: it works for
 *   a file, fails for a folder, and reports the real file size on the way.
 *
 * So children are listed for their names (one cheap query) and each is asked
 * whether it opens. Files are read later through the very same tree uri, which
 * is authorised, so uploads do not need any other uri form.
 */
import { Directory, File } from 'expo-file-system';
import { getInfoAsync, StorageAccessFramework } from 'expo-file-system/legacy';
import { NativeIge } from '../../../modules/native-ige';
import { kindForFile, mimeForFile, shouldSkipName } from './classify';
import { fileNameOf, folderTreeUriOf } from './uri';
import type { FolderFile, FolderScan } from './types';

const MAX_FILES = 20_000;
const MAX_DEPTH = 12;
const YIELD_EVERY = 300;
const REPORT_EVERY = 20;
const REPORT_EVERY_MS = 400;
/** Sealing happens in memory, so bigger files cannot be uploaded from the app. */
export const MAX_FOLDER_FILE_BYTES = 100 * 1024 * 1024;

export interface FolderScanProgress {
  readonly files: number;
  readonly directories: number;
  readonly path: string;
}

/** A file the index already knows: its signature is trusted, no stat needed. */
export interface FolderKnownFile {
  readonly size: number;
  readonly modifiedAt: number;
}

export interface FolderScanOptions {
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: FolderScanProgress) => void;
  /**
   * Files already in the sync index, keyed by their path inside the folder.
   * Listing a 5,000-file folder is one query; asking Android about each of
   * those 5,000 files was the slow part. Known names skip that question, so an
   * automatic run only pays for the files that are actually new.
   */
  readonly known?: ReadonlyMap<string, FolderKnownFile>;
  /** Stats every file anyway — the explicit "Check folder" action. */
  readonly deep?: boolean;
  /**
   * Listing only: never stat unknown files. Used by the "On phone" grid, which
   * must show instantly; a file's real facts are read when it is uploaded.
   */
  readonly fast?: boolean;
  /**
   * Called with the files found so far, every few hundred files. The grid uses
   * it to add tiles while the folder is still being read.
   */
  readonly onFound?: (files: readonly FolderFile[]) => void;
}

interface ChildEntry {
  /** Uri exactly as the folder listing handed it over (tree form on Android). */
  readonly uri: string;
}

interface FolderListing {
  readonly entries: readonly ChildEntry[];
  /** Why the folder could not be read; null when the listing worked. */
  readonly error: string | null;
  /** What each listing path answered, so a check can explain a 0-file run. */
  readonly notes: readonly string[];
}

const isContentUri = (uri: string): boolean => uri.startsWith('content://');

const abortIfNeeded = (signal: AbortSignal | undefined, message: string): void => {
  if (signal?.aborted) throw new DOMException(message, 'AbortError');
};

const yieldToUi = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const stripSlash = (uri: string): string => uri.replace(/\/+$/, '');

const describeError = (failure: unknown): string => {
  if (failure instanceof Error && failure.message) return failure.message;
  const text = String(failure);
  return text.length > 0 ? text : 'unknown error';
};

interface FileFacts {
  readonly size: number;
  readonly modifiedAt: number;
  readonly takenAt?: number;
}

/**
 * What a child really is: its size and modification time when it opens as a
 * file, or null when it does not (a folder, or something unreadable).
 *
 * `getInfoAsync` is the only check Android answers for a child of a granted
 * folder, because it streams the uri instead of asking for its type.
 */
export const readFileFacts = async (uri: string): Promise<FileFacts | null> => {
  const key = stripSlash(uri);
  const nativeFacts =
    typeof NativeIge?.getFileFacts === 'function'
      ? await NativeIge.getFileFacts(key).catch(() => null)
      : null;

  if (!isContentUri(key)) {
    try {
      const file = new File(key);
      if (!file.exists) return null;
      const size = typeof file.size === 'number' ? file.size : (nativeFacts?.size ?? 0);
      const modified =
        nativeFacts && nativeFacts.modifiedAt > 0
          ? nativeFacts.modifiedAt
          : typeof file.modificationTime === 'number'
            ? file.modificationTime
            : 0;
      return {
        size,
        modifiedAt: modified,
        ...(nativeFacts && nativeFacts.takenAt > 0 ? { takenAt: nativeFacts.takenAt } : {}),
      };
    } catch {
      return null;
    }
  }
  try {
    const info = (await getInfoAsync(key)) as {
      exists?: boolean;
      isDirectory?: boolean;
      size?: number;
      modificationTime?: number;
    };
    if (info.exists !== true || info.isDirectory === true) return null;
    const rawMod =
      typeof info.modificationTime === 'number' && Number.isFinite(info.modificationTime)
        ? info.modificationTime
        : 0;
    const infoMod = rawMod > 0 ? (rawMod > 1e12 ? Math.round(rawMod) : Math.round(rawMod * 1000)) : 0;
    const modifiedAt =
      nativeFacts && nativeFacts.modifiedAt > 0 ? Math.round(nativeFacts.modifiedAt) : infoMod;
    const size =
      typeof info.size === 'number' && Number.isFinite(info.size) && info.size > 0
        ? Math.round(info.size)
        : Math.max(0, Math.round(nativeFacts?.size ?? 0));
    return {
      size,
      modifiedAt,
      ...(nativeFacts && nativeFacts.takenAt > 0 ? { takenAt: Math.round(nativeFacts.takenAt) } : {}),
    };
  } catch {
    return null;
  }
};

/**
 * Children of one folder. The modern listing is one cheap query and carries the
 * names; the dedicated SAF listing is the fallback and says why it failed
 * instead of quietly answering with nothing.
 */
const listChildren = async (directoryUri: string, depth: number): Promise<FolderListing> => {
  const key = stripSlash(directoryUri);
  const notes: string[] = [];

  if (!isContentUri(key)) {
    try {
      const listed = new Directory(key).list();
      return { entries: listed.map((entry) => ({ uri: entry.uri })), error: null, notes };
    } catch (failure) {
      return { entries: [], error: describeError(failure), notes };
    }
  }

  try {
    const listed = new Directory(key).list();
    notes.push(`list(): ${listed.length} items`);
    if (listed.length > 0) {
      return { entries: listed.map((entry) => ({ uri: entry.uri })), error: null, notes };
    }
  } catch (failure) {
    notes.push(`list() failed: ${describeError(failure)}`);
  }

  try {
    const uris = await StorageAccessFramework.readDirectoryAsync(key);
    notes.push(`SAF listing: ${uris.length} items`);
    return { entries: uris.map((uri) => ({ uri })), error: null, notes };
  } catch (failure) {
    const message = describeError(failure);
    notes.push(`SAF listing failed: ${message}`);
    const reason = depth === 0 ? ` (${message})` : '';
    return {
      entries: [],
      error: `Android could not read that folder${reason}. Tap Change and pick the folder again.`,
      notes,
    };
  }
};

export async function scanFolder(root: Directory, options: FolderScanOptions = {}): Promise<FolderScan> {
  const files: FolderFile[] = [];
  /** Guards against a provider that maps a child back onto a folder we already read. */
  const visited = new Set<string>();
  const diagnostics: string[] = [];
  let skipped = 0;
  let tooLarge = 0;
  let directories = 0;
  let entries = 0;
  let unreadable = 0;
  let sinceYield = 0;
  let sinceReport = 0;
  let lastReportAt = 0;
  let reused = 0;

  const report = (path: string, force = false): void => {
    const now = Date.now();
    if (!force && sinceReport < REPORT_EVERY && now - lastReportAt < REPORT_EVERY_MS) return;
    sinceReport = 0;
    lastReportAt = now;
    options.onProgress?.({ files: files.length, directories, path });
  };

  /** Hands over what was found so far, then lets the UI paint. */
  const pause = async (): Promise<void> => {
    options.onFound?.(files);
    await yieldToUi();
    abortIfNeeded(options.signal, 'Folder scan cancelled.');
  };

  const addFile = (uri: string, name: string, prefix: string, facts: FileFacts): void => {
    if (facts.size > MAX_FOLDER_FILE_BYTES) {
      tooLarge += 1;
      return;
    }
    const kind = kindForFile(name);
    files.push({
      // The tree-form uri is the one Android lets us read; keep it untouched.
      file: new File(stripSlash(uri)),
      name,
      path: `${prefix}${name}`,
      size: facts.size,
      kind,
      mime: mimeForFile(name, kind),
      signature: `${facts.size}:${facts.modifiedAt}`,
      modifiedAt: facts.modifiedAt,
    });
    sinceReport += 1;
    report(prefix);
  };

  /** False when the folder could not be read at all (missing permission, loop). */
  const walk = async (directoryUri: string, prefix: string, depth: number): Promise<boolean> => {
    if (depth > MAX_DEPTH || files.length >= MAX_FILES) return true;
    abortIfNeeded(options.signal, 'Folder scan cancelled.');

    const key = stripSlash(directoryUri);
    if (visited.has(key)) return false;
    visited.add(key);
    directories += 1;

    const listing = await listChildren(key, depth);
    if (depth === 0) {
      diagnostics.push(`folder: ${key}`);
      for (const note of listing.notes) diagnostics.push(note);
    }
    if (listing.error !== null) {
      if (depth === 0) throw new Error(listing.error);
      return false;
    }

    for (const child of listing.entries) {
      if (files.length >= MAX_FILES) return true;
      entries += 1;
      abortIfNeeded(options.signal, 'Folder scan cancelled.');

      // The uri only carries the encoded document id, so read the real name from it.
      const name = fileNameOf(child.uri) ?? child.uri.split('/').filter(Boolean).pop() ?? 'item';
      if (shouldSkipName(name)) {
        skipped += 1;
        continue;
      }

      // Already indexed under this path: trust the stored size and time.
      const remembered = options.deep === true ? undefined : options.known?.get(`${prefix}${name}`);
      if (remembered !== undefined) {
        addFile(child.uri, name, prefix, remembered);
        reused += 1;
        sinceYield += 1;
        if (sinceYield >= YIELD_EVERY) {
          sinceYield = 0;
          await pause();
        }
        continue;
      }

      if (options.fast === true) {
        addFile(child.uri, name, prefix, { size: 0, modifiedAt: 0 });
        sinceYield += 1;
        if (sinceYield >= YIELD_EVERY) {
          sinceYield = 0;
          await pause();
        }
        continue;
      }

      const facts = await readFileFacts(child.uri);
      if (facts !== null) {
        addFile(child.uri, name, prefix, facts);
        sinceYield += 1;
        if (sinceYield >= YIELD_EVERY) {
          sinceYield = 0;
          await pause();
        }
        continue;
      }

      const listed = await walk(folderTreeUriOf(child.uri) ?? child.uri, `${prefix}${name}/`, depth + 1);
      if (!listed) unreadable += 1;
    }

    report(prefix, true);
    return true;
  };

  await walk(root.uri, '', 0);
  abortIfNeeded(options.signal, 'Folder scan cancelled.');
  options.onFound?.(files);

  diagnostics.push(
    `items: ${entries}, files: ${files.length} (${reused} unchanged), folders read: ${directories}, unreadable: ${unreadable}`,
  );

  const scan: FolderScan = {
    rootName: fileNameOf(root.uri) ?? (root.name || 'Folder'),
    files,
    totalBytes: files.reduce((sum, entry) => sum + entry.size, 0),
    skipped,
    tooLarge,
    directories,
    entries,
    unreadable,
    diagnostics,
  };

  console.log('[folder-sync] scan', {
    root: scan.rootName,
    entries,
    directories,
    files: files.length,
    skipped,
    tooLarge,
    unreadable,
    sample: files.slice(0, 5).map((entry) => `${entry.path} (${entry.size} B)`),
    diagnostics,
  });

  return scan;
}

/** Scan only, without uploading: used by the card's folder check. */
export async function checkFolder(
  folderUri: string,
  options: FolderScanOptions = {},
): Promise<FolderScan> {
  // A manual check is the moment to verify every file, known or not.
  return scanFolder(new Directory(folderUri), { ...options, deep: true });
}
