/**
 * A confirmation card in the app's own look, instead of the platform alert.
 * Used for the actions that cannot be undone from the phone (sign out, reset).
 */
import type { JSX } from 'react';
import { Modal, StyleSheet, Text, View } from 'react-native';
import Feather from '@expo/vector-icons/Feather';
import { Button } from '../ui';
import { radius, space, useStyles, useTheme, type Palette } from '../theme';

interface Props {
  readonly visible: boolean;
  readonly title: string;
  readonly message: string;
  readonly confirmLabel: string;
  readonly cancelLabel?: string;
  readonly destructive?: boolean;
  readonly icon?: keyof typeof Feather.glyphMap;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}

export function ConfirmDialog({
  visible,
  title,
  message,
  confirmLabel,
  cancelLabel = 'Cancel',
  destructive = false,
  icon,
  onConfirm,
  onCancel,
}: Props): JSX.Element {
  const styles = useStyles(createStyles);
  const { palette } = useTheme();

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onCancel}>
      <View style={styles.backdrop}>
        <View style={styles.card}>
          {icon ? (
            <View style={[styles.icon, { backgroundColor: destructive ? palette.dangerSoft : palette.accentSoft }]}>
              <Feather name={icon} size={20} color={destructive ? palette.danger : palette.accent} />
            </View>
          ) : null}
          <Text style={styles.title}>{title}</Text>
          <Text style={styles.message}>{message}</Text>
          <View style={styles.actions}>
            <View style={styles.action}>
              <Button label={cancelLabel} variant="secondary" onPress={onCancel} />
            </View>
            <View style={styles.action}>
              <Button
                label={confirmLabel}
                variant={destructive ? 'danger' : 'primary'}
                onPress={onConfirm}
              />
            </View>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const createStyles = (colors: Palette) =>
  StyleSheet.create({
    backdrop: {
      flex: 1,
      backgroundColor: 'rgba(0,0,0,0.5)',
      alignItems: 'center',
      justifyContent: 'center',
      padding: space(6),
    },
    card: {
      width: '100%',
      maxWidth: 380,
      borderRadius: radius.lg,
      backgroundColor: colors.elevated,
      padding: space(5),
      gap: space(2.5),
    },
    icon: {
      width: 40,
      height: 40,
      borderRadius: radius.sm,
      alignItems: 'center',
      justifyContent: 'center',
      marginBottom: space(1),
    },
    title: { fontSize: 17, fontWeight: '600', color: colors.ink },
    message: { fontSize: 13, lineHeight: 19, color: colors.muted },
    actions: { flexDirection: 'row', gap: space(2), marginTop: space(2) },
    action: { flex: 1 },
  });
