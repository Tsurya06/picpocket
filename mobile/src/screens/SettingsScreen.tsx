/**
 * Flat, native Settings screen: account summary header, full-width hairline-separated
 * rows, monochrome icons, muted section headers, disabled WhatsApp "Coming soon" row,
 * and a centered encryption footer.
 */
import { memo, useEffect, useState, type JSX, type ReactNode } from 'react';
import {
  Image,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Constants from 'expo-constants';
import Feather from '@expo/vector-icons/Feather';
import { ChannelPickerModal } from '../components/ChannelPickerModal';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { clearMediaCache, mediaCacheStats } from '../lib/media/files';
import { useVault } from '../state/VaultProvider';
import { useStyles, useTheme, type Palette } from '../theme';
import { Notice } from '../ui';

const formatBytes = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
};

const initialOf = (name?: string | null): string =>
  name?.trim().charAt(0).toUpperCase() || 'P';

interface RowProps {
  readonly icon: keyof typeof Feather.glyphMap;
  readonly title: string;
  readonly detail?: string;
  readonly danger?: boolean;
  readonly disabled?: boolean;
  readonly onPress?: () => void;
  readonly right?: ReactNode;
  readonly chevron?: boolean;
}

function Row({
  icon,
  title,
  detail,
  danger,
  disabled,
  onPress,
  right,
  chevron,
}: RowProps): JSX.Element {
  const styles = useStyles(createStyles);
  const { palette } = useTheme();
  const color = danger ? palette.danger : disabled ? palette.muted : palette.ink;
  const content = (
    <>
      <Feather name={icon} size={18} color={danger ? palette.danger : palette.muted} />
      <View style={styles.rowCopy}>
        <Text style={[styles.rowTitle, { color }]} numberOfLines={1}>
          {title}
        </Text>
        {detail ? (
          <Text style={[styles.rowDetail, { color: palette.muted }]} numberOfLines={2}>
            {detail}
          </Text>
        ) : null}
      </View>
      {right ?? (chevron ? <Feather name="chevron-right" size={17} color={palette.muted} /> : null)}
    </>
  );

  if (!onPress || disabled) {
    return <View style={[styles.row, disabled && { opacity: 0.65 }]}>{content}</View>;
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
    >
      {content}
    </Pressable>
  );
}

function Section({ label, children }: { label: string; children: ReactNode }): JSX.Element {
  const styles = useStyles(createStyles);
  return (
    <View style={styles.section}>
      <Text style={styles.sectionLabel}>{label}</Text>
      <View style={styles.sectionList}>{children}</View>
    </View>
  );
}

