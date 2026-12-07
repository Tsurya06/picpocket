/**
 * When the next folder upload should happen. Pure math so both the app and the
 * background task agree, and so it can be tested without a phone.
 */
import { normalizeSyncTime } from '../schedule';

export type FolderSchedule = 'daily' | 'weekly';

export interface FolderScheduleState {
  readonly autoSync: boolean;
  readonly paused?: boolean;
  readonly schedule: FolderSchedule;
  /** 0 = Sunday … 6 = Saturday, only used by the weekly schedule. */
  readonly weekday: number;
  readonly time: string;
  readonly lastSyncAt: number | null;
  /** When automatic sync was switched on; older slots are not caught up. */
  readonly autoSyncSince?: number | null;
}

const DAY_MS = 24 * 60 * 60 * 1000;

const atTime = (day: Date, time: string): Date => {
  const [hour, minute] = normalizeSyncTime(time).split(':').map(Number);
  const next = new Date(day);
  next.setHours(hour ?? 0, minute ?? 0, 0, 0);
  return next;
};

/** The most recent moment the schedule asked for (today's or the period before). */
export function lastScheduledAt(
  schedule: FolderSchedule,
  weekday: number,
  time: string,
  now = Date.now(),
): number {
  const today = atTime(new Date(now), time);
  if (today.getTime() > now) today.setDate(today.getDate() - 1);
  if (schedule === 'daily') return today.getTime();

  const target = Math.min(6, Math.max(0, Math.round(weekday)));
  const back = (today.getDay() - target + 7) % 7;
  today.setDate(today.getDate() - back);
  return today.getTime();
}

/** The next moment the schedule will ask for, used for the "next run" label. */
export function nextScheduledAt(
  schedule: FolderSchedule,
  weekday: number,
  time: string,
  now = Date.now(),
): number {
  const previous = lastScheduledAt(schedule, weekday, time, now);
  if (previous > now) return previous;
  return previous + (schedule === 'daily' ? DAY_MS : 7 * DAY_MS);
}

export function isFolderSyncDue(state: FolderScheduleState, now = Date.now()): boolean {
  if (!state.autoSync || state.paused) return false;
  const scheduled = lastScheduledAt(state.schedule, state.weekday, state.time, now);
  if (now < scheduled) return false;
  if (scheduled < (state.autoSyncSince ?? 0)) return false;
  return (state.lastSyncAt ?? 0) < scheduled;
}
