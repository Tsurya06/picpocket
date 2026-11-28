/**
 * The app's own Telegram app id/hash.
 *
 * api_id/api_hash identify this application to Telegram, not the person using
 * it. The web app reads them from VITE_TELEGRAM_API_* once at build time, so
 * every visitor just sees the login screen; the mobile app does the same with
 * EXPO_PUBLIC_TELEGRAM_API_* from mobile/.env.
 *
 * Expo only inlines `process.env.EXPO_PUBLIC_*` written literally, which is
 * why the two reads below are not behind a helper.
 */
import Constants from 'expo-constants';
import type { TelegramCredentials } from './service';

/** Works out of the box when mobile/.env has no values (shared dev app id). */
const FALLBACK_API_ID = 2040;
const FALLBACK_API_HASH = 'b18441a1ff607e10a989891a5462e627';

const extra = (Constants.expoConfig?.extra ?? {}) as Record<string, unknown>;

const firstNonEmpty = (...values: readonly unknown[]): string | null => {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
};

const configuredApiId = firstNonEmpty(
  process.env.EXPO_PUBLIC_TELEGRAM_API_ID,
  extra.EXPO_PUBLIC_TELEGRAM_API_ID,
  extra.telegramApiId,
);
const configuredApiHash = firstNonEmpty(
  process.env.EXPO_PUBLIC_TELEGRAM_API_HASH,
  extra.EXPO_PUBLIC_TELEGRAM_API_HASH,
  extra.telegramApiHash,
);

const parsedApiId = Number.parseInt(configuredApiId ?? '', 10);

export const appCredentials: TelegramCredentials = {
  apiId: Number.isFinite(parsedApiId) && parsedApiId > 0 ? parsedApiId : FALLBACK_API_ID,
  apiHash:
    configuredApiHash && configuredApiHash.length >= 10 ? configuredApiHash : FALLBACK_API_HASH,
};
