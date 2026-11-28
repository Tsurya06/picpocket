import { useState, type JSX } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import Feather from '@expo/vector-icons/Feather';
import { useVault } from '../../state/VaultProvider';
import { ChannelPickerModal } from '../../components/ChannelPickerModal';
import { Button, Card, Label, Notice, Screen, Value } from '../../ui';
import { space, useStyles, useTheme, type Palette } from '../../theme';

export default function SettingsScreen(): JSX.Element {
  const { account, channel, lock, signOut, error } = useVault();
  const [pickerOpen, setPickerOpen] = useState(false);
  const { palette } = useTheme();
  const styles = useStyles(createStyles);

  return (
    <Screen style={styles.screen}>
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
          title="Vault channel"
          subtitle="Everything is written into this one channel. Pick an existing private channel or create one in Telegram first."
        >
          <Label>Current</Label>
          <Value>{channel ? channel.title : 'None selected'}</Value>
          <Button
            label="Choose channel"
            variant="secondary"
            icon={<Feather name="folder" size={16} color={palette.ink} />}
            onPress={() => setPickerOpen(true)}
          />
        </Card>

        <Card title="Security">
          <Text style={styles.muted}>
            Passphrase and vault salt never leave the phone. Telegram only ever receives encrypted
            bytes.
          </Text>
          <Button label="Lock vault" variant="secondary" onPress={() => void lock()} />
          <Button label="Sign out of Telegram" variant="danger" onPress={() => void signOut()} />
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
  );
}

const createStyles = (colors: Palette) =>
  StyleSheet.create({
    screen: { padding: 0 },
    content: { padding: space(4), paddingBottom: space(12), gap: space(3) },
    muted: { fontSize: 12, color: colors.muted, lineHeight: 17, flexShrink: 1 },
    aboutRow: { flexDirection: 'row', gap: space(2), alignItems: 'flex-start' },
  });
