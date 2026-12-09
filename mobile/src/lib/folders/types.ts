import type { File } from 'expo-file-system';
import type { FolderFileKind } from './classify';
import type { FolderSchedule } from './schedule';

export interface FolderFile {
  readonly file: File;
  readonly name: string;
  /** Path inside the picked folder, e.g. `Camera/IMG_0042.jpg`. */
  readonly path: string;
  readonly size: number;
  readonly kind: FolderFileKind;
  readonly mime: string;
  readonly signature: string;
  readonly modifiedAt: number;
}

export interface FolderScan {
  readonly rootName: string;
  readonly files: readonly FolderFile[];
  readonly totalBytes: number;
  readonly skipped: number;
  readonly tooLarge: number;
  /** Folders that were listed, including the picked one. */
  readonly directories: number;
  /** Entries the provider handed back, before any filter. */
  readonly entries: number;
  /** Entries that looked like folders but could not be listed. */
  readonly unreadable: number;
  /** What the folder listing answered, so a 0-file run can explain itself. */
  readonly diagnostics?: readonly string[];
}

export interface FolderRef {
  readonly uri: string;
  readonly name: string;
}

export interface FolderSyncSettings {
  /** Every folder the user asked to back up. */
  readonly folders: readonly FolderRef[];
  readonly autoSync: boolean;
  readonly instantUpload: boolean;
  readonly paused: boolean;
  readonly schedule: FolderSchedule;
  readonly weekday: number;
  readonly time: string;
  readonly lastSyncAt: number | null;
  /** When automatic sync was switched on; older slots are not caught up. */
  readonly autoSyncSince: number | null;
  readonly lastNote: string | null;
  /** Set once a background attempt has run, so the card can explain itself. */
  readonly lastBackgroundAt: number | null;
}

export interface FolderSyncProgress {
  readonly phase: 'scanning' | 'uploading';
  readonly done: number;
  readonly total: number;
  readonly currentName: string;
  /** 0..1 of the current file. */
  readonly fraction: number;
}

export interface FolderUploaded {
  readonly messageId: number;
  readonly thumbMessageId?: number;
  readonly name: string;
  readonly mime: string;
  readonly kind: FolderFileKind;
  readonly size: number;
  readonly modifiedAt: number;
  readonly takenAt?: number;
  readonly uri: string;
}

export interface FolderSyncResult {
  readonly uploaded: number;
  readonly skipped: number;
  /** Files whose upload was deleted from the vault earlier. */
  readonly removed: number;
  readonly failed: number;
  readonly tooLarge: number;
  readonly bytes: number;
  readonly failedName: string | null;
  /** What the scan itself saw, so an empty run can explain itself. */
  readonly found: number;
  readonly directories: number;
  readonly entries: number;
  readonly unreadable: number;
  /** What just went up, so the grid can show it without refetching. */
  readonly uploadedItems: readonly FolderUploaded[];
  /** True when the run stopped early because internet/Telegram disconnected. */
  readonly pausedOffline?: boolean;
}
