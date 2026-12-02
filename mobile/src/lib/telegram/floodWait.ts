/**
 * Telegram rate limits (`FLOOD_WAIT_<seconds>`) must never be swallowed as a
 * silent multi-minute sleep: the login screen would just look frozen.
 */

export const floodWaitSeconds = (error: unknown): number | null => {
  const message = error instanceof Error ? error.message : String(error);
  const match = /FLOOD_WAIT_(\d+)/i.exec(message);
  if (!match) return null;
  const seconds = Number(match[1] ?? 0);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
};

/** A short, human message for the login UI, or `null` when not rate-limited. */
export const describeFloodWait = (error: unknown): string | null => {
  const seconds = floodWaitSeconds(error);
  if (seconds === null) return null;
  if (seconds < 60) {
    return `Telegram asked us to wait ${seconds} second${seconds === 1 ? '' : 's'}. Try again then.`;
  }
  const minutes = Math.ceil(seconds / 60);
  return `Telegram asked us to wait ${minutes} minute${minutes === 1 ? '' : 's'}. Try again then.`;
};
