import { requireOptionalNativeModule, type EventSubscription } from 'expo-modules-core';

export interface SyncActionEvent {
  readonly action: 'pause' | 'resume';
}

interface NativeIgeInterface {
  encrypt(key: Uint8Array, iv: Uint8Array, data: Uint8Array): Uint8Array;
  decrypt(key: Uint8Array, iv: Uint8Array, data: Uint8Array): Uint8Array;
  gcmSeal(key: Uint8Array, iv: Uint8Array, plain: Uint8Array): Uint8Array;
  gcmOpen(key: Uint8Array, iv: Uint8Array, sealedBody: Uint8Array): Uint8Array;
  ctrCreate(key: Uint8Array, iv: Uint8Array): number;
  ctrProcess(id: number, data: Uint8Array): Uint8Array;
  sha1(data: Uint8Array): Uint8Array;
  sha256(data: Uint8Array): Uint8Array;
  hmacSha256(key: Uint8Array, data: Uint8Array): Uint8Array;
  showSyncNotification(
    title: string,
    body: string,
    done: number,
    total: number,
    paused: boolean,
  ): void;
  hideSyncNotification(): void;
  showUploadNotification(title: string, body: string, done: number, total: number): void;
  hideUploadNotification(): void;
  isSyncPaused(): boolean;
  setSyncPaused(paused: boolean): void;
  setMediaObserverEnabled(enabled: boolean): void;
  consumeMediaTrigger(): boolean;
  scheduleSyncAt(triggerAtMs: number): void;
  cancelScheduledSync(): void;
  isBatteryOptimizationIgnored(): boolean;
  requestIgnoreBatteryOptimizations(): boolean;
  canOpenAutostartSettings?(): boolean;
  openAutostartSettings?(): boolean;
  saveToPublicFolder?(sourceUri: string, fileName: string, mimeType: string): Promise<string>;
  getFileFacts?(uri: string): Promise<{ size: number; modifiedAt: number; takenAt: number } | null>;
  tcpConnect(host: string, port: number, timeoutMs: number): Promise<number>;
  tcpRead(id: number, maxBytes: number): Promise<Uint8Array>;
  tcpWrite(id: number, data: Uint8Array): Promise<void>;
  tcpClose(id: number): void;
  addListener?(eventName: 'onSyncAction', listener: (event: SyncActionEvent) => void): EventSubscription;
}

export const NativeIge = requireOptionalNativeModule<NativeIgeInterface>('NativeIge');