export const SettingsScreen = memo(function SettingsScreen({
  showBack = false,
}: {
  readonly showBack?: boolean;
}): JSX.Element {
  const {
    account,
    avatarUri,
    offline,
    channel,
    selectedChannels,
    lock,
    signOut,
    error,
    hasRecovery,
    encryptUploads,
    setEncryptUploads,
    resetLocalData,
    biometric,
    biometricEnabled,
    setBiometricEnabled,
    stayUnlocked,
    setStayUnlocked,
  } = useVault();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [cache, setCache] = useState<{ entries: number; bytes: number } | null>(null);
  const [clearing, setClearing] = useState(false);
  const [confirming, setConfirming] = useState<'signout' | 'reset' | null>(null);
  const { mode, palette, toggle } = useTheme();
  const styles = useStyles(createStyles);
  const insets = useSafeAreaInsets();
  const router = useRouter();

  useEffect(() => {
    void mediaCacheStats()
      .then(setCache)
      .catch(() => undefined);
  }, []);

  const clearCache = async (): Promise<void> => {
    setClearing(true);
    try {
      await clearMediaCache();
      setCache(await mediaCacheStats());
    } finally {
      setClearing(false);
    }
  };

  const channelLabel =
    selectedChannels.length > 1
      ? `${selectedChannels.length} channels`
      : (channel?.title ?? 'Choose a channel');

  const switchTrack = {
    true: palette.accent,
    false: mode === 'dark' ? 'rgba(255, 255, 255, 0.16)' : '#D4D6DC',
  };

  return (
    <View style={[styles.screen, { paddingTop: insets.top + 8 }]}>
      {showBack ? (
        <View style={styles.backBar}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Back"
            onPress={() => router.back()}
            style={styles.backButton}
          >
            <Feather name="arrow-left" size={20} color={palette.ink} />
          </Pressable>
          <Text style={styles.backTitle}>Settings</Text>
        </View>
      ) : null}

      <ScrollView contentContainerStyle={styles.content}>
        {error ? (
          <View style={styles.noticeWrap}>
            <Notice tone="error">{error}</Notice>
          </View>
        ) : null}

        <View style={styles.accountSummary}>
          <View style={styles.avatar}>
            {avatarUri ? (
              <Image source={{ uri: avatarUri }} style={styles.avatarImage} />
            ) : (
              <Text style={styles.avatarText}>{initialOf(account?.displayName)}</Text>
            )}
          </View>
          <View style={styles.accountCopy}>
            <Text style={styles.accountTitle}>
              {account?.displayName ?? 'PicPocket'}
            </Text>
            <View style={styles.statusRow}>
              <View
                style={[
                  styles.statusDot,
                  { backgroundColor: offline ? '#F59E0B' : palette.success },
                ]}
              />
              <Text style={styles.statusText}>
                {offline
                  ? 'Telegram Offline'
                  : account?.username
                    ? `Telegram Connected · @${account.username}`
                    : 'Telegram Connected'}
              </Text>
            </View>
          </View>
        </View>

        <Section label="BACKUP">
          <Row
            icon="folder"
            title="Saved in"
            detail={channelLabel}
            chevron
            onPress={() => setPickerOpen(true)}
          />
          <View style={styles.divider} />
          <Row
            icon="shield"
            title="Encrypt before upload"
            detail={
              encryptUploads
                ? 'Only this app can open them.'
                : 'Uploaded as normal Telegram photos.'
            }
            right={
              <Switch
                value={encryptUploads}
                onValueChange={setEncryptUploads}
                trackColor={switchTrack}
                thumbColor="#FFFFFF"
              />
            }
          />
          <View style={styles.divider} />
          <Row
            icon="message-circle"
            title="WhatsApp Backup"
            detail="Encrypted chat media & database backup"
            disabled
            right={
              <View style={styles.comingSoonPill}>
                <Text style={styles.comingSoonText}>Coming soon</Text>
              </View>
            }
          />
        </Section>

        <Section label="SECURITY">
          {biometric.available ? (
            <>
              <Row
                icon="smartphone"
                title="Unlock with fingerprint"
                detail={
                  biometricEnabled
                    ? 'One tap instead of typing your passphrase.'
                    : 'Use biometrics instead of typing.'
                }
                right={
                  <Switch
                    value={biometricEnabled}
                    onValueChange={(value) =>
                      void setBiometricEnabled(value).catch(() => undefined)
                    }
                    trackColor={switchTrack}
                    thumbColor="#FFFFFF"
                  />
                }
              />
              <View style={styles.divider} />
            </>
          ) : null}
          <Row
            icon="unlock"
            title="Stay unlocked on this phone"
            detail="Opens straight to your vault without asking."
            right={
              <Switch
                value={stayUnlocked}
                onValueChange={(value) => void setStayUnlocked(value)}
                trackColor={switchTrack}
                thumbColor="#FFFFFF"
              />
            }
          />
          <View style={styles.divider} />
          <Row
            icon="help-circle"
            title="Recovery & help guide"
            detail={
              hasRecovery
                ? '24-word key saved · How to recover on a new phone'
                : 'How to recover your vault if you lose this phone'
            }
            chevron
            onPress={() => setGuideOpen(true)}
          />
        </Section>

        <Section label="PREFERENCES & STORAGE">
          <Row
            icon="moon"
            title="Dark theme"
            right={
              <Switch
                value={mode === 'dark'}
                onValueChange={toggle}
                trackColor={switchTrack}
                thumbColor="#FFFFFF"
              />
            }
          />
          <View style={styles.divider} />
          <Row
            icon="hard-drive"
            title="Cached previews"
            detail={cache ? `${formatBytes(cache.bytes)} on this phone` : 'Measuring…'}
            right={
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Clear cache"
                disabled={clearing || !cache || cache.entries === 0}
                onPress={() => void clearCache()}
                style={styles.clearBtn}
              >
                <Text
                  style={[
                    styles.clearBtnText,
                    {
                      color:
                        clearing || !cache || cache.entries === 0
                          ? palette.muted
                          : palette.accent,
                    },
                  ]}
                >
                  {clearing ? 'Clearing…' : 'Clear'}
                </Text>
              </Pressable>
            }
          />
        </Section>

        <Section label="ACCOUNT">
          <Row
            icon="lock"
            title="Lock app"
            detail="Locks now. Your photos stay encrypted in Telegram."
            onPress={() => void lock()}
          />
          <View style={styles.divider} />
          <Row
            icon="log-out"
            title="Sign out"
            detail="Photos stay in Telegram. Needs a new login code."
            danger
            onPress={() => setConfirming('signout')}
          />
          <View style={styles.divider} />
          <Row
            icon="trash-2"
            title="Reset this device"
            detail="Clears local keys and cache only. Telegram keeps your files."
            danger
            onPress={() => setConfirming('reset')}
          />
        </Section>

        <Text style={styles.footerText}>
          PicPocket v{Constants.expoConfig?.version ?? '1.0.0'} · Photos stay encrypted in your own
          Telegram channels.
        </Text>
      </ScrollView>

      <ConfirmDialog
        visible={confirming === 'signout'}
        icon="log-out"
        title="Sign out of Telegram?"
        message="The saved Telegram session is deleted from this phone. Your photos and channel stay in Telegram, and a new login code is all you need to come back."
        confirmLabel="Sign out"
        destructive
        onCancel={() => setConfirming(null)}
        onConfirm={() => {
          setConfirming(null);
          void signOut();
        }}
      />

      <ConfirmDialog
        visible={confirming === 'reset'}
        icon="trash-2"
        title="Reset this device?"
        message={
          'Removes the vault passphrase, the Telegram session and every cached photo from this phone.\n\nNothing is deleted from Telegram: your channels and files stay exactly as they are. Later you can sign in again with a new code, or open the same vault on the web app.'
        }
        confirmLabel="Reset"
        destructive
        onCancel={() => setConfirming(null)}
        onConfirm={() => {
          setConfirming(null);
          void clearMediaCache()
            .catch(() => undefined)
            .then(() => resetLocalData());
        }}
      />

      <ChannelPickerModal visible={pickerOpen} onClose={() => setPickerOpen(false)} />

      <Modal
        visible={guideOpen}
        transparent
        animationType="slide"
        statusBarTranslucent
        navigationBarTranslucent
        onRequestClose={() => setGuideOpen(false)}
      >
        <View style={styles.guideBackdrop}>
          <Pressable style={styles.guideDismiss} onPress={() => setGuideOpen(false)} />
          <View style={[styles.guideSheet, { paddingBottom: Math.max(insets.bottom, 16) + 12 }]}>
            <View style={styles.guideHandle} />
            <Text style={styles.guideTitle}>Recovery & help guide</Text>

            <View style={styles.guideItem}>
              <Text style={styles.guideHeading}>1. Forgot vault passphrase</Text>
              <Text style={styles.guideBody}>
                {hasRecovery
                  ? 'Your 24-word recovery key is set up. On the unlock screen, tap "Forgot passphrase" and enter those 24 words to set a new passphrase without losing any photos.'
                  : 'Keep your vault passphrase somewhere safe. If you set up a 24-word recovery key during onboarding, those words can reset a forgotten passphrase.'}
              </Text>
            </View>

            <View style={styles.guideItem}>
              <Text style={styles.guideHeading}>2. Reinstall or new phone</Text>
              <Text style={styles.guideBody}>
                Sign in with the same Telegram phone number and enter your vault passphrase (or 24-word key). PicPocket automatically unlocks your channels and restores your library.
              </Text>
            </View>

            <View style={styles.guideItem}>
              <Text style={styles.guideHeading}>3. Keep Telegram & vault keys safe</Text>
              <Text style={styles.guideBody}>
                Your encrypted photos live in your own Telegram channels. Enable Telegram 2-Step Verification and never delete the pinned “PicPocket Vault Key” message or channel description.
              </Text>
            </View>

            <View style={styles.guideItem}>
              <Text style={styles.guideHeading}>4. Zero-knowledge privacy</Text>
              <Text style={styles.guideBody}>
                Encryption happens strictly on your phone. Neither Telegram nor PicPocket can view your photos or reset your vault without your passphrase or 24-word recovery key.
              </Text>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
});

const createStyles = (colors: Palette) =>
  StyleSheet.create({
    screen: {
      flex: 1,
      backgroundColor: colors.bg,
    },
    backBar: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      paddingHorizontal: 12,
      paddingBottom: 8,
    },
    backButton: {
      width: 38,
      height: 38,
      borderRadius: 19,
      alignItems: 'center',
      justifyContent: 'center',
    },
    backTitle: {
      fontSize: 20,
      fontWeight: '500',
      color: colors.ink,
    },
    content: {
      paddingBottom: 104,
    },
    noticeWrap: {
      paddingHorizontal: 16,
      paddingTop: 8,
    },
    accountSummary: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 14,
      paddingHorizontal: 16,
      paddingTop: 12,
      paddingBottom: 16,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: colors.border,
    },
    avatar: {
      width: 44,
      height: 44,
      borderRadius: 22,
      overflow: 'hidden',
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.surface,
    },
    avatarImage: {
      width: 44,
      height: 44,
    },
    avatarText: {
      fontSize: 17,
      fontWeight: '500',
      color: colors.ink,
    },
    accountCopy: {
      flex: 1,
      gap: 3,
    },
    accountTitle: {
      fontSize: 18,
      fontWeight: '500',
      color: colors.ink,
    },
    statusRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    statusDot: {
      width: 7,
      height: 7,
      borderRadius: 4,
    },
    statusText: {
      fontSize: 12,
      color: colors.muted,
    },
    section: {
      marginTop: 24,
    },
    sectionLabel: {
      fontSize: 11,
      fontWeight: '500',
      letterSpacing: 0.9,
      color: colors.muted,
      paddingHorizontal: 16,
      marginBottom: 6,
    },
    sectionLabelInline: {
      fontSize: 11,
      fontWeight: '500',
      letterSpacing: 0.9,
      color: colors.muted,
    },
    sectionList: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: colors.border,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: colors.border,
    },
    divider: {
      height: StyleSheet.hairlineWidth,
      backgroundColor: colors.border,
      marginLeft: 50,
    },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 16,
      paddingHorizontal: 16,
      paddingVertical: 14,
      minHeight: 54,
    },
    rowPressed: {
      backgroundColor: colors.surface,
    },
    rowCopy: {
      flex: 1,
      gap: 2,
    },
    rowTitle: {
      fontSize: 15,
      fontWeight: '500',
    },
    rowDetail: {
      fontSize: 12,
      lineHeight: 16,
    },
    clearBtn: {
      paddingHorizontal: 6,
      paddingVertical: 4,
    },
    clearBtnText: {
      fontSize: 14,
      fontWeight: '500',
    },
    comingSoonPill: {
      backgroundColor: colors.surface,
      borderRadius: 999,
      paddingHorizontal: 10,
      paddingVertical: 4,
    },
    comingSoonText: {
      fontSize: 11,
      fontWeight: '500',
      color: colors.muted,
    },
    advancedToggle: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 16,
      paddingVertical: 10,
    },
    footerText: {
      marginTop: 28,
      paddingHorizontal: 24,
      fontSize: 12,
      color: colors.muted,
      textAlign: 'center',
    },
    guideBackdrop: {
      flex: 1,
      justifyContent: 'flex-end',
      backgroundColor: 'rgba(0, 0, 0, 0.55)',
    },
    guideDismiss: {
      flex: 1,
    },
    guideSheet: {
      backgroundColor: colors.surface,
      borderTopLeftRadius: 20,
      borderTopRightRadius: 20,
      paddingHorizontal: 20,
      paddingTop: 10,
      gap: 14,
    },
    guideHandle: {
      alignSelf: 'center',
      width: 36,
      height: 4,
      borderRadius: 2,
      backgroundColor: 'rgba(255, 255, 255, 0.18)',
      marginBottom: 2,
    },
    guideTitle: {
      fontSize: 19,
      fontWeight: '500',
      color: colors.ink,
    },
    guideItem: {
      gap: 4,
    },
    guideHeading: {
      fontSize: 14,
      fontWeight: '500',
      color: colors.ink,
    },
    guideBody: {
      fontSize: 13,
      lineHeight: 19,
      color: colors.muted,
    },
  });
