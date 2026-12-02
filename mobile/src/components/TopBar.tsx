/**
 * The web TopBar, ported: full-width search with a hamburger menu on phones.
 * The drawer holds the account card, Settings and the vault switcher. Hidden
 * on the WhatsApp tab, where a simple brand row is shown instead.
 */
import { useState, type JSX } from 'react';
import {
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Feather from '@expo/vector-icons/Feather';
import { radius, space, useStyles, useTheme, type Palette } from '../theme';

export interface TopBarProps {
  readonly mode: 'photos' | 'whatsapp';
  readonly query: string;
  readonly onQueryChange: (value: string) => void;
  readonly accountName: string;
  readonly syncing: boolean;
  readonly vaultLabel: string;
  readonly onOpenChannels: () => void;
  readonly onOpenSettings: () => void;
}

const initialOf = (name: string): string => name.trim().charAt(0).toUpperCase() || 'V';

export function TopBar({
  mode,
  query,
  onQueryChange,
  accountName,
  syncing,
  vaultLabel,
  onOpenChannels,
  onOpenSettings,
}: TopBarProps): JSX.Element {
  const styles = useStyles(createStyles);
  const { palette } = useTheme();
  const insets = useSafeAreaInsets();
  const [menuOpen, setMenuOpen] = useState(false);

  const open = (action: () => void): void => {
    setMenuOpen(false);
    action();
  };

  return (
    <View style={[styles.bar, { paddingTop: insets.top + space(2) }]}>
      <View style={styles.row}>
        {mode === 'photos' ? (
          <View style={styles.search}>
            <Feather name="search" size={17} color={palette.muted} />
            <TextInput
              style={styles.searchInput}
              value={query}
              onChangeText={onQueryChange}
              placeholder="Search your photos"
              placeholderTextColor={palette.muted}
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="search"
            />
            {query ? (
              <Pressable
                accessibilityLabel="Clear search"
                hitSlop={8}
                onPress={() => onQueryChange('')}
              >
                <Feather name="x" size={16} color={palette.muted} />
              </Pressable>
            ) : null}
          </View>
        ) : (
          <View style={styles.brandRow}>
            <View style={styles.brandBadge}>
              <Feather name="folder" size={16} color={palette.accentInk} />
            </View>
            <Text style={styles.brandName}>WhatsApp Vault</Text>
          </View>
        )}

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={menuOpen ? 'Close menu' : 'Open menu'}
          onPress={() => setMenuOpen((current) => !current)}
          style={styles.menuButton}
        >
          <Feather name={menuOpen ? 'x' : 'menu'} size={20} color={palette.ink} />
          {syncing && !menuOpen ? <View style={styles.syncDot} /> : null}
        </Pressable>
      </View>

      <Modal
        visible={menuOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setMenuOpen(false)}
      >
        <Pressable style={styles.backdrop} onPress={() => setMenuOpen(false)}>
          <Pressable
            style={[styles.drawer, { marginTop: insets.top + 52 }]}
            onPress={() => undefined}
          >
            <View style={styles.accountCard}>
              <View style={styles.accountText}>
                <View style={styles.avatar}>
                  <Text style={styles.avatarText}>{initialOf(accountName)}</Text>
                  {syncing ? <View style={styles.avatarDot} /> : null}
                </View>
                <View style={styles.accountCopy}>
                  <Text style={styles.accountName} numberOfLines={1}>
                    {accountName}
                  </Text>
                  <Text style={styles.accountMeta}>
                    {syncing ? 'Syncing changes…' : 'MTProto Connected'}
                  </Text>
                </View>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Settings"
                onPress={() => open(onOpenSettings)}
                style={styles.settingsButton}
              >
                <Feather name="settings" size={13} color={palette.muted} />
                <Text style={styles.settingsLabel}>Settings</Text>
              </Pressable>
            </View>

            <Pressable
              accessibilityRole="button"
              onPress={() => open(onOpenChannels)}
              style={styles.vaultRow}
            >
              <Feather name="folder" size={18} color={palette.accent} />
              <View style={styles.accountCopy}>
                <Text style={styles.vaultLabel}>Selected Vault</Text>
                <Text style={styles.vaultName} numberOfLines={1}>
                  {vaultLabel}
                </Text>
              </View>
              <Text style={styles.switchLabel}>Switch</Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

const createStyles = (colors: Palette) =>
  StyleSheet.create({
    bar: {
      backgroundColor: colors.bg,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: colors.border,
      paddingBottom: space(2),
      paddingHorizontal: space(3),
    },
    row: { flexDirection: 'row', alignItems: 'center', gap: space(2) },
    search: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      gap: space(2.5),
      minHeight: 42,
      paddingHorizontal: space(3.5),
      borderRadius: radius.pill,
      backgroundColor: colors.surface,
    },
    searchInput: { flex: 1, fontSize: 14, color: colors.ink, paddingVertical: space(2) },
    brandRow: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: space(2) },
    brandBadge: {
      width: 32,
      height: 32,
      borderRadius: radius.sm,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.accent,
    },
    brandName: { fontSize: 15, fontWeight: '600', color: colors.ink },
    menuButton: {
      width: 42,
      height: 42,
      borderRadius: radius.pill,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      backgroundColor: colors.elevated,
      alignItems: 'center',
      justifyContent: 'center',
    },
    syncDot: {
      position: 'absolute',
      top: 5,
      right: 5,
      width: 8,
      height: 8,
      borderRadius: 4,
      backgroundColor: colors.accent,
    },
    backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)' },
    drawer: {
      gap: space(3),
      paddingHorizontal: space(3),
      paddingBottom: space(3),
      backgroundColor: colors.elevated,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: colors.border,
    },
    accountCard: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: space(3),
      padding: space(3),
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      backgroundColor: colors.surface,
    },
    accountText: { flexDirection: 'row', alignItems: 'center', gap: space(3), flex: 1 },
    accountCopy: { flex: 1, gap: 2 },
    avatar: {
      width: 40,
      height: 40,
      borderRadius: radius.pill,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.accent,
    },
    avatarText: { color: colors.accentInk, fontSize: 15, fontWeight: '700' },
    avatarDot: {
      position: 'absolute',
      top: -1,
      right: -1,
      width: 10,
      height: 10,
      borderRadius: 5,
      backgroundColor: colors.accent,
      borderWidth: 2,
      borderColor: colors.surface,
    },
    accountName: { fontSize: 14, fontWeight: '600', color: colors.ink },
    accountMeta: { fontSize: 11, color: colors.muted },
    settingsButton: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: space(1.5),
      paddingHorizontal: space(2.5),
      paddingVertical: space(2),
      borderRadius: radius.sm,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      backgroundColor: colors.bg,
    },
    settingsLabel: { fontSize: 11, fontWeight: '500', color: colors.ink },
    vaultRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: space(2.5),
      padding: space(3),
      borderRadius: radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      backgroundColor: colors.surface,
    },
    vaultLabel: { fontSize: 11, fontWeight: '500', color: colors.muted },
    vaultName: { fontSize: 14, fontWeight: '500', color: colors.ink },
    switchLabel: { fontSize: 12, fontWeight: '600', color: colors.accent },
  });
