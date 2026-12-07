import { useEffect, useRef, useState } from 'react';
import {
  Check,
  Database,
  FolderLock,
  FolderSync,
  Gauge,
  HardDrive,
  LogOut,
  Moon,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Users,
} from 'lucide-react';
import type { TelegramAccount, ThemeMode, VaultProfile } from '../types/media';
import type { FolderSyncApi } from '../hooks/useFolderSync';
import type { UploadPacing } from '../services/telegram/pacing';
import { formatBytes, formatFullDate, formatSpeed } from '../lib/format';
import { clearAllMediaCache, getCacheStats } from '../services/cache/db';
import { Button } from './ui/Button';
import { Modal } from './ui/Modal';
import { Spinner } from './ui/Spinner';
import { startSyncKeepAlive } from '../services/media/syncKeepAlive';

export interface SettingsModalProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly account: TelegramAccount | null;
  readonly profile: VaultProfile | null;
  readonly channelCount: number;
  readonly theme: ThemeMode;
  readonly onToggleTheme: () => void;
  readonly encryptUploads: boolean;
  readonly onToggleEncrypt: (value: boolean) => void;
  readonly uploadPacing: UploadPacing;
  readonly onChangeUploadPacing: (value: UploadPacing) => void;
  readonly folderSync: FolderSyncApi;
  readonly onBrowseFolder: () => void;
  readonly onManageChannels: () => void;
  readonly onLock: () => void;
  readonly onReset: () => void;
  readonly onReload: () => void;
}

const PACING_OPTIONS: readonly { value: UploadPacing; label: string }[] = [
  { value: 'safe', label: 'Safe' },
  { value: 'balanced', label: 'Balanced' },
  { value: 'fast', label: 'Fast' },
];

