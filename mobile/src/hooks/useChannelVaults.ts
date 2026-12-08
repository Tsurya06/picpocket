/**
 * Per-channel vault keys, the same idea as the web `useChannelVaults`.
 *
 * The first device to open a channel publishes a `TGP1H:` header holding the
 * salt and verifier of the owner's vault. A channel sealed with a different
 * passphrase is marked locked instead of breaking the grid, and can be opened
 * for this session from the gallery banner.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getChannelKeyRow, getJsonSetting, putChannelKeyRow, setJsonSetting } from '../lib/db';
import type { PassphraseWrap, VaultRecovery } from '../lib/crypto/recovery';
import { vault } from '../lib/crypto/vault';
import { describeTelegramError } from '../lib/telegram/errors';
import { telegramService } from '../lib/telegram/service';

export type ChannelVaultState = 'checking' | 'ready' | 'locked';

export interface ChannelVaultApi {
  readonly states: ReadonlyMap<string, ChannelVaultState>;
  /** Channels whose header exists but needs another passphrase. */
  readonly lockedIds: readonly string[];
  /** False while the per-channel header scan is still running. */
  readonly settled: boolean;
  /** Bumped whenever a channel key becomes available, so the grid re-decodes. */
  readonly version: number;
  readonly error: string | null;
  readonly unlock: (channelId: string, passphrase: string) => Promise<boolean>;
  readonly recheck: () => void;
}

interface VaultProfile {
  readonly saltB64: string;
  readonly verifierB64: string;
  readonly recovery?: VaultRecovery;
  readonly passphraseWrap?: PassphraseWrap;
}

const describe = (failure: unknown): string =>
  describeTelegramError(failure, 'Could not read this channel right now.');

