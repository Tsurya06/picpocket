import { describe, expect, it } from 'vitest';
import {
  LIBRARY_SYNC_PREFIX,
  librarySyncCaption,
  parseLibrarySettings,
  resolveSelection,
  settingsForSelection,
  type LibrarySettings,
} from '../src/services/telegram/librarySync';

const settings: LibrarySettings = {
  v: 1,
  updatedAt: 1_700_000_000_000,
  channels: [
    { id: '-1001', title: 'Family photos ✓' },
    { id: '-1002', title: 'सफ़र' },
  ],
};

describe('library sync settings', () => {
  it('round-trips titles with non-ASCII characters', () => {
    const caption = librarySyncCaption(settings);
    expect(caption.startsWith(LIBRARY_SYNC_PREFIX)).toBe(true);
    expect(parseLibrarySettings(caption)).toEqual(settings);
  });

  it('rejects captions that are not library settings', () => {
    expect(parseLibrarySettings(null)).toBeNull();
    expect(parseLibrarySettings('just a photo')).toBeNull();
    expect(parseLibrarySettings(`${LIBRARY_SYNC_PREFIX}not-base64-json`)).toBeNull();
    expect(
      parseLibrarySettings(`${LIBRARY_SYNC_PREFIX}${btoa(JSON.stringify({ v: 2 }))}`),
    ).toBeNull();
  });

  it('builds settings from ids without duplicates', () => {
    const built = settingsForSelection(['-1', '-2', '-1'], (id) => `chat ${id}`, 42);
    expect(built.updatedAt).toBe(42);
    expect(built.channels).toEqual([
      { id: '-1', title: 'chat -1' },
      { id: '-2', title: 'chat -2' },
    ]);
  });
});

describe('resolveSelection', () => {
  it('keeps the local selection when nothing was published yet', () => {
    expect(resolveSelection({ ids: ['-1'], updatedAt: 5 }, null)).toEqual({
      ids: ['-1'],
      updatedAt: 5,
      source: 'local',
    });
  });

  it('adopts the remote selection on a fresh install', () => {
    expect(resolveSelection({ ids: [], updatedAt: 0 }, settings)).toEqual({
      ids: ['-1001', '-1002'],
      updatedAt: 1_700_000_000_000,
      source: 'remote',
    });
  });

  it('prefers the newer publish', () => {
    expect(
      resolveSelection({ ids: ['-9'], updatedAt: 1_700_000_000_001 }, settings).source,
    ).toBe('local');
    expect(
      resolveSelection({ ids: ['-9'], updatedAt: 1_699_999_999_999 }, settings).source,
    ).toBe('remote');
  });

  it('keeps local when the remote list is empty', () => {
    const empty: LibrarySettings = { v: 1, updatedAt: 9, channels: [] };
    expect(resolveSelection({ ids: ['-1'], updatedAt: 1 }, empty)).toEqual({
      ids: ['-1'],
      updatedAt: 1,
      source: 'local',
    });
  });

  it('de-duplicates ids from either side', () => {
    const remote: LibrarySettings = {
      v: 1,
      updatedAt: 10,
      channels: [
        { id: '-1', title: 'a' },
        { id: '-1', title: 'a' },
      ],
    };
    expect(resolveSelection({ ids: [], updatedAt: 0 }, remote).ids).toEqual(['-1']);
  });
});
