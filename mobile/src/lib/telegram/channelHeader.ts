/**
 * A channel header is a public message holding the channel's vault salt and
 * verifier, so any device signing into the same account can derive the key.
 */
import { CHANNEL_HEADER_PREFIX } from './captions';
import { fromBase64Url, toBase64Url, utf8ToBytes } from '../encoding';

export interface ChannelHeader {
  readonly v: 1;
  readonly saltB64: string;
  readonly verifierB64: string;
  readonly recovery?: unknown;
  readonly passphraseWrap?: unknown;
}

export const CHANNEL_HEADER_WARNING =
  '🔐 PicPocket Vault Key — DO NOT DELETE\n' +
  'This is your PicPocket photo-unlock key. Deleting it may prevent older encrypted photos from opening.';

export const CHANNEL_DESCRIPTION_WARNING =
  '🔐 PicPocket Vault Key — DO NOT DELETE. Needed to unlock your encrypted photos.';

export const SAVED_HEADER_WARNING =
  '⚠️ PicPocket Backup Key — DO NOT DELETE THIS MESSAGE\n\n' +
  'PicPocket uses this message to recognize your vault when you reinstall the app or sign in on a new phone.\n' +
  '• Your photos stay 100% private — nobody can open them without your passphrase or 24 recovery words.\n' +
  '• If you delete this message and also delete your channels, a new phone will ask to set up a new vault.';

const CHANNEL_DESCRIPTION_SHORT_WARNING = '🔐 DO NOT DELETE (PicPocket Key)';
const TELEGRAM_DESCRIPTION_MAX = 255;

const encodeHeaderToken = (header: ChannelHeader): string =>
  `${CHANNEL_HEADER_PREFIX}${toBase64Url(utf8ToBytes(JSON.stringify(header)))}`;

export const channelHeaderCaption = (header: ChannelHeader): string =>
  `${CHANNEL_HEADER_WARNING}\n\n${encodeHeaderToken(header)}`;

export const savedVaultHeaderCaption = (header: ChannelHeader): string =>
  `${SAVED_HEADER_WARNING}\n\n${encodeHeaderToken(header)}`;

/**
 * Telegram caps channel descriptions at 255 characters. If the full header
 * (with recovery / passphraseWrap) does not fit, store the compact core
 * (salt + verifier) so the channel still unlocks even if messages are deleted.
 */
export const channelDescriptionCaption = (header: ChannelHeader): string => {
  const fullToken = encodeHeaderToken(header);
  const fullWithWarning = `${CHANNEL_DESCRIPTION_WARNING}\n${fullToken}`;
  if (fullWithWarning.length <= TELEGRAM_DESCRIPTION_MAX) return fullWithWarning;

  const compactToken = encodeHeaderToken({
    v: 1,
    saltB64: header.saltB64,
    verifierB64: header.verifierB64,
  });
  const compactWithWarning = `${CHANNEL_DESCRIPTION_WARNING}\n${compactToken}`;
  if (compactWithWarning.length <= TELEGRAM_DESCRIPTION_MAX) return compactWithWarning;

  const shortWithWarning = `${CHANNEL_DESCRIPTION_SHORT_WARNING}\n${compactToken}`;
  if (shortWithWarning.length <= TELEGRAM_DESCRIPTION_MAX) return shortWithWarning;

  return compactToken.slice(0, TELEGRAM_DESCRIPTION_MAX);
};

export const parseChannelHeader = (
  caption: string | null | undefined,
): ChannelHeader | null => {
  if (typeof caption !== 'string') return null;
  const prefixIndex = caption.indexOf(CHANNEL_HEADER_PREFIX);
  if (prefixIndex === -1) return null;
  const match = /^[A-Za-z0-9_-]+/.exec(
    caption.slice(prefixIndex + CHANNEL_HEADER_PREFIX.length),
  );
  if (!match) return null;
  try {
    const parsed: unknown = JSON.parse(
      new TextDecoder().decode(fromBase64Url(match[0])),
    );
    if (typeof parsed !== 'object' || parsed === null) return null;
    const candidate = parsed as Record<string, unknown>;
    if (
      candidate.v !== 1 ||
      typeof candidate.saltB64 !== 'string' ||
      typeof candidate.verifierB64 !== 'string' ||
      !candidate.verifierB64.startsWith('TGP1V:') ||
      candidate.saltB64.length === 0
    ) {
      return null;
    }
    return {
      v: 1,
      saltB64: candidate.saltB64,
      verifierB64: candidate.verifierB64,
      ...(candidate.recovery !== undefined ? { recovery: candidate.recovery } : {}),
      ...(candidate.passphraseWrap !== undefined
        ? { passphraseWrap: candidate.passphraseWrap }
        : {}),
    };
  } catch {
    return null;
  }
};
