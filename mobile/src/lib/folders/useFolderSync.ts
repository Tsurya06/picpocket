/**
 * State for the Photos tab folder-sync card: the saved settings, the run
 * itself, and the automatic check that happens while the app is open (plus
 * Android's background worker when the build supports it).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { Directory } from 'expo-file-system';
import { useVault } from '../../state/VaultProvider';
import { clearFolderFiles } from '../db';
import { setFolderSyncBackgroundEnabled } from './background';
import { nextScheduledAt, type FolderSchedule } from './schedule';
import {
  DEFAULT_FOLDER_SYNC_SETTINGS,
  loadFolderSyncSettings,
  patchFolderSyncSettings,
} from './settings';
import { describeFolderScan, describeFolderSyncResult } from './describe';
import { checkFolder } from './scan';
import { syncFolder } from './sync';
import type {
  FolderScan,
  FolderSyncProgress,
  FolderSyncSettings,
  FolderUploaded,
} from './types';

export interface FolderSyncController {
  readonly settings: FolderSyncSettings;
  readonly busy: boolean;
  readonly checking: boolean;
  readonly progress: FolderSyncProgress | null;
  readonly error: string | null;
  readonly notice: string | null;
  /** Raw answers from the last folder check, for explaining a 0-file run. */
  readonly diagnostics: readonly string[];
  readonly nextRunAt: number | null;
  readonly channelId: string | null;
  chooseFolder: () => Promise<void>;
  removeFolder: (uri: string) => Promise<void>;
  forgetFolder: () => Promise<void>;
  setAutoSync: (enabled: boolean) => Promise<void>;
  setSchedule: (schedule: FolderSchedule) => Promise<void>;
  setWeekday: (weekday: number) => Promise<void>;
  setTime: (time: string) => Promise<void>;
  syncNow: () => void;
  checkNow: () => void;
  stop: () => void;
}

const describe = (failure: unknown): string =>
  failure instanceof Error && failure.message
    ? failure.message
    : 'Something went wrong. Please try again.';

