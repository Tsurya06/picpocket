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
  setJsonSetting,
  setSetting,
} from '../lib/db';
import { vault } from '../lib/crypto/vault';
import { Pbkdf2WebViewBridge } from '../lib/crypto/pbkdf2WebView';
import { bytesToUtf8, fromBase64, toBase64, utf8ToBytes } from '../lib/encoding';
import {
  telegramService,
  type ChannelSummary,
  type TelegramAccount,
  type TelegramCredentials,
} from '../lib/telegram/service';
import { appCredentials } from '../lib/telegram/appCredentials';
import {
  normalizeMediaSelection,
  NO_MEDIA_SELECTION,
  type WhatsAppMediaSelection,
} from '../lib/whatsapp/types';
import { DEFAULT_SYNC_TIME, normalizeSyncTime } from '../lib/schedule';

export type Stage = 'loading' | 'unlock' | 'login' | 'ready';

interface VaultProfile {
  readonly saltB64: string;
  readonly verifierB64: string;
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
  readonly account: TelegramAccount | null;
  readonly channels: readonly ChannelSummary[];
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
  sendLoginCode: (phone: string) => Promise<{ authorized: boolean }>;
  submitLoginCode: (code: string) => Promise<{ passwordNeeded: boolean }>;
  submitLoginPassword: (password: string) => Promise<void>;
  refreshChannels: () => Promise<void>;
  selectChannel: (choice: ChannelChoice) => Promise<void>;
  createChannel: (title: string) => Promise<void>;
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
  const [account, setAccount] = useState<TelegramAccount | null>(null);
  const [channels, setChannels] = useState<readonly ChannelSummary[]>([]);
  const [channel, setChannel] = useState<ChannelChoice | null>(null);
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

  // Bundled with the app, so signing in is just "phone number → code".
  const readCredentials = useCallback(async (): Promise<TelegramCredentials> => appCredentials, []);

  /**
   * Prepares the selected channel. Like the web app, another vault's header in
   * the channel is never a reason to refuse the switch: our own header is
   * published next to it and the vault key stays usable.
   */
  const ensureVaultHeader = useCallback(async (channelId: string): Promise<void> => {
    const profile = await getJsonSetting<VaultProfile>('vaultProfile');
    if (!profile) return;
    try {
      const existing = await telegramService.findChannelHeader(channelId);
      if (
        existing &&
        (await vault.syncChannelHeader(
          channelId,
          existing.header.saltB64,
          existing.header.verifierB64,
        ))
      ) {
        return;
      }
      await telegramService.publishChannelHeader(channelId, {
        v: 1,
        saltB64: profile.saltB64,
        verifierB64: profile.verifierB64,
      });
    } catch {
      // Read-only or offline: the switch still goes through, the vault key is
      // the fallback for every upload and download.
    }
  }, []);

  const loadChannels = useCallback(
    async (preferred: ChannelChoice | null): Promise<void> => {
      const list = await telegramService.listChannels();
      setChannels(list);
      const saved = preferred ?? (await getJsonSetting<ChannelChoice>('channel'));
      if (saved && list.some((entry) => entry.id === saved.id)) {
        setChannel(saved);
        setInfo(null);
        return;
      }
      // Only a channel the account can post to is a usable vault: publishing
      // the header into a read-only channel used to abort the whole login.
      const fallback =
        list.find((entry) => entry.isCreator) ??
        list.find((entry) => entry.isAdmin) ??
        list[0];
      if (fallback) {
        const choice = { id: fallback.id, title: fallback.title };
        setChannel(choice);
        await setJsonSetting('channel', choice);
        try {
          await ensureVaultHeader(choice.id);
          setInfo(null);
        } catch (failure) {
          setChannel(null);
          await removeSetting('channel');
          setInfo(
            `Could not use "${fallback.title}" for the vault (${cipherErrorMessage(failure)}). Pick a channel you own in Settings.`,
          );
        }
      }
    },
    [ensureVaultHeader],
  );

  const boot = useCallback(async (): Promise<void> => {
    const credentials = await readCredentials();
    const profile = await readOr(() => getJsonSetting<VaultProfile>('vaultProfile'), null);
    setHasVault(profile !== null);
    setMediaState(
      normalizeMediaSelection(await readOr(() => getJsonSetting('media'), null)),
    );
    setAutoSyncState((await readOr(() => getSetting('autoSync'), '0')) === '1');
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
          const profile: VaultProfile = result;
          await setJsonSetting('vaultProfile', profile);
          setHasVault(true);
          const pending = pendingSession.current;
          if (pending) {
            pendingSession.current = null;
            await setSetting('session', toBase64(vault.encryptBytes(utf8ToBytes(pending))));
            await enterVault();
            return;
          }
          const connected = await connectStoredSession(credentials);
          if (!connected) setStage('login');
          return;
        }

        const profile = await getJsonSetting<VaultProfile>('vaultProfile');
        if (!profile) throw new Error('No vault exists on this phone. Create one first.');
        await vault.unlock(passphrase, {
          saltB64: profile.saltB64,
          verifierB64: profile.verifierB64,
          onProgress,
        });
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
      await loadChannels(channel);
    } catch (failure) {
      setError(cipherErrorMessage(failure));
    } finally {
      setBusy(false);
    }
  }, [channel, loadChannels]);

  const selectChannel = useCallback(
    async (choice: ChannelChoice): Promise<void> => {
      // Switch first so the tap always shows a result, then prepare the header.
      setBusy(true);
      setError(null);
      setInfo(null);
      setChannel(choice);
      await setJsonSetting('channel', choice);
      try {
        await ensureVaultHeader(choice.id);
      } catch (failure) {
        setInfo(
          `Switched to "${choice.title}", but its vault header could not be prepared: ${cipherErrorMessage(failure)}`,
        );
      } finally {
        setBusy(false);
      }
    },
    [ensureVaultHeader],
  );

  /** Same "new private vault channel" action the web picker offers. */
  const createChannel = useCallback(
    async (title: string): Promise<void> => {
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
        await selectChannel({ id: created.id, title: created.title });
      } catch (failure) {
        setError(cipherErrorMessage(failure));
        throw failure;
      } finally {
        setBusy(false);
      }
    },
    [selectChannel],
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
    setChannel(null);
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
      account,
      channels,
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
      sendLoginCode,
      submitLoginCode,
      submitLoginPassword,
      refreshChannels,
      selectChannel,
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
      account,
      channels,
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
      sendLoginCode,
      submitLoginCode,
      submitLoginPassword,
      refreshChannels,
      selectChannel,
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
