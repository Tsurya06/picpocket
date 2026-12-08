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
import * as Haptics from 'expo-haptics';
import { AppState } from 'react-native';
import {
  deleteTimelineCache,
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
import { describeTelegramError } from '../lib/telegram/errors';
import {
  biometricInfo,
  clearBackgroundPassphrase,
  clearBackgroundSession,
  clearBiometricPassphrase,
  clearStayUnlockedRecord,
  readBackgroundPassphrase,
  readQuickUnlockRecord,
  readStayUnlockedRecord,
  saveBackgroundPassphrase,
  saveBackgroundSession,
  saveQuickUnlockRecord,
  saveStayUnlockedRecord,
  type BiometricInfo,
} from '../lib/crypto/quickUnlock';
import { resolveSelection, settingsForSelection } from '../lib/telegram/librarySync';
import {
  normalizeMediaSelection,
  NO_MEDIA_SELECTION,
  type WhatsAppMediaSelection,
} from '../lib/whatsapp/types';
import { DEFAULT_SYNC_TIME, normalizeSyncTime } from '../lib/schedule';
import { setWhatsAppBackgroundSyncEnabled } from '../lib/whatsapp/background';

export type Stage = 'loading' | 'unlock' | 'login' | 'ready';

/** What a saved Telegram session did when the app tried to restore it. */
type ConnectionResult = 'online' | 'offline' | 'expired';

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
  readonly existingVaultFound: boolean;
  readonly hasRecovery: boolean;
  /** Words shown once, right after a vault is created. */
  readonly recoverySetup: { readonly words: string; readonly recovery: VaultRecovery } | null;
  readonly encryptUploads: boolean;
  /** Whether this phone can do fingerprint/face unlock at all. */
  readonly biometric: BiometricInfo;
  /** Fingerprint unlock is set up (the key is behind the device lock). */
  readonly biometricEnabled: boolean;
  /** Opens without asking, and the background backup keeps working. */
  readonly stayUnlocked: boolean;
  setBiometricEnabled: (value: boolean) => Promise<void>;
  setStayUnlocked: (value: boolean) => Promise<void>;
  /** Reads the keystore key behind the device prompt. False if cancelled. */
  unlockWithBiometrics: () => Promise<boolean>;
  /** Stops an in-flight biometric unlock so the passphrase form can take over. */
  cancelUnlock: () => void;
  readonly account: TelegramAccount | null;
  readonly avatarUri: string | null;
  /** Telegram could not be reached; the cached library is still usable. */
  readonly offline: boolean;
  /** Retries the saved Telegram session after an offline open. */
  retryConnection: () => Promise<void>;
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

const cipherErrorMessage = (error: unknown): string =>
  describeTelegramError(error, 'Something went wrong. Please try again.');

/** A Telegram reply that means the login is dead, not that the network is down. */
const isExpiredSession = (failure: unknown): boolean =>
  /AUTH_KEY_UNREGISTERED|AUTH_KEY_INVALID|AUTH_KEY_DUPLICATED|SESSION_REVOKED|SESSION_EXPIRED|USER_DEACTIVATED|not authorized|invalid session/i.test(
    failure instanceof Error ? failure.message : String(failure),
  );

const successHaptic = (): void => {
  // One short tap. NotificationFeedbackType.Success is a two-pulse pattern on
  // Android, which felt like a second buzz right after the fingerprint prompt.
  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined);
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
  const [foundRemoteVault, setFoundRemoteVault] = useState(false);
  const existingVaultFound = stage === 'unlock' && !hasVault && foundRemoteVault;
  const [avatarUri, setAvatarUri] = useState<string | null>(null);
  const [hasRecovery, setHasRecovery] = useState(false);
  const [recoverySetup, setRecoverySetup] = useState<{
    readonly words: string;
    readonly recovery: VaultRecovery;
  } | null>(null);
  const [encryptUploads, setEncryptUploadsState] = useState(true);
  const [biometric, setBiometric] = useState<BiometricInfo>({
    available: false,
    label: 'fingerprint',
  });
  const [biometricEnabled, setBiometricEnabledState] = useState(false);
  const [stayUnlocked, setStayUnlockedState] = useState(false);
  const stayUnlockedRef = useRef(false);
  useEffect(() => {
    stayUnlockedRef.current = stayUnlocked;
  }, [stayUnlocked]);
  /** A biometric attempt failed: rewrite the keystore item after a typed unlock. */
  const biometricRepairRef = useRef(false);
  /** Bumped by `cancelUnlock`, so an old attempt stops before it changes anything. */
  const unlockAttemptRef = useRef(0);
  const [account, setAccount] = useState<TelegramAccount | null>(null);
  const [offline, setOffline] = useState(false);
  /** One session restore at a time, shared by unlock and the offline retries. */
  const sessionConnectRef = useRef<Promise<ConnectionResult> | null>(null);
  /** True when `boot()` opened directly to `ready` via Stay Unlocked. */
  const needsBootConnectRef = useRef(false);
  const silentUnlockTried = useRef(false);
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
        const validIds = new Set(valid.map((entry) => entry.id));
        for (const old of saved) {
          if (!validIds.has(old.id)) void deleteTimelineCache(old.id);
        }
        setSelectedChannels(valid);
        setInfo(null);
        await persistChannels(valid, resolved.updatedAt);
        return;
      }
      // Only auto-select a channel the user owns; otherwise leave it empty.
      const fallback = list.find((entry) => entry.isCreator);
      if (!fallback) {
        setSelectedChannels([]);
        await persistChannels([]);
        void deleteTimelineCache();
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
    const profile = await readOr(() => getJsonSetting<VaultProfile>('vaultProfile'), null);
    setHasVault(profile !== null);
    // The gallery and picker paint the last saved selection before Telegram is
    // up; `loadChannels` replaces this with the full chat list when it connects.
    const savedChannels = await readSavedChannels();
    setSelectedChannels(savedChannels);
    setChannels(
      savedChannels.map((choice) => ({
        id: choice.id,
        title: choice.title,
        kind: 'channel' as const,
        isCreator: false,
        isAdmin: false,
      })),
    );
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
    setBiometric(await biometricInfo());
    const stayUnlockedSaved = (await readOr(() => getSetting('stayUnlocked'), '0')) === '1';
    setStayUnlockedState(stayUnlockedSaved);
    setBiometricEnabledState(
      (await readOr(() => getSetting('biometricUnlock'), '0')) === '1',
    );

    // Web order: a brand new user signs in to Telegram first and only then
    // picks the passphrase that seals that session. A vault left over from an
    // unfinished setup has nothing to unlock yet, so it also starts at login;
    // the passphrase is asked for once Telegram is connected.
    const session = await readOr(() => getSetting('session'), null);
    if (!profile || !session) {
      setStage('login');
      return;
    }

    if (stayUnlockedSaved && (await readOr(() => getSetting('lockedByUser'), '0')) !== '1') {
      const stayRecord = await readStayUnlockedRecord();
      if (stayRecord && vault.restoreQuickUnlock(stayRecord, profile.verifierB64)) {
        const pubB64 = vault.getPublicUploadKeyB64();
        if (pubB64) void setSetting('backgroundUploadPubKey', pubB64).catch(() => undefined);
        void getSetting('session')
          .then((sealedSession) => {
            if (!sealedSession) return;
            const plain = bytesToUtf8(vault.decryptBytes(fromBase64(sealedSession)));
            return saveBackgroundSession(plain);
          })
          .catch(() => undefined);
        silentUnlockTried.current = true;
        needsBootConnectRef.current = true;
        setStage('ready');
        return;
      }
    }

    setStage('unlock');
  }, [readSavedChannels]);

  useEffect(() => {
    void Promise.resolve()
      .then(() => boot())
      .catch(async (failure: unknown) => {
        setError(cipherErrorMessage(failure));
        // Nothing to ask the user for: signing in to Telegram is the next step even
        // when a stored setting could not be read. A real vault is asked for after
        // the session is back.
        setStage('login');
      });
  }, [boot]);

  const connectStoredSession = useCallback(
    async (credentials: TelegramCredentials): Promise<ConnectionResult> => {
      const running = sessionConnectRef.current;
      if (running) return running;

      const task = (async (): Promise<ConnectionResult> => {
        const sealed = await getSetting('session');
        if (!sealed) return 'expired';

        let session: string;
        try {
          session = bytesToUtf8(vault.decryptBytes(fromBase64(sealed)));
        } catch {
          await removeSetting('session');
          setAccount(null);
          setOffline(false);
          setInfo('Saved Telegram session expired. Sign in again.');
          return 'expired';
        }

        let me: TelegramAccount;
        try {
          me = await telegramService.connectWithSession(credentials, session);
        } catch (failure) {
          telegramService.dispose();
          setAccount(null);
          if (isExpiredSession(failure)) {
            await removeSetting('session');
            setOffline(false);
            setInfo('Saved Telegram session expired. Sign in again.');
            return 'expired';
          }
          // No socket, but the saved login is still good. Keep it and stay in
          // the cached library instead of deleting the session and asking the
          // user to sign in again while they may simply be offline.
          setOffline(true);
          return 'offline';
        }

        // The user may have locked or signed out while the socket was opening.
        if (!vault.isUnlocked) {
          telegramService.dispose();
          return 'offline';
        }

        setOffline(false);
        setAccount(me);
        setStage('ready');
        try {
          await loadChannels(null);
        } catch (failure) {
          // The session is valid; a channel hiccup must not force a new login.
          setInfo(`Signed in, but channels did not load: ${cipherErrorMessage(failure)}.`);
        }
        return 'online';
      })();

      sessionConnectRef.current = task;
      try {
        return await task;
      } finally {
        if (sessionConnectRef.current === task) sessionConnectRef.current = null;
      }
    },
    [loadChannels],
  );

  /**
   * Retries the saved session after an offline open. Used by pull-to-refresh
   * and by the background timer while the app is in front.
   */
  const retryConnection = useCallback(async (): Promise<void> => {
    if (stage !== 'ready' || account || !vault.isUnlocked) return;
    if (!(await readOr(() => getSetting('session'), null))) {
      setOffline(false);
      setStage('login');
      return;
    }
    const result = await connectStoredSession(await readCredentials());
    if (result === 'expired') setStage('login');
  }, [account, connectStoredSession, readCredentials, stage]);

  // A dead network should heal by itself: while the cached library is open and
  // Telegram is still unreachable, retry gently, and immediately on foreground.
  useEffect(() => {
    if (stage !== 'ready' || account || !offline) return;
    const tick = (): void => {
      void retryConnection();
    };
    const timer = setInterval(tick, 20_000);
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') tick();
    });
    return () => {
      clearInterval(timer);
      subscription.remove();
    };
  }, [account, offline, retryConnection, stage]);

  const syncSavedHeader = useCallback((profile: VaultProfile | null): void => {
    if (!profile || !telegramService.isConnected) return;
    void telegramService
      .publishSavedVaultHeader({
        v: 1,
        saltB64: profile.saltB64,
        verifierB64: profile.verifierB64,
        ...(profile.recovery ? { recovery: profile.recovery } : {}),
        ...(profile.passphraseWrap ? { passphraseWrap: profile.passphraseWrap } : {}),
      })
      .catch(() => undefined);
  }, []);

  const enterVault = useCallback(async (): Promise<void> => {
    setOffline(false);
    setStage('ready');
    void getJsonSetting<VaultProfile>('vaultProfile')
      .then((profile) => syncSavedHeader(profile))
      .catch(() => undefined);
    try {
      await loadChannels(null);
    } catch (failure) {
      setInfo(`Signed in, but channels did not load: ${cipherErrorMessage(failure)}.`);
    }
  }, [loadChannels, syncSavedHeader]);

  /**
   * After a successful unlock, refresh the copy "stay unlocked" promises, and
   * repair the fingerprint item if an attempt failed. Any unlock also clears a
   * previous "locked by hand" mark.
   */
  const rememberPassphrase = useCallback(async (): Promise<void> => {
    const pubB64 = vault.getPublicUploadKeyB64();
    if (pubB64) {
      await setSetting('backgroundUploadPubKey', pubB64).catch(() => undefined);
    }
    if (vault.isUnlocked) {
      const sealedSession = await getSetting('session').catch(() => null);
      if (sealedSession) {
        try {
          const plainSession = bytesToUtf8(vault.decryptBytes(fromBase64(sealedSession)));
          await saveBackgroundSession(plainSession);
        } catch {
          // Ignore malformed session; sign-in refreshes it.
        }
      }
    }
    // Entry, not current: a reset vault derives from the original passphrase,
    // but quick unlock must store the new one that opens the wrapper.
    const passphrase = vault.currentEntryPassphrase;
    await setSetting('lockedByUser', '0');
    if (!passphrase) return;
    if (stayUnlockedRef.current) {
      await saveBackgroundPassphrase(passphrase).catch(() => undefined);
      const record = vault.quickUnlockRecord();
      if (record) await saveStayUnlockedRecord(record).catch(() => undefined);
    }
    // The fingerprint item is only rewritten when it needs repair: rewriting it
    // on every unlock costs a second device prompt and buys nothing, because an
    // unlock cannot change the key that item already holds.
    if (
      biometricRepairRef.current &&
      (await readOr(() => getSetting('biometricUnlock'), '0')) === '1'
    ) {
      const record = vault.quickUnlockRecord();
      if (record) {
        try {
          await saveQuickUnlockRecord(record);
          biometricRepairRef.current = false;
        } catch {
          // Keystore refused the write; the next unlock can retry.
        }
      }
    }
  }, []);

  const unlockVault = useCallback(
    async (
      passphrase: string,
      mode: 'create' | 'unlock',
      isCancelled?: () => boolean,
    ): Promise<void> => {
      const cancelled = isCancelled ?? ((): boolean => false);
      setBusy(true);
      setError(null);
      setKeyProgress(0);
      try {
        const credentials = await readCredentials();
        // A cancelled attempt must stop moving the bar the passphrase form sees.
        const onProgress = (fraction: number): void => {
          if (!cancelled()) setKeyProgress(fraction);
        };

        if (mode === 'create') {
          // On a reinstall, check if an existing vault header in Telegram
          // already unlocks with this passphrase (or 24 recovery words) so we
          // adopt its original salt and recovery instead of minting a new vault.
          const existingHeaders = await telegramService.findAllVaultHeaders().catch(() => []);
          const isRecovery = looksLikeRecoveryWords(passphrase);
          for (const header of existingHeaders) {
            if (cancelled()) return;
            try {
              let adopted: { saltB64: string; verifierB64: string };
              if (isRecovery) {
                if (!header.recovery) continue;
                await vault.unlockWithRecovery(
                  passphrase,
                  header.recovery as VaultRecovery,
                  header.saltB64,
                  header.verifierB64,
                );
                adopted = { saltB64: header.saltB64, verifierB64: header.verifierB64 };
              } else {
                adopted = await vault.unlock(passphrase, {
                  saltB64: header.saltB64,
                  verifierB64: header.verifierB64,
                  ...(header.passphraseWrap
                    ? { passphraseWrap: header.passphraseWrap as PassphraseWrap }
                    : {}),
                  onProgress,
                });
              }
              if (cancelled()) return;
              const profile: VaultProfile = {
                ...adopted,
                ...(header.recovery ? { recovery: header.recovery as VaultRecovery } : {}),
                ...(header.passphraseWrap
                  ? { passphraseWrap: header.passphraseWrap as PassphraseWrap }
                  : {}),
              };
              await setJsonSetting('vaultProfile', profile);
              setHasVault(true);
              setHasRecovery(Boolean(profile.recovery));
              const session = pendingSession.current ?? (await telegramService.exportSession());
              if (session) {
                await setSetting('session', toBase64(vault.encryptBytes(utf8ToBytes(session))));
                await saveBackgroundSession(session).catch(() => undefined);
                pendingSession.current = null;
              }
              await rememberPassphrase();
              if (cancelled()) return;
              setStage('ready');
              await loadChannels(null);
              return;
            } catch {
              // Header belongs to a different passphrase; try the next one.
            }
          }

          if (isRecovery) {
            throw new Error('No existing vault in Telegram matched those 24 recovery words.');
          }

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
        // The passphrase form may have taken over while the key was derived.
        if (cancelled()) return;
        await rememberPassphrase();
        if (cancelled()) return;
        // Open on the local cache right away; Telegram can catch up behind it.
        setStage('ready');
        void (async () => {
          try {
            const result = await connectStoredSession(credentials);
            if (result === 'expired') setStage('login');
          } catch {
            setOffline(true);
          }
        })();
      } catch (failure) {
        if (cancelled()) return;
        setError(cipherErrorMessage(failure));
        throw failure;
      } finally {
        // A cancelled attempt already reset these; a newer one may own them now.
        if (!cancelled()) {
          setBusy(false);
          setKeyProgress(null);
        }
      }
    },
    [connectStoredSession, loadChannels, readCredentials, rememberPassphrase],
  );

  /*
   * "Stay unlocked" opens this phone's vault by itself, except after the user
   * locked it by hand. A stored key that no longer matches (the passphrase was
   * reset elsewhere) drops the switch instead of failing silently.
   */
  useEffect(() => {
    if (stage !== 'ready' || !needsBootConnectRef.current) return;
    needsBootConnectRef.current = false;
    void (async () => {
      try {
        const credentials = await readCredentials();
        const result = await connectStoredSession(credentials);
        if (result === 'expired') setStage('login');
      } catch {
        setOffline(true);
      }
    })();
  }, [connectStoredSession, readCredentials, stage]);

  useEffect(() => {
    if (silentUnlockTried.current) return;
    if (stage !== 'unlock' || !hasVault || !stayUnlocked) return;
    silentUnlockTried.current = true;
    void (async () => {
      if ((await readOr(() => getSetting('lockedByUser'), '0')) === '1') return;
      const passphrase = await readBackgroundPassphrase();
      if (!passphrase) return;
      try {
        await unlockVault(passphrase, 'unlock');
      } catch {
        await clearBackgroundPassphrase();
        await clearStayUnlockedRecord();
        setStayUnlockedState(false);
        await setSetting('stayUnlocked', '0');
        setInfo('The saved unlock key no longer matches this vault. Enter your passphrase.');
      }
    })();
  }, [hasVault, stage, stayUnlocked, unlockVault]);

  useEffect(() => {
    if (stage !== 'unlock' || hasVault) return;
    let cancelled = false;
    void telegramService
      .findAllVaultHeaders()
      .then((headers) => {
        if (!cancelled) setFoundRemoteVault(headers.length > 0);
      })
      .catch(() => {
        if (!cancelled) setFoundRemoteVault(false);
      });
    return () => {
      cancelled = true;
    };
  }, [hasVault, stage]);

  const setStayUnlocked = useCallback(async (value: boolean): Promise<void> => {
    setStayUnlockedState(value);
    stayUnlockedRef.current = value;
    await setSetting('stayUnlocked', value ? '1' : '0');
    if (!value) {
      await clearBackgroundPassphrase();
      await clearStayUnlockedRecord();
      return;
    }
    const passphrase = vault.currentEntryPassphrase;
    if (passphrase) await saveBackgroundPassphrase(passphrase).catch(() => undefined);
    const record = vault.quickUnlockRecord();
    if (record) await saveStayUnlockedRecord(record).catch(() => undefined);
    await setSetting('lockedByUser', '0');
  }, []);

  const setBiometricEnabled = useCallback(async (value: boolean): Promise<void> => {
    setError(null);
    try {
      biometricRepairRef.current = false;
      if (value) {
        const record = vault.quickUnlockRecord();
        if (!record) throw new Error('Open your library once, then turn this on.');
        await saveQuickUnlockRecord(record);
      } else {
        await clearBiometricPassphrase();
      }
      setBiometricEnabledState(value);
      await setSetting('biometricUnlock', value ? '1' : '0');
    } catch (failure) {
      setError(cipherErrorMessage(failure));
      throw failure;
    }
  }, []);

  const unlockWithBiometrics = useCallback(async (): Promise<boolean> => {
    const attempt = unlockAttemptRef.current + 1;
    unlockAttemptRef.current = attempt;
    const cancelled = (): boolean => attempt !== unlockAttemptRef.current;

    // Reading the item is what makes the phone show its fingerprint prompt.
    const saved = await readQuickUnlockRecord();
    // The passphrase form may have taken over while the prompt was open.
    if (cancelled()) return false;
    if (saved.status === 'cancelled') return false;
    if (saved.status === 'missing') {
      // New biometrics invalidate the keystore item; repair it after a passphrase
      // unlock instead of leaving the switch on with nothing behind it.
      biometricRepairRef.current = true;
      setInfo('Fingerprint unlock needs refreshing. Enter your vault passphrase once.');
      return false;
    }

    const forget = (): void => {
      // This item cannot open the vault any more (older format, reset elsewhere).
      // It is rewritten after the next passphrase unlock, not deleted here, so
      // the repair can happen while the user is already on the form.
      biometricRepairRef.current = true;
      setError(null);
      setInfo('Fingerprint unlock needs refreshing. Enter your vault passphrase once.');
    };

    if (saved.status === 'legacy') {
      // Older builds kept the passphrase only: open once, then upgrade the item
      // so the next unlock skips the slow key derivation.
      try {
        await unlockVault(saved.passphrase, 'unlock', cancelled);
      } catch {
        if (cancelled()) return false;
        forget();
        return false;
      }
      if (cancelled()) return false;
      const record = vault.quickUnlockRecord();
      if (record) await saveQuickUnlockRecord(record).catch(() => undefined);
      successHaptic();
      return true;
    }

    const profile = await readOr(() => getJsonSetting<VaultProfile>('vaultProfile'), null);
    if (!profile || !vault.restoreQuickUnlock(saved.record, profile.verifierB64)) {
      forget();
      return false;
    }
    if (cancelled()) return false;

    // The key is back, so the lock screen has done its job. Saved channels are
    // already in state from boot, so the cached gallery can mount now while the
    // Telegram handshake finishes in the background.
    setStage('ready');
    successHaptic();
    void (async () => {
      try {
        await setSetting('lockedByUser', '0');
        const result = await connectStoredSession(await readCredentials());
        if (result === 'expired') setStage('login');
      } catch (failure) {
        // The gallery is already open; do not kick the user back to login when
        // the saved cache can still be used offline.
        setError(cipherErrorMessage(failure));
        setOffline(true);
      }
    })();
    return true;
  }, [connectStoredSession, readCredentials, unlockVault]);

  /**
   * The passphrase form took over: stop a biometric unlock that is still in
   * flight so its loader and result cannot replace what the user types.
   */
  const cancelUnlock = useCallback((): void => {
    unlockAttemptRef.current += 1;
    setBusy(false);
    setKeyProgress(null);
  }, []);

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
      syncSavedHeader(profile);
      pendingProfile.current = null;
      setRecoverySetup(null);
      await rememberPassphrase();

      const pending = pendingSession.current;
      if (pending) {
        pendingSession.current = null;
        await setSetting('session', toBase64(vault.encryptBytes(utf8ToBytes(pending))));
        await saveBackgroundSession(pending).catch(() => undefined);
        await enterVault();
        return;
      }
      const credentials = await readCredentials();
      const result = await connectStoredSession(credentials);
      if (result === 'expired') setStage('login');
      else setStage('ready');
    } catch (failure) {
      setError(cipherErrorMessage(failure));
      throw failure;
    } finally {
      setBusy(false);
    }
  }, [connectStoredSession, enterVault, readCredentials, rememberPassphrase, syncSavedHeader]);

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
        const reconnect = connectStoredSession(credentials).catch(() => 'offline' as const);

        // One derivation is enough: the wrapper is created and stored with the
        // same passphrase, so a second derive just to re-check it only added wait.
        setKeyProgress(0);
        const passphraseWrap = await vault.createPassphraseWrap(passphrase, (fraction) =>
          setKeyProgress(fraction),
        );
        const next: VaultProfile = { ...profile, passphraseWrap };
        await setJsonSetting('vaultProfile', next);
        syncSavedHeader(next);
        setHasRecovery(true);
        setKeyProgress(1);
        // The wrapper made the new passphrase the way in; refresh the copies the
        // fingerprint and "stay unlocked" switches keep, which still hold the
        // old one and would no longer open this vault.
        await rememberPassphrase();

        const connection = await reconnect;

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
          connection === 'online'
            ? 'Passphrase reset. Your photos and channels are unchanged.'
            : connection === 'offline'
              ? 'Passphrase reset. You are offline; saved photos stay available.'
              : 'Passphrase reset. Sign in again with Telegram; your photos are unchanged.',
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
    [
      connectStoredSession,
      readCredentials,
      readSavedChannels,
      rememberPassphrase,
      selectedChannels,
      syncSavedHeader,
    ],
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
    await clearBackgroundPassphrase();
    await clearBackgroundSession();
    await removeSetting('backgroundUploadPubKey').catch(() => undefined);
    await clearStayUnlockedRecord();
    await clearBiometricPassphrase();
    setStayUnlockedState(false);
    setBiometricEnabledState(false);
    await resetLocalDatabase();
    setAccount(null);
    setOffline(false);
    setOffline(false);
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
    setOffline(false);
    setAccount(telegramService.currentAccount);
    if (!vault.isUnlocked) {
      // No key yet: hold the session in memory and ask for a passphrase next.
      pendingSession.current = session;
      setStage('unlock');
      return;
    }
    await setSetting('session', toBase64(vault.encryptBytes(utf8ToBytes(session))));
    await saveBackgroundSession(session).catch(() => undefined);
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
    setError(null);
    try {
      if (!account) {
        // Offline: refresh is a reconnect attempt; the list comes back through
        // loadChannels once the saved session opens.
        await retryConnection();
        return;
      }
      await loadChannels(selectedChannels);
    } catch (failure) {
      setError(cipherErrorMessage(failure));
    } finally {
      setBusy(false);
    }
  }, [account, loadChannels, retryConnection, selectedChannels]);

  /** Adds or removes one gallery channel; switching is never blocked. */
  const toggleChannel = useCallback((choice: ChannelChoice): void => {
    setInfo(null);
    setSelectedChannels((current) => {
      const removing = current.some((entry) => entry.id === choice.id);
      const next = removing
        ? current.filter((entry) => entry.id !== choice.id)
        : [...current, choice];
      if (removing) void deleteTimelineCache(choice.id);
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
    setOffline(false);
    setChannels([]);
    setStage('unlock');
    setInfo(null);
    // A lock by hand has to hold on the next start too, otherwise "stay
    // unlocked" would quietly open the vault again.
    await setSetting('lockedByUser', '1');
  }, []);

  const signOut = useCallback(async (): Promise<void> => {
    telegramService.dispose();
    setAvatarUri(null);
    await removeSetting('session');
    setAccount(null);
    setOffline(false);
    setChannels([]);
    setSelectedChannels([]);
    await removeSetting('channels');
    await removeSetting('channel');
    // Signing out drops the quick-unlock copies, so the two switches have to be
    // saved off as well; otherwise they come back on with no key behind them.
    await clearBackgroundPassphrase();
    await clearBackgroundSession();
    await removeSetting('backgroundUploadPubKey').catch(() => undefined);
    await clearStayUnlockedRecord();
    await clearBiometricPassphrase();
    setStayUnlockedState(false);
    setBiometricEnabledState(false);
    await setSetting('stayUnlocked', '0').catch(() => undefined);
    await setSetting('biometricUnlock', '0').catch(() => undefined);
    vault.lock();
    setError(null);
    setInfo(null);
    // The Telegram session is gone, so the next step is the login screen. The
    // vault itself stays on the phone and is asked for after signing back in.
    setStage('login');
  }, []);

  const clearMessages = useCallback((): void => {
    setError(null);
    setInfo(null);
  }, []);

  useEffect(() => {
    if (!account) return;
    let alive = true;
    void telegramService
      .getMyAvatarUri()
      .then((uri) => {
        if (alive && uri) setAvatarUri(uri);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [account]);

  const value = useMemo<VaultContextValue>(
    () => ({
      stage,
      busy,
      keyProgress,
      error,
      info,
      hasVault,
      existingVaultFound,
      hasRecovery,
      recoverySetup,
      encryptUploads,
      biometric,
      biometricEnabled,
      stayUnlocked,
      setBiometricEnabled,
      setStayUnlocked,
      unlockWithBiometrics,
      cancelUnlock,
      account,
      avatarUri,
      offline,
      retryConnection,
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
      existingVaultFound,
      hasRecovery,
      recoverySetup,
      encryptUploads,
      biometric,
      biometricEnabled,
      stayUnlocked,
      setBiometricEnabled,
      setStayUnlocked,
      unlockWithBiometrics,
      cancelUnlock,
      account,
      avatarUri,
      offline,
      retryConnection,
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
