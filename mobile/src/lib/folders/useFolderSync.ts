/**
 * State for the Photos tab folder-sync card: the saved settings, the run
 * itself, and the automatic check that happens while the app is open (plus
 * Android's background worker when the build supports it).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, PermissionsAndroid, Platform } from 'react-native';
import { Directory } from 'expo-file-system';
import { useVault } from '../../state/VaultProvider';
import { clearFolderFiles } from '../db';
import { describeTelegramError, isNetworkError } from '../telegram/errors';
import { setFolderSyncBackgroundEnabled } from './background';
import { isFolderSyncDue, nextScheduledAt, type FolderSchedule } from './schedule';
import { NativeIge } from '../../../modules/native-ige';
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

const ensureBackgroundBatteryPermission = async (): Promise<boolean> => {
  if (Platform.OS !== 'android' || !NativeIge) return true;
  if (NativeIge.isBatteryOptimizationIgnored()) return true;
  const launched = NativeIge.requestIgnoreBatteryOptimizations();
  if (!launched) return false;
  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      sub.remove();
      clearTimeout(timeout);
      setTimeout(resolve, 250);
    };
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') finish();
    });
    const timeout = setTimeout(finish, 60_000);
  });
  return NativeIge.isBatteryOptimizationIgnored();
};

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
  saveSchedule: (patch: {
    autoSync: boolean;
    instantUpload: boolean;
    schedule: FolderSchedule;
    weekday: number;
    time: string;
  }) => Promise<void>;
  syncNow: () => void;
  checkNow: () => void;
  stop: () => void;
  pause: () => void;
  resume: () => void;
}

const describe = (failure: unknown): string =>
  describeTelegramError(failure, 'Something went wrong. Please try again.');

export function useFolderSync(options: {
  readonly channelId: string | null;
  readonly encrypt: boolean;
  /** Gets what just uploaded, so the grid can show it without a refetch. */
  readonly onSynced: (uploaded: readonly FolderUploaded[]) => void;
}): FolderSyncController {
  const { stage, account, offline } = useVault();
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
  const pendingResumeRef = useRef(false);
  const stoppedManuallyRef = useRef(false);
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
    if (silent && (stoppedManuallyRef.current || current.paused || NativeIge?.isSyncPaused())) {
      return;
    }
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
      if (!silent) {
        NativeIge?.showSyncNotification('Backing up photos…', 'Scanning folders…', 0, 0, false);
      }
      let lastProgressAt = 0;
      let lastProgressDone = -1;
      let lastProgressPhase: FolderSyncProgress['phase'] | null = null;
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
        onUploaded: (item) => onSynced([item]),
        onProgress: (next) => {
          if (NativeIge?.isSyncPaused()) {
            controller.abort();
            return;
          }
          if (silent && next.phase === 'scanning') return;
          if (silent) setBusy(true);
          const now = Date.now();
          if (
            next.phase !== lastProgressPhase ||
            next.done !== lastProgressDone ||
            now - lastProgressAt >= 150
          ) {
            lastProgressPhase = next.phase;
            lastProgressDone = next.done;
            lastProgressAt = now;
            setProgress(next);
          }
          if (!silent && next.phase === 'uploading' && next.total > 0) {
            NativeIge?.showSyncNotification(
              `Backing up (${Math.min(next.done + 1, next.total)}/${next.total})`,
              next.currentName || 'Uploading…',
              next.done,
              next.total,
              false,
            );
          }
        },
      });
      if (controller.signal.aborted) return;
      if (!silent) NativeIge?.hideSyncNotification();
      if (result.pausedOffline) {
        pendingResumeRef.current = true;
        setError(null);
        setNotice('Waiting for internet — backup will resume where it left off.');
        return;
      }
      pendingResumeRef.current = false;
      const note = describeFolderSyncResult(result);
      const next = await patchFolderSyncSettings({
        lastSyncAt: Date.now(),
        lastNote: note,
      });
      setSettings(next);
      if (result.uploaded > 0 || result.failed > 0) setNotice(note);
    } catch (failure) {
      if (!controller.signal.aborted) {
        if (!silent) NativeIge?.hideSyncNotification();
        if (isNetworkError(failure)) {
          pendingResumeRef.current = true;
          setError(null);
          setNotice('Waiting for internet — backup will resume where it left off.');
        } else {
          setError(describe(failure));
        }
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        runningRef.current = false;
        setProgress(null);
        setBusy(false);
        if (!silent && !NativeIge?.isSyncPaused()) NativeIge?.hideSyncNotification();
      }
    }
  }, [account, channelId, encrypt, onSynced]);

  useEffect(() => {
    if (stage !== 'ready' || !account || offline) return;
    if (!pendingResumeRef.current || runningRef.current) return;
    pendingResumeRef.current = false;
    void run(true);
  }, [account, offline, run, stage]);

  // Re-arm native AlarmManager / MediaObserver whenever the app opens with autoSync on,
  // or turn autoSync off if background battery permission was revoked in Android Settings.
  useEffect(() => {
    if (!loaded || !settings.autoSync) return;
    if (Platform.OS === 'android' && NativeIge && !NativeIge.isBatteryOptimizationIgnored()) {
      void patchFolderSyncSettings({ autoSync: false, instantUpload: false })
        .then(setSettings)
        .catch(() => undefined);
      void setFolderSyncBackgroundEnabled(false).catch(() => undefined);
      return;
    }
    if (settings.paused) return;
    const dueAt = nextScheduledAt(settings.schedule, settings.weekday, settings.time);
    void setFolderSyncBackgroundEnabled(true, true, dueAt).catch(() => undefined);
  }, [
    loaded,
    settings.autoSync,
    settings.paused,
    settings.schedule,
    settings.time,
    settings.weekday,
  ]);

  // Automatic foreground check: only runs when the saved schedule is actually due
  // and backup is not paused by the user.
  useEffect(() => {
    if (!loaded || stage !== 'ready' || !account) return;
    const check = (): void => {
      if (runningRef.current) return;
      const current = settingsRef.current;
      if (
        current.folders.length === 0 ||
        !current.autoSync ||
        current.paused ||
        NativeIge?.isSyncPaused() ||
        !channelId
      ) {
        return;
      }
      if (!isFolderSyncDue(current)) return;
      void run(true);
    };
    check();
    const shouldPoll =
      settings.autoSync && !settings.paused && settings.folders.length > 0 && Boolean(channelId);
    const timer = shouldPoll ? setInterval(check, 60_000) : null;
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      void loadFolderSyncSettings()
        .then(async (saved) => {
          const nativePaused = NativeIge?.isSyncPaused() ?? false;
          if (nativePaused && !saved.paused) {
            const next = await patchFolderSyncSettings({ paused: true });
            setSettings(next);
            return;
          }
          setSettings(saved);
        })
        .catch(() => undefined)
        .finally(check);
    });
    const actionSub = NativeIge?.addListener?.('onSyncAction', ({ action }) => {
      if (action === 'pause') {
        stoppedManuallyRef.current = true;
        abortRef.current?.abort();
        abortRef.current = null;
        runningRef.current = false;
        setProgress(null);
        setBusy(false);
        setNotice('Backup paused.');
        void patchFolderSyncSettings({ paused: true }).then(setSettings).catch(() => undefined);
      } else if (action === 'resume') {
        stoppedManuallyRef.current = false;
        NativeIge?.setSyncPaused(false);
        void patchFolderSyncSettings({ paused: false })
          .then((next) => {
            setSettings(next);
            void run();
          })
          .catch(() => undefined);
      }
    });
    return () => {
      if (timer) clearInterval(timer);
      subscription.remove();
      actionSub?.remove();
    };
  }, [
    account,
    channelId,
    loaded,
    run,
    settings.autoSync,
    settings.folders.length,
    settings.paused,
    stage,
  ]);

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
      stoppedManuallyRef.current = false;
      const next = await patchFolderSyncSettings({
        autoSync: enabled,
        autoSyncSince: enabled ? Date.now() : null,
      });
      setSettings(next);
      if (!enabled) {
        await setFolderSyncBackgroundEnabled(false);
        return;
      }
      const dueAt = nextScheduledAt(next.schedule, next.weekday, next.time);
      const scheduled = await setFolderSyncBackgroundEnabled(true, next.instantUpload, dueAt);
      if (!scheduled) {
        setError(
          'Background wake-ups are not available in this build, so new files upload whenever the app is open.',
        );
      }
    },
    [],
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

  const saveSchedule = useCallback(
    async (patch: {
      autoSync: boolean;
      instantUpload: boolean;
      schedule: FolderSchedule;
      weekday: number;
      time: string;
    }): Promise<void> => {
      setError(null);
      setNotice(null);
      stoppedManuallyRef.current = false;
      if (patch.autoSync) {
        const batteryAllowed = await ensureBackgroundBatteryPermission();
        if (!batteryAllowed) {
          const disabled = await patchFolderSyncSettings({
            autoSync: false,
            instantUpload: false,
            autoSyncSince: null,
          });
          setSettings(disabled);
          await setFolderSyncBackgroundEnabled(false);
          setError('Allow unrestricted background battery to enable Automatic backup.');
          return;
        }
        NativeIge?.setSyncPaused(false);
      }
      const next = await patchFolderSyncSettings({
        autoSync: patch.autoSync,
        instantUpload: patch.autoSync,
        paused: patch.autoSync ? false : settingsRef.current.paused,
        autoSyncSince: patch.autoSync ? Date.now() : null,
        schedule: patch.schedule,
        weekday: patch.weekday,
        time: patch.time,
      });
      setSettings(next);
      if (!patch.autoSync) {
        await setFolderSyncBackgroundEnabled(false, false);
        setNotice('Automatic backup turned off.');
        return;
      }
      if (Platform.OS === 'android' && Number(Platform.Version) >= 33) {
        await PermissionsAndroid.request('android.permission.POST_NOTIFICATIONS').catch(
          () => undefined,
        );
      }
      const dueAt = nextScheduledAt(next.schedule, next.weekday, next.time);
      const scheduled = await setFolderSyncBackgroundEnabled(true, patch.instantUpload, dueAt);
      if (!scheduled) {
        setError(
          'Background wake-ups are not available in this build, so new files upload whenever the app is open.',
        );
        return;
      }
      setNotice(
        settingsRef.current.paused
          ? 'Schedule saved (still paused until you tap Resume).'
          : 'Backup schedule saved.',
      );
    },
    [],
  );

  const syncNow = useCallback((): void => {
    stoppedManuallyRef.current = false;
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
    stoppedManuallyRef.current = true;
    abortRef.current?.abort();
    abortRef.current = null;
    runningRef.current = false;
    setProgress(null);
    setBusy(false);
    NativeIge?.hideSyncNotification();
    setNotice('Sync stopped.');
  }, []);

  const pause = useCallback((): void => {
    stoppedManuallyRef.current = true;
    abortRef.current?.abort();
    abortRef.current = null;
    runningRef.current = false;
    setProgress(null);
    setBusy(false);
    NativeIge?.setSyncPaused(true);
    NativeIge?.showSyncNotification(
      'Backup paused',
      'Tap Resume to continue backing up',
      0,
      0,
      true,
    );
    setNotice('Backup paused.');
    void patchFolderSyncSettings({ paused: true }).then(setSettings).catch(() => undefined);
  }, []);

  const resume = useCallback((): void => {
    stoppedManuallyRef.current = false;
    NativeIge?.setSyncPaused(false);
    NativeIge?.hideSyncNotification();
    setNotice('Backup resumed.');
    void patchFolderSyncSettings({ paused: false })
      .then((next) => {
        setSettings(next);
        void run();
      })
      .catch(() => undefined);
  }, [run]);

  const nextRunAt = useMemo(
    () =>
      settings.folders.length > 0 && settings.autoSync
        ? nextScheduledAt(settings.schedule, settings.weekday, settings.time)
        : null,
    [settings.autoSync, settings.folders.length, settings.schedule, settings.time, settings.weekday],
  );

  return useMemo(
    () => ({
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
      saveSchedule,
      syncNow,
      checkNow,
      stop,
      pause,
      resume,
    }),
    [
      busy,
      channelId,
      checkNow,
      checking,
      chooseFolder,
      diagnostics,
      error,
      forgetFolder,
      nextRunAt,
      notice,
      pause,
      progress,
      removeFolder,
      resume,
      saveSchedule,
      setAutoSync,
      setSchedule,
      setTime,
      setWeekday,
      settings,
      stop,
      syncNow,
    ],
  );
}
