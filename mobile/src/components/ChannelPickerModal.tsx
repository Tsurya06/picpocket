/**
 * Channel picker with the same pieces as the web modal: search, refresh,
 * owner badges, staged multi-select with Done, and "create a private channel".
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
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
import { useVault } from '../state/VaultProvider';
import { Button, Hint, Label, Notice } from '../ui';
import { radius, space, useStyles, useTheme, type Palette } from '../theme';

export interface ChannelPickerModalProps {
  readonly visible: boolean;
  readonly onClose: () => void;
}

export function ChannelPickerModal({
  visible,
  onClose,
}: ChannelPickerModalProps): React.JSX.Element {
  const {
    channels,
    selectedChannels,
    toggleChannel,
    refreshChannels,
    createChannel,
    busy,
    error,
    offline,
  } = useVault();
  const { palette } = useTheme();
  const styles = useStyles(createStyles);

  const [search, setSearch] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [title, setTitle] = useState('My PicPocket');
  const [localError, setLocalError] = useState<string | null>(null);

  /** Staged selection: taps only change this draft until Done is pressed. */
  const [draft, setDraft] = useState<Set<string>>(() => new Set());
  const wasVisible = useRef(false);
  useEffect(() => {
    if (visible && !wasVisible.current) {
      setDraft(new Set(selectedChannels.map((entry) => entry.id)));
    }
    wasVisible.current = visible;
  }, [selectedChannels, visible]);

  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase();
    if (!needle) return channels;
    return channels.filter((entry) =>
      `${entry.title} ${entry.username ?? ''}`.toLowerCase().includes(needle),
    );
  }, [channels, search]);

  const toggleDraft = (id: string): void => {
    setDraft((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const commit = (): void => {
    for (const entry of selectedChannels) {
      if (!draft.has(entry.id)) toggleChannel(entry);
    }
    for (const entry of channels) {
      if (draft.has(entry.id) && !selectedChannels.some((chosen) => chosen.id === entry.id)) {
        toggleChannel({ id: entry.id, title: entry.title });
      }
    }
    onClose();
  };

  const create = async (): Promise<void> => {
    const trimmed = title.trim();
    if (trimmed.length < 2) {
      setLocalError('Give the channel a name with at least 2 characters.');
      return;
    }
    setLocalError(null);
    try {
      const created = await createChannel(trimmed);
      setDraft((current) => new Set(current).add(created.id));
      setShowCreate(false);
      setTitle('My PicPocket');
    } catch (failure) {
      setLocalError(
        failure instanceof Error ? failure.message : 'Telegram refused to create the channel.',
      );
    }
  };

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
        <View style={styles.topBar}>
          <Text style={styles.title}>Choose your photo channels</Text>
          <View style={styles.topActions}>
            <Pressable
              accessibilityLabel="Refresh channel list"
              onPress={() => void refreshChannels()}
              style={styles.iconButton}
            >
              {busy ? (
                <ActivityIndicator size="small" color={palette.muted} />
              ) : (
                <Feather name="refresh-cw" size={17} color={palette.muted} />
              )}
            </Pressable>
            <Pressable accessibilityLabel="Close" onPress={onClose} style={styles.iconButton}>
              <Feather name="x" size={20} color={palette.muted} />
            </Pressable>
          </View>
        </View>

        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <Hint>
            Chats you pick here become your photo library. New uploads are encrypted; photos already
            in them show up automatically.
          </Hint>

          <View style={styles.searchRow}>
            <Feather name="search" size={15} color={palette.muted} />
            <TextInput
              style={styles.searchInput}
              value={search}
              onChangeText={setSearch}
              placeholder="Search by name"
              placeholderTextColor={palette.muted}
              autoCapitalize="none"
              autoCorrect={false}
            />
          </View>

          {offline ? (
            <Notice tone="info">
              You are offline. Showing your saved channels; tap refresh to reconnect.
            </Notice>
          ) : null}
          {error ? <Notice tone="error">{error}</Notice> : null}
          {localError ? <Notice tone="error">{localError}</Notice> : null}

          <View style={styles.list}>
            {filtered.map((entry) => {
              const active = draft.has(entry.id);
              return (
                <Pressable
                  key={entry.id}
                  accessibilityRole="switch"
                  accessibilityState={{ checked: active }}
                  onPress={() => toggleDraft(entry.id)}
                  style={[styles.row, active && styles.rowActive]}
                >
                  <View style={styles.avatar}>
                    <Text style={styles.avatarText}>
                      {(entry.title.trim().charAt(0) || '#').toUpperCase()}
                    </Text>
                  </View>
                  <View style={styles.rowText}>
                    <View style={styles.rowTitleLine}>
                      <Text style={styles.rowTitle} numberOfLines={1}>
                        {entry.title}
                      </Text>
                      {entry.isCreator ? <Text style={styles.owner}>Owner</Text> : null}
                    </View>
                    <Text style={styles.rowMeta}>
                      {entry.kind === 'supergroup'
                        ? 'Supergroup'
                        : entry.kind === 'group'
                          ? 'Group'
                          : 'Channel'}
                      {entry.username ? ` · @${entry.username}` : ''}
                    </Text>
                  </View>
                  <View style={[styles.check, active && styles.checkActive]}>
                    {active ? <Feather name="check" size={13} color={palette.accentInk} /> : null}
                  </View>
                </Pressable>
              );
            })}
            {filtered.length === 0 && !busy ? (
              <Text style={styles.empty}>
                {channels.length === 0
                  ? offline
                    ? 'You are offline. Saved channels will appear when Telegram reconnects.'
                    : 'No chats found yet. Create a private one below.'
                  : 'No chat matches that search.'}
              </Text>
            ) : null}
          </View>

          {showCreate ? (
            <View style={styles.createBox}>
              <Text style={styles.createTitle}>
                <Feather name="lock" size={14} color={palette.accent} /> New private vault channel
              </Text>
              <Hint>Only you can post in it, and nobody can join without an invite link you share.</Hint>
              <Label>Channel name</Label>
              <TextInput
                style={styles.input}
                value={title}
                onChangeText={setTitle}
                maxLength={80}
                placeholder="Channel name"
                placeholderTextColor={palette.muted}
              />
              <Button
                label={busy ? 'Creating…' : 'Create channel'}
                icon={<Feather name="plus" size={16} color={palette.accentInk} />}
                busy={busy}
                disabled={offline}
                onPress={() => void create()}
              />
            </View>
          ) : (
            <Button
              label="Create new private vault channel"
              variant="secondary"
              icon={<Feather name="plus" size={16} color={palette.ink} />}
              disabled={offline}
              onPress={() => setShowCreate(true)}
            />
          )}
        </ScrollView>

        <View style={styles.footer}>
          <Text style={styles.footerText}>
            {draft.size === 0
              ? 'Nothing selected yet'
              : `${draft.size} chat${draft.size === 1 ? '' : 's'} selected`}
          </Text>
          <View style={styles.footerActions}>
            <Button label="Cancel" variant="ghost" small onPress={onClose} />
            <Button label="Done" small disabled={draft.size === 0} onPress={commit} />
          </View>
        </View>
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
      justifyContent: 'space-between',
      paddingHorizontal: space(4),
      paddingVertical: space(3),
    },
    title: { fontSize: 18, fontWeight: '600', color: colors.ink, flex: 1 },
    topActions: { flexDirection: 'row', alignItems: 'center', gap: space(1) },
    iconButton: {
      width: 38,
      height: 38,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: radius.pill,
    },
    content: { padding: space(4), gap: space(3), paddingBottom: space(8) },
    searchRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: space(2),
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      borderRadius: radius.md,
      paddingHorizontal: space(3),
      backgroundColor: colors.surface,
      minHeight: 44,
    },
    searchInput: { flex: 1, fontSize: 14, color: colors.ink, paddingVertical: space(2) },
    list: { gap: space(2) },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: space(3),
      padding: space(3),
      borderRadius: radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      backgroundColor: colors.elevated,
    },
    rowActive: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
    avatar: {
      width: 40,
      height: 40,
      borderRadius: radius.pill,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.surface,
    },
    avatarText: { fontSize: 14, fontWeight: '600', color: colors.accent },
    rowText: { flex: 1, gap: 2 },
    rowTitleLine: { flexDirection: 'row', alignItems: 'center', gap: space(2) },
    rowTitle: { fontSize: 14, fontWeight: '500', color: colors.ink, flexShrink: 1 },
    owner: {
      fontSize: 9,
      fontWeight: '600',
      color: colors.muted,
      backgroundColor: colors.surface,
      paddingHorizontal: space(1.5),
      paddingVertical: 1,
      borderRadius: radius.pill,
      overflow: 'hidden',
    },
    rowMeta: { fontSize: 11, color: colors.muted },
    check: {
      width: 22,
      height: 22,
      borderRadius: radius.pill,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      alignItems: 'center',
      justifyContent: 'center',
    },
    checkActive: { backgroundColor: colors.accent, borderColor: colors.accent },
    empty: {
      fontSize: 12,
      color: colors.muted,
      textAlign: 'center',
      paddingVertical: space(6),
      borderWidth: StyleSheet.hairlineWidth,
      borderStyle: 'dashed',
      borderColor: colors.border,
      borderRadius: radius.md,
    },
    createBox: {
      gap: space(2),
      padding: space(4),
      borderRadius: radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      backgroundColor: colors.surface,
    },
    createTitle: { fontSize: 14, fontWeight: '600', color: colors.ink },
    input: {
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      borderRadius: radius.md,
      paddingHorizontal: space(3),
      paddingVertical: space(3),
      fontSize: 15,
      color: colors.ink,
      backgroundColor: colors.bg,
      minHeight: 44,
    },
    footer: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: space(3),
      paddingHorizontal: space(4),
      paddingTop: space(3),
      paddingBottom: space(3),
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: colors.border,
      backgroundColor: colors.elevated,
    },
    footerText: { fontSize: 12, color: colors.muted, flexShrink: 1 },
    footerActions: { flexDirection: 'row', alignItems: 'center', gap: space(2) },
  });
