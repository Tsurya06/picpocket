/**
 * Folder sync card on the On Phone tab.
 *
 * Compact single-line header when collapsed, with an inline Stop action while
 * syncing. Expanding reveals folder actions and the schedule editor — changes
 * to Automatic / Daily / Weekly / Time stay as local drafts until saved.
 */
import { useState, type JSX } from 'react';
import {
  LayoutAnimation,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import DateTimePicker, {
  type DateTimePickerEvent,
} from '@react-native-community/datetimepicker';
import Feather from '@expo/vector-icons/Feather';
import { useTheme } from '../theme';
import { Button, Chip, ProgressBar, Row, Segmented, Toggle } from '../ui';
import type { FolderSyncController } from '../lib/folders/useFolderSync';
import type { FolderSchedule } from '../lib/folders/schedule';
import type { FolderSyncProgress } from '../lib/folders/types';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const timeToDate = (hhmm: string): Date => {
  const [hStr, mStr] = hhmm.split(':');
  const h = Number(hStr);
  const m = Number(mStr);
  const date = new Date();
  date.setHours(Number.isFinite(h) ? h : 3, Number.isFinite(m) ? m : 0, 0, 0);
  return date;
};

const dateToTime = (date: Date): string =>
  `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;

const formatTimeLabel = (hhmm: string): string =>
  timeToDate(hhmm).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

const formatBackgroundAt = (at: number | null): string => {
  if (at === null) return 'Scheduled when saved';
  const date = new Date(at);
  return `${date.toLocaleDateString(undefined, { weekday: 'short' })} · ${date.toLocaleTimeString(
    undefined,
    { hour: 'numeric', minute: '2-digit' },
  )}`;
};

const progressText = (progress: FolderSyncProgress): string =>
  progress.phase === 'scanning'
    ? `Scanning · ${progress.done} found`
    : `Uploading ${Math.min(progress.done + 1, progress.total)} of ${progress.total}`;

export interface FolderSyncCardProps {
  readonly controller: FolderSyncController;
}

export function FolderSyncCard({ controller }: FolderSyncCardProps): JSX.Element {
  const { palette } = useTheme();
  const [open, setOpen] = useState(false);
  const [timePickerOpen, setTimePickerOpen] = useState(false);
  const {
    settings,
    busy,
    checking,
    progress,
    error,
    notice,
    nextRunAt,
    channelId,
    chooseFolder,
    removeFolder,
    forgetFolder,
    saveSchedule,
    syncNow,
    stop,
    pause,
    resume,
  } = controller;

  const [draftAuto, setDraftAuto] = useState(settings.autoSync);
  const [draftSchedule, setDraftSchedule] = useState<FolderSchedule>(settings.schedule);
  const [draftWeekday, setDraftWeekday] = useState(settings.weekday);
  const [draftTime, setDraftTime] = useState(settings.time);
  const [saving, setSaving] = useState(false);

  const [prevSavedKey, setPrevSavedKey] = useState(
    `${settings.autoSync}|${settings.schedule}|${settings.weekday}|${settings.time}`,
  );
  const savedKey = `${settings.autoSync}|${settings.schedule}|${settings.weekday}|${settings.time}`;
  if (prevSavedKey !== savedKey) {
    setPrevSavedKey(savedKey);
    setDraftAuto(settings.autoSync);
    setDraftSchedule(settings.schedule);
    setDraftWeekday(settings.weekday);
    setDraftTime(settings.time);
  }

  const dirty =
    draftAuto !== settings.autoSync ||
    draftSchedule !== settings.schedule ||
    draftWeekday !== settings.weekday ||
    draftTime !== settings.time;

  const toggleOpen = (): void => {
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setOpen((value) => !value);
  };

  const handleTimeChange = (event: DateTimePickerEvent, selected?: Date): void => {
    if (Platform.OS !== 'ios') setTimePickerOpen(false);
    if (event.type === 'dismissed' || !selected) return;
    setDraftTime(dateToTime(selected));
  };

  const commitSchedule = async (): Promise<void> => {
    if (saving) return;
    setSaving(true);
    try {
      await saveSchedule({
        autoSync: draftAuto,
        instantUpload: draftAuto,
        schedule: draftSchedule,
        weekday: draftWeekday,
        time: draftTime,
      });
    } finally {
      setSaving(false);
    }
  };

  const progressFraction =
    progress === null
      ? 0
      : progress.phase === 'scanning' || progress.total === 0
        ? 0
        : (progress.done + progress.fraction) / progress.total;

  const folderCount = settings.folders.length;

  const status = progress
    ? progressText(progress)
    : checking
      ? 'Checking folders…'
      : folderCount === 0
        ? 'Pick a folder to back up'
        : settings.paused
          ? 'Paused · tap Resume to continue'
          : !settings.autoSync
            ? 'Manual backup · tap to configure'
            : `Auto · ${formatBackgroundAt(nextRunAt)}`;

  const note = error ?? (checking ? null : notice ?? settings.lastNote);

  return (
    <View
      style={[
        styles.container,
        { borderColor: palette.border, backgroundColor: palette.surface },
      ]}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={open ? 'Hide folder sync settings' : 'Show folder sync settings'}
        onPress={toggleOpen}
        style={styles.row}
      >
        <View style={[styles.icon, { backgroundColor: palette.accentSoft }]}>
          <Feather
            name={busy ? 'upload-cloud' : 'folder'}
            size={15}
            color={palette.accent}
          />
        </View>
        <View style={styles.copy}>
          <Text style={[styles.title, { color: palette.ink }]} numberOfLines={1}>
            {folderCount === 0
              ? 'Folder backup'
              : folderCount === 1
                ? (settings.folders[0]?.name ?? 'Folder backup')
                : `${folderCount} folders`}
          </Text>
          <Text style={[styles.status, { color: palette.muted }]} numberOfLines={1}>
            {status}
          </Text>
        </View>
        {busy ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Pause sync"
            hitSlop={8}
            onPress={(event) => {
              event.stopPropagation();
              pause();
            }}
            style={[styles.stopPill, { backgroundColor: palette.dangerSoft }]}
          >
            <Text style={[styles.stopPillText, { color: palette.danger }]}>Pause</Text>
          </Pressable>
        ) : settings.paused && folderCount > 0 ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Resume backup"
            hitSlop={8}
            onPress={(event) => {
              event.stopPropagation();
              resume();
            }}
            style={[styles.stopPill, { backgroundColor: palette.accentSoft }]}
          >
            <Text style={[styles.stopPillText, { color: palette.accent }]}>Resume</Text>
          </Pressable>
        ) : null}
        <Feather name={open ? 'chevron-up' : 'chevron-down'} size={17} color={palette.muted} />
      </Pressable>

      {progress ? (
        <View style={styles.progress}>
          <ProgressBar fraction={progressFraction} />
        </View>
      ) : null}

      {!open && note ? (
        <Text
          style={[styles.inlineNote, { color: error ? palette.danger : palette.muted }]}
          numberOfLines={2}
        >
          {note}
        </Text>
      ) : null}

      {open ? (
        <View style={styles.body}>
          <Row>
            <Button
              label={folderCount === 0 ? 'Choose folder' : 'Add folder'}
              small
              variant="secondary"
              icon={<Feather name="folder" size={14} color={palette.ink} />}
              onPress={() => void chooseFolder()}
            />
            {folderCount > 0 && !settings.paused ? (
              <Button
                label={busy ? 'Syncing…' : 'Sync now'}
                small
                busy={busy}
                disabled={!channelId || checking || busy}
                onPress={syncNow}
              />
            ) : null}
            {settings.paused && folderCount > 0 && !busy ? (
              <Button
                label="Resume"
                small
                disabled={!channelId || checking}
                onPress={resume}
              />
            ) : null}
            {busy ? <Button label="Pause" small variant="secondary" onPress={pause} /> : null}
            {busy ? <Button label="Stop" small variant="danger" onPress={stop} /> : null}
          </Row>

          {!channelId ? (
            <Text style={[styles.hint, { color: palette.danger }]}>
              Pick a vault channel first, in Settings.
            </Text>
          ) : null}

          {folderCount > 0 ? (
            <View style={styles.folderList}>
              {settings.folders.map((folder) => (
                <View
                  key={folder.uri}
                  style={[styles.folderRow, { borderColor: palette.border }]}
                >
                  <Feather name="folder" size={13} color={palette.muted} />
                  <Text style={[styles.folderName, { color: palette.ink }]} numberOfLines={1}>
                    {folder.name}
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Remove ${folder.name}`}
                    hitSlop={8}
                    onPress={() => void removeFolder(folder.uri)}
                  >
                    <Feather name="x" size={15} color={palette.muted} />
                  </Pressable>
                </View>
              ))}
            </View>
          ) : null}

          {folderCount > 0 ? (
            <View style={[styles.scheduleCard, { borderColor: palette.border, backgroundColor: palette.bg }]}>
              <Toggle
                label="Automatic sync"
                description="Automatically uploads new files in the background and on your schedule."
                value={draftAuto}
                onValueChange={(next) => {
                  LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
                  setDraftAuto(next);
                }}
              />

              {draftAuto ? (
                <View style={styles.schedule}>
                  <Segmented
                    options={[
                      { value: 'daily', label: 'Daily' },
                      { value: 'weekly', label: 'Weekly' },
                    ]}
                    value={draftSchedule}
                    onChange={setDraftSchedule}
                  />
                  {draftSchedule === 'weekly' ? (
                    <Row>
                      {WEEKDAYS.map((label, index) => (
                        <Chip
                          key={label}
                          label={label}
                          active={draftWeekday === index}
                          onPress={() => setDraftWeekday(index)}
                        />
                      ))}
                    </Row>
                  ) : null}

                  <View style={styles.timeRow}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Pick backup time"
                      onPress={() => setTimePickerOpen(true)}
                      style={[
                        styles.timeButton,
                        { borderColor: palette.border, backgroundColor: palette.surface },
                      ]}
                    >
                      <Feather name="clock" size={14} color={palette.accent} />
                      <Text style={[styles.timeValue, { color: palette.ink }]}>
                        {formatTimeLabel(draftTime)}
                      </Text>
                      <Feather name="chevron-down" size={14} color={palette.muted} />
                    </Pressable>

                    <Button
                      label={saving ? 'Saving…' : dirty ? 'Save schedule' : 'Saved'}
                      small
                      busy={saving}
                      disabled={!dirty || saving}
                      onPress={() => void commitSchedule()}
                    />
                  </View>

                  {timePickerOpen ? (
                    <DateTimePicker
                      value={timeToDate(draftTime)}
                      mode="time"
                      display={Platform.OS === 'ios' ? 'spinner' : 'default'}
                      onChange={handleTimeChange}
                    />
                  ) : null}
                </View>
              ) : dirty ? (
                <View style={styles.saveRow}>
                  <Button
                    label={saving ? 'Saving…' : 'Save'}
                    small
                    busy={saving}
                    disabled={saving}
                    onPress={() => void commitSchedule()}
                  />
                </View>
              ) : null}

              {folderCount > 1 ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => void forgetFolder()}
                  style={styles.clearLink}
                >
                  <Text style={[styles.clearLinkText, { color: palette.muted }]}>
                    Remove all folders
                  </Text>
                </Pressable>
              ) : null}
            </View>
          ) : (
            <Text style={[styles.hint, { color: palette.muted }]}>
              Camera, Download or DCIM — new photos are encrypted and backed up once.
            </Text>
          )}

          {notice ? <Text style={[styles.hint, { color: palette.success }]}>{notice}</Text> : null}
          {error ? <Text style={[styles.hint, { color: palette.danger }]}>{error}</Text> : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 38 },
  icon: { width: 30, height: 30, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  copy: { flex: 1, gap: 1 },
  title: { fontSize: 13.5, fontWeight: '600' },
  status: { fontSize: 11.5 },
  stopPill: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
  },
  stopPillText: { fontSize: 11.5, fontWeight: '600' },
  progress: { marginTop: 6 },
  inlineNote: { fontSize: 11, lineHeight: 15, marginTop: 4 },
  body: { gap: 10, marginTop: 10 },
  folderList: { gap: 6 },
  folderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
  },
  folderName: { flex: 1, fontSize: 12.5, fontWeight: '500' },
  scheduleCard: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 12,
    padding: 10,
    gap: 10,
  },
  schedule: { gap: 10 },
  timeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  timeButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  timeValue: { fontSize: 14, fontWeight: '600' },
  saveRow: { flexDirection: 'row', justifyContent: 'flex-end' },
  clearLink: { alignSelf: 'flex-start', paddingVertical: 2 },
  clearLinkText: { fontSize: 11.5, fontWeight: '500' },
  hint: { fontSize: 11.5, lineHeight: 16 },
});
