/**
 * A photo that has just been uploaded, turned into a grid item immediately.
 *
 * Waiting for the next channel fetch is what made the gallery feel like it
 * needed a refresh: the upload finished, but the grid only changed after a
 * round trip. This builds the same shape the timeline fetcher returns, with the
 * local file as its thumbnail, so the tile appears at the top at once.
 */
import { rememberLocalThumbnail } from './files';
import type { MediaItem } from './types';

export interface UploadedFacts {
  readonly messageId: number;
  readonly thumbMessageId?: number;
  readonly name: string;
  readonly mime: string;
  readonly kind: 'photo' | 'video' | 'file';
  readonly size: number;
  readonly width?: number;
  readonly height?: number;
  readonly duration?: number;
  readonly takenAt: number;
  readonly hasThumb: boolean;
  readonly source: 'vault' | 'direct';
  readonly localUri: string;
}

export function optimisticMediaItem(
  channel: { readonly id: string; readonly title: string },
  facts: UploadedFacts,
): MediaItem {
  const item: MediaItem = {
    // Same shape as the timeline fetcher, so the server copy replaces it cleanly.
    id: `${channel.id}:${facts.messageId}`,
    channelId: channel.id,
    channelTitle: channel.title,
    messageId: facts.messageId,
    ...(facts.thumbMessageId !== undefined ? { thumbMessageId: facts.thumbMessageId } : {}),
    kind: facts.kind,
    source: facts.source,
    takenAt: facts.takenAt,
    fileName: facts.name,
    mimeType: facts.mime,
    size: facts.size,
    hasThumb: facts.hasThumb,
    width: facts.width ?? 0,
    height: facts.height ?? 0,
    ...(facts.duration !== undefined ? { duration: facts.duration } : {}),
  };
  if (facts.hasThumb) rememberLocalThumbnail(item, facts.localUri);
  return item;
}
