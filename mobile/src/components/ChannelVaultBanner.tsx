/**
 * Non-intrusive prompt for a shared channel sealed with another vault
 * passphrase. Unlocking one channel never replaces the primary vault.
 */
import { useEffect, useState, type JSX } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import Feather from '@expo/vector-icons/Feather';
import { Button } from '../ui';
import { radius, space, useStyles, useTheme, type Palette } from '../theme';

export interface LockedChannel {
  readonly id: string;
  readonly title: string;
}

export interface ChannelVaultBannerProps {
  /** Channels whose header was found but whose key is not derived here. */
  readonly channels: readonly LockedChannel[];
  /** Every selected channel, used when items are hidden but none is known-locked. */
  readonly candidates: readonly LockedChannel[];
  /** False while the per-channel header scan is still running. */
  readonly settled: boolean;
  /** Items in the loaded pages that could not be decrypted yet. */
  readonly skipped: number;
  readonly error: string | null;
  readonly onUnlock: (channelId: string, passphrase: string) => Promise<boolean>;
}

export function ChannelVaultBanner({
  channels,
  candidates,
  settled,
  skipped,
  error,
  onUnlock,
}: ChannelVaultBannerProps): JSX.Element | null {
  const styles = useStyles(createStyles);
  const { palette } = useTheme();
  const knownLocked = channels.length > 0;
  const targets = knownLocked ? channels : settled && skipped > 0 ? candidates : [];

  const [channelId, setChannelId] = useState(targets[0]?.id ?? '');
  const [passphrase, setPassphrase] = useState('');
  const [busy, setBusy] = useState(false);
  const [opened, setOpened] = useState(false);

  useEffect(() => {
    if (!targets.some((channel) => channel.id === channelId)) {
      setChannelId(targets[0]?.id ?? '');
    }
  }, [channelId, targets]);

  if (targets.length === 0) return null;

  const title =
    targets.length === 1
      ? `“${targets[0]?.title ?? 'This channel'}” needs its vault passphrase`
      : `${targets.length} channels need their vault passphrases`;

  const submit = async (): Promise<void> => {
    if (passphrase.length < 8 || channelId.length === 0 || busy) return;
    setBusy(true);
    const ok = await onUnlock(channelId, passphrase);
    setBusy(false);
    if (ok) {
      setPassphrase('');
      setOpened(true);
    }
  };

  return (
    <View style={styles.box}>
      <View style={styles.titleRow}>
        <Feather name="key" size={14} color="#f59e0b" />
        <Text style={styles.title}>{title}</Text>
      </View>
      <Text style={styles.body}>
        {knownLocked
          ? 'This channel uses a passphrase that differs from your main vault. Enter it for this session to unlock just this channel — your main vault and passphrase stay unchanged. It is not saved, so you will be asked again after a lock or restart.'
          : `${skipped} item${skipped === 1 ? ' is' : 's are'} sealed with a key this phone has not derived yet. If you set a different vault passphrase on this device, enter the passphrase used when the channel was created.`}
      </Text>

      {opened && skipped === 0 ? (
        <Text style={styles.success}>Channel unlocked.</Text>
      ) : null}

      {opened && skipped > 0 ? (
        <Text style={styles.error}>
          That passphrase unlocked a key for this channel, but {skipped} item
          {skipped === 1 ? ' is' : 's are'} sealed with another key. Enter the other passphrase
          below.
        </Text>
      ) : null}

      {!opened || skipped > 0 ? (
        <>
          {targets.length > 1 ? (
            <View style={styles.channelChips}>
              {targets.map((target) => {
                const active = target.id === channelId;
                return (
                  <Pressable
                    key={target.id}
                    onPress={() => setChannelId(target.id)}
                    style={[styles.channelChip, active && styles.channelChipActive]}
                  >
                    <Text
                      style={[styles.channelChipLabel, active && styles.channelChipLabelActive]}
                      numberOfLines={1}
                    >
                      {target.title}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          ) : null}

          <TextInput
            style={styles.input}
            value={passphrase}
            onChangeText={setPassphrase}
            placeholder="Channel vault passphrase"
            placeholderTextColor={palette.muted}
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            onSubmitEditing={() => void submit()}
          />

          <Button
            label={busy ? 'Unlocking…' : 'Unlock channel'}
            small
            busy={busy}
            disabled={passphrase.length < 8 || channelId.length === 0}
            icon={<Feather name="unlock" size={14} color={palette.accentInk} />}
            onPress={() => void submit()}
          />
        </>
      ) : null}

      {error ? <Text style={styles.error}>{error}</Text> : null}
      {!opened && skipped > 0 ? (
        <Text style={styles.body}>
          {skipped} item{skipped === 1 ? ' is' : 's are'} waiting on this key.
        </Text>
      ) : null}
    </View>
  );
}

const createStyles = (colors: Palette) =>
  StyleSheet.create({
    box: {
      gap: space(2),
      padding: space(3.5),
      borderRadius: radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: 'rgba(245,158,11,0.4)',
      backgroundColor: 'rgba(245,158,11,0.08)',
    },
    titleRow: { flexDirection: 'row', alignItems: 'center', gap: space(2) },
    title: { fontSize: 12, fontWeight: '600', color: colors.ink, flex: 1 },
    body: { fontSize: 11, lineHeight: 16, color: colors.muted },
    success: { fontSize: 11, fontWeight: '600', color: colors.success },
    error: { fontSize: 11, lineHeight: 16, color: colors.danger },
    channelChips: { flexDirection: 'row', flexWrap: 'wrap', gap: space(2) },
    channelChip: {
      paddingVertical: space(1.5),
      paddingHorizontal: space(3),
      borderRadius: radius.pill,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      backgroundColor: colors.elevated,
      maxWidth: '100%',
    },
    channelChipActive: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
    channelChipLabel: { fontSize: 11, color: colors.muted },
    channelChipLabelActive: { color: colors.accent, fontWeight: '600' },
    input: {
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      borderRadius: radius.md,
      paddingHorizontal: space(3),
      paddingVertical: space(2.5),
      fontSize: 14,
      color: colors.ink,
      backgroundColor: colors.bg,
      minHeight: 44,
    },
  });
