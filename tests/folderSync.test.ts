import { describe, expect, it } from 'vitest';
import {
  extensionOf,
  kindForFile,
  mimeForFile,
  shouldSkipName,
} from '../mobile/src/lib/folders/classify';
import {
  isFolderSyncDue,
  lastScheduledAt,
  nextScheduledAt,
} from '../mobile/src/lib/folders/schedule';
import { documentUriOf, folderTreeUriOf } from '../mobile/src/lib/folders/uri';

const at = (day: number, hour: number, minute = 0): number =>
  new Date(2026, 0, day, hour, minute, 0, 0).getTime();

describe('folder file classification', () => {
  it('treats camera output as photo or video', () => {
    expect(kindForFile('IMG_0042.JPG')).toBe('photo');
    expect(kindForFile('VID_0043.MP4')).toBe('video');
    expect(kindForFile('screenshot.png')).toBe('photo');
  });

  it('keeps documents as files', () => {
    expect(kindForFile('invoice.pdf')).toBe('file');
    expect(kindForFile('archive.zip')).toBe('file');
    expect(kindForFile('README')).toBe('file');
  });

  it('picks the mime Telegram should see', () => {
    expect(mimeForFile('a.heic', 'photo')).toBe('image/heic');
    expect(mimeForFile('a.mov', 'video')).toBe('video/quicktime');
    expect(mimeForFile('a.pdf', 'file')).toBe('application/pdf');
    expect(mimeForFile('a.unknown', 'file')).toBe('application/octet-stream');
  });

  it('uses the last extension only', () => {
    expect(extensionOf('photo.backup.jpg')).toBe('jpg');
    expect(extensionOf('no-extension')).toBe('');
    expect(extensionOf('.hidden')).toBe('');
  });

  it('skips Android and thumbnail noise but keeps real files', () => {
    expect(shouldSkipName('.nomedia')).toBe(true);
    expect(shouldSkipName('thumbs.db')).toBe(true);
    expect(shouldSkipName('video.mp4.part')).toBe(true);
    expect(shouldSkipName('IMG_0042.jpg')).toBe(false);
    expect(shouldSkipName('holiday.jpg')).toBe(false);
  });
});

describe('folder sync SAF uris', () => {
  const authority = 'content://com.android.externalstorage.documents';

  it('turns a folder child into a single document the entry can be read from', () => {
    const child = `${authority}/tree/primary%3ADCIM%2FCamera/document/primary%3ADCIM%2FCamera%2FIMG_1.jpg`;
    expect(documentUriOf(child)).toBe(`${authority}/document/primary%3ADCIM%2FCamera%2FIMG_1.jpg`);
    expect(folderTreeUriOf(child)).toBe(`${authority}/tree/primary%3ADCIM%2FCamera%2FIMG_1.jpg`);
  });

  it('handles the trailing slash that folder entries carry', () => {
    const child = `${authority}/tree/primary%3ADCIM/document/primary%3ADCIM%2FScreenshots/`;
    expect(documentUriOf(child)).toBe(`${authority}/document/primary%3ADCIM%2FScreenshots`);
  });

  it('leaves uris that are not tree children alone', () => {
    expect(documentUriOf(`${authority}/tree/primary%3ADCIM`)).toBeNull();
    expect(documentUriOf('file:///data/user/0/app/cache/a.jpg')).toBeNull();
    expect(folderTreeUriOf(`${authority}/document/primary%3ADCIM`)).toBeNull();
    expect(folderTreeUriOf('file:///data/user/0/app/cache/a.jpg')).toBeNull();
  });
});

describe('folder sync schedule', () => {
  it('is not due before the chosen time', () => {
    expect(
      isFolderSyncDue(
        { autoSync: true, schedule: 'daily', weekday: 0, time: '03:00', lastSyncAt: at(4, 3, 5) },
        at(5, 1),
      ),
    ).toBe(false);
  });

  it('does not catch up slots from before automatic sync was switched on', () => {
    expect(
      isFolderSyncDue(
        {
          autoSync: true,
          schedule: 'daily',
          weekday: 0,
          time: '03:00',
          lastSyncAt: null,
          autoSyncSince: at(5, 1),
        },
        at(5, 1, 30),
      ),
    ).toBe(false);
    expect(
      isFolderSyncDue(
        {
          autoSync: true,
          schedule: 'daily',
          weekday: 0,
          time: '03:00',
          lastSyncAt: null,
          autoSyncSince: at(5, 1),
        },
        at(5, 4),
      ),
    ).toBe(true);
  });

  it('is due once the time has passed and nothing ran since', () => {
    expect(
      isFolderSyncDue(
        { autoSync: true, schedule: 'daily', weekday: 0, time: '03:00', lastSyncAt: null },
        at(5, 4),
      ),
    ).toBe(true);
  });

  it('is not due twice in the same day', () => {
    const ran = at(5, 3, 5);
    expect(
      isFolderSyncDue(
        { autoSync: true, schedule: 'daily', weekday: 0, time: '03:00', lastSyncAt: ran },
        at(5, 23),
      ),
    ).toBe(false);
  });

  it('honours the off switch', () => {
    expect(
      isFolderSyncDue(
        { autoSync: false, schedule: 'daily', weekday: 0, time: '03:00', lastSyncAt: null },
        at(5, 12),
      ),
    ).toBe(false);
  });

  it('waits for the chosen weekday in weekly mode', () => {
    // 2026-01-05 is a Monday (getDay() === 1).
    const monday = {
      autoSync: true,
      schedule: 'weekly' as const,
      weekday: 1,
      time: '03:00',
      lastSyncAt: at(5, 3, 5),
    };
    expect(isFolderSyncDue(monday, at(4, 12))).toBe(false);
    expect(isFolderSyncDue(monday, at(5, 4))).toBe(false);
    expect(isFolderSyncDue(monday, at(12, 4))).toBe(true);
    expect(isFolderSyncDue(monday, at(6, 4))).toBe(false);
  });

  it('finds the most recent slot and the next one', () => {
    const monday = at(5, 12);
    expect(new Date(lastScheduledAt('daily', 0, '03:00', monday)).getDate()).toBe(5);
    expect(new Date(nextScheduledAt('daily', 0, '03:00', monday)).getDate()).toBe(6);
    expect(nextScheduledAt('weekly', 1, '03:00', monday)).toBe(at(12, 3));
  });
});
