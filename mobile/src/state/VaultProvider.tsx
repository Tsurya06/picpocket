import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  getJsonSetting,
  getSetting,
  removeSetting,
  resetAllData as resetLocalDatabase,
  setJsonSetting,
  setSetting,
} from '../lib/db';
import { vault } from '../lib/crypto/vault';
import {
  looksLikeRecoveryWords,
  type PassphraseWrap,
  type VaultRecovery,
} from '../lib/crypto/recovery';
import { Pbkdf2WebViewBridge } from '../lib/crypto/pbkdf2WebView';
import { bytesToUtf8, fromBase64, toBase64, utf8ToBytes } from '../lib/encoding';
import {
  telegramService,
  type ChannelSummary,
  type TelegramAccount,
  type TelegramCredentials,
} from '../lib/telegram/service';
import { appCredentials } from '../lib/telegram/appCredentials';
import { resolveSelection, settingsForSelection } from '../lib/telegram/librarySync';
import {
  normalizeMediaSelection,
  NO_MEDIA_SELECTION,
  type WhatsAppMediaSelection,
} from '../lib/whatsapp/types';
import { DEFAULT_SYNC_TIME, normalizeSyncTime } from '../lib/schedule';
import { setWhatsAppBackgroundSyncEnabled } from '../lib/whatsapp/background';

export type Stage = 'loading' | 'unlock' | 'login' | 'ready';

interface VaultProfile {
  readonly saltB64: string;
  readonly verifierB64: string;
  /** Optional 24-word recovery wrapper for the passphrase. */
  readonly recovery?: VaultRecovery;
  /** Present after the passphrase is reset with the recovery key. */
  readonly passphraseWrap?: PassphraseWrap;
}

interface ChannelChoice {
  readonly id: string;
  readonly title: string;
}

interface FolderChoice {
  readonly uri: string;
  readonly name: string;
}

interface VaultContextValue {
  readonly stage: Stage;
  readonly busy: boolean;
  /** 0..1 while the vault key is being derived, null otherwise. */
  readonly keyProgress: number | null;
  readonly error: string | null;
  readonly info: string | null;
  readonly hasVault: boolean;
  readonly hasRecovery: boolean;
  /** Words shown once, right after a vault is created. */
  readonly recoverySetup: { readonly words: string; readonly recovery: VaultRecovery } | null;
  readonly encryptUploads: boolean;
  readonly account: TelegramAccount | null;
  readonly channels: readonly ChannelSummary[];
  /** Every chat in the gallery, in the order the user picked them. */
  readonly selectedChannels: readonly ChannelChoice[];
  /** First selected channel: the upload and WhatsApp-backup target. */
  readonly channel: ChannelChoice | null;
  readonly folder: FolderChoice | null;
  readonly media: WhatsAppMediaSelection;
  readonly autoSync: boolean;
  readonly scheduleTime: string;
  readonly lastSyncAt: number | null;
  readonly qr: { readonly url: string; readonly expiresAt: number } | null;
  readonly qrScanned: boolean;
  startQrLogin: () => Promise<void>;
  cancelQrLogin: () => void;
  unlockVault: (passphrase: string, mode: 'create' | 'unlock') => Promise<void>;
  confirmRecoverySetup: () => Promise<void>;
  cancelRecoverySetup: () => Promise<void>;
  resetPassphraseWithRecovery: (words: string, passphrase: string) => Promise<boolean>;
  setEncryptUploads: (value: boolean) => void;
  resetLocalData: () => Promise<void>;
  /** Warms the Telegram socket while the login form is open. */
  prepareLogin: () => Promise<void>;
  sendLoginCode: (phone: string) => Promise<{ authorized: boolean }>;
  submitLoginCode: (code: string) => Promise<{ passwordNeeded: boolean }>;
  submitLoginPassword: (password: string) => Promise<void>;
  refreshChannels: () => Promise<void>;
  toggleChannel: (choice: ChannelChoice) => void;
  createChannel: (title: string) => Promise<ChannelChoice>;
  saveFolder: (choice: FolderChoice | null) => Promise<void>;
  setMedia: (next: WhatsAppMediaSelection) => void;
  setAutoSync: (enabled: boolean) => Promise<void>;
  setScheduleTime: (time: string) => Promise<void>;
  markSynced: () => Promise<void>;
  lock: () => Promise<void>;
  signOut: () => Promise<void>;
  clearMessages: () => void;
}

