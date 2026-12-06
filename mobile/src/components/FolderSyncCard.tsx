/**
 * Folder sync row on the Photos tab.
 *
 * One compact line is the whole default state: the folder, and what sync is
 * doing. Everything else (schedule, buttons, notes) only exists while the row
 * is open, so the gallery keeps the screen.
 */
import { useState, type JSX } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import Feather from '@expo/vector-icons/Feather';
import { useTheme } from '../theme';
import { Button, Chip, ProgressBar, Row, Segmented, Toggle } from '../ui';
import type { FolderSyncController } from '../lib/folders/useFolderSync';
import { normalizeSyncTime } from '../lib/schedule';
import type { FolderSyncProgress } from '../lib/folders/types';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const formatBackgroundAt = (at: number | null): string => {
  if (at === null) return 'Android picks the moment';
  const date = new Date(at);
  return `${date.toLocaleDateString(undefined, { weekday: 'short' })} ${date.toLocaleTimeString(
    undefined,
    { hour: '2-digit', minute: '2-digit' },
  )}`;
};

const progressText = (progress: FolderSyncProgress): string =>
  progress.phase === 'scanning'
    ? `Looking for new files · ${progress.done} found`
    : `Uploading ${Math.min(progress.done + 1, progress.total)} of ${progress.total}`;

export interface FolderSyncCardProps {
  readonly controller: FolderSyncController;
}

export function FolderSyncCard({ controller }: FolderSyncCardProps): JSX.Element {
  const { palette } = useTheme();
  const [open, setOpen] = useState(false);
  const {
    settings,
    busy,
    checking,
    progress,
    error,
    notice,
    diagnostics,
    nextRunAt,
    channelId,
    chooseFolder,
    removeFolder,
    forgetFolder,
    setAutoSync,
    setSchedule,
    setWeekday,
    setTime,
    syncNow,
    checkNow,
    stop,
  } = controller;

  const [timeDraft, setTimeDraft] = useState(settings.time);
  const [prevTime, setPrevTime] = useState(settings.time);
  if (prevTime !== settings.time) {
    setPrevTime(settings.time);
    setTimeDraft(settings.time);
  }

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
      ? 'Checking the folders…'
      : folderCount === 0
        ? 'Back up a folder once'
        : !settings.autoSync
          ? 'Off · tap to sync'
          : 'Automatic · new files upload as you add them';

  const note = error ?? (checking ? null : notice ?? settings.lastNote);

  return (
    <View style={[styles.container, { borderColor: palette.border, backgroundColor: palette.surface }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={open ? 'Hide folder sync settings' : 'Show folder sync settings'}
        onPress={() => setOpen((value) => !value)}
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
            {folderCount > 0 ? (
              <Button
                label={busy ? 'Syncing…' : 'Sync now'}
                small
                busy={busy}
                disabled={!channelId || checking}
                onPress={syncNow}
              />
            ) : null}
            {busy ? <Button label="Stop" small variant="danger" onPress={stop} /> : null}
          </Row>

          {!channelId ? (
            <Text style={[styles.hint, { color: palette.danger }]}>
              Pick a vault channel first, in Settings.
            </Text>
          ) : null}

          {folderCount > 1 ? (
            <View style={styles.folderList}>
              {settings.folders.map((folder) => (
                <View key={folder.uri} style={styles.folderRow}>
                  <Feather name="folder" size={13} color={palette.muted} />
                  <Text style={[styles.folderName, { color: palette.ink }]} numberOfLines={1}>
                    {folder.name}
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Stop backing up ${folder.name}`}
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
            <>
              <Toggle
                label="Automatic"
                description="New files upload while the app is open; the background check below catches the rest."
                value={settings.autoSync}
                onValueChange={(next) => void setAutoSync(next)}
              />

              {settings.autoSync ? (
                <View style={styles.schedule}>
                  <Text style={[styles.hint, { color: palette.muted }]}>
                    Background check · {formatBackgroundAt(nextRunAt)}
                  </Text>
                  <Segmented
                    options={[
                      { value: 'daily', label: 'Daily' },
                      { value: 'weekly', label: 'Weekly' },
                    ]}
                    value={settings.schedule}
                    onChange={(value) => void setSchedule(value)}
                  />
                  {settings.schedule === 'weekly' ? (
                    <Row>
                      {WEEKDAYS.map((label, index) => (
                        <Chip
                          key={label}
                          label={label}
                          active={settings.weekday === index}
                          onPress={() => void setWeekday(index)}
                        />
                      ))}
                    </Row>
                  ) : null}
                  <TextInput
                    style={[styles.timeInput, { color: palette.ink, borderColor: palette.border }]}
                    value={timeDraft}
                    onChangeText={setTimeDraft}
                    onEndEditing={() => void setTime(normalizeSyncTime(timeDraft))}
                    keyboardType="numbers-and-punctuation"
                    placeholder="03:00"
                    placeholderTextColor={palette.muted}
                  />
                </View>
              ) : null}

              <Row>
                <Button
                  label={checking ? 'Checking…' : 'Check folders'}
                  small
                  variant="ghost"
                  busy={checking}
                  disabled={busy}
                  onPress={checkNow}
                />
                <Button
                  label="Remove all"
                  small
                  variant="ghost"
                  onPress={() => void forgetFolder()}
                />
              </Row>

              {notice ? <Text style={[styles.hint, { color: palette.success }]}>{notice}</Text> : null}
              {error ? <Text style={[styles.hint, { color: palette.danger }]}>{error}</Text> : null}
              {diagnostics.length > 0 ? (
                <View style={styles.diagnostics}>
                  {diagnostics.map((line, index) => (
                    <Text
                      key={`${index}-${line}`}
                      selectable
                      style={[styles.diagnosticLine, { color: palette.muted }]}
                    >
                      {line}
                    </Text>
                  ))}
                </View>
              ) : null}
            </>
          ) : (
            <Text style={[styles.hint, { color: palette.muted }]}>
              Camera, Download or DCIM — everything in it is encrypted and uploaded once.
            </Text>
          )}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 14,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 40 },
  icon: { width: 30, height: 30, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  copy: { flex: 1, gap: 1 },
  title: { fontSize: 13.5, fontWeight: '600' },
  status: { fontSize: 11.5 },
  progress: { marginTop: 6 },
  inlineNote: { fontSize: 11, lineHeight: 15, marginTop: 2 },
  body: { gap: 10, marginTop: 10 },
  schedule: { gap: 8 },
  hint: { fontSize: 11, lineHeight: 16 },
  diagnostics: { gap: 2 },
  folderList: { gap: 6 },
  folderRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  folderName: { flex: 1, fontSize: 12.5 },
  diagnosticLine: { fontSize: 10, lineHeight: 14 },
  timeInput: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 15,
    width: 110,
  },
});
