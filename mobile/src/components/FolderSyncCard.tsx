/**
 * "Folder sync" card on the Photos tab: pick Camera / Download / DCIM once,
 * then new photos, videos and files upload on their own, with a daily or
 * weekly schedule and a progress bar for the run.
 *
 * The card starts folded so the timeline keeps the screen: the top row shows
 * the folder and its schedule, and tapping it opens the settings.
 */
import { useEffect, useState, type JSX } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import Feather from '@expo/vector-icons/Feather';
import { useTheme } from '../theme';
import { Button, Card, Chip, Label, Notice, ProgressBar, Row, Segmented, Toggle } from '../ui';
import { useFolderSync } from '../lib/folders/useFolderSync';
import { normalizeSyncTime } from '../lib/schedule';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const formatNextRun = (at: number | null): string => {
  if (at === null) return '';
  const date = new Date(at);
  return `Next check ${date.toLocaleDateString(undefined, { weekday: 'short' })} at ${date.toLocaleTimeString(
    undefined,
    { hour: '2-digit', minute: '2-digit' },
  )}`;
};

export interface FolderSyncCardProps {
  readonly channelId: string | null;
  readonly encrypt: boolean;
  readonly onSynced: () => void;
}

export function FolderSyncCard({ channelId, encrypt, onSynced }: FolderSyncCardProps): JSX.Element {
  const { palette } = useTheme();
  const [open, setOpen] = useState(false);
  const {
    settings,
    busy,
    checking,
    progress,
    error,
    notice,
    nextRunAt,
    chooseFolder,
    forgetFolder,
    setAutoSync,
    setSchedule,
    setWeekday,
    setTime,
    syncNow,
    checkNow,
    stop,
  } = useFolderSync({ channelId, encrypt, onSynced });

  const [timeDraft, setTimeDraft] = useState(settings.time);
  useEffect(() => setTimeDraft(settings.time), [settings.time]);

  const progressFraction =
    progress === null
      ? 0
      : progress.phase === 'scanning' || progress.total === 0
        ? 0
        : (progress.done + progress.fraction) / progress.total;
  const progressLabel =
    progress === null
      ? undefined
      : progress.phase === 'scanning'
        ? `Scanning folder — ${progress.done} files found`
        : `Uploading ${Math.min(progress.done + 1, progress.total)} of ${progress.total} · ${progress.currentName}`;

  const summary = !settings.folder
    ? 'Tap to choose the folder once'
    : settings.autoSync
      ? `${settings.schedule === 'weekly' ? `Every ${WEEKDAYS[settings.weekday]}` : 'Daily'} at ${settings.time}`
      : 'Sync only when you tap Sync now';

  return (
    <Card
      title="Folder sync"
      subtitle="Pick Camera, Download or DCIM once. New photos, videos and files are uploaded automatically; ones already uploaded are skipped."
    >
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={open ? 'Hide folder sync settings' : 'Show folder sync settings'}
        onPress={() => setOpen((value) => !value)}
        style={styles.summaryRow}
      >
        <View style={styles.summaryText}>
          <Text style={[styles.folderName, { color: palette.ink }]} numberOfLines={1}>
            {settings.folder ? settings.folder.name : 'No folder selected'}
          </Text>
          <Text style={[styles.path, { color: palette.muted }]} numberOfLines={1}>
            {summary}
          </Text>
        </View>
        <View style={styles.chevron}>
          <Feather
            name={open ? 'chevron-up' : 'chevron-down'}
            size={17}
            color={palette.muted}
          />
        </View>
      </Pressable>

      {progress ? <ProgressBar fraction={progressFraction} label={progressLabel} /> : null}
      {!busy && !checking && !open && settings.lastNote ? (
        <Text style={[styles.path, { color: palette.muted }]} numberOfLines={2}>
          {settings.lastNote}
        </Text>
      ) : null}

      {open ? (
        <>
          <View style={styles.folderRow}>
            <View style={styles.summaryText}>
              <Text style={[styles.folderName, { color: palette.ink }]} numberOfLines={1}>
                {settings.folder ? settings.folder.name : 'No folder selected'}
              </Text>
              {settings.folder ? (
                <Text style={[styles.path, { color: palette.muted }]} numberOfLines={1}>
                  {settings.folder.uri}
                </Text>
              ) : null}
            </View>
            <Button
              label={settings.folder ? 'Change' : 'Choose'}
              small
              variant="secondary"
              icon={<Feather name="folder" size={14} color={palette.ink} />}
              onPress={() => void chooseFolder()}
            />
          </View>

          {!channelId ? <Notice tone="info">Select a vault channel in Settings first.</Notice> : null}

          {settings.folder ? (
            <>
              <Toggle
                label="Automatic sync"
                description="Runs in the background at the time below; also checks when you open the app."
                value={settings.autoSync}
                onValueChange={(next) => void setAutoSync(next)}
              />

              {settings.autoSync ? (
                <>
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
                  <View style={styles.timeRow}>
                    <View style={styles.timeInputWrap}>
                      <Label>Time (HH:MM)</Label>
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
                    <Text style={[styles.path, { color: palette.muted }]}>{formatNextRun(nextRunAt)}</Text>
                  </View>
                </>
              ) : null}

              <Row>
                <Button
                  label={busy ? 'Syncing…' : 'Sync now'}
                  small={!busy}
                  busy={busy}
                  disabled={!channelId || checking}
                  onPress={syncNow}
                />
                <Button
                  label={checking ? 'Checking…' : 'Check folder'}
                  small
                  variant="secondary"
                  busy={checking}
                  disabled={busy}
                  onPress={checkNow}
                />
                {busy ? <Button label="Stop" small variant="danger" onPress={stop} /> : null}
              </Row>

              {error ? <Notice tone="error">{error}</Notice> : null}
              {notice ? <Notice tone="success">{notice}</Notice> : null}
              {!notice && settings.lastNote ? (
                <Text style={[styles.path, { color: palette.muted }]}>{settings.lastNote}</Text>
              ) : null}
              <Text style={[styles.path, { color: palette.muted }]}>
                Android's own folder picker shows folders only, so a folder can look empty there and still
                hold photos. Files above 100 MB are skipped. Background runs can be delayed by Android to
                save battery; opening the app catches up.
              </Text>
              <Button label="Forget folder" small variant="ghost" onPress={() => void forgetFolder()} />
            </>
          ) : null}
        </>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  summaryRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 4 },
  summaryText: { flex: 1, gap: 2 },
  chevron: { width: 34, height: 34, alignItems: 'center', justifyContent: 'center' },
  folderRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  folderName: { fontSize: 14, fontWeight: '600' },
  path: { fontSize: 11, lineHeight: 16, opacity: 0.7 },
  timeRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 12 },
  timeInputWrap: { width: 110 },
  timeInput: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 15,
  },
});