const VaultContext = createContext<VaultContextValue | null>(null);

const cipherErrorMessage = (error: unknown): string => {
  if (error instanceof Error && error.message) return error.message;
  return 'Something went wrong. Please try again.';
};

/** One bad stored value must never throw away the saved Telegram credentials. */
const readOr = async <T,>(read: () => Promise<T>, fallback: T): Promise<T> => {
  try {
    return await read();
  } catch {
    return fallback;
  }
};

export function VaultProvider({ children }: { children: ReactNode }): React.JSX.Element {
  const [stage, setStage] = useState<Stage>('loading');
  const [busy, setBusy] = useState(false);
  const [keyProgress, setKeyProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [hasVault, setHasVault] = useState(false);
  const [hasRecovery, setHasRecovery] = useState(false);
  const [recoverySetup, setRecoverySetup] = useState<{
    readonly words: string;
    readonly recovery: VaultRecovery;
  } | null>(null);
  const [encryptUploads, setEncryptUploadsState] = useState(true);
  const [account, setAccount] = useState<TelegramAccount | null>(null);
  const [channels, setChannels] = useState<readonly ChannelSummary[]>([]);
  const [selectedChannels, setSelectedChannels] = useState<ChannelChoice[]>([]);
  /** The primary channel: uploads and the WhatsApp backup go here. */
  const channel = selectedChannels[0] ?? null;
  const [folder, setFolder] = useState<FolderChoice | null>(null);
  const [media, setMediaState] = useState<WhatsAppMediaSelection>(NO_MEDIA_SELECTION);
  const [autoSync, setAutoSyncState] = useState(false);
  const [scheduleTime, setScheduleTimeState] = useState(DEFAULT_SYNC_TIME);
  const [lastSyncAt, setLastSyncAt] = useState<number | null>(null);
  const [qr, setQr] = useState<{ url: string; expiresAt: number } | null>(null);
  const [qrScanned, setQrScanned] = useState(false);
  const qrAbort = useRef<AbortController | null>(null);
  /** Session from a fresh Telegram login, waiting for a passphrase to seal it. */
  const pendingSession = useRef<string | null>(null);
  /** Vault derived but not saved until the recovery words are acknowledged. */
  const pendingProfile = useRef<VaultProfile | null>(null);

  // Bundled with the app, so signing in is just "phone number → code".
  const readCredentials = useCallback(async (): Promise<TelegramCredentials> => appCredentials, []);

  /** Saved gallery selection, including the single-channel format from older builds. */
  const readSavedChannels = useCallback(async (): Promise<ChannelChoice[]> => {
    const saved = await readOr(() => getJsonSetting<ChannelChoice[]>('channels'), null);
    if (Array.isArray(saved)) return saved;
    const legacy = await readOr(() => getJsonSetting<ChannelChoice>('channel'), null);
    return legacy ? [legacy] : [];
  }, []);

  const persistChannels = useCallback(
    async (next: readonly ChannelChoice[], updatedAt = Date.now()): Promise<void> => {
      await setJsonSetting('channels', next);
      await setJsonSetting('channelsSyncedAt', updatedAt);
    },
    [],
  );

  /** Best effort: a channel the account cannot post in simply stays unsynced. */
  const publishSelection = useCallback(async (next: readonly ChannelChoice[]): Promise<void> => {
    const target = next[0]?.id;
    if (!target) return;
    const settings = settingsForSelection(
      next.map((choice) => choice.id),
      (id) => next.find((choice) => choice.id === id)?.title ?? id,
    );
    await telegramService.publishLibrarySettings(target, settings).catch(() => undefined);
  }, []);

  const loadChannels = useCallback(
    async (preferred: readonly ChannelChoice[] | null): Promise<void> => {
      const list = await telegramService.listChannels();
      setChannels(list);
      const saved = preferred ?? (await readSavedChannels());
      const savedAt = (await readOr(() => getJsonSetting<number>('channelsSyncedAt'), 0)) ?? 0;
      // Adopt the newest selection published by any device (browser or phone).
      const remote = await telegramService.findLibrarySettings().catch(() => null);
      const resolved = resolveSelection(
        { ids: saved.map((choice) => choice.id), updatedAt: savedAt },
        remote,
      );
      const valid = resolved.ids
        .map((id): ChannelChoice | null => {
          const summary = list.find((entry) => entry.id === id);
          if (!summary) return null;
          const known = saved.find((choice) => choice.id === id);
          return { id, title: known?.title ?? summary.title };
        })
        .filter((choice): choice is ChannelChoice => choice !== null);
      if (valid.length > 0) {
        setSelectedChannels(valid);
        setInfo(null);
        await persistChannels(valid, resolved.updatedAt);
        return;
      }
      // A chat the account can post to is the best first library.
      const fallback =
        list.find((entry) => entry.isCreator) ??
        list.find((entry) => entry.isAdmin) ??
        list[0];
      if (!fallback) {
        setSelectedChannels([]);
        return;
      }
      const choice = { id: fallback.id, title: fallback.title };
      setSelectedChannels([choice]);
      await persistChannels([choice]);
      void publishSelection([choice]);
    },
    [persistChannels, publishSelection, readSavedChannels],
  );

  const boot = useCallback(async (): Promise<void> => {
    const credentials = await readCredentials();
    const profile = await readOr(() => getJsonSetting<VaultProfile>('vaultProfile'), null);
    setHasVault(profile !== null);
    setHasRecovery(Boolean(profile?.recovery));
    setEncryptUploadsState(
      (await readOr(() => getSetting('encryptUploads'), '1')) !== '0',
    );
    setMediaState(
      normalizeMediaSelection(await readOr(() => getJsonSetting('media'), null)),
    );
    const autoSyncSaved = (await readOr(() => getSetting('autoSync'), '0')) === '1';
    setAutoSyncState(autoSyncSaved);
    // Registered tasks survive restarts, but a fresh install or a cleared
    // registration must be brought back when automatic backup is on.
    if (autoSyncSaved) void setWhatsAppBackgroundSyncEnabled(true);
    setScheduleTimeState(
      normalizeSyncTime(
        (await readOr(() => getSetting('syncTime'), DEFAULT_SYNC_TIME)) ?? DEFAULT_SYNC_TIME,
      ),
    );
    const sync = await readOr(() => getSetting('lastSyncAt'), null);
    setLastSyncAt(sync ? Number(sync) : null);
    setFolder(await readOr(() => getJsonSetting<FolderChoice>('folder'), null));

    // Web order: a brand new user signs in to Telegram first and only then
    // picks the passphrase that seals that session. A vault left over from an
    // unfinished setup has nothing to unlock yet, so it also starts at login;
    // the passphrase is asked for once Telegram is connected.
    const session = await readOr(() => getSetting('session'), null);
    setStage(profile && session ? 'unlock' : 'login');
  }, []);

  useEffect(() => {
    void boot().catch(async (failure: unknown) => {
      setError(cipherErrorMessage(failure));
      // Nothing to ask the user for: signing in to Telegram is the next step even
      // when a stored setting could not be read. A real vault is asked for after
      // the session is back.
      setStage('login');
    });
  }, [boot]);

  const connectStoredSession = useCallback(
    async (credentials: TelegramCredentials): Promise<boolean> => {
      const sealed = await getSetting('session');
      if (!sealed) return false;
      let me: TelegramAccount;
      try {
        const session = bytesToUtf8(vault.decryptBytes(fromBase64(sealed)));
        me = await telegramService.connectWithSession(credentials, session);
      } catch (failure) {
        await removeSetting('session');
        setInfo(`Saved Telegram session expired: ${cipherErrorMessage(failure)}`);
        return false;
      }
      setAccount(me);
      setStage('ready');
      try {
        await loadChannels(null);
      } catch (failure) {
        // The session is valid; a channel hiccup must not force a new login.
        setInfo(`Signed in, but channels did not load: ${cipherErrorMessage(failure)}.`);
      }
      return true;
    },
    [loadChannels],
  );

  const enterVault = useCallback(async (): Promise<void> => {
    setStage('ready');
    try {
      await loadChannels(null);
    } catch (failure) {
      setInfo(`Signed in, but channels did not load: ${cipherErrorMessage(failure)}.`);
    }
  }, [loadChannels]);

  const unlockVault = useCallback(
    async (passphrase: string, mode: 'create' | 'unlock'): Promise<void> => {
      setBusy(true);
      setError(null);
      setKeyProgress(0);
      try {
        const credentials = await readCredentials();
        const onProgress = (fraction: number): void => setKeyProgress(fraction);

        if (mode === 'create') {
          const result = await vault.unlock(passphrase, { onProgress });
          // The words are shown before the vault is written, exactly like the
          // web app's "save your recovery key" step.
          const { words, recovery } = await vault.createRecovery(result.saltB64);
          pendingProfile.current = { ...result, recovery };
          setRecoverySetup({ words, recovery });
          return;
        }

        const profile = await getJsonSetting<VaultProfile>('vaultProfile');
        if (!profile) throw new Error('No vault exists on this phone. Create one first.');
        if (profile.recovery && looksLikeRecoveryWords(passphrase)) {
          await vault.unlockWithRecovery(
            passphrase,
            profile.recovery,
            profile.saltB64,
            profile.verifierB64,
          );
        } else {
          await vault.unlock(passphrase, {
            saltB64: profile.saltB64,
            verifierB64: profile.verifierB64,
            ...(profile.passphraseWrap ? { passphraseWrap: profile.passphraseWrap } : {}),
            onProgress,
          });
        }
        const connected = await connectStoredSession(credentials);
        if (!connected) setStage('login');
      } catch (failure) {
        setError(cipherErrorMessage(failure));
        throw failure;
      } finally {
        setBusy(false);
        setKeyProgress(null);
      }
    },
    [connectStoredSession, enterVault, readCredentials],
  );

  /** Saves the new vault after the user confirms the recovery words. */
  const confirmRecoverySetup = useCallback(async (): Promise<void> => {
    const profile = pendingProfile.current;
    if (!profile) throw new Error('Create the vault again to finish setup.');
    setBusy(true);
    setError(null);
    try {
      await setJsonSetting('vaultProfile', profile);
      setHasVault(true);
      setHasRecovery(true);
      pendingProfile.current = null;
      setRecoverySetup(null);

      const pending = pendingSession.current;
      if (pending) {
        pendingSession.current = null;
        await setSetting('session', toBase64(vault.encryptBytes(utf8ToBytes(pending))));
        await enterVault();
        return;
      }
      const credentials = await readCredentials();
      const connected = await connectStoredSession(credentials);
      if (!connected) setStage('login');
    } catch (failure) {
      setError(cipherErrorMessage(failure));
      throw failure;
    } finally {
      setBusy(false);
    }
  }, [connectStoredSession, enterVault, readCredentials]);

  /** Closing the recovery sheet cancels vault creation, like the web app. */
  const cancelRecoverySetup = useCallback(async (): Promise<void> => {
    vault.lock();
    pendingProfile.current = null;
    setRecoverySetup(null);
    setHasVault(false);
    setHasRecovery(false);
    setInfo('Vault setup was cancelled. Create a passphrase to try again.');
    setStage('unlock');
  }, []);

  /** Forgot passphrase: recover the vault key, then seal a new passphrase. */
  const resetPassphraseWithRecovery = useCallback(
    async (words: string, passphrase: string): Promise<boolean> => {
      setBusy(true);
      setError(null);
      setKeyProgress(null);
      try {
        const profile = await getJsonSetting<VaultProfile>('vaultProfile');
        if (!profile?.recovery) {
          throw new Error('This vault has no recovery key saved.');
        }
        // The 24 words are local and instant; this also unlocks media reads.
        await vault.unlockWithRecovery(
          words,
          profile.recovery,
          profile.saltB64,
          profile.verifierB64,
        );

        // The Telegram handshake does not need the new wrapper, so it runs while
        // the phone is still deriving the key instead of after it.
        const credentials = await readCredentials();
        const reconnect = connectStoredSession(credentials).catch(() => false);

        // One derivation is enough: the wrapper is created and stored with the
        // same passphrase, so a second derive just to re-check it only added wait.
        setKeyProgress(0);
        const passphraseWrap = await vault.createPassphraseWrap(passphrase, (fraction) =>
          setKeyProgress(fraction),
        );
        const next: VaultProfile = { ...profile, passphraseWrap };
        await setJsonSetting('vaultProfile', next);
        setHasRecovery(true);
        setKeyProgress(1);

        const connected = await reconnect;

        // Publish the new wrapper so another device can use the new passphrase.
        // Saved channels, because the unlocked screen has not loaded them yet.
        if (telegramService.currentAccount) {
          const targets = await readOr(() => readSavedChannels(), [...selectedChannels]);
          void (async (): Promise<void> => {
            for (const entry of targets) {
              try {
                await telegramService.publishChannelHeader(entry.id, {
                  v: 1,
                  saltB64: next.saltB64,
                  verifierB64: next.verifierB64,
                  ...(next.recovery ? { recovery: next.recovery } : {}),
                  passphraseWrap,
                });
              } catch {
                // Local reset already succeeded; the header sync can happen later.
              }
            }
          })();
        }

        setInfo(
          connected
            ? 'Passphrase reset. Your photos and channels are unchanged.'
            : 'Passphrase reset. Unlock again with the new passphrase; your photos are unchanged.',
        );
        return true;
      } catch (failure) {
        setError(cipherErrorMessage(failure));
        return false;
      } finally {
        setBusy(false);
        setKeyProgress(null);
      }
    },
    [connectStoredSession, readCredentials, readSavedChannels, selectedChannels],
  );

  const setEncryptUploads = useCallback((value: boolean): void => {
    setEncryptUploadsState(value);
    void setSetting('encryptUploads', value ? '1' : '0');
  }, []);

  /** Reset local data: clears the vault, sessions, cache and settings. */
  const resetLocalData = useCallback(async (): Promise<void> => {
    vault.lock();
    telegramService.dispose();
    pendingSession.current = null;
    pendingProfile.current = null;
    await resetLocalDatabase();
    setAccount(null);
    setChannels([]);
    setSelectedChannels([]);
    setHasVault(false);
    setHasRecovery(false);
    setRecoverySetup(null);
    setFolder(null);
    setMediaState(NO_MEDIA_SELECTION);
    setAutoSyncState(false);
    setLastSyncAt(null);
    setError(null);
    setInfo(null);
    setStage('login');
  }, []);

  const finishLogin = useCallback(async (): Promise<void> => {
    // Save the session before touching channels, so a slow or forbidden
    // channel can never lose a successful Telegram sign-in.
    const session = await telegramService.exportSession();
    setAccount(telegramService.currentAccount);
    if (!vault.isUnlocked) {
      // No key yet: hold the session in memory and ask for a passphrase next.
      pendingSession.current = session;
      setStage('unlock');
      return;
    }
    await setSetting('session', toBase64(vault.encryptBytes(utf8ToBytes(session))));
    setStage('ready');
    try {
      await loadChannels(null);
    } catch (failure) {
      setInfo(`Signed in, but channels did not load: ${cipherErrorMessage(failure)}.`);
    }
  }, [loadChannels]);

  const prepareLogin = useCallback(async (): Promise<void> => {
    try {
      await telegramService.prepare(await readCredentials());
    } catch {
      // Best effort: sendCode retries and surfaces the real error.
    }
  }, [readCredentials]);

  const sendLoginCode = useCallback(
    async (phone: string): Promise<{ authorized: boolean }> => {
      setBusy(true);
      setError(null);
      try {
        const credentials = await readCredentials();
        const result = await telegramService.sendCode(credentials, phone.trim());
        if (result.authorized) await finishLogin();
        return result;
      } catch (failure) {
        setError(cipherErrorMessage(failure));
        throw failure;
      } finally {
        setBusy(false);
      }
    },
    [finishLogin, readCredentials],
  );

  const submitLoginCode = useCallback(
    async (code: string): Promise<{ passwordNeeded: boolean }> => {
      setBusy(true);
      setError(null);
      try {
        const result = await telegramService.submitCode(code.trim());
        if (!result.passwordNeeded) await finishLogin();
        return result;
      } catch (failure) {
        setError(cipherErrorMessage(failure));
        throw failure;
      } finally {
        setBusy(false);
      }
    },
    [finishLogin],
  );

  const startQrLogin = useCallback(async (): Promise<void> => {
    qrAbort.current?.abort();
    const controller = new AbortController();
    qrAbort.current = controller;
    setError(null);
    setQr(null);
    setQrScanned(false);
    setBusy(true);
    try {
      const credentials = await readCredentials();
      await telegramService.startQrLogin(
        credentials,
        (url, expiresAt) => {
          setQr({ url, expiresAt });
          setBusy(false);
        },
        { signal: controller.signal, onScanned: () => setQrScanned(true) },
      );
      setQr(null);
      setQrScanned(false);
      await finishLogin();
    } catch (failure) {
      if (!controller.signal.aborted) setError(cipherErrorMessage(failure));
    } finally {
      if (qrAbort.current === controller) qrAbort.current = null;
      setBusy(false);
    }
  }, [finishLogin, readCredentials]);

  const cancelQrLogin = useCallback((): void => {
    qrAbort.current?.abort();
    qrAbort.current = null;
    setQr(null);
    setQrScanned(false);
    setBusy(false);
  }, []);

  const submitLoginPassword = useCallback(
    async (password: string): Promise<void> => {
      setBusy(true);
      setError(null);
      try {
        await telegramService.submitPassword(password);
        await finishLogin();
      } catch (failure) {
        setError(cipherErrorMessage(failure));
        throw failure;
      } finally {
        setBusy(false);
      }
    },
    [finishLogin],
  );

  const refreshChannels = useCallback(async (): Promise<void> => {
    setBusy(true);
    try {
      await loadChannels(selectedChannels);
    } catch (failure) {
      setError(cipherErrorMessage(failure));
    } finally {
      setBusy(false);
    }
  }, [loadChannels, selectedChannels]);

  /** Adds or removes one gallery channel; switching is never blocked. */
  const toggleChannel = useCallback((choice: ChannelChoice): void => {
    setInfo(null);
    setSelectedChannels((current) => {
      const next = current.some((entry) => entry.id === choice.id)
        ? current.filter((entry) => entry.id !== choice.id)
        : [...current, choice];
      void persistChannels(next);
      void publishSelection(next);
      return next;
    });
  }, [persistChannels, publishSelection]);

  /** Same "new private vault channel" action the web picker offers. */
  const createChannel = useCallback(
    async (title: string): Promise<ChannelChoice> => {
      setBusy(true);
      setError(null);
      try {
        const created = await telegramService.createChannel(title);
        setChannels((current) =>
          [
            ...current.filter((entry) => entry.id !== created.id),
            {
              id: created.id,
              title: created.title,
              kind: created.kind,
              isCreator: true,
              isAdmin: true,
            },
          ].sort((a, b) => a.title.localeCompare(b.title)),
        );
        const choice = { id: created.id, title: created.title };
        setSelectedChannels((current) => {
          const next = current.some((entry) => entry.id === choice.id)
            ? current
            : [...current, choice];
          void persistChannels(next);
          void publishSelection(next);
          return next;
        });
        return choice;
      } catch (failure) {
        setError(cipherErrorMessage(failure));
        throw failure;
      } finally {
        setBusy(false);
      }
    },
    [persistChannels, publishSelection],
  );

  const saveFolder = useCallback(async (choice: FolderChoice | null): Promise<void> => {
    setFolder(choice);
    if (choice) await setJsonSetting('folder', choice);
    else await removeSetting('folder');
  }, []);

  const setMedia = useCallback((next: WhatsAppMediaSelection): void => {
    setMediaState(next);
    void setJsonSetting('media', next);
  }, []);

  const setAutoSync = useCallback(async (enabled: boolean): Promise<void> => {
    setAutoSyncState(enabled);
    await setSetting('autoSync', enabled ? '1' : '0');
    await setWhatsAppBackgroundSyncEnabled(enabled);
  }, []);

  const setScheduleTime = useCallback(async (time: string): Promise<void> => {
    const normalized = normalizeSyncTime(time);
    setScheduleTimeState(normalized);
    await setSetting('syncTime', normalized);
  }, []);

  const markSynced = useCallback(async (): Promise<void> => {
    const now = Date.now();
    setLastSyncAt(now);
    await setSetting('lastSyncAt', String(now));
  }, []);

  const lock = useCallback(async (): Promise<void> => {
    vault.lock();
    telegramService.dispose();
    setAccount(null);
    setChannels([]);
    setStage('unlock');
    setInfo(null);
  }, []);

  const signOut = useCallback(async (): Promise<void> => {
    telegramService.dispose();
    await removeSetting('session');
    setAccount(null);
    setChannels([]);
    setSelectedChannels([]);
    await removeSetting('channels');
    await removeSetting('channel');
    vault.lock();
    setStage('unlock');
  }, []);

  const clearMessages = useCallback((): void => {
    setError(null);
    setInfo(null);
  }, []);

  const value = useMemo<VaultContextValue>(
    () => ({
      stage,
      busy,
      keyProgress,
      error,
      info,
      hasVault,
      hasRecovery,
      recoverySetup,
      encryptUploads,
      account,
      channels,
      selectedChannels,
      channel,
      folder,
      media,
      autoSync,
      scheduleTime,
      lastSyncAt,
      qr,
      qrScanned,
      startQrLogin,
      cancelQrLogin,
      unlockVault,
      confirmRecoverySetup,
      cancelRecoverySetup,
      resetPassphraseWithRecovery,
      setEncryptUploads,
      resetLocalData,
      prepareLogin,
      sendLoginCode,
      submitLoginCode,
      submitLoginPassword,
      refreshChannels,
      toggleChannel,
      createChannel,
      saveFolder,
      setMedia,
      setAutoSync,
      setScheduleTime,
      markSynced,
      lock,
      signOut,
      clearMessages,
    }),
    [
      stage,
      busy,
      keyProgress,
      error,
      info,
      hasVault,
      hasRecovery,
      recoverySetup,
      encryptUploads,
      account,
      channels,
      selectedChannels,
      channel,
      folder,
      media,
      autoSync,
      scheduleTime,
      lastSyncAt,
      qr,
      qrScanned,
      startQrLogin,
      cancelQrLogin,
      unlockVault,
      confirmRecoverySetup,
      cancelRecoverySetup,
      resetPassphraseWithRecovery,
      setEncryptUploads,
      resetLocalData,
      prepareLogin,
      sendLoginCode,
      submitLoginCode,
      submitLoginPassword,
      refreshChannels,
      toggleChannel,
      createChannel,
      saveFolder,
      setMedia,
      setAutoSync,
      setScheduleTime,
      markSynced,
      lock,
      signOut,
      clearMessages,
    ],
  );

  return (
    <VaultContext.Provider value={value}>
      {children}
      <Pbkdf2WebViewBridge />
    </VaultContext.Provider>
  );
}

export function useVault(): VaultContextValue {
  const context = useContext(VaultContext);
  if (!context) throw new Error('useVault must be used inside VaultProvider.');
  return context;
}
