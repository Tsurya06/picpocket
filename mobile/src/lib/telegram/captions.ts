/** Caption conventions shared with the web app. */
export const META_CAPTION_PREFIX = 'TGP1M:';
export const META_SEALED_CAPTION_PREFIX = 'TGP2M:';
export const THUMB_CAPTION_PREFIX = 'TGP1T:';
export const BACKUP_CHUNK_PREFIX = 'WAB1C:';
export const BACKUP_MANIFEST_PREFIX = 'WAB1M:';
export const CHANNEL_HEADER_PREFIX = 'TGP1H:';

export const isMetaCaption = (caption: string | null | undefined): boolean =>
  typeof caption === 'string' &&
  (caption.startsWith(META_CAPTION_PREFIX) || caption.startsWith(META_SEALED_CAPTION_PREFIX));

export const isBackupCaption = (caption: string | null | undefined): boolean =>
  typeof caption === 'string' &&
  (caption.startsWith(BACKUP_CHUNK_PREFIX) || caption.startsWith(BACKUP_MANIFEST_PREFIX));

export const isBackupManifestCaption = (caption: string | null | undefined): boolean =>
  typeof caption === 'string' && caption.startsWith(BACKUP_MANIFEST_PREFIX);

export const backupChunkCaption = (backupId: string, index: number, total: number): string =>
  `${BACKUP_CHUNK_PREFIX}${backupId}:${index}:${total}`;

export const backupManifestCaption = (backupId: string): string =>
  `${BACKUP_MANIFEST_PREFIX}${backupId}`;

export const thumbCaptionFor = (mediaId: string): string => `${THUMB_CAPTION_PREFIX}${mediaId}`;

export const BUNDLE_DOC_PREFIX = 'TGB1C:';
export const BUNDLE_INDEX_PREFIX = 'TGB1B:';

export const bundleDocCaption = (bundleId: string): string => `${BUNDLE_DOC_PREFIX}${bundleId}`;
export const bundleIndexCaption = (bundleId: string): string => `${BUNDLE_INDEX_PREFIX}${bundleId}`;

export const isBundleCaption = (caption: string | null | undefined): boolean =>
  typeof caption === 'string' &&
  (caption.startsWith(BUNDLE_DOC_PREFIX) || caption.startsWith(BUNDLE_INDEX_PREFIX));

export const parseBundleIndexCaption = (
  caption: string | null | undefined,
): { bundleId: string } | null => {
  if (typeof caption !== 'string' || !caption.startsWith(BUNDLE_INDEX_PREFIX)) return null;
  const bundleId = caption.slice(BUNDLE_INDEX_PREFIX.length).trim();
  return bundleId.length > 0 ? { bundleId } : null;
};

export const parseThumbCaption = (caption: string | null | undefined): string | null => {
  if (typeof caption !== 'string' || !caption.startsWith(THUMB_CAPTION_PREFIX)) return null;
  const id = caption.slice(THUMB_CAPTION_PREFIX.length).trim();
  return id.length > 0 ? id : null;
};
