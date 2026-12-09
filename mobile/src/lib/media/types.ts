/**
 * Domain types for the photo gallery. The shapes match the web app byte for
 * byte, so a photo uploaded on one side opens on the other.
 */
import type { VaultMetadata } from '../crypto/vault';

export type MediaKind = 'photo' | 'video' | 'file';

export interface PackedSlice {
  readonly bundleMessageId: number;
  readonly byteOffset: number;
  readonly byteLength: number;
}

export interface PackedItemLocation extends PackedSlice {
  readonly bundleIndexMessageId: number;
}

export interface MediaItem {
  readonly id: string;
  readonly channelId: string;
  readonly channelTitle: string;
  readonly messageId: number;
  readonly thumbMessageId?: number;
  readonly kind: MediaKind;
  readonly source: 'vault' | 'direct';
  readonly takenAt: number;
  readonly fileName: string;
  readonly mimeType: string;
  readonly size: number;
  readonly duration?: number;
  readonly caption?: string;
  readonly thumbMime?: string;
  readonly hasThumb: boolean;
  readonly width: number;
  readonly height: number;
  readonly packed?: PackedItemLocation;
  readonly packedThumb?: PackedSlice;
  /** True for items only on this phone (not yet backed up to Telegram). */
  readonly localOnly?: boolean;
  readonly localUri?: string;
}

export interface MediaBundleEntry {
  readonly meta: VaultMetadata;
  readonly origin: PackedSlice;
  readonly thumb: PackedSlice | null;
}

export interface MediaBundleIndex {
  readonly v: 1;
  readonly bundleId: string;
  readonly channelId: string;
  readonly createdAt: number;
  readonly bundleMessageId: number;
  readonly entries: readonly MediaBundleEntry[];
}

const isSlice = (value: unknown): value is PackedSlice => {
  if (typeof value !== 'object' || value === null) return false;
  const slice = value as Record<string, unknown>;
  return (
    typeof slice.bundleMessageId === 'number' &&
    typeof slice.byteOffset === 'number' &&
    Number.isInteger(slice.byteOffset) &&
    slice.byteOffset >= 0 &&
    typeof slice.byteLength === 'number' &&
    Number.isInteger(slice.byteLength) &&
    slice.byteLength > 0
  );
};

const isEntry = (value: unknown): value is MediaBundleEntry => {
  if (typeof value !== 'object' || value === null) return false;
  const entry = value as Record<string, unknown>;
  const meta = entry.meta as Partial<VaultMetadata> | undefined;
  if (!meta || meta.v !== 1 || typeof meta.mid !== 'string' || typeof meta.name !== 'string') {
    return false;
  }
  if (!isSlice(entry.origin)) return false;
  return entry.thumb === null || isSlice(entry.thumb);
};

export const isMediaBundleIndex = (value: unknown): value is MediaBundleIndex => {
  if (typeof value !== 'object' || value === null) return false;
  const index = value as Record<string, unknown>;
  return (
    index.v === 1 &&
    typeof index.bundleId === 'string' &&
    typeof index.channelId === 'string' &&
    typeof index.createdAt === 'number' &&
    typeof index.bundleMessageId === 'number' &&
    Array.isArray(index.entries) &&
    index.entries.every(isEntry)
  );
};
