/**
 * Settings, shaped like a phone settings screen: one row per thing a person may
 * actually want, with the technical detail folded away under Advanced.
 */
import { useEffect, useState, type JSX, type ReactNode } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import Constants from 'expo-constants';
import Feather from '@expo/vector-icons/Feather';
import { useVault } from '../state/VaultProvider';
import { ChannelPickerModal } from '../components/ChannelPickerModal';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { clearMediaCache, mediaCacheStats } from '../lib/media/files';
import { Notice, Screen } from '../ui';
import { radius, space, useStyles, useTheme, type Palette } from '../theme';

const formatBytes = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
};

interface RowProps {
  readonly icon: keyof typeof Feather.glyphMap;
  readonly title: string;
  readonly detail?: string;
  readonly danger?: boolean;
  readonly onPress?: () => void;
  /** Rendered on the right: a switch or a short value. */
  readonly right?: ReactNode;
  /** Only for rows that open another screen or sheet. Actions get no arrow. */
  readonly chevron?: boolean;
}

function Row({ icon, title, detail, danger, onPress, right, chevron }: RowProps): JSX.Element {
  const styles = useStyles(createStyles);
  const { palette } = useTheme();
  const color = danger ? palette.danger : palette.ink;
  const content = (
    <>
      <View style={styles.rowIcon}>
        <Feather name={icon} size={16} color={danger ? palette.danger : palette.muted} />
      </View>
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

  if (!onPress) return <View style={styles.row}>{content}</View>;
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

function Group({ label, children }: { label: string; children: ReactNode }): JSX.Element {
  const styles = useStyles(createStyles);
  return (
    <View style={styles.group}>
      <Text style={styles.groupLabel}>{label}</Text>
      <View style={styles.groupBody}>{children}</View>
    </View>
  );
}

export default function SettingsScreen(): JSX.Element {
  const {
    account,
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
  const [advanced, setAdvanced] = useState(false);
  const [cache, setCache] = useState<{ entries: number; bytes: number } | null>(null);
  const [clearing, setClearing] = useState(false);
  const { mode, palette, toggle } = useTheme();
  const styles = useStyles(createStyles);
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

  /** null = nothing waiting; otherwise the action the dialog is about. */
  const [confirming, setConfirming] = useState<'signout' | 'reset' | null>(null);

  const channelLabel =
    selectedChannels.length > 1
      ? `${selectedChannels.length} channels`
      : (channel?.title ?? 'Choose a channel');

  return (
    <SafeAreaView style={styles.screen} edges={['top']}>
      <Screen style={styles.screen}>
        <View style={styles.header}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Back"
            onPress={() => router.back()}
            style={styles.backButton}
          >
            <Feather name="arrow-left" size={20} color={palette.ink} />
          </Pressable>
          <Text style={styles.headerTitle}>Settings</Text>
        </View>

        <ScrollView contentContainerStyle={styles.content}>
          {error ? <Notice tone="error">{error}</Notice> : null}

          <Group label="ACCOUNT">
            <Row
              icon="user"
              title={account?.displayName ?? 'Telegram account'}
              detail={account?.username ? `@${account.username}` : undefined}
            />
            <Row
              icon="log-out"
              title="Sign out"
              detail="Photos stay in Telegram. Needs a new login code."
              danger
              onPress={() => setConfirming('signout')}
            />
          </Group>

          <Group label="SECURITY">
            <Row
              icon="lock"
              title="Lock app"
              detail={
                stayUnlocked
                  ? 'Locks now and stays locked until you unlock again.'
                  : 'Locks now. Your photos stay in Telegram.'
              }
              onPress={() => void lock()}
            />
            {biometric.available ? (
              <Row
                icon="smile"
                title="Unlock with fingerprint"
                detail={
                  biometricEnabled
                    ? 'Set up. One tap instead of your passphrase.'
                    : 'Ask this phone for your fingerprint instead of typing.'
                }
                right={
                  <Switch
                    value={biometricEnabled}
                    onValueChange={(value) =>
                      void setBiometricEnabled(value).catch(() => undefined)
                    }
                    trackColor={{ true: palette.accent, false: palette.border }}
                    thumbColor={palette.elevated}
                  />
                }
              />
            ) : null}
            <Row
              icon="zap"
              title="Stay unlocked on this phone"
              detail={
                stayUnlocked
                  ? 'Opens without asking, and background backup keeps running.'
                  : 'Open without typing, and let the backup run in the background.'
              }
              right={
                <Switch
                  value={stayUnlocked}
                  onValueChange={(value) => void setStayUnlocked(value)}
                  trackColor={{ true: palette.accent, false: palette.border }}
                  thumbColor={palette.elevated}
                />
              }
            />
          </Group>

          <Group label="PHOTOS">
            <Row
              icon="folder"
              title="Saved in"
              detail={channelLabel}
              chevron
              onPress={() => setPickerOpen(true)}
            />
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
                  trackColor={{ true: palette.accent, false: palette.border }}
                  thumbColor={palette.elevated}
                />
              }
            />
          </Group>

          <Group label="LOOK">
            <Row
              icon="moon"
              title="Dark theme"
              right={
                <Switch
                  value={mode === 'dark'}
                  onValueChange={toggle}
                  trackColor={{ true: palette.accent, false: palette.border }}
                  thumbColor={palette.elevated}
                />
              }
            />
          </Group>

          <Group label="STORAGE">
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
                  style={styles.inlineButton}
                >
                  <Text
                    style={[
                      styles.inlineButtonText,
                      { color: clearing || !cache || cache.entries === 0 ? palette.muted : palette.accent },
                    ]}
                  >
                    {clearing ? 'Clearing…' : 'Clear'}
                  </Text>
                </Pressable>
              }
            />
          </Group>

          <View style={styles.group}>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: advanced }}
              onPress={() => setAdvanced((value) => !value)}
              style={styles.advancedToggle}
            >
              <Text style={styles.groupLabel}>ADVANCED</Text>
              <Feather
                name={advanced ? 'chevron-up' : 'chevron-down'}
                size={16}
                color={palette.muted}
              />
            </Pressable>

            {advanced ? (
              <View style={styles.groupBody}>
                <Row
                  icon="key"
                  title="Recovery key"
                  detail={
                    hasRecovery
                      ? 'Saved. The 24 words can reset your passphrase.'
                      : 'Not saved for this vault.'
                  }
                />
                <Row
                  icon="trash-2"
                  title="Reset this device"
                  detail="Clears the vault and cache on this phone only. Telegram keeps your files."
                  danger
                  onPress={() => setConfirming('reset')}
                />
                <Row
                  icon="info"
                  title="PicPocket"
                  detail={`Version ${Constants.expoConfig?.version ?? '1.0.0'} · encrypted in your own Telegram`}
                />
              </View>
            ) : null}
          </View>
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
      </Screen>
    </SafeAreaView>
  );
}

