/**
 * The "what is on this phone" half of the Photos tab.
 *
 * It lists the files that are actually in the folders the user chose, and marks
 * the ones the vault already has. Nothing is uploaded from here unless the user
 * taps a photo (or "Upload all"), which is exactly the Google Photos split
 * between the cloud library and the device: you can see everything, and you
 * decide what goes up.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Directory } from 'expo-file-system';
import { deleteFolderFilesByMessageIds, listFolderFiles } from '../db';
import { describeTelegramError, isNetworkError } from '../telegram/errors';
import {
  finishUploadNotification,
  startUploadNotification,
  updateUploadNotification,
} from '../media/uploadNotification';
import { scanFolder } from './scan';
import { uploadFolderFile } from './sync';
import type { FolderFile, FolderRef } from './types';

export interface LocalPhoto {
  readonly id: string;
  readonly folderUri: string;
  readonly folderName: string;
  readonly file: FolderFile;
  /** Already in the vault (same path, same size and timestamp). */
  readonly uploaded: boolean;
  readonly messageId?: number;
}

export interface LocalUploadProgress {
  readonly done: number;
  readonly total: number;
}

export interface LocalLibrary {
  readonly items: readonly LocalPhoto[];
  readonly loading: boolean;
  readonly error: string | null;
  /** Id of the photo currently leaving the phone, if any. */
  readonly uploadingId: string | null;
  readonly batchProgress: LocalUploadProgress | null;
  readonly pending: number;
  readonly refresh: () => void;
  readonly markUnuploaded: (
    deleted: readonly { readonly fileName: string; readonly size: number; readonly localUri?: string }[],
  ) => void;
  readonly reconcileVaultItems: (
    vaultMessageIds: ReadonlySet<number>,
    minMessageId: number | null,
    complete: boolean,
  ) => void;
  readonly upload: (photo: LocalPhoto) => void;
  readonly uploadAll: () => void;
  readonly stop: () => void;
}

interface Options {
  readonly folders: readonly FolderRef[];
  readonly channelId: string | null;
  readonly encrypt: boolean;
  /** Changes after every sync so the grid re-reads the upload index. */
  readonly revision: number;
  readonly enabled: boolean;
  /** Called with the uploaded photo and its new message id. */
  readonly onUploaded: (
    photo: LocalPhoto,
    messageId: number,
    takenAt?: number,
    thumbMessageId?: number,
  ) => void;
}

const PAUSE_MS = 350;

/** The last completed read of the folders, kept across tab switches. */
let lastLoad: { key: string; revision: number; items: readonly LocalPhoto[] } | null = null;
/** Cleared when a photo uploads, so the next visit re-reads the index. */
export const forgetLocalLibrary = (): void => {
  lastLoad = null;
};

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

