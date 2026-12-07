/**
 * Upload pacing profiles.
 *
 * Telegram throttles a user account that posts too fast, so every MTProto
 * write waits for a gap before the next one may start. A long gap keeps the
 * account far away from spam heuristics; a short one finishes a large batch
 * much sooner and leans on the automatic `FLOOD_WAIT_n` pause instead.
 *
 * `safe` is the default and matches the documented 6–12 s spacing.
 */
export type UploadPacing = 'safe' | 'balanced' | 'fast';

export interface PacingGaps {
  readonly baseMs: number;
  readonly jitterMs: number;
}

export const PACING_PROFILES: Record<UploadPacing, PacingGaps> = {
  safe: { baseMs: 6000, jitterMs: 6000 },
  balanced: { baseMs: 2500, jitterMs: 2000 },
  fast: { baseMs: 800, jitterMs: 1200 },
};

export const DEFAULT_PACING: UploadPacing = 'safe';

const PACING_KEY = 'vaultphotos.uploadPacing';

const isPacing = (value: unknown): value is UploadPacing =>
  value === 'safe' || value === 'balanced' || value === 'fast';

function readStoredPacing(): UploadPacing {
  try {
    const stored = localStorage.getItem(PACING_KEY);
    return isPacing(stored) ? stored : DEFAULT_PACING;
  } catch {
    return DEFAULT_PACING;
  }
}

let current: UploadPacing = readStoredPacing();

export const getUploadPacing = (): UploadPacing => current;

export function setUploadPacing(pacing: UploadPacing): void {
  current = pacing;
  try {
    localStorage.setItem(PACING_KEY, pacing);
  } catch {
    // Preference persistence is optional.
  }
}

/** Milliseconds a write must wait before the next one may start. */
export function writeGapMs(): number {
  const gaps = PACING_PROFILES[current];
  return gaps.baseMs + Math.random() * gaps.jitterMs;
}
