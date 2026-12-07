/**
 * Gallery date filter: All time / Today / 7 days / 30 days / This year, plus a
 * native date picker for custom From / To ranges.
 */
import { useState } from 'react';
import { Modal, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import DateTimePicker, {
  type DateTimePickerEvent,
} from '@react-native-community/datetimepicker';
import Feather from '@expo/vector-icons/Feather';
import { Button, Chip, Label } from '../ui';
import { radius, space, useStyles, useTheme, type Palette } from '../theme';

export interface DateFilterProps {
  readonly from: string;
  readonly to: string;
  readonly onChange: (from: string, to: string) => void;
}

type Preset = 'all' | 'today' | '7d' | '30d' | 'year';

const isoDay = (date: Date): string => {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
};

const parseIsoDay = (value: string): Date => {
  if (!value) return new Date();
  const parsed = new Date(`${value}T12:00:00`);
  return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
};

const daysAgo = (days: number): string => {
  const date = new Date();
  date.setDate(date.getDate() - days);
  return isoDay(date);
};

const shortDate = (value: string): string => {
  const date = new Date(`${value}T12:00:00`);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
};

const PRESETS: readonly { value: Preset; label: string }[] = [
  { value: 'all', label: 'All time' },
  { value: 'today', label: 'Today' },
  { value: '7d', label: '7 days' },
  { value: '30d', label: '30 days' },
  { value: 'year', label: 'This year' },
];

const rangeFor = (preset: Preset): { from: string; to: string } => {
  const today = isoDay(new Date());
  if (preset === 'all') return { from: '', to: '' };
  if (preset === 'today') return { from: today, to: today };
  if (preset === '7d') return { from: daysAgo(6), to: today };
  if (preset === '30d') return { from: daysAgo(29), to: today };
  return { from: `${new Date().getFullYear()}-01-01`, to: today };
};

export function DateFilter({ from, to, onChange }: DateFilterProps): React.JSX.Element {
  const styles = useStyles(createStyles);
  const { palette } = useTheme();
  const [open, setOpen] = useState(false);
  const [draftFrom, setDraftFrom] = useState(from);
  const [draftTo, setDraftTo] = useState(to);
  const [picking, setPicking] = useState<'from' | 'to' | null>(null);
  const [prevOpen, setPrevOpen] = useState(open);

  if (prevOpen !== open) {
    setPrevOpen(open);
    if (open) {
      setDraftFrom(from);
      setDraftTo(to);
      setPicking(null);
    }
  }

  const active = Boolean(from || to);
  const currentPreset = PRESETS.find((preset) => {
    const range = rangeFor(preset.value);
    return range.from === from && range.to === to;
  })?.value;
  const label =
    from && to
      ? from === to
        ? shortDate(from)
        : `${shortDate(from)} – ${shortDate(to)}`
      : from
        ? `From ${shortDate(from)}`
        : to
          ? `Until ${shortDate(to)}`
          : 'All dates';

  const apply = (preset: Preset): void => {
    const range = rangeFor(preset);
    setDraftFrom(range.from);
    setDraftTo(range.to);
    onChange(range.from, range.to);
    setOpen(false);
  };

  const handleDatePicked = (event: DateTimePickerEvent, selected?: Date): void => {
    const target = picking;
    if (Platform.OS !== 'ios') setPicking(null);
    if (event.type === 'dismissed' || !selected || !target) return;
    const formatted = isoDay(selected);
    if (target === 'from') setDraftFrom(formatted);
    else setDraftTo(formatted);
  };

  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Filter by date"
        accessibilityState={{ selected: active }}
        onPress={() => setOpen(true)}
        style={[styles.trigger, active && styles.triggerActive]}
      >
        <Feather name="calendar" size={13} color={active ? palette.accent : palette.muted} />
        <Text style={[styles.triggerText, active && styles.triggerTextActive]} numberOfLines={1}>
          {label}
        </Text>
        <Feather name="chevron-down" size={13} color={active ? palette.accent : palette.muted} />
      </Pressable>

      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable style={styles.backdrop} onPress={() => setOpen(false)}>
          <Pressable style={styles.sheet} onPress={() => undefined}>
            <View style={styles.sheetHead}>
              <Text style={styles.sheetTitle}>Filter by date</Text>
              <Pressable
                accessibilityLabel="Clear date filter"
                onPress={() => {
                  onChange('', '');
                  setOpen(false);
                }}
                style={styles.clear}
              >
                <Feather name="x" size={13} color={palette.muted} />
                <Text style={styles.clearText}>Clear</Text>
              </Pressable>
            </View>

            <View style={styles.presets}>
              {PRESETS.map((preset) => (
                <Chip
                  key={preset.value}
                  label={preset.label}
                  active={currentPreset === preset.value}
                  onPress={() => apply(preset.value)}
                />
              ))}
            </View>

            <View style={styles.rangeRow}>
              <View style={styles.rangeField}>
                <Label>From</Label>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Pick start date"
                  onPress={() => setPicking('from')}
                  style={styles.dateButton}
                >
                  <Feather name="calendar" size={14} color={palette.muted} />
                  <Text
                    style={[styles.dateText, !draftFrom && styles.datePlaceholder]}
                    numberOfLines={1}
                  >
                    {draftFrom ? shortDate(draftFrom) : 'Select date'}
                  </Text>
                </Pressable>
              </View>
              <View style={styles.rangeField}>
                <Label>To</Label>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Pick end date"
                  onPress={() => setPicking('to')}
                  style={styles.dateButton}
                >
                  <Feather name="calendar" size={14} color={palette.muted} />
                  <Text
                    style={[styles.dateText, !draftTo && styles.datePlaceholder]}
                    numberOfLines={1}
                  >
                    {draftTo ? shortDate(draftTo) : 'Select date'}
                  </Text>
                </Pressable>
              </View>
            </View>

            {picking ? (
              <DateTimePicker
                value={parseIsoDay(picking === 'from' ? draftFrom : draftTo)}
                mode="date"
                maximumDate={new Date()}
                display={Platform.OS === 'ios' ? 'inline' : 'default'}
                onChange={handleDatePicked}
              />
            ) : null}

            <View style={styles.actions}>
              <Button
                label="Apply"
                small
                onPress={() => {
                  onChange(draftFrom.trim(), draftTo.trim());
                  setOpen(false);
                }}
              />
            </View>
          </Pressable>
        </Pressable>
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
      paddingVertical: space(2),
      borderRadius: radius.pill,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      backgroundColor: colors.elevated,
      maxWidth: 150,
    },
    triggerActive: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
    triggerText: { fontSize: 12, fontWeight: '500', color: colors.muted, flexShrink: 1 },
    triggerTextActive: { color: colors.accent },
    backdrop: {
      flex: 1,
      backgroundColor: 'rgba(0,0,0,0.45)',
      justifyContent: 'center',
      padding: space(4),
    },
    sheet: {
      borderRadius: radius.lg,
      backgroundColor: colors.elevated,
      padding: space(4),
      gap: space(3),
    },
    sheetHead: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    sheetTitle: { fontSize: 15, fontWeight: '600', color: colors.ink },
    clear: { flexDirection: 'row', alignItems: 'center', gap: space(1) },
    clearText: { fontSize: 11, fontWeight: '500', color: colors.muted },
    presets: { flexDirection: 'row', flexWrap: 'wrap', gap: space(2), rowGap: space(2) },
    rangeRow: { flexDirection: 'row', gap: space(3) },
    rangeField: { flex: 1, gap: 4 },
    dateButton: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: space(2),
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      borderRadius: radius.md,
      paddingHorizontal: space(3),
      paddingVertical: space(2.5),
      backgroundColor: colors.bg,
      minHeight: 42,
    },
    dateText: { fontSize: 13, color: colors.ink, flex: 1 },
    datePlaceholder: { color: colors.muted },
    actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: space(2) },
  });
