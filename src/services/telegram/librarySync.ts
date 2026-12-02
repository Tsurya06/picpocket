/**
 * Library sync for the vault's channel selection.
 *
 * Every device that signs into the same Telegram account publishes a tiny
 * settings message with the channels it shows:
 *
 *   TGP1L:<base64url JSON>
 *   { "v": 1, "updatedAt": 1700000000000, "channels": [{ "id": "...", "title": "..." }] }
 *
 * Reading it back means a photo uploaded from the browser shows up in the
 * mobile gallery after the next refresh, without touching any other state.
 * Only the newest settings message wins; an empty local selection is always
 * replaced by a remote one, so a fresh install adopts the existing library.
 */

export const LIBRARY_SYNC_PREFIX = 'TGP1L:';

export interface LibraryChannel {
  readonly id: string;
  readonly title: string;
}

export interface LibrarySettings {
  readonly v: 1;
  readonly updatedAt: number;
  readonly channels: readonly LibraryChannel[];
}

export interface LocalSelection {
  readonly ids: readonly string[];
  readonly updatedAt: number;
}

export type SelectionSource = 'local' | 'remote';

export interface ResolvedSelection {
  readonly ids: readonly string[];
  readonly updatedAt: number;
  readonly source: SelectionSource;
}

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

const toBase64Url = (bytes: Uint8Array): string => {
  let output = '';
  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index] ?? 0;
    const second = bytes[index + 1];
    const third = bytes[index + 2];
    output += ALPHABET[first >> 2] ?? '';
    output += ALPHABET[((first & 0x03) << 4) | ((second ?? 0) >> 4)] ?? '';
    if (second === undefined) break;
    output += ALPHABET[((second & 0x0f) << 2) | ((third ?? 0) >> 6)] ?? '';
    if (third === undefined) break;
    output += ALPHABET[third & 0x3f] ?? '';
  }
  return output;
};

const fromBase64Url = (value: string): Uint8Array => {
  const bytes: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const character of value) {
    const digit = ALPHABET.indexOf(character);
    if (digit < 0) continue;
    buffer = (buffer << 6) | digit;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }
  return new Uint8Array(bytes);
};

export const librarySyncCaption = (settings: LibrarySettings): string => {
  const encoded = new TextEncoder().encode(JSON.stringify(settings));
  return `${LIBRARY_SYNC_PREFIX}${toBase64Url(encoded)}`;
};

export const parseLibrarySettings = (caption: string | null | undefined): LibrarySettings | null => {
  if (typeof caption !== 'string' || !caption.startsWith(LIBRARY_SYNC_PREFIX)) return null;
  try {
    const parsed: unknown = JSON.parse(
      new TextDecoder().decode(fromBase64Url(caption.slice(LIBRARY_SYNC_PREFIX.length))),
    );
    if (typeof parsed !== 'object' || parsed === null) return null;
    const candidate = parsed as Record<string, unknown>;
    if (
      candidate.v !== 1 ||
      typeof candidate.updatedAt !== 'number' ||
      !Number.isFinite(candidate.updatedAt) ||
      !Array.isArray(candidate.channels)
    ) {
      return null;
    }
    const channels: LibraryChannel[] = [];
    for (const entry of candidate.channels) {
      if (typeof entry !== 'object' || entry === null) return null;
      const channel = entry as Record<string, unknown>;
      if (typeof channel.id !== 'string' || channel.id.length === 0) return null;
      channels.push({
        id: channel.id,
        title: typeof channel.title === 'string' ? channel.title : channel.id,
      });
    }
    return { v: 1, updatedAt: candidate.updatedAt, channels };
  } catch {
    return null;
  }
};

/**
 * Decides which selection a device should use. A remote list is adopted when
 * the local one is empty (fresh install) or was published more recently.
 * `ids` is empty only when the remote settings are empty too.
 */
export const resolveSelection = (
  local: LocalSelection,
  remote: LibrarySettings | null,
): ResolvedSelection => {
  const localIds = [...new Set(local.ids)];
  if (!remote || remote.channels.length === 0) {
    return { ids: localIds, updatedAt: local.updatedAt, source: 'local' };
  }
  const remoteIds = [...new Set(remote.channels.map((channel) => channel.id))];
  if (localIds.length === 0 || remote.updatedAt > local.updatedAt) {
    return { ids: remoteIds, updatedAt: remote.updatedAt, source: 'remote' };
  }
  return { ids: localIds, updatedAt: local.updatedAt, source: 'local' };
};

export const settingsForSelection = (
  ids: readonly string[],
  resolveTitle: (id: string) => string,
  updatedAt: number = Date.now(),
): LibrarySettings => ({
  v: 1,
  updatedAt,
  channels: [...new Set(ids)].map((id) => ({ id, title: resolveTitle(id) })),
});
