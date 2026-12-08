/**
 * Extracts a photo/video's original capture timestamp from JPEG EXIF tags
 * (`DateTimeOriginal`, `DateTimeDigitized`, `DateTime`) or common camera /
 * screenshot filenames, before metadata is stripped for privacy.
 */

const parseExifTimestamp = (raw: string): number | null => {
  const match = /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(raw.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (year < 1990 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  const ms = new Date(year, month - 1, day, hour, minute, second).getTime();
  return Number.isFinite(ms) && ms > 0 ? ms : null;
};

const readU16 = (bytes: Uint8Array, offset: number, littleEndian: boolean): number => {
  if (offset + 1 >= bytes.byteLength) return 0;
  return littleEndian
    ? (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8)
    : ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
};

const readU32 = (bytes: Uint8Array, offset: number, littleEndian: boolean): number => {
  if (offset + 3 >= bytes.byteLength) return 0;
  return littleEndian
    ? ((bytes[offset] ?? 0) |
        ((bytes[offset + 1] ?? 0) << 8) |
        ((bytes[offset + 2] ?? 0) << 16) |
        ((bytes[offset + 3] ?? 0) << 24)) >>>
        0
    : (((bytes[offset] ?? 0) << 24) |
        ((bytes[offset + 1] ?? 0) << 16) |
        ((bytes[offset + 2] ?? 0) << 8) |
        (bytes[offset + 3] ?? 0)) >>>
        0;
};

const readAscii = (bytes: Uint8Array, offset: number, count: number): string => {
  if (offset < 0 || count <= 0 || offset + count > bytes.byteLength) return '';
  let out = '';
  for (let i = 0; i < count; i += 1) {
    const code = bytes[offset + i] ?? 0;
    if (code === 0) break;
    out += String.fromCharCode(code);
  }
  return out;
};

const readIfdDates = (
  bytes: Uint8Array,
  tiffStart: number,
  ifdOffset: number,
  littleEndian: boolean,
): { dateTime?: number; dateTimeOriginal?: number; dateTimeDigitized?: number; exifIfdOffset?: number } => {
  const abs = tiffStart + ifdOffset;
  if (abs + 2 > bytes.byteLength) return {};
  const count = readU16(bytes, abs, littleEndian);
  const out: {
    dateTime?: number;
    dateTimeOriginal?: number;
    dateTimeDigitized?: number;
    exifIfdOffset?: number;
  } = {};

  for (let i = 0; i < count; i += 1) {
    const entry = abs + 2 + i * 12;
    if (entry + 12 > bytes.byteLength) break;
    const tag = readU16(bytes, entry, littleEndian);
    const type = readU16(bytes, entry + 2, littleEndian);
    const valCount = readU32(bytes, entry + 4, littleEndian);

    if (tag === 0x8769 && (type === 4 || type === 3) && valCount === 1) {
      out.exifIfdOffset = readU32(bytes, entry + 8, littleEndian);
      continue;
    }

    if (type === 2 && valCount >= 19 && valCount <= 64 && (tag === 0x0132 || tag === 0x9003 || tag === 0x9004)) {
      const valueOffset = tiffStart + readU32(bytes, entry + 8, littleEndian);
      const parsed = parseExifTimestamp(readAscii(bytes, valueOffset, valCount));
      if (parsed !== null) {
        if (tag === 0x9003) out.dateTimeOriginal = parsed;
        else if (tag === 0x9004) out.dateTimeDigitized = parsed;
        else out.dateTime = parsed;
      }
    }
  }
  return out;
};

/** Reads JPEG EXIF capture time (`DateTimeOriginal` > `DateTimeDigitized` > `DateTime`). */
export function extractExifTakenAt(bytes: Uint8Array): number | null {
  if (bytes.byteLength < 12 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 4 < bytes.byteLength) {
    if (bytes[offset] !== 0xff) return null;
    const marker = bytes[offset + 1] ?? 0;
    if (marker === 0xda || marker === 0xd9) break;
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    const segLen = ((bytes[offset + 2] ?? 0) << 8) | (bytes[offset + 3] ?? 0);
    if (segLen < 2 || offset + 2 + segLen > bytes.byteLength) break;

    if (
      marker === 0xe1 &&
      segLen >= 16 &&
      readAscii(bytes, offset + 4, 4) === 'Exif' &&
      bytes[offset + 8] === 0 &&
      bytes[offset + 9] === 0
    ) {
      const tiffStart = offset + 10;
      const endianMark = readAscii(bytes, tiffStart, 2);
      const littleEndian = endianMark === 'II';
      if (!littleEndian && endianMark !== 'MM') return null;
      const ifd0Offset = readU32(bytes, tiffStart + 4, littleEndian);
      const ifd0 = readIfdDates(bytes, tiffStart, ifd0Offset, littleEndian);
      if (ifd0.exifIfdOffset !== undefined) {
        const exifIfd = readIfdDates(bytes, tiffStart, ifd0.exifIfdOffset, littleEndian);
        if (exifIfd.dateTimeOriginal !== undefined) return exifIfd.dateTimeOriginal;
        if (exifIfd.dateTimeDigitized !== undefined) return exifIfd.dateTimeDigitized;
      }
      if (ifd0.dateTimeOriginal !== undefined) return ifd0.dateTimeOriginal;
      if (ifd0.dateTimeDigitized !== undefined) return ifd0.dateTimeDigitized;
      if (ifd0.dateTime !== undefined) return ifd0.dateTime;
      return null;
    }
    offset += 2 + segLen;
  }
  return null;
}

/** Fallback for XMP `CreateDate` / `DateTimeOriginal` ISO timestamps embedded in bytes. */
const extractXmpTakenAt = (bytes: Uint8Array): number | null => {
  const limit = Math.min(bytes.byteLength, 64 * 1024);
  if (limit < 32) return null;
  let text = '';
  for (let i = 0; i < limit; i += 1) {
    const c = bytes[i] ?? 0;
    text += c >= 32 && c <= 126 ? String.fromCharCode(c) : ' ';
  }
  const match =
    /(?:DateTimeOriginal|CreateDate|DateCreated)[=>"\s:]+(20\d{2}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})/.exec(
      text,
    );
  if (!match?.[1]) return null;
  const ms = Date.parse(match[1]);
  return Number.isFinite(ms) && ms > 0 ? ms : null;
};

/** Fallback for MP4/MOV `mvhd` box creation_time (seconds since 1904-01-01). */
const extractMp4TakenAt = (bytes: Uint8Array): number | null => {
  const limit = Math.min(bytes.byteLength, 64 * 1024);
  const MAC_EPOCH_OFFSET_SEC = 2_082_844_800;
  for (let i = 4; i + 20 < limit; i += 1) {
    if (
      bytes[i] === 0x6d && // m
      bytes[i + 1] === 0x76 && // v
      bytes[i + 2] === 0x68 && // h
      bytes[i + 3] === 0x64 // d
    ) {
      const version = bytes[i + 4] ?? 0;
      let secsSince1904 = 0;
      if (version === 0 && i + 12 <= limit) {
        secsSince1904 = readU32(bytes, i + 8, false);
      } else if (version === 1 && i + 16 <= limit) {
        const hi = readU32(bytes, i + 8, false);
        const lo = readU32(bytes, i + 12, false);
        secsSince1904 = hi * 4_294_967_296 + lo;
      } else {
        continue;
      }
      const unixMs = (secsSince1904 - MAC_EPOCH_OFFSET_SEC) * 1000;
      if (unixMs >= 946_684_800_000 && unixMs <= Date.now() + 86_400_000) {
        return unixMs;
      }
    }
  }
  return null;
};

/** Fallback for screenshots, WhatsApp media, and camera/Unix-epoch filenames. */
export function extractFilenameTakenAt(fileName: string): number | null {
  const full =
    /(?:^|[^0-9])(20\d{2})[-_]?([01]\d)[-_]?([0-3]\d)[-_ T]?([0-2]\d)[-_:]?([0-5]\d)[-_:]?([0-5]\d)(?:[^0-9]|$)/.exec(
      fileName,
    );
  if (full) {
    const ms = new Date(
      Number(full[1]),
      Number(full[2]) - 1,
      Number(full[3]),
      Number(full[4]),
      Number(full[5]),
      Number(full[6]),
    ).getTime();
    if (Number.isFinite(ms) && ms > 0 && ms <= Date.now() + 86_400_000) return ms;
  }
  const dateOnly = /(?:^|[^0-9])(20\d{2})[-_]?([01]\d)[-_]?([0-3]\d)(?:[^0-9]|$)/.exec(fileName);
  if (dateOnly) {
    const month = Number(dateOnly[2]);
    const day = Number(dateOnly[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      const ms = new Date(Number(dateOnly[1]), month - 1, day, 12, 0, 0).getTime();
      if (Number.isFinite(ms) && ms > 0 && ms <= Date.now() + 86_400_000) return ms;
    }
  }
  // 13-digit millisecond Unix timestamp (2010–2039, e.g. 1731580000000.jpg)
  const unixMs = /(?:^|[^0-9])(1[2-9]\d{11})(?:[^0-9]|$)/.exec(fileName);
  if (unixMs?.[1]) {
    const ms = Number(unixMs[1]);
    if (ms >= 1_262_304_000_000 && ms <= Date.now() + 86_400_000) return ms;
  }
  // 10-digit second Unix timestamp (2010–2039, e.g. 1731580000.jpg)
  const unixSec = /(?:^|[^0-9])(1[2-9]\d{8})(?:[^0-9]|$)/.exec(fileName);
  if (unixSec?.[1]) {
    const ms = Number(unixSec[1]) * 1000;
    if (ms >= 1_262_304_000_000 && ms <= Date.now() + 86_400_000) return ms;
  }
  return null;
}

/** Resolves the best capture timestamp before any metadata stripping. */
export function resolveMediaTakenAt(options: {
  readonly bytes: Uint8Array;
  readonly fileName: string;
  readonly exif?: Record<string, unknown> | null;
  readonly modifiedAt?: number | null;
}): number {
  const fromJpeg = extractExifTakenAt(options.bytes);
  if (fromJpeg !== null) return fromJpeg;

  const fromXmp = extractXmpTakenAt(options.bytes);
  if (fromXmp !== null) return fromXmp;

  const fromMp4 = extractMp4TakenAt(options.bytes);
  if (fromMp4 !== null) return fromMp4;

  const exifObj = options.exif;
  if (exifObj) {
    for (const key of ['DateTimeOriginal', 'DateTimeDigitized', 'DateTime']) {
      const val = exifObj[key];
      if (typeof val === 'string') {
        const parsed = parseExifTimestamp(val);
        if (parsed !== null) return parsed;
      }
    }
  }

  const fromName = extractFilenameTakenAt(options.fileName);
  if (fromName !== null) return fromName;

  if (
    typeof options.modifiedAt === 'number' &&
    Number.isFinite(options.modifiedAt) &&
    options.modifiedAt > 0
  ) {
    return options.modifiedAt;
  }

  return Date.now();
}