export function useChannelVaults(options: {
  readonly channelIds: readonly string[];
  readonly enabled: boolean;
  /** False while Telegram connects: use cached headers, do not call the network. */
  readonly online: boolean;
}): ChannelVaultApi {
  const { channelIds, enabled, online } = options;
  const idKey = useMemo(() => [...channelIds].sort().join('|'), [channelIds]);
  const ids = useMemo(() => (idKey.length === 0 ? [] : idKey.split('|')), [idKey]);

  const [states, setStates] = useState<Map<string, ChannelVaultState>>(new Map());
  const [settled, setSettled] = useState(false);
  const [version, setVersion] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [recheckToken, setRecheckToken] = useState(0);

  const runRef = useRef(0);
  /** Channels already opened with our key, so a rescan does not re-trigger reloads. */
  const readyRef = useRef(new Set<string>());

  const mark = useCallback((channelId: string, state: ChannelVaultState) => {
    setStates((current) => {
      if (current.get(channelId) === state) return current;
      const next = new Map(current);
      next.set(channelId, state);
      return next;
    });
  }, []);

  useEffect(() => {
    if (!enabled || ids.length === 0) {
      let active = true;
      void Promise.resolve().then(() => {
        if (!active) return;
        setStates(new Map());
        setSettled(true);
      });
      return () => {
        active = false;
      };
    }

    const run = runRef.current + 1;
    runRef.current = run;
    let cancelled = false;
    const alive = (): boolean => !cancelled && runRef.current === run;

    void (async () => {
      // Keep anything already resolved instead of flashing "checking".
      setStates((current) => {
        const next = new Map<string, ChannelVaultState>();
        for (const id of ids) next.set(id, current.get(id) ?? 'checking');
        return next;
      });
      setSettled(false);
      setError(null);

      const profile = await getJsonSetting<VaultProfile>('vaultProfile');
      if (!alive() || !profile) return;
      let opened = 0;

      for (const channelId of ids) {
        if (!alive()) return;
        try {
          const cached = await getChannelKeyRow(channelId);
          if (!alive()) return;

          if (
            cached &&
            (await vault.syncChannelHeader(channelId, cached.saltB64, cached.verifierB64))
          ) {
            if (!readyRef.current.has(channelId)) {
              readyRef.current.add(channelId);
              opened += 1;
            }
            mark(channelId, 'ready');
            if (online) {
              const healHeader =
                profile.saltB64 === cached.saltB64
                  ? {
                      v: 1 as const,
                      saltB64: cached.saltB64,
                      verifierB64: cached.verifierB64,
                      ...(profile.recovery ? { recovery: profile.recovery } : {}),
                      ...(profile.passphraseWrap ? { passphraseWrap: profile.passphraseWrap } : {}),
                    }
                  : { v: 1 as const, saltB64: cached.saltB64, verifierB64: cached.verifierB64 };
              void telegramService.healChannelHeader(channelId, healHeader).catch(() => undefined);
            }
            continue;
          }

          // Offline: a cached header may still open the channel, but there is
          // nothing to fetch. Leave the rest as "checking" instead of claiming
          // it is locked with another passphrase.
          if (!online) continue;

          // O(1) fast path: check pinned message + channel description first
          // before falling back to searching channel history.
          const fast = await telegramService.getChannelFastHeaders(channelId);
          if (!alive()) return;
          const headers =
            fast.headers.length > 0
              ? fast.headers
              : await telegramService.findChannelHeaders(channelId);
          if (!alive()) return;

          let matched = false;
          const tryCandidates = async (
            list: typeof headers,
          ): Promise<boolean> => {
            for (const candidate of list) {
              if (
                await vault.syncChannelHeader(
                  channelId,
                  candidate.header.saltB64,
                  candidate.header.verifierB64,
                  candidate.header.passphraseWrap as PassphraseWrap | undefined,
                )
              ) {
                if (!alive()) return true;
                await putChannelKeyRow({ channelId, ...candidate.header });

                const recovery = candidate.header.recovery as VaultRecovery | undefined;
                const passphraseWrap = candidate.header.passphraseWrap as
                  | PassphraseWrap
                  | undefined;
                if ((recovery || passphraseWrap) && profile.saltB64 === candidate.header.saltB64) {
                  await setJsonSetting('vaultProfile', {
                    ...profile,
                    ...(profile.recovery || !recovery ? {} : { recovery }),
                    ...(profile.passphraseWrap || !passphraseWrap ? {} : { passphraseWrap }),
                  });
                }

                // Silently repair whichever copy (pinned message or description) is missing.
                const healHeader =
                  profile.saltB64 === candidate.header.saltB64
                    ? {
                        ...candidate.header,
                        ...(profile.recovery && !candidate.header.recovery
                          ? { recovery: profile.recovery }
                          : {}),
                        ...(profile.passphraseWrap && !candidate.header.passphraseWrap
                          ? { passphraseWrap: profile.passphraseWrap }
                          : {}),
                      }
                    : candidate.header;
                void telegramService
                  .healChannelHeader(channelId, healHeader, candidate.messageId)
                  .catch(() => undefined);

                if (!readyRef.current.has(channelId)) {
                  readyRef.current.add(channelId);
                  opened += 1;
                }
                mark(channelId, 'ready');
                return true;
              }
            }
            return false;
          };

          matched = await tryCandidates(headers);
          if (!alive()) return;
          let allHeaders = headers;
          if (!matched && fast.headers.length > 0) {
            allHeaders = await telegramService.findChannelHeaders(channelId);
            if (!alive()) return;
            matched = await tryCandidates(allHeaders);
            if (!alive()) return;
          }
          if (matched) continue;

          // Nothing here opens with our passphrase: publish ours next to the
          // other vault's header so our own uploads stay readable elsewhere.
          if (!allHeaders.some((entry) => entry.header.saltB64 === profile.saltB64)) {
            try {
              await telegramService.publishChannelHeader(channelId, {
                v: 1,
                saltB64: profile.saltB64,
                verifierB64: profile.verifierB64,
                ...(profile.recovery ? { recovery: profile.recovery } : {}),
                ...(profile.passphraseWrap ? { passphraseWrap: profile.passphraseWrap } : {}),
              });
            } catch {
              // Read-only channel: the primary key is still the fallback.
            }
          }
          if (!alive()) return;

          const first = allHeaders[0];
          if (first) {
            await putChannelKeyRow({ channelId, ...first.header });
            mark(channelId, 'locked');
          } else {
            readyRef.current.add(channelId);
            mark(channelId, 'ready');
          }
        } catch (failure) {
          if (!alive()) return;
          setError(describe(failure));
          mark(channelId, 'locked');
        }
      }

      if (!alive()) return;
      setSettled(true);
      if (opened > 0) setVersion((value) => value + 1);
    })();

    return () => {
      cancelled = true;
    };
  }, [enabled, ids, mark, online, recheckToken]);

  /**
   * Unlocks one channel for this session. Works even without a cached header:
   * Telegram is searched on demand. The primary vault is never replaced.
   */
  const unlock = useCallback(
    async (channelId: string, passphrase: string): Promise<boolean> => {
      setError(null);
      try {
        const candidates: {
          saltB64: string;
          verifierB64: string;
          passphraseWrap?: PassphraseWrap;
        }[] = [];
        const cached = await getChannelKeyRow(channelId);
        if (cached) candidates.push(cached);

        try {
          const headers = await telegramService.findChannelHeaders(channelId);
          for (const entry of headers) {
            candidates.push({
              saltB64: entry.header.saltB64,
              verifierB64: entry.header.verifierB64,
              ...(entry.header.passphraseWrap
                ? { passphraseWrap: entry.header.passphraseWrap as PassphraseWrap }
                : {}),
            });
          }
        } catch (failure) {
          if (candidates.length === 0) throw failure;
        }

        if (candidates.length === 0) {
          setError(
            'This channel has not published a vault header yet. Press refresh after the device that uploaded to it opens PicPocket once.',
          );
          return false;
        }

        const seen = new Set<string>();
        let unlockedAny = false;
        for (const candidate of candidates) {
          const key = `${candidate.saltB64}:${candidate.verifierB64}`;
          if (seen.has(key)) continue;
          seen.add(key);
          try {
            await vault.unlockChannel(
              channelId,
              passphrase,
              candidate.saltB64,
              candidate.verifierB64,
              candidate.passphraseWrap,
            );
            await putChannelKeyRow({ channelId, ...candidate });
            unlockedAny = true;
          } catch {
            // Belongs to another vault; try the next header.
          }
        }
        if (unlockedAny) {
          readyRef.current.add(channelId);
          mark(channelId, 'ready');
          setVersion((value) => value + 1);
          return true;
        }

        setError('That passphrase does not unlock this channel.');
        return false;
      } catch (failure) {
        setError(describe(failure));
        return false;
      }
    },
    [mark],
  );

  const recheck = useCallback(() => {
    setRecheckToken((value) => value + 1);
  }, []);

  const lockedIds = useMemo(
    () => ids.filter((id) => states.get(id) === 'locked'),
    [ids, states],
  );

  return useMemo(
    () => ({ states, lockedIds, settled, version, error, unlock, recheck }),
    [error, lockedIds, recheck, settled, states, unlock, version],
  );
}
