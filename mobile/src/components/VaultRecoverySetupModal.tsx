/**
 * The 24 words that encode the vault key, shown once before the vault exists.
 * Same copy and consent step as the web's VaultRecoverySetupModal.
 */
import { useState } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Feather from '@expo/vector-icons/Feather';
import { Button, Notice } from '../ui';
import { radius, space, useStyles, useTheme, type Palette } from '../theme';

export interface VaultRecoverySetupModalProps {
  readonly visible: boolean;
  readonly words: string;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}

export function VaultRecoverySetupModal({
  visible,
  words,
  busy,
  error,
  onCancel,
  onConfirm,
}: VaultRecoverySetupModalProps): React.JSX.Element {
  const styles = useStyles(createStyles);
  const { palette } = useTheme();
  const [consent, setConsent] = useState(false);
  const [prevVisible, setPrevVisible] = useState(visible);

  if (prevVisible !== visible) {
    setPrevVisible(visible);
    if (visible) setConsent(false);
  }

  const share = async (): Promise<void> => {
    try {
      await Share.share({
        title: 'PicPocket recovery key',
        message: [
          'PicPocket recovery key',
          '',
          'Keep this private. These 24 words reopen your PicPocket library.',
          'If you lose them and forget your passphrase, your locked photos cannot be opened.',
          '',
          words,
        ].join('\n'),
      });
    } catch {
      // Sharing is optional; the words stay on screen.
    }
  };

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onCancel}>
      <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
        <View style={styles.topBar}>
          <Text style={styles.title}>Save your recovery key</Text>
          <Pressable accessibilityLabel="Cancel vault setup" onPress={onCancel} style={styles.close}>
            <Feather name="x" size={20} color={palette.muted} />
          </Pressable>
        </View>

        <ScrollView contentContainerStyle={styles.content}>
          <View style={styles.warning}>
            <Feather name="alert-triangle" size={18} color="#b45309" style={styles.warningIcon} />
            <Text style={styles.warningText}>
              These 24 words reopen your library without your passphrase. Anyone who has them can
              open your photos, so keep them somewhere safe — not in Telegram or a shared password
              manager.
            </Text>
          </View>

          <Text style={styles.label}>24 recovery words</Text>
          <View style={styles.wordsBox}>
            <Text selectable style={styles.words}>
              {words}
            </Text>
          </View>

          <Button
            label="Share or store the key"
            variant="secondary"
            icon={<Feather name="share-2" size={16} color={palette.ink} />}
            onPress={() => void share()}
          />

          <Pressable
            accessibilityRole="checkbox"
            accessibilityState={{ checked: consent }}
            onPress={() => setConsent((current) => !current)}
            style={styles.consent}
          >
            <View style={[styles.checkbox, consent && styles.checkboxOn]}>
              {consent ? <Feather name="check" size={13} color={palette.accentInk} /> : null}
            </View>
            <Text style={styles.consentText}>
              I understand that if I lose these words and forget my passphrase, I cannot open this
              library.
            </Text>
          </Pressable>

          {error ? <Notice tone="error">{error}</Notice> : null}

          <Button
            label={busy ? 'Finishing setup…' : 'I saved these words — finish setup'}
            icon={<Feather name="key" size={16} color={palette.accentInk} />}
            busy={busy}
            disabled={!consent}
            onPress={onConfirm}
          />
          <Text style={styles.footNote}>
            Closing this cancels setup. You can start again and choose a new passphrase.
          </Text>
        </ScrollView>
      </SafeAreaView>
    </Modal>
  );
}

const createStyles = (colors: Palette) =>
  StyleSheet.create({
    safe: { flex: 1, backgroundColor: colors.bg },
    topBar: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: space(3),
      paddingHorizontal: space(4),
      paddingVertical: space(3),
    },
    title: { flex: 1, fontSize: 18, fontWeight: '600', color: colors.ink },
    close: {
      width: 38,
      height: 38,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: radius.pill,
    },
    content: { padding: space(4), gap: space(4), paddingBottom: space(8) },
    warning: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: space(3),
      padding: space(4),
      borderRadius: radius.md,
      backgroundColor: 'rgba(245,158,11,0.10)',
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: 'rgba(245,158,11,0.35)',
    },
    warningIcon: { marginTop: 1 },
    warningText: { flex: 1, fontSize: 12, lineHeight: 18, color: colors.ink },
    label: {
      fontSize: 11,
      color: colors.muted,
      textTransform: 'uppercase',
      letterSpacing: 0.6,
    },
    wordsBox: {
      borderRadius: radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      backgroundColor: colors.surface,
      padding: space(4),
    },
    words: {
      fontSize: 15,
      lineHeight: 24,
      letterSpacing: 0.3,
      color: colors.ink,
      fontFamily: 'Courier',
    },
    consent: { flexDirection: 'row', alignItems: 'flex-start', gap: space(3) },
    checkbox: {
      width: 20,
      height: 20,
      borderRadius: 5,
      borderWidth: 1,
      borderColor: colors.border,
      alignItems: 'center',
      justifyContent: 'center',
      marginTop: 1,
    },
    checkboxOn: { backgroundColor: colors.accent, borderColor: colors.accent },
    consentText: { flex: 1, fontSize: 12, lineHeight: 18, color: colors.muted },
    footNote: { textAlign: 'center', fontSize: 11, lineHeight: 16, color: colors.muted },
  });
