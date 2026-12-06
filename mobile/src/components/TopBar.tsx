/**
 * Top bar: full-width search with a menu button that opens a side drawer,
 * following the Google Photos / Material pattern — a full-height panel that
 * covers the left side instead of a panel floating over the gallery.
 *
 * The drawer holds the account, the vault switcher and Settings. Hidden on the
 * WhatsApp tab, where a simple brand row is shown instead.
 */
import { useEffect, useState, type JSX } from 'react';
import {
  Animated,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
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
  readonly offline?: boolean;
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
  offline = false,
  vaultLabel,
  onOpenChannels,
  onOpenSettings,
}: TopBarProps): JSX.Element {
  const styles = useStyles(createStyles);
  const { palette } = useTheme();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const [menuOpen, setMenuOpen] = useState(false);

  const drawerWidth = Math.min(330, Math.round(width * 0.86));
  const [slide] = useState(() => new Animated.Value(-1));

  useEffect(() => {
    if (!menuOpen) return;
    slide.setValue(-1);
    Animated.timing(slide, {
      toValue: 0,
      duration: 220,
      useNativeDriver: true,
    }).start();
  }, [menuOpen, slide]);

  const open = (action: () => void): void => {
    setMenuOpen(false);
    action();
  };

  const translateX = slide.interpolate({
    inputRange: [-1, 0],
    outputRange: [-drawerWidth, 0],
  });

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
          onPress={() => setMenuOpen(true)}
          style={({ pressed }) => [styles.menuButton, pressed && { opacity: 0.7 }]}
        >
          <Feather name="menu" size={20} color={palette.ink} />
        </Pressable>
      </View>

      <Modal
        visible={menuOpen}
        transparent
        animationType="fade"
        statusBarTranslucent
        navigationBarTranslucent
        onRequestClose={() => setMenuOpen(false)}
      >
        <View style={styles.overlay}>
          <Animated.View
            style={[
              styles.drawer,
              {
                width: drawerWidth,
                paddingTop: insets.top + space(3),
                paddingBottom: insets.bottom + space(4),
                transform: [{ translateX }],
              },
            ]}
          >
            <View style={styles.drawerHeader}>
              <View style={styles.drawerBrand}>
                <View style={styles.brandBadge}>
                  <Feather name="folder" size={16} color={palette.accentInk} />
                </View>
                <Text style={styles.drawerTitle}>PicPocket</Text>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Close menu"
                onPress={() => setMenuOpen(false)}
                style={styles.closeButton}
              >
                <Feather name="x" size={20} color={palette.muted} />
              </Pressable>
            </View>

            <View style={styles.account}>
              <View style={styles.avatar}>
                <Text style={styles.avatarText}>{initialOf(accountName)}</Text>
              </View>
              <View style={styles.accountCopy}>
                <Text style={styles.accountName} numberOfLines={1}>
                  {accountName}
                </Text>
                <View style={styles.statusRow}>
                  <View
                    style={[
                      styles.statusDot,
                      {
                        backgroundColor: offline
                          ? palette.muted
                          : syncing
                            ? palette.accent
                            : palette.success,
                      },
                    ]}
                  />
                  <Text style={styles.accountMeta} numberOfLines={1}>
                    {offline
                      ? 'Offline · saved photos'
                      : syncing
                        ? 'Syncing changes…'
                        : 'Telegram connected'}
                  </Text>
                </View>
              </View>
            </View>

            <Text style={styles.section}>VAULT</Text>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Switch vault, current ${vaultLabel}`}
              onPress={() => open(onOpenChannels)}
              style={({ pressed }) => [styles.item, pressed && styles.itemPressed]}
            >
              <View style={styles.itemIcon}>
                <Feather name="folder" size={17} color={palette.accent} />
              </View>
              <View style={styles.itemCopy}>
                <Text style={styles.itemTitle} numberOfLines={1}>
                  {vaultLabel}
                </Text>
                <Text style={styles.itemHint}>Tap to switch vault</Text>
              </View>
              <Feather name="chevron-right" size={18} color={palette.muted} />
            </Pressable>

            <View style={styles.divider} />

            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Settings"
              onPress={() => open(onOpenSettings)}
              style={({ pressed }) => [styles.item, pressed && styles.itemPressed]}
            >
              <View style={styles.itemIcon}>
                <Feather name="settings" size={17} color={palette.accent} />
              </View>
              <View style={styles.itemCopy}>
                <Text style={styles.itemTitle}>Settings</Text>
                <Text style={styles.itemHint}>Account, channels, theme</Text>
              </View>
              <Feather name="chevron-right" size={18} color={palette.muted} />
            </Pressable>

            <View style={styles.drawerFooter}>
              <Feather name="lock" size={12} color={palette.muted} />
              <Text style={styles.footerText}>
                Photos stay encrypted in your own Telegram channels.
              </Text>
            </View>
          </Animated.View>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Close menu"
            onPress={() => setMenuOpen(false)}
            style={styles.scrim}
          />
        </View>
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
      minHeight: 44,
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
      width: 44,
      height: 44,
      borderRadius: radius.pill,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      backgroundColor: colors.elevated,
      alignItems: 'center',
      justifyContent: 'center',
    },

    overlay: { flex: 1, flexDirection: 'row', backgroundColor: 'rgba(0,0,0,0.5)' },
    drawer: {
      height: '100%',
      paddingHorizontal: space(4),
      backgroundColor: colors.elevated,
      borderTopRightRadius: radius.lg,
      borderBottomRightRadius: radius.lg,
      gap: space(2),
    },
    scrim: { flex: 1, height: '100%' },
    drawerHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginBottom: space(3),
    },
    drawerBrand: { flexDirection: 'row', alignItems: 'center', gap: space(2.5) },
    drawerTitle: { fontSize: 17, fontWeight: '700', color: colors.ink },
    closeButton: {
      width: 36,
      height: 36,
      borderRadius: radius.pill,
      alignItems: 'center',
      justifyContent: 'center',
    },
    account: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: space(3),
      paddingVertical: space(2),
    },
    avatar: {
      width: 46,
      height: 46,
      borderRadius: radius.pill,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.accentSoft,
    },
    avatarText: { color: colors.accent, fontSize: 17, fontWeight: '700' },
    accountCopy: { flex: 1, gap: 3 },
    accountName: { fontSize: 16, fontWeight: '600', color: colors.ink },
    statusRow: { flexDirection: 'row', alignItems: 'center', gap: space(1.5) },
    statusDot: { width: 7, height: 7, borderRadius: 3.5 },
    accountMeta: { fontSize: 12, color: colors.muted, flexShrink: 1 },
    section: {
      marginTop: space(2),
      marginBottom: space(1),
      fontSize: 11,
      fontWeight: '700',
      letterSpacing: 0.8,
      color: colors.muted,
    },
    item: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: space(3),
      paddingVertical: space(3),
      paddingHorizontal: space(2),
      marginHorizontal: -space(2),
      borderRadius: radius.md,
      minHeight: 60,
    },
    itemPressed: { backgroundColor: colors.surface },
    itemIcon: {
      width: 38,
      height: 38,
      borderRadius: radius.sm,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.accentSoft,
    },
    itemCopy: { flex: 1, gap: 2 },
    itemTitle: { fontSize: 15, fontWeight: '600', color: colors.ink },
    itemHint: { fontSize: 12, color: colors.muted },
    divider: { height: StyleSheet.hairlineWidth, backgroundColor: colors.border, marginVertical: space(1) },
    drawerFooter: {
      marginTop: 'auto',
      flexDirection: 'row',
      alignItems: 'center',
      gap: space(2),
      paddingTop: space(4),
    },
    footerText: { flex: 1, fontSize: 11, lineHeight: 16, color: colors.muted },
  });