export function useFolderSync(options: {
  readonly channelId: string | null;
  readonly encrypt: boolean;
  /** Gets what just uploaded, so the grid can show it without a refetch. */
  readonly onSynced: (uploaded: readonly FolderUploaded[]) => void;
}): FolderSyncController {
  const { stage, account } = useVault();
  const [settings, setSettings] = useState<FolderSyncSettings>(DEFAULT_FOLDER_SYNC_SETTINGS);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [progress, setProgress] = useState<FolderSyncProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [diagnostics, setDiagnostics] = useState<readonly string[]>([]);

  const settingsRef = useRef(settings);
  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);
  const runningRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const { channelId, encrypt, onSynced } = options;

  useEffect(() => {
    let alive = true;
    void loadFolderSyncSettings()
      .then((saved) => {
        if (alive) setSettings(saved);
      })
      .catch(() => undefined)
      .finally(() => {
        if (alive) setLoaded(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  /**
   * `silent` runs are the automatic ones. They must not flash a progress bar or
   * a "nothing new" line every half minute; they only speak up once something
   * is actually being uploaded.
   */
  const run = useCallback(async (silent = false): Promise<void> => {
    const current = settingsRef.current;
    if (runningRef.current) return;
    if (current.folders.length === 0) return;
    if (!account) {
      // The gallery opens before the Telegram handshake ends; an automatic run
      // waits for the next check instead of flashing a connection error.
      if (!silent) setError('Still connecting to Telegram. Try again in a moment.');
      return;
    }
    if (!channelId) {
      if (!silent) setError('Select a vault channel in Settings first.');
      return;
    }
    runningRef.current = true;
    const controller = new AbortController();
    abortRef.current = controller;
    if (!silent) {
      setBusy(true);
      setError(null);
      setNotice(null);
      setDiagnostics([]);
      setProgress({ phase: 'scanning', done: 0, total: 0, currentName: '', fraction: 0 });
    }
    try {
      const result = await syncFolder({
        channelId,
        folders: current.folders,
        encrypt,
        // Automatic runs only look for new names; a tap on Sync now verifies
        // every file's size and timestamp again.
        deep: !silent,
        // A run keeps going only for folders that are still in the settings.
        isFolderWanted: (uri) => settingsRef.current.folders.some((entry) => entry.uri === uri),
        signal: controller.signal,
        onProgress: (next) => {
          if (silent && next.phase === 'scanning') return;
          if (silent) setBusy(true);
          setProgress(next);
        },
      });
      const note = describeFolderSyncResult(result);
      const next = await patchFolderSyncSettings({
        lastSyncAt: Date.now(),
        lastNote: note,
      });
      setSettings(next);
      if (result.uploaded > 0 || result.failed > 0) setNotice(note);
      if (result.uploaded > 0) onSynced(result.uploadedItems);
    } catch (failure) {
      setError(controller.signal.aborted ? 'Sync stopped.' : describe(failure));
    } finally {
      abortRef.current = null;
      runningRef.current = false;
      setProgress(null);
      setBusy(false);
    }
  }, [account, channelId, encrypt, onSynced]);

  // Automatic sync, the way a photo backup is expected to behave: new files go
  // up as soon as the app sees them, not at the next scheduled slot. The daily
  // or weekly time only decides when Android may wake the app in the
  // background, since a phone app cannot watch a folder while it is closed.
  useEffect(() => {
    if (!loaded || stage !== 'ready' || !account) return;
    const check = (): void => {
      if (runningRef.current) return;
      const current = settingsRef.current;
      if (current.folders.length === 0 || !current.autoSync || !channelId) return;
      void run(true);
    };
    check();
    const timer = setInterval(check, 30_000);
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      void loadFolderSyncSettings()
        .then((saved) => setSettings(saved))
        .catch(() => undefined)
        .finally(check);
    });
    return () => {
      clearInterval(timer);
      subscription.remove();
    };
  }, [account, channelId, loaded, run, stage]);

  const chooseFolder = useCallback(async (): Promise<void> => {
    setError(null);
    setNotice(null);
    setDiagnostics([]);
    try {
      const directory = await Directory.pickDirectoryAsync();
      const known = settingsRef.current.folders;
      if (known.some((entry) => entry.uri === directory.uri)) {
        setNotice('That folder is already being backed up.');
        return;
      }
      const next = await patchFolderSyncSettings({
        folders: [...known, { uri: directory.uri, name: directory.name || 'Folder' }],
        lastNote: null,
      });
      setSettings(next);
      setNotice(
        next.folders.length > 1 ? 'Folder added. Uploading what is new…' : 'Folder saved. Uploading what is in it…',
      );
      // Choosing a folder is a request to back it up; start once the picker's
      // dismissal animation is done, so the transition stays smooth.
      setTimeout(() => void run(), 450);
    } catch (failure) {
      const message = describe(failure);
      if (!/cancel/i.test(message)) setError(message);
    }
  }, [run]);

  const forgetFolder = useCallback(async (): Promise<void> => {
    // Forget the whole index too: otherwise picking the same folder again sees
    // every file as "already uploaded" long after those messages were deleted.
    for (const entry of settingsRef.current.folders) {
      await clearFolderFiles(entry.uri).catch(() => undefined);
    }
    const next = await patchFolderSyncSettings({
      folders: [],
      autoSync: false,
      autoSyncSince: null,
      lastNote: null,
    });
    setSettings(next);
    setProgress(null);
    setNotice(null);
    setDiagnostics([]);
    await setFolderSyncBackgroundEnabled(false);
  }, []);

  /** Drops one folder; the others keep backing up. */
  const removeFolder = useCallback(async (uri: string): Promise<void> => {
    await clearFolderFiles(uri).catch(() => undefined);
    const remaining = settingsRef.current.folders.filter((entry) => entry.uri !== uri);
    const next = await patchFolderSyncSettings({
      folders: remaining,
      ...(remaining.length === 0 ? { autoSync: false, autoSyncSince: null } : {}),
      lastNote: null,
    });
    setSettings(next);
    setNotice(null);
  }, []);

  const setAutoSync = useCallback(
    async (enabled: boolean): Promise<void> => {
      setNotice(null);
      const next = await patchFolderSyncSettings({
        autoSync: enabled,
        autoSyncSince: enabled ? Date.now() : null,
      });
      setSettings(next);
      if (enabled) {
        // Catch up right away, but only after the toggle's animation has been
        // painted: the folder listing is a blocking native call.
        setTimeout(() => void run(true), 700);
      }
      if (!enabled) {
      await setFolderSyncBackgroundEnabled(false);
      return;
    }
      const scheduled = await setFolderSyncBackgroundEnabled(true);
      if (!scheduled) {
        setError(
          'Background wake-ups are not available in this build, so new files upload whenever the app is open.',
        );
      }
    },
    [run],
  );

  const setSchedule = useCallback(async (schedule: FolderSchedule): Promise<void> => {
    const next = await patchFolderSyncSettings({ schedule });
    setSettings(next);
  }, []);

  const setWeekday = useCallback(async (weekday: number): Promise<void> => {
    const next = await patchFolderSyncSettings({ weekday });
    setSettings(next);
  }, []);

  const setTime = useCallback(async (time: string): Promise<void> => {
    const next = await patchFolderSyncSettings({ time });
    setSettings(next);
  }, []);

  const syncNow = useCallback((): void => {
    void run();
  }, [run]);

  /** Scan the folder and report what was seen, without uploading anything. */
  const checkNow = useCallback((): void => {
    const current = settingsRef.current;
    if (current.folders.length === 0) return;
    void (async () => {
      setChecking(true);
      setError(null);
      setNotice(null);
      setDiagnostics([]);
      try {
        const scans: FolderScan[] = [];
        for (const folder of current.folders) {
          scans.push(
            await checkFolder(folder.uri, {
              onProgress: (progress) =>
                setProgress({
                  phase: 'scanning',
                  done: progress.files,
                  total: 0,
                  currentName: progress.path,
                  fraction: 0,
                }),
            }),
          );
        }
        const merged: FolderScan = {
          rootName: '',
          files: scans.flatMap((scan) => scan.files),
          totalBytes: scans.reduce((sum, scan) => sum + scan.totalBytes, 0),
          skipped: scans.reduce((sum, scan) => sum + scan.skipped, 0),
          tooLarge: scans.reduce((sum, scan) => sum + scan.tooLarge, 0),
          directories: scans.reduce((sum, scan) => sum + scan.directories, 0),
          entries: scans.reduce((sum, scan) => sum + scan.entries, 0),
          unreadable: scans.reduce((sum, scan) => sum + scan.unreadable, 0),
          diagnostics: scans.flatMap((scan) => scan.diagnostics ?? []).slice(0, 40),
        };
        setDiagnostics(merged.diagnostics ?? []);
        const note = describeFolderScan(merged);
        const next = await patchFolderSyncSettings({ lastNote: note });
        setSettings(next);
        setNotice(note);
      } catch (failure) {
        setError(describe(failure));
      } finally {
        setProgress(null);
        setChecking(false);
      }
    })();
  }, []);

  const stop = useCallback((): void => {
    abortRef.current?.abort();
  }, []);

  const nextRunAt =
    settings.folders.length > 0 && settings.autoSync
      ? nextScheduledAt(settings.schedule, settings.weekday, settings.time)
      : null;

  return {
    settings,
    channelId,
    busy,
    checking,
    progress,
    error,
    notice,
    diagnostics,
    nextRunAt,
    chooseFolder,
    removeFolder,
    forgetFolder,
    setAutoSync,
    setSchedule,
    setWeekday,
    setTime,
    syncNow,
    checkNow,
    stop,
  };
}
