/**
 * Modal bottom sheet for folder backup configuration. Saves immediately on
 * every toggle, folder chip, or schedule change (no Save button).
 */
import { useState, type JSX } from 'react';
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import DateTimePicker, { type DateTimePickerEvent } from '@react-native-community/datetimepicker';
import Feather from '@expo/vector-icons/Feather';
import type { FolderSchedule } from '../lib/folders/schedule';
import type { FolderSyncController } from '../lib/folders/useFolderSync';
import { normalizeSyncTime } from '../lib/schedule';
import { NativeIge } from '../../modules/native-ige';
import { useStyles, useTheme, type Palette } from '../theme';
import { Button, Chip, ProgressBar, Row, Segmented, Toggle } from '../ui';
import { BottomDrawer } from './BottomDrawer';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

const timeToDate = (time: string): Date => {
  const [hour, minute] = normalizeSyncTime(time).split(':').map(Number);
  const date = new Date();
  date.setHours(hour ?? 2, minute ?? 0, 0, 0);
  return date;
};

const dateToTime = (date: Date): string =>
  `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;

export function BackupSettingsSheet({
  visible,
  controller,
  batchProgress = null,
  refreshing = false,
  onRefresh,
  onClose,
}: {
  readonly visible: boolean;
  readonly controller: FolderSyncController;
  readonly batchProgress?: { readonly done: number; readonly total: number } | null;
  readonly refreshing?: boolean;
  readonly onRefresh?: () => void;
  readonly onClose: () => void;
}): JSX.Element {
  const styles = useStyles(createStyles);
  const { mode, palette } = useTheme();
  const [timePickerOpen, setTimePickerOpen] = useState(false);

  const { settings, error, chooseFolder, removeFolder, saveSchedule } = controller;

  const [optimisticAuto, setOptimisticAuto] = useState(settings.autoSync);
  const [prevAuto, setPrevAuto] = useState(settings.autoSync);
  if (prevAuto !== settings.autoSync) {
    setPrevAuto(settings.autoSync);
    setOptimisticAuto(settings.autoSync);
  }

  const commit = (patch: Partial<{
    autoSync: boolean;
    schedule: FolderSchedule;
    weekday: number;
    time: string;
  }>): void => {
    const nextAuto = patch.autoSync ?? optimisticAuto;
    void saveSchedule({
      autoSync: nextAuto,
      instantUpload: nextAuto,
      schedule: patch.schedule ?? settings.schedule,
      weekday: patch.weekday ?? settings.weekday,
      time: patch.time ?? settings.time,
    });
  };

  const handleTimeChange = (event: DateTimePickerEvent, selected?: Date): void => {
    if (Platform.OS !== 'ios') setTimePickerOpen(false);
    if (event.type === 'dismissed' || !selected) return;
    commit({ time: dateToTime(selected) });
  };

  return (
    <BottomDrawer visible={visible} onClose={onClose} initialHeightRatio={0.56} maxHeightRatio={0.88}>
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.sheet}
      >
        <Text style={styles.title}>Backup settings</Text>

        {controller.progress ? (
          <ProgressBar
            fraction={
              controller.progress.total > 0
                ? (controller.progress.done + controller.progress.fraction) /
                  controller.progress.total
                : 0.15
            }
            label={
              controller.progress.phase === 'scanning'
                ? controller.progress.done > 0
                  ? `Finding new photos… (${controller.progress.done} found)`
                  : 'Finding new photos…'
                : `Backing up ${Math.min(controller.progress.done + 1, controller.progress.total)} of ${controller.progress.total}…`
            }
          />
        ) : batchProgress ? (
          <ProgressBar
            fraction={
              batchProgress.total > 0 ? batchProgress.done / batchProgress.total : 0
            }
            label={`Backing up ${Math.min(batchProgress.done + 1, batchProgress.total)} of ${batchProgress.total}…`}
          />
        ) : refreshing ? (
          <ProgressBar fraction={0.35} label="Checking for new photos…" />
        ) : controller.notice ? (
          <Text style={styles.noticeText}>{controller.notice}</Text>
        ) : null}

        <View style={styles.actionsRow}>
          <View style={styles.actionItem}>
            {controller.busy ? (
              <Button
                label="Stop"
                variant="danger"
                small
                icon={<Feather name="square" size={13} color={palette.danger} />}
                onPress={controller.stop}
              />
            ) : (
              <Button
                label="Back up now"
                variant="primary"
                small
                disabled={settings.folders.length === 0 || refreshing}
                icon={<Feather name="upload-cloud" size={14} color={palette.accentInk} />}
                onPress={controller.syncNow}
              />
            )}
          </View>
          {onRefresh ? (
            <View style={styles.actionItem}>
              <Button
                label={refreshing ? 'Checking…' : 'Check again'}
                variant="secondary"
                small
                busy={refreshing}
                disabled={controller.busy || refreshing}
                icon={<Feather name="refresh-cw" size={13} color={palette.ink} />}
                onPress={onRefresh}
              />
            </View>
          ) : null}
        </View>

          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.foldersRow}
          >
            {settings.folders.map((folder) => (
              <View key={folder.uri} style={styles.folderChip}>
                <Feather name="folder" size={14} color={palette.muted} />
                <Text style={styles.folderChipText} numberOfLines={1}>
                  {folder.name}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Remove ${folder.name}`}
                  hitSlop={8}
                  onPress={() => void removeFolder(folder.uri)}
                >
                  <Feather name="x" size={14} color={palette.muted} />
                </Pressable>
              </View>
            ))}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Add folder"
              onPress={() => void chooseFolder()}
              style={({ pressed }) => [styles.addChip, pressed && { opacity: 0.7 }]}
            >
              <Feather name="plus" size={14} color={palette.ink} />
              <Text style={styles.addChipText}>Add folder</Text>
            </Pressable>
          </ScrollView>

          <View style={styles.toggleBlock}>
            <Toggle
              label="Automatic backup"
              description="Uploads new files in the background automatically and runs on your schedule."
              value={optimisticAuto}
              onValueChange={(next) => {
                if (
                  next &&
                  Platform.OS === 'android' &&
                  NativeIge &&
                  !NativeIge.isBatteryOptimizationIgnored()
                ) {
                  commit({ autoSync: true });
                  return;
                }
                setOptimisticAuto(next);
                commit({ autoSync: next });
              }}
            />
            {error ? <Text style={styles.errorText}>{error}</Text> : null}
            {optimisticAuto &&
            Platform.OS === 'android' &&
            NativeIge?.canOpenAutostartSettings?.() ? (
              <Pressable
                accessibilityRole="button"
                onPress={() => NativeIge?.openAutostartSettings?.()}
                style={({ pressed }) => [styles.autostartRow, pressed && { opacity: 0.7 }]}
              >
                <Feather name="zap" size={14} color={palette.accent} />
                <Text style={styles.autostartText}>
                  Allow Autostart so backup runs even after app is killed
                </Text>
                <Feather name="chevron-right" size={14} color={palette.muted} />
              </Pressable>
            ) : null}
          </View>

          <View style={styles.scheduleRow}>
            <View style={styles.segmentedWrap}>
              <Segmented
                options={[
                  { value: 'daily', label: 'Daily' },
                  { value: 'weekly', label: 'Weekly' },
                ]}
                value={settings.schedule}
                onChange={(next) => commit({ schedule: next })}
              />
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Pick backup time"
              onPress={() => setTimePickerOpen(true)}
              style={({ pressed }) => [styles.timePill, pressed && { opacity: 0.7 }]}
            >
              <Feather name="clock" size={14} color={palette.muted} />
              <Text style={styles.timeText}>{normalizeSyncTime(settings.time)}</Text>
              <Feather name="chevron-down" size={14} color={palette.muted} />
            </Pressable>
          </View>

          {settings.schedule === 'weekly' ? (
            <View style={styles.weekdaysRow}>
              <Row>
                {WEEKDAYS.map((label, index) => (
                  <Chip
                    key={label}
                    label={label}
                    active={settings.weekday === index}
                    onPress={() => commit({ weekday: index })}
                  />
                ))}
              </Row>
            </View>
          ) : null}

          {timePickerOpen ? (
            <View style={styles.pickerWrap}>
              <DateTimePicker
                value={timeToDate(settings.time)}
                mode="time"
                is24Hour
                display={Platform.OS === 'ios' ? 'spinner' : 'default'}
                themeVariant={mode}
                onChange={handleTimeChange}
              />
              {Platform.OS === 'ios' ? (
                <Pressable onPress={() => setTimePickerOpen(false)} style={styles.doneButton}>
                  <Text style={styles.doneText}>Done</Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}
      </ScrollView>
    </BottomDrawer>
  );
}

const createStyles = (colors: Palette) =>
  StyleSheet.create({
    sheet: {
      paddingHorizontal: 20,
      paddingTop: 4,
      paddingBottom: 12,
      gap: 16,
    },
    title: {
      fontSize: 19,
      fontWeight: '500',
      color: colors.ink,
    },
    noticeText: {
      fontSize: 13,
      color: colors.muted,
    },
    actionsRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
    },
    actionItem: {
      flex: 1,
    },
    foldersRow: {
      gap: 8,
      alignItems: 'center',
      paddingVertical: 2,
    },
    folderChip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      backgroundColor: 'rgba(255, 255, 255, 0.06)',
      borderRadius: 8,
      paddingHorizontal: 10,
      paddingVertical: 7,
      maxWidth: 160,
    },
    folderChipText: {
      fontSize: 13,
      fontWeight: '500',
      color: colors.ink,
    },
    addChip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      borderRadius: 8,
      paddingHorizontal: 10,
      paddingVertical: 7,
    },
    addChipText: {
      fontSize: 13,
      fontWeight: '500',
      color: colors.ink,
    },
    toggleBlock: {
      gap: 4,
    },
    errorText: {
      fontSize: 12,
      color: colors.danger,
      paddingTop: 2,
    },
    autostartRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      marginTop: 6,
      paddingHorizontal: 12,
      paddingVertical: 9,
      borderRadius: 10,
      backgroundColor: 'rgba(255, 255, 255, 0.05)',
    },
    autostartText: {
      flex: 1,
      fontSize: 12,
      color: colors.muted,
    },
    divider: {
      height: StyleSheet.hairlineWidth,
      backgroundColor: colors.border,
    },
    scheduleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
    },
    segmentedWrap: {
      flex: 1,
    },
    timePill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      backgroundColor: 'rgba(255, 255, 255, 0.06)',
      borderRadius: 999,
      paddingHorizontal: 12,
      paddingVertical: 9,
    },
    timeText: {
      fontSize: 13,
      fontWeight: '500',
      color: colors.ink,
      fontVariant: ['tabular-nums'],
    },
    weekdaysRow: {
      paddingTop: 2,
    },
    pickerWrap: {
      alignItems: 'center',
    },
    doneButton: {
      paddingVertical: 6,
      paddingHorizontal: 12,
    },
    doneText: {
      fontSize: 14,
      fontWeight: '500',
      color: colors.accent,
    },
  });