export function useLocalLibrary(options: Options): LocalLibrary {
  const { folders, channelId, encrypt, revision, enabled, onUploaded } = options;
  const [items, setItems] = useState<readonly LocalPhoto[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [uploadingId, setUploadingId] = useState<string | null>(null);
  const [batchProgress, setBatchProgress] = useState<LocalUploadProgress | null>(null);
  const [token, setToken] = useState(0);

  const aliveRef = useRef(true);
  const uploadingRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const itemsRef = useRef<readonly LocalPhoto[]>([]);
  const foldersRef = useRef(folders);
  useEffect(() => {
    itemsRef.current = items;
    foldersRef.current = folders;
  }, [folders, items]);

  const [prevEnabled, setPrevEnabled] = useState(enabled);
  if (prevEnabled !== enabled) {
    setPrevEnabled(enabled);
    if (!enabled) setLoading(false);
  }

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      abortRef.current?.abort();
    };
  }, []);

  const refresh = useCallback(() => {
    forgetLocalLibrary();
    setToken((value) => value + 1);
  }, []);

  const markUnuploaded = useCallback(
    (
      deleted: readonly { readonly fileName: string; readonly size: number; readonly localUri?: string }[],
    ) => {
      if (deleted.length === 0) return;
      const matches = (photo: LocalPhoto): boolean =>
        deleted.some(
          (entry) =>
            (entry.localUri && entry.localUri === photo.file.file.uri) ||
            (entry.fileName === photo.file.name && entry.size === photo.file.size),
        );
      setItems((current) => {
        let changed = false;
        const next = current.map((photo) => {
          if (!photo.uploaded || !matches(photo)) return photo;
          changed = true;
          return { ...photo, uploaded: false };
        });
        if (!changed) return current;
        if (lastLoad) lastLoad = { ...lastLoad, items: next };
        return next;
      });
    },
    [],
  );

  const folderKey = folders.map((folder) => folder.uri).join('|');

  useEffect(() => {
    if (!enabled) {
      // Keep what was read last time: switching tabs back should be instant.
      return;
    }
    if (!channelId || folderKey.length === 0) {
      void Promise.resolve().then(() => {
        if (!aliveRef.current) return;
        setItems([]);
        setLoading(false);
      });
      return;
    }
    let alive = true;
    const controller = new AbortController();
    const cacheKey = `${channelId}|${folderKey}`;

    // Already read these folders at this revision: show them at once and do not
    // scan again. That is what made every tab switch wait a second.
    const cached = lastLoad !== null && lastLoad.key === cacheKey && lastLoad.revision === revision;
    if (cached && lastLoad) {
      const cachedItems = lastLoad.items;
      void Promise.resolve().then(() => {
        if (!alive) return;
        setItems(cachedItems);
        setLoading(false);
      });
      return () => {
        alive = false;
        controller.abort();
      };
    }

    // Listing a folder is a blocking native call, so it starts only after the
    // tab switch has painted instead of inside the tap.
    const timer = setTimeout(() => {
      setLoading(true);
      setError(null);
      void (async () => {
        try {
          const next: LocalPhoto[] = [];
          let lastPush = 0;
          for (const folder of foldersRef.current) {
            if (controller.signal.aborted) return;
            const rows = await listFolderFiles(folder.uri, channelId);
            const known = new Map<string, { size: number; modifiedAt: number }>(
              rows.map((row) => [row.path, { size: row.size, modifiedAt: row.modifiedAt }]),
            );
            const indexed = new Map(rows.map((row) => [row.path, row]));
            // `fast` only lists names (one native call per folder instead of one
            // per file); a photo's real size and time are read when it uploads.
            const toPhoto = (file: FolderFile): LocalPhoto => {
              const row = indexed.get(file.path);
              return {
                id: `${folder.uri}#${file.path}`,
                folderUri: folder.uri,
                folderName: folder.name,
                file,
                uploaded:
                  row !== undefined && row.deletedAt === undefined && row.signature === file.signature,
                ...(row?.messageId !== undefined ? { messageId: row.messageId } : {}),
              };
            };
            const scan = await scanFolder(new Directory(folder.uri), {
              known,
              fast: true,
              signal: controller.signal,
              // Tiles appear while the folder is still being read: no spinner
              // waiting for the whole listing.
              onFound: (found) => {
                if (!alive) return;
                const now = Date.now();
                if (now - lastPush < 250) return;
                lastPush = now;
                if (found.length === next.length) return;
                const seen = new Set(next.map((photo) => photo.id));
                for (const file of found) {
                  const photo = toPhoto(file);
                  if (!seen.has(photo.id)) next.push(photo);
                }
                setItems([...next]);
              },
            });
            const added = new Set(next.map((photo) => photo.id));
            for (const file of scan.files) {
              const photo = toPhoto(file);
              if (added.has(photo.id)) continue;
              added.add(photo.id);
              next.push(photo);
            }
          }
          next.sort((left, right) => {
            if (right.file.modifiedAt !== left.file.modifiedAt) {
              return right.file.modifiedAt - left.file.modifiedAt;
            }
            // Names without a known timestamp (never uploaded) sort by name, newest photo names first.
            return right.file.name.localeCompare(left.file.name);
          });
          if (alive) {
            lastLoad = { key: cacheKey, revision, items: next };
            setItems(next);
          }
        } catch (failure) {
          if (alive && !controller.signal.aborted) {
            setError(describeTelegramError(failure, 'Could not read the folders.'));
          }
        } finally {
          if (alive) setLoading(false);
        }
      })();
    }, 180);

    return () => {
      alive = false;
      clearTimeout(timer);
      controller.abort();
    };
  }, [channelId, enabled, folderKey, revision, token]);

  const uploadOne = useCallback(
    async (
      photo: LocalPhoto,
      controller: AbortController,
      onFileProgress?: (fraction: number) => void,
    ): Promise<'ok' | 'failed' | 'offline'> => {
      if (!channelId) {
        setError('Pick a channel in Settings first.');
        return 'failed';
      }
      setUploadingId(photo.id);
      try {
        const { messageId, thumbMessageId, takenAt } = await uploadFolderFile({
          channelId,
          folderUri: photo.folderUri,
          file: photo.file,
          encrypt,
          signal: controller.signal,
          onFraction: (fraction) => onFileProgress?.(fraction),
        });
        if (aliveRef.current) {
          setItems((current) => {
            const next = current.map((entry) =>
              entry.id === photo.id ? { ...entry, uploaded: true, messageId } : entry,
            );
            if (lastLoad) lastLoad = { ...lastLoad, items: next };
            return next;
          });
        }
        onUploaded(photo, messageId, takenAt, thumbMessageId);
        return 'ok';
      } catch (failure) {
        const offline = isNetworkError(failure);
        if (aliveRef.current && !controller.signal.aborted) {
          setError(
            offline
              ? 'Internet disconnected — remaining photos stayed queued.'
              : describeTelegramError(failure, 'Upload failed. Please try again.'),
          );
        }
        return offline ? 'offline' : 'failed';
      } finally {
        if (aliveRef.current) setUploadingId(null);
      }
    },
    [channelId, encrypt, onUploaded],
  );

  const upload = useCallback(
    (photo: LocalPhoto): void => {
      if (uploadingRef.current || photo.uploaded) return;
      if (!channelId) {
        setError('Pick a channel in Settings first.');
        return;
      }
      const controller = new AbortController();
      abortRef.current = controller;
      uploadingRef.current = true;
      const notification = startUploadNotification('Backing up photo', photo.file.name);
      void uploadOne(photo, controller, (fraction) =>
        updateUploadNotification(notification, 'Backing up photo', photo.file.name, fraction * 100, 100),
      ).finally(() => {
        finishUploadNotification(notification);
        uploadingRef.current = false;
        abortRef.current = null;
      });
    },
    [channelId, uploadOne],
  );

  const uploadAll = useCallback((): void => {
    if (uploadingRef.current) return;
    if (!channelId) {
      setError('Pick a channel in Settings first.');
      return;
    }
    const todo = itemsRef.current.filter((item) => !item.uploaded);
    if (todo.length === 0) return;
    const controller = new AbortController();
    abortRef.current = controller;
    uploadingRef.current = true;
    const notification = startUploadNotification(
      `Backing up ${todo.length} ${todo.length === 1 ? 'photo' : 'photos'}`,
      todo[0]?.file.name ?? 'Uploading…',
    );
    setBatchProgress({ done: 0, total: todo.length });
    void (async () => {
      try {
        for (let index = 0; index < todo.length; index += 1) {
          const photo = todo[index];
          if (!photo || controller.signal.aborted) break;
          const status = await uploadOne(photo, controller, (fraction) =>
            updateUploadNotification(
              notification,
              `Backing up ${index + 1} of ${todo.length}`,
              photo.file.name,
              (index + fraction) * 100,
              todo.length * 100,
            ),
          );
          if (status === 'offline' || (status !== 'ok' && controller.signal.aborted)) break;
          if (status !== 'ok') continue;
          if (aliveRef.current) {
            setBatchProgress({ done: index + 1, total: todo.length });
          }
          updateUploadNotification(
            notification,
            `Backing up ${index + 1} of ${todo.length}`,
            photo.file.name,
            (index + 1) * 100,
            todo.length * 100,
            true,
          );
          if (index + 1 < todo.length) await sleep(PAUSE_MS);
        }
      } finally {
        finishUploadNotification(notification);
        uploadingRef.current = false;
        abortRef.current = null;
        if (aliveRef.current) setBatchProgress(null);
      }
    })();
  }, [channelId, uploadOne]);

  const stop = useCallback(() => abortRef.current?.abort(), []);

  const reconcileVaultItems = useCallback(
    (vaultMessageIds: ReadonlySet<number>, minMessageId: number | null, complete: boolean) => {
      if (!channelId) return;
      const missingIds = new Set<string>();
      const missingMessageIds: number[] = [];
      for (const photo of itemsRef.current) {
        if (!photo.uploaded) continue;
        const mid = photo.messageId;
        const missing = complete
          ? mid === undefined || !vaultMessageIds.has(mid)
          : minMessageId !== null && mid !== undefined && mid >= minMessageId && !vaultMessageIds.has(mid);
        if (!missing) continue;
        missingIds.add(photo.id);
        if (mid !== undefined) missingMessageIds.push(mid);
      }
      if (missingIds.size === 0) return;

      setItems((current) => {
        const next = current.map((photo) =>
          missingIds.has(photo.id)
            ? { ...photo, uploaded: false, messageId: undefined }
            : photo,
        );
        if (lastLoad) lastLoad = { ...lastLoad, items: next };
        return next;
      });
      if (missingMessageIds.length > 0) {
        void deleteFolderFilesByMessageIds(channelId, missingMessageIds).catch(() => undefined);
      }
    },
    [channelId],
  );

  const pending = useMemo(
    () => items.reduce((count, item) => (item.uploaded ? count : count + 1), 0),
    [items],
  );

  return useMemo(
    () => ({
      items,
      loading,
      error,
      uploadingId,
      batchProgress,
      pending,
      refresh,
      markUnuploaded,
      reconcileVaultItems,
      upload,
      uploadAll,
      stop,
    }),
    [
      batchProgress,
      error,
      items,
      loading,
      markUnuploaded,
      pending,
      reconcileVaultItems,
      refresh,
      stop,
      upload,
      uploadAll,
      uploadingId,
    ],
  );
}
