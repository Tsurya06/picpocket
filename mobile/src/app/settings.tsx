import { useEffect, useState, type JSX } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import Feather from '@expo/vector-icons/Feather';
import { useVault } from '../state/VaultProvider';
import { ChannelPickerModal } from '../components/ChannelPickerModal';
import { clearMediaCache, mediaCacheStats } from '../lib/media/files';
import { Button, Card, Label, Notice, Screen, Toggle, Value } from '../ui';
import { radius, space, useStyles, useTheme, type Palette } from '../theme';

const formatBytes = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
};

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
  } = useVault();
  const [pickerOpen, setPickerOpen] = useState(false);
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

  const channelLabel =
    selectedChannels.length > 1 ? `${selectedChannels.length} channels` : (channel?.title ?? 'None selected');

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

        <Card title="Telegram account">
          <Label>Signed in as</Label>
          <Value>{account?.displayName ?? '—'}</Value>
          {account?.username ? <Text style={styles.muted}>@{account.username}</Text> : null}
          <Text style={styles.muted}>
            The session is stored encrypted on this phone with your vault passphrase. Locking clears
            it from memory; signing out deletes it.
          </Text>
        </Card>

        <Card
          title="Vault channels"
          subtitle="Chats you pick become your photo library. New uploads go to the first one; photos already in them show up automatically."
        >
          <Label>Current</Label>
          <Value>{channelLabel}</Value>
          {selectedChannels.length > 1 ? (
            <View style={styles.channelList}>
              {selectedChannels.map((entry) => (
                <Text key={entry.id} style={styles.muted} numberOfLines={1}>
                  · {entry.title}
                </Text>
              ))}
            </View>
          ) : null}
          <Button
            label="Choose channels"
            variant="secondary"
            icon={<Feather name="folder" size={16} color={palette.ink} />}
            onPress={() => setPickerOpen(true)}
          />
        </Card>

        <Card
          title="Uploads"
          subtitle="Encrypted uploads use the PicPocket vault format on the web and here. Direct uploads post normal Telegram media."
        >
          <Toggle
            label="Encrypt uploads"
            description={
              encryptUploads
                ? 'New files are sealed on this phone before they leave it.'
                : 'New files are posted as normal Telegram photos and files.'
            }
            value={encryptUploads}
            onValueChange={setEncryptUploads}
          />
        </Card>

        <Card title="Appearance">
          <Toggle
            label="Dark theme"
            description="Softer on the eyes at night."
            value={mode === 'dark'}
            onValueChange={toggle}
          />
        </Card>

        <Card title="On-device cache">
          <Text style={styles.muted}>
            Previews and the originals you opened are kept in the app cache. Originals are never
            uploaded anywhere else; clearing just means they download again.
          </Text>
          <View style={styles.cacheRow}>
            <Text style={styles.muted}>
              {cache ? `${cache.entries} files · ${formatBytes(cache.bytes)}` : 'Measuring…'}
            </Text>
            <Button
              label="Clear cache"
              variant="secondary"
              small
              busy={clearing}
              disabled={!cache || cache.entries === 0}
              onPress={() => void clearCache()}
            />
          </View>
        </Card>

        <Card title="Security">
          <Text style={styles.muted}>
            Passphrase and vault salt never leave the phone. Telegram only ever receives encrypted
            bytes.
          </Text>
          <Label>Recovery key</Label>
          <Value>{hasRecovery ? 'Saved when this vault was created' : 'Not saved'}</Value>
          <Text style={styles.muted}>
            {hasRecovery
              ? 'Forgot the passphrase? The 24 words can reset it on the unlock screen without touching your photos.'
              : 'This vault was made before recovery keys existed. Create a new vault to get one.'}
          </Text>
          <Button label="Lock vault" variant="secondary" onPress={() => void lock()} />
          <Button label="Sign out of Telegram" variant="danger" onPress={() => void signOut()} />
          <Button
            label="Reset local data"
            variant="danger"
            onPress={() =>
              Alert.alert(
                'Reset this device?',
                'This clears the vault, Telegram session, cached photos and every setting on this phone. Your Telegram channels and files stay untouched.',
                [
                  { text: 'Cancel', style: 'cancel' },
                  {
                    text: 'Yes, reset',
                    style: 'destructive',
                    onPress: () => {
                      void clearMediaCache()
                        .catch(() => undefined)
                        .then(() => resetLocalData());
                    },
                  },
                ],
              )
            }
          />
        </Card>

        <Card title="About">
          <View style={styles.aboutRow}>
            <Feather name="shield" size={14} color={palette.muted} />
            <Text style={styles.muted}>
              PicPocket mobile · React Native + Expo. Backup format matches the web app
              (PBKDF2-SHA256 600k, AES-256-GCM), so photos uploaded on either side open on both.
            </Text>
          </View>
        </Card>
        </ScrollView>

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
    content: { padding: space(4), paddingBottom: space(12), gap: space(3) },
    muted: { fontSize: 12, color: colors.muted, lineHeight: 17, flexShrink: 1 },
    aboutRow: { flexDirection: 'row', gap: space(2), alignItems: 'flex-start' },
    cacheRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: space(3),
    },
    channelList: { gap: 2 },
  });
