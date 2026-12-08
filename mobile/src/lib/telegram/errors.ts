/**
 * Translates raw Telegram MTProto, network, and storage errors into plain
 * messages a normal user can understand and act on.
 */
import { describeFloodWait } from './floodWait';

const CHANNEL_GONE_PATTERN =
  /CHANNEL_INVALID|CHANNEL_PRIVATE|CHANNEL_PUBLIC_GROUP_NA|CHAT_ID_INVALID|PEER_ID_INVALID|USER_NOT_PARTICIPANT|CHANNEL_FORUM_MISSING/i;

const SESSION_EXPIRED_PATTERN =
  /AUTH_KEY_UNREGISTERED|AUTH_KEY_INVALID|AUTH_KEY_DUPLICATED|SESSION_REVOKED|SESSION_EXPIRED|USER_DEACTIVATED|not authorized|invalid session/i;

const PERMISSION_PATTERN =
  /CHAT_WRITE_FORBIDDEN|CHAT_ADMIN_REQUIRED|CHAT_RESTRICTED|USER_BANNED_IN_CHANNEL|RIGHT_FORBIDDEN/i;

const MESSAGE_GONE_PATTERN = /MSG_ID_INVALID|MESSAGE_ID_INVALID|MESSAGE_NOT_MODIFIED/i;

const FILE_EXPIRED_PATTERN = /FILE_REFERENCE_EXPIRED|FILE_ID_INVALID/i;

const NETWORK_PATTERN =
  /TIMEOUT|ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENOTFOUND|network|socket|disconnected|offline|fetch failed|not connected|connection closed/i;

const UPLOAD_INTERRUPTED_PATTERN = /FILE_PARTS_INVALID|FILE_PART_\d+_MISSING/i;

/** Raw Telegram RPC strings like `400 SOME_CODE` or `RPC_CALL_FAIL`. */
const RAW_RPC_PATTERN = /^(?:\d{3}\s+)?[A-Z][A-Z0-9_]{3,}$/;

const extractMessage = (failure: unknown): string => {
  if (failure instanceof Error) return failure.message.trim();
  if (typeof failure === 'string') return failure.trim();
  if (failure && typeof failure === 'object' && 'message' in failure) {
    const value = (failure as { message?: unknown }).message;
    if (typeof value === 'string') return value.trim();
  }
  return '';
};

export const isChannelGoneError = (failure: unknown): boolean =>
  CHANNEL_GONE_PATTERN.test(extractMessage(failure));

export const isNetworkError = (failure: unknown): boolean =>
  NETWORK_PATTERN.test(extractMessage(failure));

export function describeTelegramError(
  failure: unknown,
  fallback = 'Something went wrong while talking to Telegram. Please try again.',
): string {
  const flood = describeFloodWait(failure);
  if (flood) return flood;

  const raw = extractMessage(failure);
  if (!raw) return fallback;

  if (CHANNEL_GONE_PATTERN.test(raw)) {
    return 'This channel is no longer available on Telegram. Pick or create another channel in Settings.';
  }
  if (SESSION_EXPIRED_PATTERN.test(raw)) {
    return 'Your Telegram session expired. Sign in again in Settings.';
  }
  if (PERMISSION_PATTERN.test(raw)) {
    return 'You do not have permission to post or delete in this channel.';
  }
  if (MESSAGE_GONE_PATTERN.test(raw)) {
    return 'This item was already removed from the Telegram channel.';
  }
  if (FILE_EXPIRED_PATTERN.test(raw)) {
    return 'Telegram link expired. Pull down to refresh and try again.';
  }
  if (UPLOAD_INTERRUPTED_PATTERN.test(raw)) {
    return 'The upload was interrupted. Please try again.';
  }
  if (NETWORK_PATTERN.test(raw)) {
    return 'Could not reach Telegram. Check your internet connection and try again.';
  }
  if (RAW_RPC_PATTERN.test(raw)) {
    return fallback;
  }

  // Strip a leading numeric status code if an unexpected message has e.g. "400 Something went wrong".
  const cleaned = raw.replace(/^\d{3}\s+(?=[A-Z_]+\b)/, '').trim();
  if (!cleaned || RAW_RPC_PATTERN.test(cleaned)) return fallback;
  return cleaned;
}
