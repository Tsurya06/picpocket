/**
 * Ways the vault can open without the passphrase being typed.
 *
 *  - Fingerprint: the passphrase is kept in the phone's keystore behind the
 *    device's own lock. Reading it always asks for the fingerprint (or the
 *    device PIN), so a person has to be there.
 *  - Background: a second copy the background backup can read with nobody
 *    around. It is only used by the backup worker, never to open the app.
 */
import * as LocalAuthentication from 'expo-local-authentication';
import * as SecureStore from 'expo-secure-store';

const BIOMETRIC_KEY = 'picpocket.vault.biometric';
const BACKGROUND_KEY = 'picpocket.vault.background';
const STAY_UNLOCKED_KEY = 'picpocket.vault.stayUnlocked';
const BG_SESSION_KEY = 'picpocket.bg.session';
const PROMPT = 'Unlock PicPocket';

export interface BiometricInfo {
  /** Hardware present and a fingerprint/face already set up. */
  readonly available: boolean;
  /** What this phone calls it, for button labels. */
  readonly label: string;
}

const NO_BIOMETRICS: BiometricInfo = { available: false, label: 'Fingerprint' };

export async function biometricInfo(): Promise<BiometricInfo> {
  try {
    if (!(await LocalAuthentication.hasHardwareAsync())) return NO_BIOMETRICS;
    if (!(await LocalAuthentication.isEnrolledAsync())) return NO_BIOMETRICS;
    const types = await LocalAuthentication.supportedAuthenticationTypesAsync();
    // Many phones list both face and fingerprint. The keystore prompt accepts
    // either, so name the one people reach for first instead of the face sensor.
    const fingerprint = types.includes(LocalAuthentication.AuthenticationType.FINGERPRINT);
    const face = types.includes(LocalAuthentication.AuthenticationType.FACIAL_RECOGNITION);
    return {
      available: true,
      label: fingerprint ? 'fingerprint' : face ? 'face unlock' : 'biometrics',
    };
  } catch {
    return NO_BIOMETRICS;
  }
}

const secureStoreReady = async (): Promise<boolean> => {
  try {
    return await SecureStore.isAvailableAsync();
  } catch {
    return false;
  }
};

/**
 * What quick unlock keeps behind the device lock. The derived key idles the
 * unlock: no PBKDF2 round is repeated. `passphrase` is the one the key was
 * derived from (channel keys derive from it), and `entry` is what the person
 * typed, which is what opens a passphrase wrapper after a reset.
 */
export interface QuickUnlockRecord {
  readonly keyB64: string;
  readonly passphrase: string;
  readonly entry: string | null;
}

/** Saved behind the device lock: reading it is what shows the prompt. */
export async function saveQuickUnlockRecord(record: QuickUnlockRecord): Promise<void> {
  if (!(await secureStoreReady())) throw new Error('This phone has no secure storage for the key.');
  await SecureStore.setItemAsync(
    BIOMETRIC_KEY,
    JSON.stringify({ v: 2, ...record }),
    {
      requireAuthentication: true,
      authenticationPrompt: PROMPT,
    },
  );
}

/**
 * The item can be missing after the biometrics change (the keystore drops it),
 * and a dismissed prompt is a normal outcome rather than a broken key. They are
 * reported apart so only a real miss asks for the passphrase to repair it.
 */
export type QuickUnlockRead =
  | { readonly status: 'record'; readonly record: QuickUnlockRecord }
  | { readonly status: 'legacy'; readonly passphrase: string }
  | { readonly status: 'missing' }
  | { readonly status: 'cancelled' };

const parseQuickUnlockRecord = (raw: string | null): QuickUnlockRecord | null => {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<QuickUnlockRecord> & { v?: number };
    if (
      parsed.v !== 2 ||
      typeof parsed.keyB64 !== 'string' ||
      typeof parsed.passphrase !== 'string'
    ) {
      return null;
    }
    return {
      keyB64: parsed.keyB64,
      passphrase: parsed.passphrase,
      entry: typeof parsed.entry === 'string' ? parsed.entry : null,
    };
  } catch {
    return null;
  }
};

export async function readQuickUnlockRecord(): Promise<QuickUnlockRead> {
  let raw: string | null;
  try {
    raw = await SecureStore.getItemAsync(BIOMETRIC_KEY, {
      requireAuthentication: true,
      authenticationPrompt: PROMPT,
    });
  } catch {
    return { status: 'cancelled' };
  }
  if (!raw) return { status: 'missing' };
  const record = parseQuickUnlockRecord(raw);
  if (record) return { status: 'record', record };
  try {
    const parsed = JSON.parse(raw) as { v?: number };
    if (typeof parsed === 'object' && parsed !== null) return { status: 'missing' };
  } catch {
    // A bare passphrase from an older build, not JSON.
  }
  return { status: 'legacy', passphrase: raw };
}

export async function clearBiometricPassphrase(): Promise<void> {
  try {
    await SecureStore.deleteItemAsync(BIOMETRIC_KEY);
  } catch {
    // Nothing stored, or the phone has no keystore: nothing to clear.
  }
}

/** Readable while the phone is locked after the first unlock, for backups. */
export async function saveBackgroundPassphrase(passphrase: string): Promise<void> {
  if (!(await secureStoreReady())) return;
  await SecureStore.setItemAsync(BACKGROUND_KEY, passphrase, {
    keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK,
  });
}

export async function readBackgroundPassphrase(): Promise<string | null> {
  try {
    return await SecureStore.getItemAsync(BACKGROUND_KEY);
  } catch {
    return null;
  }
}

export async function clearBackgroundPassphrase(): Promise<void> {
  try {
    await SecureStore.deleteItemAsync(BACKGROUND_KEY);
  } catch {
    // Nothing stored.
  }
}

/**
 * Derived vault key kept for "Stay unlocked on this device" so cold starts
 * skip the 600k-round PBKDF2 derivation and open straight to the gallery.
 */
export async function saveStayUnlockedRecord(record: QuickUnlockRecord): Promise<void> {
  if (!(await secureStoreReady())) return;
  await SecureStore.setItemAsync(STAY_UNLOCKED_KEY, JSON.stringify({ v: 2, ...record }), {
    keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK,
  });
}

export async function readStayUnlockedRecord(): Promise<QuickUnlockRecord | null> {
  try {
    return parseQuickUnlockRecord(await SecureStore.getItemAsync(STAY_UNLOCKED_KEY));
  } catch {
    return null;
  }
}

export async function clearStayUnlockedRecord(): Promise<void> {
  try {
    await SecureStore.deleteItemAsync(STAY_UNLOCKED_KEY);
  } catch {
    // Nothing stored.
  }
}

/**
 * Hardware-keystore copy of the Telegram session used only by the headless
 * background uploader alongside the public-key-only sealed-box encoder.
 */
export async function saveBackgroundSession(session: string): Promise<void> {
  if (!session || !(await secureStoreReady())) return;
  await SecureStore.setItemAsync(BG_SESSION_KEY, session, {
    keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK,
  });
}

export async function readBackgroundSession(): Promise<string | null> {
  try {
    return (await SecureStore.getItemAsync(BG_SESSION_KEY)) || null;
  } catch {
    return null;
  }
}

export async function clearBackgroundSession(): Promise<void> {
  try {
    await SecureStore.deleteItemAsync(BG_SESSION_KEY);
  } catch {
    // Nothing stored.
  }
}
