/**
 * The app's own Telegram app id/hash.
 *
 * api_id/api_hash identify this application to Telegram, not the person using
 * it, so they ship inside the app: a normal user only ever types a phone
 * number. Run your own pair by setting EXPO_PUBLIC_TELEGRAM_API_ID and
 * EXPO_PUBLIC_TELEGRAM_API_HASH in mobile/.env (or app.json `extra`).
 */
import Constants from 'expo-constants';
import type { TelegramCredentials } from './service';

const FALLBACK_API_ID = 2040;
const FALLBACK_API_HASH = 'b18441a1ff607e10a989891a5462e627';

const readConfigValue = (key: string): string | null => {
  const fromEnv = process.env[key];
  if (typeof fromEnv === 'string' && fromEnv.trim()) return fromEnv.trim();
  const extra = (Constants.expoConfig?.extra ?? {}) as Record<string, unknown>;
  const value = extra[key];
  return typeof value === 'string' && value.trim() ? value.trim() : null;
};

const parsedApiId = Number.parseInt(readConfigValue('EXPO_PUBLIC_TELEGRAM_API_ID') ?? '', 10);
const configuredApiHash = readConfigValue('EXPO_PUBLIC_TELEGRAM_API_HASH');

export const appCredentials: TelegramCredentials = {
  apiId: Number.isFinite(parsedApiId) && parsedApiId > 0 ? parsedApiId : FALLBACK_API_ID,
  apiHash:
    configuredApiHash && configuredApiHash.length >= 10 ? configuredApiHash : FALLBACK_API_HASH,
};
