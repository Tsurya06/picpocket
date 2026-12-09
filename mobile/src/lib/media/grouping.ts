/**
 * Month → day grouping and a justified row layout, ported from the web
 * PhotoGrid so the phone shows the same "March 2026 / Today" sections with
 * photos keeping their real aspect ratio.
 */
import type { MediaItem } from './types';

export interface DayGroup {
  readonly key: string;
  /** Formatted only when the row is actually rendered — never up front. */
  readonly takenAt: number;
  readonly items: readonly MediaItem[];
}

export interface MonthGroup {
  readonly key: string;
  readonly takenAt: number;
  readonly count: number;
  readonly days: readonly DayGroup[];
}

export const GALLERY_GAP = 2;
export const MONTH_ROW = 56;
export const DAY_ROW = 38;
const MIN_ASPECT = 0.5;
const MAX_ASPECT = 2.5;

const dayKey = (timestamp: number): string => {
  const date = new Date(timestamp);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
    date.getDate(),
  ).padStart(2, '0')}`;
};

const monthKey = (timestamp: number): string => {
  const date = new Date(timestamp);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
};

const startOfDay = (timestamp: number): number => {
  const date = new Date(timestamp);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
};

/*
 * `toLocaleDateString` goes through ICU and is one of the slowest calls on
 * Hermes (a few milliseconds each). Grouping a long timeline asks for one
 * label per day, so every filter change used to re-render hundreds of them and
 * stall the JS thread. The formatted strings are cached per day instead, and
 * the cache is dropped when the calendar day (and therefore "Today") changes.
 */
const dayLabelCache = new Map<number, string>();
const monthLabelCache = new Map<string, string>();
let labelCacheDay = -1;

const refreshLabelCache = (): void => {
  const today = startOfDay(Date.now());
  if (today !== labelCacheDay) {
    labelCacheDay = today;
    dayLabelCache.clear();
  }
  if (monthLabelCache.size > 240) monthLabelCache.clear();
};

/** "Today", "Yesterday", then a weekday label. */
export const humanDayLabel = (timestamp: number): string => {
  refreshLabelCache();
  const day = startOfDay(timestamp);
  const known = dayLabelCache.get(day);
  if (known !== undefined) return known;

  const today = labelCacheDay;
  const label =
    day === today
      ? 'Today'
      : day === today - 86_400_000
        ? 'Yesterday'
        : new Date(timestamp).toLocaleDateString(undefined, {
            weekday: 'short',
            month: 'short',
            day: 'numeric',
          });
  dayLabelCache.set(day, label);
  return label;
};

export const monthLabel = (timestamp: number): string => {
  refreshLabelCache();
  const key = monthKey(timestamp);
  const known = monthLabelCache.get(key);
  if (known !== undefined) return known;
  const label = new Date(timestamp).toLocaleDateString(undefined, {
    month: 'long',
    year: 'numeric',
  });
  monthLabelCache.set(key, label);
  return label;
};

export function groupTimeline(items: readonly MediaItem[]): MonthGroup[] {
  const months = new Map<string, Map<string, MediaItem[]>>();
  for (const item of items) {
    const month = monthKey(item.takenAt);
    const day = dayKey(item.takenAt);
    let days = months.get(month);
    if (!days) {
      days = new Map();
      months.set(month, days);
    }
    const bucket = days.get(day);
    if (bucket) bucket.push(item);
    else days.set(day, [item]);
  }

  const groups: MonthGroup[] = [];
  for (const [key, days] of months) {
    const dayGroups: DayGroup[] = [];
    let count = 0;
    for (const [day, dayItems] of days) {
      count += dayItems.length;
      dayGroups.push({
        key: day,
        takenAt: dayItems[0]?.takenAt ?? Date.now(),
        items: dayItems,
      });
    }
    const first = dayGroups[0]?.items[0];
    groups.push({
      key,
      takenAt: first?.takenAt ?? Date.now(),
      count,
      days: dayGroups,
    });
  }
  return groups;
}

export interface TileBox {
  readonly item: MediaItem;
  readonly width: number;
}

export type GalleryRow =
  | { readonly kind: 'month'; readonly key: string; readonly takenAt: number; readonly count: number }
  | { readonly kind: 'day'; readonly key: string; readonly takenAt: number }
  | {
      readonly kind: 'items';
      readonly key: string;
      readonly height: number;
      readonly boxes: readonly TileBox[];
    };

const aspectRatioOf = (item: MediaItem): number => {
  if (item.width > 0 && item.height > 0) {
    const ratio = item.width / item.height;
    if (Number.isFinite(ratio) && ratio > 0) {
      return Math.min(MAX_ASPECT, Math.max(MIN_ASPECT, ratio));
    }
  }
  return 1;
};

/** The pinch zoom scales this: bigger tiles mean fewer per row. */
const baseRowHeightFor = (containerWidth: number): number => {
  if (containerWidth < 520) return 132;
  if (containerWidth < 900) return 170;
  return 210;
};

const targetRowHeightFor = (containerWidth: number, scale: number): number =>
  Math.round(baseRowHeightFor(containerWidth) * scale);

const finalizeRow = (
  pending: readonly { item: MediaItem; aspect: number }[],
  containerWidth: number,
  targetHeight: number,
  isLastRow: boolean,
): { height: number; boxes: TileBox[] } => {
  const available = Math.max(1, containerWidth - GALLERY_GAP * (pending.length - 1));
  const sumAspect = pending.reduce((sum, entry) => sum + entry.aspect, 0);
  const justified = available / sumAspect;
  const shouldJustify = !isLastRow || justified <= targetHeight * 1.25;
  const maxAllowed = Math.min(targetHeight * 1.6, containerWidth * 0.85);
  const raw = shouldJustify ? Math.min(justified, maxAllowed) : targetHeight;
  const height = Math.max(80, Math.round(raw));

  if (!shouldJustify) {
    return {
      height,
      boxes: pending.map((entry) => ({
        item: entry.item,
        width: Math.max(48, Math.round(entry.aspect * height)),
      })),
    };
  }

  /*
   * Integer widths that add up to `available` exactly: rounding each tile on
   * its own left the last one short (or too wide after the 48px minimum) and
   * the right edge drifted from row to row.
   */
  const exact = pending.map((entry) => entry.aspect * (available / sumAspect));
  const widths = exact.map((width) => Math.max(48, Math.floor(width)));
  let remainder = available - widths.reduce((sum, width) => sum + width, 0);

  if (remainder > 0) {
    const order = exact
      .map((width, index) => ({ index, fraction: width - Math.floor(width) }))
      .sort((left, right) => right.fraction - left.fraction);
    for (let step = 0; remainder > 0 && order.length > 0; step += 1) {
      const target = order[step % order.length];
      if (target) widths[target.index] = (widths[target.index] ?? 0) + 1;
      remainder -= 1;
    }
  }

  while (remainder < 0) {
    let widest = -1;
    for (let index = 0; index < widths.length; index += 1) {
      const width = widths[index] ?? 0;
      if (width > 48 && (widest === -1 || width > (widths[widest] ?? 0))) widest = index;
    }
    if (widest === -1) break;
    widths[widest] = (widths[widest] ?? 0) - 1;
    remainder += 1;
  }

  const boxes = pending.map((entry, index) => ({
    item: entry.item,
    width: widths[index] ?? 48,
  }));
  return { height, boxes };
};

export function buildRows(
  groups: readonly MonthGroup[],
  containerWidth: number,
  /** Pinch zoom: 1 is the default tile size, 0.5 is twice as many per row. */
  heightScale = 1,
): GalleryRow[] {
  const width = containerWidth > 0 ? containerWidth : 340;
  const targetHeight = targetRowHeightFor(width, heightScale);
  const rows: GalleryRow[] = [];

  for (const month of groups) {
    rows.push({
      kind: 'month',
      key: `month:${month.key}`,
      takenAt: month.takenAt,
      count: month.count,
    });

    for (const day of month.days) {
      rows.push({ kind: 'day', key: `day:${day.key}`, takenAt: day.takenAt });

      let pending: { item: MediaItem; aspect: number }[] = [];
      let sumAspect = 0;
      let rowStart = 0;

      for (let index = 0; index < day.items.length; index += 1) {
        const item = day.items[index];
        if (!item) continue;
        const aspect = aspectRatioOf(item);

        if (pending.length === 0) {
          pending.push({ item, aspect });
          sumAspect = aspect;
          rowStart = index;
          continue;
        }

        const without = Math.max(1, width - GALLERY_GAP * (pending.length - 1)) / sumAspect;
        const withItem =
          Math.max(1, width - GALLERY_GAP * pending.length) / (sumAspect + aspect);

        if (
          without > targetHeight * 1.45 ||
          Math.abs(withItem - targetHeight) <= Math.abs(without - targetHeight)
        ) {
          pending.push({ item, aspect });
          sumAspect += aspect;
          if (withItem <= targetHeight) {
            const row = finalizeRow(pending, width, targetHeight, false);
            rows.push({
              kind: 'items',
              key: `row:${day.key}:${rowStart}`,
              height: row.height,
              boxes: row.boxes,
            });
            pending = [];
            sumAspect = 0;
          }
        } else {
          const row = finalizeRow(pending, width, targetHeight, false);
          rows.push({
            kind: 'items',
            key: `row:${day.key}:${rowStart}`,
            height: row.height,
            boxes: row.boxes,
          });
          pending = [{ item, aspect }];
          sumAspect = aspect;
          rowStart = index;
        }
      }

      if (pending.length > 0) {
        const row = finalizeRow(pending, width, targetHeight, true);
        rows.push({
          kind: 'items',
          key: `row:${day.key}:${rowStart}`,
          height: row.height,
          boxes: row.boxes,
        });
      }
    }
  }
  return rows;
}

export const rowHeight = (row: GalleryRow | undefined): number => {
  if (!row) return 160 + GALLERY_GAP;
  if (row.kind === 'month') return MONTH_ROW;
  if (row.kind === 'day') return DAY_ROW;
  return row.height + GALLERY_GAP;
};
