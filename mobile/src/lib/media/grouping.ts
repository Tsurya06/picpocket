/**
 * Month → day grouping and a justified row layout, ported from the web
 * PhotoGrid so the phone shows the same "March 2026 / Today" sections with
 * photos keeping their real aspect ratio.
 */
import type { MediaItem } from './types';

export interface DayGroup {
  readonly key: string;
  readonly label: string;
  readonly items: readonly MediaItem[];
}

export interface MonthGroup {
  readonly key: string;
  readonly label: string;
  readonly count: number;
  readonly days: readonly DayGroup[];
}

export const GALLERY_GAP = 4;
const MONTH_ROW = 56;
const DAY_ROW = 34;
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

/** "Today", "Yesterday", then a weekday label. */
export const humanDayLabel = (timestamp: number): string => {
  const today = startOfDay(Date.now());
  const day = startOfDay(timestamp);
  if (day === today) return 'Today';
  if (day === today - 86_400_000) return 'Yesterday';
  return new Date(timestamp).toLocaleDateString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
};

export const monthLabel = (timestamp: number): string =>
  new Date(timestamp).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });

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
        label: humanDayLabel(dayItems[0]?.takenAt ?? Date.now()),
        items: dayItems,
      });
    }
    const first = dayGroups[0]?.items[0];
    groups.push({
      key,
      label: monthLabel(first?.takenAt ?? Date.now()),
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
  | { readonly kind: 'month'; readonly key: string; readonly label: string; readonly count: number }
  | { readonly kind: 'day'; readonly key: string; readonly label: string }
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

const targetRowHeightFor = (containerWidth: number): number => {
  if (containerWidth < 520) return 132;
  if (containerWidth < 900) return 170;
  return 210;
};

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

  let used = 0;
  const boxes = pending.map((entry, index) => {
    if (index === pending.length - 1) {
      return { item: entry.item, width: Math.max(48, available - used) };
    }
    const width = Math.max(48, Math.round(entry.aspect * raw));
    used += width;
    return { item: entry.item, width };
  });
  return { height, boxes };
};

export function buildRows(
  groups: readonly MonthGroup[],
  containerWidth: number,
): GalleryRow[] {
  const width = containerWidth > 0 ? containerWidth : 340;
  const targetHeight = targetRowHeightFor(width);
  const rows: GalleryRow[] = [];

  for (const month of groups) {
    rows.push({
      kind: 'month',
      key: `month:${month.key}`,
      label: month.label,
      count: month.count,
    });

    for (const day of month.days) {
      rows.push({ kind: 'day', key: `day:${day.key}`, label: day.label });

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
