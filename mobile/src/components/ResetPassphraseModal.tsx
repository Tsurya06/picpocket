/**
 * Forgot passphrase: the 24 words recover the vault key, then a new passphrase
 * is sealed around it. Mirrors the web ResetPassphraseModal.
 */
import { useEffect, useState } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Feather from '@expo/vector-icons/Feather';
import { Button, Label, Notice, ProgressBar } from '../ui';
import { radius, space, useStyles, useTheme, type Palette } from '../theme';

export interface ResetPassphraseModalProps {
  readonly visible: boolean;
  readonly hasRecovery: boolean;
  readonly busy: boolean;
  /** 0..1 while the new key is derived on this phone; null when idle. */
  readonly progress?: number | null;
  readonly error: string | null;
  readonly onClose: () => void;
  readonly onReset: (words: string, passphrase: string) => Promise<boolean>;
  readonly onStartOver: () => void;
}

export function ResetPassphraseModal({
  visible,
  hasRecovery,
  busy,
  progress = null,
  error,
  onClose,
  onReset,
  onStartOver,
}: ResetPassphraseModalProps): React.JSX.Element {
  const styles = useStyles(createStyles);
  const { palette } = useTheme();
  const [words, setWords] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (!visible) return;
    setWords('');
    setPassphrase('');
    setConfirmation('');
    setLocalError(null);
  }, [visible]);

  const submit = async (): Promise<void> => {
    setLocalError(null);
    if (words.trim().split(/\s+/).filter(Boolean).length !== 24) {
      setLocalError('Enter all 24 recovery words separated by spaces.');
      return;
    }
    if (passphrase.length < 8) {
      setLocalError('Use at least 8 characters for the new passphrase.');
      return;
    }
    if (passphrase !== confirmation) {
      setLocalError('The new passphrases do not match.');
      return;
    }
    const ok = await onReset(words, passphrase);
    if (ok) onClose();
  };

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
        <View style={styles.topBar}>
          <View style={styles.headText}>
            <Text style={styles.title}>Forgot passphrase</Text>
            <Text style={styles.subtitle}>
              Recover with your 24-word vault key, then choose a new passphrase
            </Text>
          </View>
          <Pressable accessibilityLabel="Close" onPress={onClose} style={styles.close}>
            <Feather name="x" size={20} color={palette.muted} />
          </Pressable>
        </View>

        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          {!hasRecovery ? (
            <>
              <View style={styles.warning}>
                <Feather name="shield-off" size={18} color={palette.danger} style={styles.warningIcon} />
                <Text style={styles.warningText}>
                  This vault has no recovery key saved. Without the passphrase, encrypted media
                  cannot be opened. Starting over creates a new local vault; existing encrypted
                  files stay in Telegram but remain unreadable.
                </Text>
              </View>
              <Button
                label="Start over with a new vault"
                variant="danger"
                onPress={onStartOver}
              />
            </>
          ) : (
            <>
              <View>
                <Label>24-word recovery key</Label>
                <TextInput
                  style={[styles.input, styles.wordsInput]}
                  value={words}
                  onChangeText={setWords}
                  multiline
                  autoCapitalize="none"
                  autoCorrect={false}
                  placeholder="Enter the 24 words in order, separated by spaces"
                  placeholderTextColor={palette.muted}
                />
              </View>

              <View>
                <Label>New vault passphrase</Label>
                <TextInput
                  style={styles.input}
                  value={passphrase}
                  onChangeText={setPassphrase}
                  secureTextEntry
                  autoCapitalize="none"
                  autoCorrect={false}
                  placeholder="At least 8 characters"
                  placeholderTextColor={palette.muted}
                />
              </View>

              <View>
                <Label>Confirm new passphrase</Label>
                <TextInput
                  style={styles.input}
                  value={confirmation}
                  onChangeText={setConfirmation}
                  secureTextEntry
                  autoCapitalize="none"
                  autoCorrect={false}
                  placeholder="Repeat the new passphrase"
                  placeholderTextColor={palette.muted}
                />
              </View>

              <Text style={styles.hint}>
                Your 24 words decode the existing vault key, so your photos and channels stay
                unchanged. Only the passphrase used to unlock this phone changes.
              </Text>

              {localError ?? error ? <Notice tone="error">{localError ?? error ?? ''}</Notice> : null}

              {busy ? (
                <ProgressBar
                  fraction={progress ?? 0}
                  label={
                    progress === null
                      ? 'Recovering the vault key on this phone…'
                      : progress < 1
                        ? `Deriving the new passphrase key on this phone… ${Math.round(progress * 100)}%`
                        : 'Reconnecting Telegram…'
                  }
                />
              ) : null}

              <Button
                label={busy ? 'Recovering vault…' : 'Recover and set new passphrase'}
                icon={<Feather name="key" size={16} color={palette.accentInk} />}
                busy={busy}
                onPress={() => void submit()}
              />
            </>
          )}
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
      alignItems: 'flex-start',
      gap: space(3),
      paddingHorizontal: space(4),
      paddingVertical: space(3),
    },
    headText: { flex: 1, gap: 2 },
    title: { fontSize: 18, fontWeight: '600', color: colors.ink },
    subtitle: { fontSize: 12, color: colors.muted, lineHeight: 17 },
    close: {
      width: 38,
      height: 38,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: radius.pill,
    },
    content: { padding: space(4), gap: space(3), paddingBottom: space(8) },
    warning: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: space(3),
      padding: space(4),
      borderRadius: radius.md,
      backgroundColor: colors.dangerSoft,
    },
    warningIcon: { marginTop: 1 },
    warningText: { flex: 1, fontSize: 12, lineHeight: 18, color: colors.ink },
    input: {
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      borderRadius: radius.md,
      paddingHorizontal: space(3.5),
      paddingVertical: space(3),
      fontSize: 15,
      color: colors.ink,
      backgroundColor: colors.bg,
      minHeight: 48,
    },
    wordsInput: {
      minHeight: 110,
      textAlignVertical: 'top',
      fontFamily: 'Courier',
      fontSize: 14,
      lineHeight: 21,
    },
    hint: { fontSize: 11, lineHeight: 16, color: colors.muted },
  });
