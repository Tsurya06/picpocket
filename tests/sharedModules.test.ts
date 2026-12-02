import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseLibrarySettings, librarySyncCaption } from '../mobile/src/lib/telegram/librarySync';
import { runDelete } from '../mobile/src/lib/media/deleteRunner';

const read = (path: string): string =>
  readFileSync(resolve(process.cwd(), path), 'utf8').replace(/\r\n/g, '\n');

/**
 * The gallery on the phone and in the browser must agree byte for byte. A copy
 * that drifts would delete or sync different things on each device, so these
 * tests fail as soon as one side is edited alone.
 */
describe('web and mobile shared modules', () => {
  it('keeps the delete runner identical', () => {
    expect(read('mobile/src/lib/media/deleteRunner.ts')).toBe(
      read('src/services/media/deleteRunner.ts'),
    );
  });

  it('keeps the library sync module identical', () => {
    expect(read('mobile/src/lib/telegram/librarySync.ts')).toBe(
      read('src/services/telegram/librarySync.ts'),
    );
  });

  it('lets the mobile build read a caption written by the web build', () => {
    const caption = librarySyncCaption({
      v: 1,
      updatedAt: 123,
      channels: [{ id: '-100', title: 'Phones' }],
    });
    expect(parseLibrarySettings(caption)?.channels).toEqual([{ id: '-100', title: 'Phones' }]);
  });

  it('exposes the same runner on mobile', () => {
    expect(typeof runDelete).toBe('function');
  });
});
