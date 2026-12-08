/**
 * Android progress notification for user-started uploads.
 *
 * The notification is hosted by a foreground service, so it stays visible when
 * the app goes to the background or the screen is locked, and the service keeps
 * the app process (and a partial wake lock) alive while the upload finishes.
 * iOS has no equivalent native module in this project, so these helpers no-op
 * there.
 */
import { PermissionsAndroid, Platform } from 'react-native';
import { NativeIge } from '../../../modules/native-ige';

export type UploadNotificationId = symbol;

/** Telegram reports progress per chunk; 600ms is smooth without spamming. */
const UPDATE_INTERVAL_MS = 600;
const NOTIFICATION_PERMISSION = 'android.permission.POST_NOTIFICATIONS';

const active = new Set<UploadNotificationId>();
let lastUpdateAt = 0;
let askedPermission = false;

const requestPermission = (): void => {
  if (askedPermission || Platform.OS !== 'android' || Number(Platform.Version) < 33) return;
  askedPermission = true;
  void PermissionsAndroid.check(NOTIFICATION_PERMISSION)
    .then((granted) =>
      granted ? PermissionsAndroid.RESULTS.GRANTED : PermissionsAndroid.request(NOTIFICATION_PERMISSION),
    )
    .catch(() => undefined);
};

export function startUploadNotification(title: string, body: string): UploadNotificationId {
  const id = Symbol('upload-notification');
  active.add(id);
  lastUpdateAt = 0;
  if (!NativeIge) return id;
  requestPermission();
  NativeIge.showUploadNotification(title, body, 0, 0);
  return id;
}

export function updateUploadNotification(
  id: UploadNotificationId,
  title: string,
  body: string,
  done: number,
  total: number,
  force = false,
): void {
  if (!NativeIge || !active.has(id)) return;
  const now = Date.now();
  if (!force && now - lastUpdateAt < UPDATE_INTERVAL_MS) return;
  lastUpdateAt = now;
  NativeIge.showUploadNotification(
    title,
    body,
    Math.max(0, Math.round(done)),
    Math.max(0, Math.round(total)),
  );
}

export function finishUploadNotification(id: UploadNotificationId): void {
  if (!active.delete(id)) return;
  if (active.size > 0) return;
  lastUpdateAt = 0;
  NativeIge?.hideUploadNotification();
}