const createStyles = (colors: Palette) =>
  StyleSheet.create({
    screen: { padding: 0, flex: 1 },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: space(2),
      paddingHorizontal: space(3),
      paddingVertical: space(2),
    },
    backButton: {
      width: 40,
      height: 40,
      borderRadius: radius.pill,
      alignItems: 'center',
      justifyContent: 'center',
    },
    headerTitle: { fontSize: 20, fontWeight: '600', color: colors.ink },
    content: { padding: space(3), paddingBottom: space(12), gap: space(4) },
    group: { gap: space(2) },
    groupLabel: {
      fontSize: 11,
      fontWeight: '700',
      letterSpacing: 0.9,
      color: colors.muted,
      paddingHorizontal: space(4),
    },
    groupBody: {
      borderRadius: radius.md,
      backgroundColor: colors.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      overflow: 'hidden',
    },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: space(3),
      paddingHorizontal: space(4),
      paddingVertical: space(3.5),
      minHeight: 56,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: colors.border,
    },
    rowPressed: { backgroundColor: colors.elevated },
    rowIcon: {
      width: 30,
      height: 30,
      borderRadius: 9,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.elevated,
    },
    rowCopy: { flex: 1, gap: 1 },
    rowTitle: { fontSize: 15, fontWeight: '500' },
    rowDetail: { fontSize: 12, lineHeight: 16 },
    inlineButton: { paddingHorizontal: space(2), paddingVertical: space(1) },
    inlineButtonText: { fontSize: 14, fontWeight: '600' },
    advancedToggle: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingVertical: space(2),
    },
  });
