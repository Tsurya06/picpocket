/** Which kind a file in a synced folder is, and the mime Telegram should see. */

export type FolderFileKind = 'photo' | 'video' | 'file';

const PHOTO_EXTENSIONS = new Set([
  'jpg',
  'jpeg',
  'png',
  'webp',
  'gif',
  'bmp',
  'heic',
  'heif',
  'dng',
  'tif',
  'tiff',
  'avif',
]);

const VIDEO_EXTENSIONS = new Set([
  'mp4',
  'mov',
  'm4v',
  'mkv',
  'webm',
  '3gp',
  'avi',
  'wmv',
  'flv',
  'ts',
  'm2ts',
]);

const MIME_BY_EXTENSION: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
  heic: 'image/heic',
  heif: 'image/heif',
  dng: 'image/x-adobe-dng',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  avif: 'image/avif',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  m4v: 'video/x-m4v',
  mkv: 'video/x-matroska',
  webm: 'video/webm',
  '3gp': 'video/3gpp',
  avi: 'video/x-msvideo',
  wmv: 'video/x-ms-wmv',
  flv: 'video/x-flv',
  ts: 'video/mp2t',
  m2ts: 'video/mp2t',
  pdf: 'application/pdf',
  txt: 'text/plain',
  csv: 'text/csv',
  json: 'application/json',
  zip: 'application/zip',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

export const extensionOf = (name: string): string => {
  const dot = name.lastIndexOf('.');
  return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toLowerCase() : '';
};

export const kindForFile = (name: string): FolderFileKind => {
  const extension = extensionOf(name);
  if (PHOTO_EXTENSIONS.has(extension)) return 'photo';
  if (VIDEO_EXTENSIONS.has(extension)) return 'video';
  return 'file';
};

export const mimeForFile = (name: string, kind: FolderFileKind): string => {
  const known = MIME_BY_EXTENSION[extensionOf(name)];
  if (known) return known;
  if (kind === 'photo') return 'image/jpeg';
  if (kind === 'video') return 'video/mp4';
  return 'application/octet-stream';
};

/** Thumbnails, caches and Android's own bookkeeping files are never uploaded. */
export const shouldSkipName = (name: string): boolean =>
  name.startsWith('.') ||
  /^(thumbs\.db|desktop\.ini)$/i.test(name) ||
  /\.(tmp|part|nomedia|log)$/i.test(name);
