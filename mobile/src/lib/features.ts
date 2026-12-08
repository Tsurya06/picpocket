/**
 * Central feature flags. Flip a flag to `true` (or set EXPO_PUBLIC_ENABLE_*='1')
 * and publish an OTA update to enable the feature without rebuilding the APK.
 */
export const FEATURES = {
  whatsappBackup: process.env.EXPO_PUBLIC_ENABLE_WHATSAPP === '1',
} as const;
