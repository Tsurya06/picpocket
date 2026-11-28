/**
 * Country code dropdown, matching the web app's phone field: a compact button
 * that shows the flag and dial code, opening a searchable list.
 */
import { useMemo, useState } from 'react';
import { FlatList, Modal, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { COUNTRIES, type Country } from '../lib/countries';
import { radius, space, useStyles, useTheme, type Palette } from '../theme';

export function CountryPicker({
  value,
  onChange,
}: {
  value: Country;
  onChange: (country: Country) => void;
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const { palette } = useTheme();
  const styles = useStyles(createStyles);

  const list = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return COUNTRIES;
    return COUNTRIES.filter(
      (country) =>
        country.name.toLowerCase().includes(needle) ||
        country.dial.includes(needle) ||
        country.code.toLowerCase() === needle,
    );
  }, [query]);

  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Country code ${value.dial}`}
        onPress={() => setOpen(true)}
        style={styles.trigger}
      >
        <Text style={styles.triggerFlag}>{value.flag}</Text>
        <Text style={styles.triggerDial}>{value.dial}</Text>
        <Text style={styles.chevron}>▾</Text>
      </Pressable>

      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <View style={styles.overlay}>
          <View style={styles.sheet}>
            <View style={styles.sheetHead}>
              <Text style={styles.sheetTitle}>Country code</Text>
              <Pressable accessibilityRole="button" onPress={() => setOpen(false)}>
                <Text style={styles.close}>Close</Text>
              </Pressable>
            </View>
            <TextInput
              style={styles.search}
              value={query}
              onChangeText={setQuery}
              placeholder="Search country or code"
              placeholderTextColor={palette.muted}
              autoCorrect={false}
            />
            <FlatList
              data={list}
              keyExtractor={(country) => country.code}
              keyboardShouldPersistTaps="handled"
              style={styles.list}
              renderItem={({ item }) => (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    onChange(item);
                    setQuery('');
                    setOpen(false);
                  }}
                  style={({ pressed }) => [
                    styles.row,
                    item.code === value.code && styles.rowActive,
                    pressed && styles.rowPressed,
                  ]}
                >
                  <Text style={styles.rowFlag}>{item.flag}</Text>
                  <Text style={styles.rowName} numberOfLines={1}>
                    {item.name}
                  </Text>
                  <Text style={styles.rowDial}>{item.dial}</Text>
                </Pressable>
              )}
            />
          </View>
        </View>
      </Modal>
    </>
  );
}

const createStyles = (colors: Palette) =>
  StyleSheet.create({
    trigger: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: space(1.5),
      paddingHorizontal: space(3),
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      borderRadius: radius.md,
      backgroundColor: colors.bg,
      minHeight: 48,
    },
    triggerFlag: { fontSize: 18 },
    triggerDial: { fontSize: 15, color: colors.ink, fontWeight: '600' },
    chevron: { fontSize: 12, color: colors.muted },
    overlay: { flex: 1, backgroundColor: 'rgba(15, 20, 30, 0.45)', justifyContent: 'flex-end' },
    sheet: {
      maxHeight: '80%',
      backgroundColor: colors.bg,
      borderTopLeftRadius: radius.lg,
      borderTopRightRadius: radius.lg,
      padding: space(4),
      gap: space(3),
    },
    sheetHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    sheetTitle: { fontSize: 16, fontWeight: '600', color: colors.ink },
    close: { fontSize: 13, color: colors.accent, fontWeight: '600' },
    search: {
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      borderRadius: radius.md,
      paddingHorizontal: space(3),
      paddingVertical: space(2.5),
      fontSize: 15,
      color: colors.ink,
      backgroundColor: colors.surface,
    },
    list: { maxHeight: 420 },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: space(3),
      paddingVertical: space(3),
      paddingHorizontal: space(2),
      borderRadius: radius.sm,
    },
    rowActive: { backgroundColor: colors.accentSoft },
    rowPressed: { opacity: 0.6 },
    rowFlag: { fontSize: 18 },
    rowName: { flex: 1, fontSize: 14, color: colors.ink },
    rowDial: { fontSize: 13, color: colors.muted },
  });