export function SettingsModal({
  open,
  onClose,
  account,
  profile,
  channelCount,
  theme,
  onToggleTheme,
  encryptUploads,
  onToggleEncrypt,
  uploadPacing,
  onChangeUploadPacing,
  folderSync,
  onBrowseFolder,
  onManageChannels,
  onLock,
  onReset,
  onReload,
}: SettingsModalProps) {
  const [stats, setStats] = useState<{ entries: number; bytes: number } | null>(null);
  const [clearing, setClearing] = useState(false);
  const [resetArmed, setResetArmed] = useState(false);
  const folderInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setStats(null);
    void getCacheStats()
      .then((value) => {
        if (!cancelled) setStats(value);
      })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const input = folderInputRef.current;
    input?.setAttribute('webkitdirectory', '');
    input?.setAttribute('directory', '');
  }, [open]);

  const clearCache = async (): Promise<void> => {
    setClearing(true);
    try {
      await clearAllMediaCache();
      const next = await getCacheStats();
      setStats(next);
    } finally {
      setClearing(false);
    }
  };

  const initial = account?.displayName.trim().charAt(0).toUpperCase() || 'T';

  return (
    <Modal open={open} onClose={onClose} title="Settings" description="Your account, privacy, and what is stored on this device">
      <div className="space-y-6">

        {/* ── Account info ────────────────────────────────────────── */}
        <section className="flex items-center gap-3">
          <span className="flex h-12 w-12 items-center justify-center rounded-full bg-gradient-to-br from-[#3867d6] to-[#0d9488] text-lg font-semibold text-white">
            {initial}
          </span>
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-ink">
              {account?.displayName ?? 'Telegram account'}
            </p>
            <p className="truncate text-xs text-muted">
              {account?.username ? `@${account.username}` : account?.phone ?? 'Signed in with Telegram'}
            </p>
          </div>
        </section>

        {/* ── Toggles card ────────────────────────────────────────── */}
        <section className="rounded-2xl border border-line">

          {/* Appearance */}
          <div className="flex items-center justify-between gap-4 border-b border-line p-4">
            <div>
              <p className="flex items-center gap-2 text-sm font-medium text-ink">
                <Moon size={15} className="text-accent" /> Dark theme
              </p>
              <p className="mt-1 text-xs leading-relaxed text-muted">
                Softer on the eyes at night.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={theme === 'dark'}
              aria-label="Dark theme"
              onClick={onToggleTheme}
              className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition-colors ${
                theme === 'dark' ? 'bg-accent' : 'bg-line'
              }`}
            >
              <span
                className={`inline-block h-4 w-4 rounded-full bg-white shadow-sm transition-transform ${
                  theme === 'dark' ? 'translate-x-6' : 'translate-x-1'
                }`}
              />
            </button>
          </div>

          {/* Encrypt uploads toggle */}
          <div className="flex items-center justify-between gap-4 border-b border-line p-4">
            <div>
              <p className="flex items-center gap-2 text-sm font-medium text-ink">
                <FolderLock size={15} className="text-accent" />                 Encrypt new uploads
              </p>
              <p className="mt-1 text-xs leading-relaxed text-muted">
                Every file is scrambled on this device before it leaves. Turn off to post regular
                Telegram photos and files instead.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={encryptUploads}
              onClick={() => onToggleEncrypt(!encryptUploads)}
              className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition-colors ${
                encryptUploads ? 'bg-accent' : 'bg-line'
              }`}
            >
              <span
                className={`inline-block h-4 w-4 rounded-full bg-white shadow-sm transition-transform ${
                  encryptUploads ? 'translate-x-6' : 'translate-x-1'
                }`}
              />
            </button>
          </div>

          {/* Upload speed */}
          <div className="border-b border-line p-4">
            <p className="flex items-center gap-2 text-sm font-medium text-ink">
              <Gauge size={15} className="text-accent" /> Upload speed
            </p>
            <p className="mt-1 text-xs leading-relaxed text-muted">
              Telegram limits how fast one account may post. Safe waits 6–12 seconds between
              writes. Fast waits about a second and relies on Telegram&rsquo;s own flood-wait
              pause when it asks for one.
            </p>
            <div className="mt-3 grid grid-cols-3 gap-1 rounded-xl bg-surface/60 p-1">
              {PACING_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={uploadPacing === option.value}
                  onClick={() => onChangeUploadPacing(option.value)}
                  className={`rounded-lg px-2 py-1.5 text-xs font-medium transition-colors ${
                    uploadPacing === option.value
                      ? 'bg-accent text-white'
                      : 'text-muted hover:text-ink'
                  }`}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>

          {/* Folder sync */}
          <div className="border-b border-line p-4">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="flex items-center gap-2 text-sm font-medium text-ink">
                  <FolderSync size={15} className="text-accent" /> Folder sync
                </p>
                <p className="mt-1 text-xs leading-relaxed text-muted">
                  Add new photos and videos from a folder on this device. New files follow your
                  Encrypt new uploads setting; files already synced are skipped by path, size, and
                  modified time.
                </p>
              </div>
              {folderSync.folderName ? (
                <div className="flex shrink-0 flex-wrap justify-end gap-2">
                  <Button size="sm" variant="ghost" onClick={onBrowseFolder}>
                    Browse
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => void folderSync.syncNow()}
                    disabled={folderSync.syncing}
                    leadingIcon={
                      folderSync.syncing ? <Spinner size={14} /> : <RefreshCw size={14} />
                    }
                  >
                    Sync now
                  </Button>
                </div>
              ) : null}
            </div>

            {folderSync.selectionMode === 'none' ? (
              <p className="mt-3 rounded-xl bg-surface/60 p-3 text-[11px] leading-relaxed text-muted">
                This browser does not expose folder selection. Use Upload files, or open PicPocket
                in desktop Chrome/Edge or a recent Chrome on Android.
              </p>
            ) : folderSync.selectionMode === 'input' ? (
              <>
                <input
                  ref={folderInputRef}
                  type="file"
                  multiple
                  className="hidden"
                  onChange={(event) => {
                    const files = event.target.files ? Array.from(event.target.files) : [];
                    event.target.value = '';
                    if (files.length > 0) void folderSync.uploadFolderSelection(files);
                  }}
                />
                {folderSync.fallbackName ? (
                  <div className="mt-3 rounded-xl bg-surface/60 p-3">
                    <p className="truncate text-xs font-medium text-ink">{folderSync.fallbackName}</p>
                    <p className="mt-0.5 text-[11px] text-muted">
                      {folderSync.progress?.label ??
                        (folderSync.syncing
                          ? 'Scanning folder…'
                          : folderSync.fallbackLastSyncAt
                            ? `Last checked ${formatFullDate(folderSync.fallbackLastSyncAt)}`
                            : 'Ready to sync')}
                    </p>
                    {folderSync.error ? (
                      <p className="mt-2 text-[11px] leading-relaxed text-danger">
                        {folderSync.error}
                      </p>
                    ) : null}

                    <div className="mt-3 flex items-center gap-2">
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => {
                          void startSyncKeepAlive();
                          folderInputRef.current?.click();
                        }}
                        disabled={folderSync.syncing}
                        leadingIcon={folderSync.syncing ? <Spinner size={14} /> : <RefreshCw size={14} />}
                      >
                        {folderSync.syncing ? 'Syncing…' : 'Sync folder'}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => void folderSync.disconnect()}
                        disabled={folderSync.syncing}
                      >
                        Disconnect
                      </Button>
                    </div>
                  </div>
                ) : (
                  <>
                    <p className="mt-3 rounded-xl bg-surface/60 p-3 text-[11px] leading-relaxed text-muted">
                      Select any folder on your device. PicPocket will remember this folder and keep sync active in the background.
                    </p>
                    <Button
                      size="sm"
                      variant="secondary"
                      className="mt-3"
                      onClick={() => {
                        void startSyncKeepAlive();
                        folderInputRef.current?.click();
                      }}
                      disabled={folderSync.syncing}
                    >
                      Choose folder to sync
                    </Button>
                  </>
                )}
              </>
            ) : folderSync.folderName ? (
              <div className="mt-3 rounded-xl bg-surface/60 p-3">
                <p className="truncate text-xs font-medium text-ink">{folderSync.folderName}</p>
                <p className="mt-0.5 text-[11px] text-muted">
                  {folderSync.lastSyncAt
                    ? `Last checked ${formatFullDate(folderSync.lastSyncAt)}`
                    : 'Not checked yet'}
                </p>

                <div className="mt-3 flex items-center justify-between gap-3 border-t border-line pt-3">
                  <div>
                    <p className="text-[11px] font-medium text-ink">Automatic sync</p>
                    <p className="mt-0.5 text-[11px] leading-relaxed text-muted">
                      {folderSync.autoSync
                        ? 'Checks the folder once a day at your chosen time while PicPocket is open.'
                        : 'Manual only. Browse the folder and upload the files you choose.'}
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={folderSync.autoSync}
                    aria-label="Automatic folder sync"
                    onClick={() => folderSync.setAutoSync(!folderSync.autoSync)}
                    className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition-colors ${
                      folderSync.autoSync ? 'bg-accent' : 'bg-line'
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 rounded-full bg-white shadow-sm transition-transform ${
                        folderSync.autoSync ? 'translate-x-6' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>

                {folderSync.autoSync ? (
                  <label className="mt-3 flex items-center justify-between gap-3 border-t border-line pt-3 text-[11px] font-medium text-muted">
                    Daily check time
                    <input
                      type="time"
                      value={folderSync.scheduleTime}
                      onChange={(event) => folderSync.setScheduleTime(event.target.value)}
                      className="h-8 rounded-lg border border-line bg-app px-2 text-xs text-ink focus:border-accent focus:outline-none"
                    />
                  </label>
                ) : null}

                {folderSync.progress &&
                (folderSync.phase === 'scanning' ||
                  folderSync.phase === 'uploading' ||
                  folderSync.phase === 'done') ? (
                  <div className="mt-3 space-y-1.5">
                    <div className="flex items-center justify-between gap-3 text-[11px]">
                      <span className="min-w-0 truncate text-ink">{folderSync.progress.label}</span>
                      <span className="shrink-0 tabular-nums text-muted">
                        {folderSync.progress.pending > 0
                          ? `${folderSync.progress.uploaded}/${folderSync.progress.pending}${
                              folderSync.phase === 'uploading' &&
                              folderSync.progress.speedBytesPerSec
                                ? ` · ${formatSpeed(folderSync.progress.speedBytesPerSec)}`
                                : ''
                            }`
                          : 'Up to date'}
                      </span>
                    </div>
                    <div className="h-1.5 overflow-hidden rounded-full bg-line">
                      <div
                        className="h-full rounded-full bg-accent transition-[width] duration-300"
                        style={{
                          width: `${folderSync.progress.pending > 0 ? Math.round((folderSync.progress.uploaded / folderSync.progress.pending) * 100) : 100}%`,
                        }}
                      />
                    </div>
                  </div>
                ) : null}

                {folderSync.error ? (
                  <p className="mt-2 text-[11px] leading-relaxed text-danger">{folderSync.error}</p>
                ) : null}

                <div className="mt-3 flex items-start justify-between gap-3 border-t border-line pt-3">
                  <div>
                    <p className="text-[11px] font-medium text-ink">Background keep-alive</p>
                    <p className="mt-0.5 text-[11px] leading-relaxed text-muted">
                      Keeps sync running in the background when you switch tabs or apps using an
                      inaudible audio loop and screen wake lock. Turns on automatically during sync or
                      can be toggled manually. (In Brave: ensure &ldquo;Background play&rdquo; is
                      enabled in Brave Settings).
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={folderSync.keepAlive}
                    aria-label="Toggle background keep-alive"
                    title={
                      folderSync.keepAlive
                        ? 'Turn off background keep-alive'
                        : 'Turn on background keep-alive'
                    }
                    onClick={() => void folderSync.toggleKeepAlive()}
                    className={`relative mt-0.5 inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition-colors ${
                      folderSync.keepAlive ? 'bg-accent' : 'bg-line'
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 rounded-full bg-white shadow-sm transition-transform ${
                        folderSync.keepAlive ? 'translate-x-6' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>

                {folderSync.phase === 'needs-permission' ? (
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button size="sm" onClick={() => void folderSync.chooseFolder()}>
                      Reconnect folder
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => void folderSync.disconnect()}>
                      Stop syncing
                    </Button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => void folderSync.disconnect()}
                    className="mt-3 text-[11px] font-medium text-muted hover:text-danger"
                  >
                    Stop syncing this folder
                  </button>
                )}
              </div>
            ) : (
              <Button
                size="sm"
                variant="secondary"
                className="mt-3"
                onClick={() => void folderSync.chooseFolder()}
                disabled={folderSync.syncing}
              >
                Choose folder
              </Button>
            )}

            {folderSync.selectionMode === 'handle' ? (
              <p className="mt-3 text-[11px] leading-relaxed text-muted">
                Folder checks run once a day at your chosen time while PicPocket is open. Browsers
                cannot wake a closed app, so a missed time runs the next time you open it.
                Background keep-alive switches on automatically with each sync using Chromium's
                audible-media exemption; closing the app still stops the sync.
              </p>
            ) : null}
          </div>

          {/* Channels */}
          <div className="flex items-center justify-between gap-4 p-4">
            <div>
              <p className="flex items-center gap-2 text-sm font-medium text-ink">
                <Users size={15} className="text-accent" /> Channels
              </p>
              <p className="mt-1 text-xs leading-relaxed text-muted">
                {channelCount === 0
                  ? 'No channel selected yet.'
                  : `${channelCount} chat${channelCount === 1 ? '' : 's'} selected for your gallery.`}
              </p>
            </div>
            <Button size="sm" variant="secondary" onClick={onManageChannels}>
              Manage
            </Button>
          </div>
        </section>

        {/* ── Security model ──────────────────────────────────────── */}
        <section className="rounded-2xl border border-line p-4">
          <p className="flex items-center gap-2 text-sm font-medium text-ink">
            <ShieldCheck size={15} className="text-emerald-500" /> How your stuff is protected
          </p>
          <dl className="mt-3 space-y-2">
            <div key="Connection" className="flex items-start justify-between gap-4 text-xs">
              <dt className="text-muted">Connection</dt>
              <dd className="text-right font-medium text-ink">Straight to Telegram, no middleman</dd>
            </div>
            <div key="Device identity" className="flex items-start justify-between gap-4 text-xs">
              <dt className="text-muted">Device identity</dt>
              <dd className="text-right font-medium text-ink">Looks like a normal Telegram app</dd>
            </div>
            <div key="Encryption" className="flex items-start justify-between gap-4 text-xs">
              <dt className="text-muted">Encryption</dt>
              <dd className="text-right font-medium text-ink">AES-256-GCM, key never leaves here</dd>
            </div>
            <div key="Passphrase" className="flex items-start justify-between gap-4 text-xs">
              <dt className="text-muted">Passphrase</dt>
              <dd className="text-right font-medium text-ink">PBKDF2-SHA-256 · 600,000 rounds</dd>
            </div>
            <div key="Saved login" className="flex items-start justify-between gap-4 text-xs">
              <dt className="text-muted">Saved login</dt>
              <dd className="text-right font-medium text-ink">Sealed with your passphrase</dd>
            </div>
            <div key="Upload pacing" className="flex items-start justify-between gap-4 text-xs">
              <dt className="text-muted">Upload pacing</dt>
              <dd className="text-right font-medium text-ink">
                One at a time, pauses if Telegram asks
              </dd>
            </div>
            <div key="Photo details" className="flex items-start justify-between gap-4 text-xs">
              <dt className="text-muted">Photo details</dt>
              <dd className="text-right font-medium text-ink">Location and camera data removed</dd>
            </div>
          </dl>
          {profile ? (
            <p className="mt-3 border-t border-line pt-3 text-[11px] text-muted">
              Vault created {formatFullDate(profile.createdAt)}
            </p>
          ) : null}
        </section>

        {/* ── On-device cache ─────────────────────────────────────── */}
        <section className="rounded-2xl border border-line p-4">
          <p className="flex items-center gap-2 text-sm font-medium text-ink">
            <HardDrive size={15} className="text-muted" /> On-device cache
          </p>
          <p className="mt-1 text-xs leading-relaxed text-muted">
            Previews are kept in this browser so the gallery works offline. Original files are never cached.
          </p>
          <div className="mt-3 flex items-center justify-between gap-3">
            <span className="flex items-center gap-2 text-xs text-muted">
              <Database size={13} /> {stats ? `${stats.entries} previews · ${formatBytes(stats.bytes)}` : 'Measuring…'}
            </span>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => void clearCache()}
              disabled={clearing || !stats || stats.entries === 0}
            >
              {clearing ? <Spinner size={14} /> : null}
              Clear cache
            </Button>
          </div>
        </section>

        {/* ── Session actions ─────────────────────────────────────── */}
        <section className="space-y-3">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-muted">Session</p>
          <Button
            variant="secondary"
            className="w-full"
            onClick={onReload}
            leadingIcon={<RefreshCw size={16} />}
          >
            Reload app
          </Button>
          <p className="text-[11px] leading-relaxed text-muted">
            Pull down on the photo grid to refresh the timeline; use this to restart PicPocket
            completely (for example after an update). Your vault stays locked until you enter your
            passphrase again.
          </p>
          <Button
            variant="secondary"
            className="w-full"
            onClick={onLock}
            leadingIcon={<LogOut size={16} />}
          >
            Lock vault & forget session
          </Button>

          {resetArmed ? (
            <div className="rounded-2xl border border-danger/30 bg-danger/5 p-4">
              <p className="text-sm font-medium text-ink">Reset this device?</p>
              <p className="mt-1 text-xs leading-relaxed text-muted">
                Removes your saved login, vault setup, channel choices, and cached previews from this
                device. Encrypted files stay in Telegram, but you will need the same passphrase to
                read them again.
              </p>
              <div className="mt-3 flex gap-2">
                <Button size="sm" variant="danger" onClick={onReset}>Yes, reset</Button>
                <Button size="sm" variant="ghost" onClick={() => setResetArmed(false)}>Cancel</Button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setResetArmed(true)}
              className="flex w-full items-center gap-2 rounded-xl px-1 py-1 text-xs font-medium text-muted hover:text-danger"
            >
              <Trash2 size={13} /> Reset local data
            </button>
          )}
        </section>

        {/* ── Footer ──────────────────────────────────────────────── */}
        <p className="flex items-start gap-2 border-t border-line pt-4 text-[11px] leading-relaxed text-muted">
          <Check size={13} className="mt-0.5 shrink-0 text-emerald-500" />
          PicPocket has no server, no analytics, and no account of its own. Everything you see travels directly between this browser and Telegram.
        </p>
      </div>
    </Modal>
  );
}
