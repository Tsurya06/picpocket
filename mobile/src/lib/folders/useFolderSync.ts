/**
 * State for the Photos tab folder-sync card: the saved settings, the run
 * itself, and the automatic check that happens while the app is open (plus
 * Android's background worker when the build supports it).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { Directory } from 'expo-file-system';
import { useVault } from '../../state/VaultProvider';
import { setFolderSyncBackgroundEnabled } from './background';
import { isFolderSyncDue, nextScheduledAt, type FolderSchedule } from './schedule';
import {
  DEFAULT_FOLDER_SYNC_SETTINGS,
  loadFolderSyncSettings,
  patchFolderSyncSettings,
} from './settings';
import { describeFolderScan, describeFolderSyncResult } from './describe';
import { checkFolder } from './scan';
import { syncFolder } from './sync';
import type { FolderSyncProgress, FolderSyncSettings } from './types';

export interface FolderSyncController {
  readonly settings: FolderSyncSettings;
  readonly busy: boolean;
  readonly checking: boolean;
  readonly progress: FolderSyncProgress | null;
  readonly error: string | null;
  readonly notice: string | null;
  readonly nextRunAt: number | null;
  chooseFolder: () => Promise<void>;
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
  readonly onSynced: () => void;
}): FolderSyncController {
  const { stage } = useVault();
  const [settings, setSettings] = useState<FolderSyncSettings>(DEFAULT_FOLDER_SYNC_SETTINGS);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [progress, setProgress] = useState<FolderSyncProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const settingsRef = useRef(settings);
  settingsRef.current = settings;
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

  const run = useCallback(async (): Promise<void> => {
    const current = settingsRef.current;
    if (runningRef.current) return;
    if (!current.folder) return;
    if (!channelId) {
      setError('Select a vault channel in Settings first.');
      return;
    }
    runningRef.current = true;
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(true);
    setError(null);
    setNotice(null);
    setProgress({ phase: 'scanning', done: 0, total: 0, currentName: '', fraction: 0 });
    try {
      const result = await syncFolder({
        channelId,
        folderUri: current.folder.uri,
        encrypt,
        signal: controller.signal,
        onProgress: setProgress,
      });
      const next = await patchFolderSyncSettings({
        lastSyncAt: Date.now(),
        lastNote: describeFolderSyncResult(result),
      });
      setSettings(next);
      setNotice(describeFolderSyncResult(result));
      if (result.uploaded > 0) onSynced();
    } catch (failure) {
      setError(controller.signal.aborted ? 'Sync stopped.' : describe(failure));
    } finally {
      abortRef.current = null;
      runningRef.current = false;
      setProgress(null);
      setBusy(false);
    }
  }, [channelId, encrypt, onSynced]);

  // Automatic check: on unlock, every minute while the app is open, and when
  // the user comes back to the app (the usual moment a phone app can sync).
  useEffect(() => {
    if (!loaded || stage !== 'ready') return;
    const check = (): void => {
      if (runningRef.current) return;
      const current = settingsRef.current;
      if (!current.folder || !current.autoSync || !channelId) return;
      if (
        !isFolderSyncDue({
          autoSync: current.autoSync,
          schedule: current.schedule,
          weekday: current.weekday,
          time: current.time,
          lastSyncAt: current.lastSyncAt,
          autoSyncSince: current.autoSyncSince,
        })
      ) {
        return;
      }
      void run();
    };
    check();
    const timer = setInterval(check, 60_000);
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
  }, [channelId, loaded, run, stage]);

  const chooseFolder = useCallback(async (): Promise<void> => {
    setError(null);
    setNotice(null);
    try {
      const directory = await Directory.pickDirectoryAsync();
      const next = await patchFolderSyncSettings({
        folder: { uri: directory.uri, name: directory.name || 'Folder' },
        lastNote: null,
      });
      setSettings(next);
      setNotice('Folder saved. Tap Sync now, or turn on automatic sync.');
    } catch (failure) {
      const message = describe(failure);
      if (!/cancel/i.test(message)) setError(message);
    }
  }, []);

  const forgetFolder = useCallback(async (): Promise<void> => {
    const next = await patchFolderSyncSettings({
      folder: null,
      autoSync: false,
      autoSyncSince: null,
      lastNote: null,
    });
    setSettings(next);
    setProgress(null);
    setNotice(null);
    await setFolderSyncBackgroundEnabled(false);
  }, []);

  const setAutoSync = useCallback(async (enabled: boolean): Promise<void> => {
    setNotice(null);
    const next = await patchFolderSyncSettings({
      autoSync: enabled,
      autoSyncSince: enabled ? Date.now() : null,
    });
    setSettings(next);
    if (!enabled) {
      await setFolderSyncBackgroundEnabled(false);
      return;
    }
    const scheduled = await setFolderSyncBackgroundEnabled(true);
    if (!scheduled) {
      setError(
        'Android background wake-ups are not available in this build, so automatic sync will only run while the app is open.',
      );
    }
  }, []);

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
    if (!current.folder) return;
    void (async () => {
      setChecking(true);
      setError(null);
      setNotice(null);
      try {
        const scan = await checkFolder(current.folder?.uri ?? '', {
          onProgress: (progress) =>
            setProgress({
              phase: 'scanning',
              done: progress.files,
              total: 0,
              currentName: progress.path,
              fraction: 0,
            }),
        });
        const note = describeFolderScan(scan);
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
    settings.folder && settings.autoSync
      ? nextScheduledAt(settings.schedule, settings.weekday, settings.time)
      : null;

  return {
    settings,
    busy,
    checking,
    progress,
    error,
    notice,
    nextRunAt,
    chooseFolder,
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
