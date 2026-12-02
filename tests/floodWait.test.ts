import { describe, expect, it } from 'vitest';
import {
  describeFloodWait,
  floodWaitSeconds,
} from '../mobile/src/lib/telegram/floodWait';

describe('flood wait messages', () => {
  it('reads the wait from a Telegram error', () => {
    expect(floodWaitSeconds(new Error('FLOOD_WAIT_42'))).toBe(42);
    expect(floodWaitSeconds(new Error('rpc error 420: FLOOD_WAIT_180'))).toBe(180);
  });

  it('ignores unrelated errors', () => {
    expect(floodWaitSeconds(new Error('PHONE_NUMBER_INVALID'))).toBeNull();
    expect(describeFloodWait(new Error('PHONE_NUMBER_INVALID'))).toBeNull();
  });

  it('describes seconds and minutes', () => {
    expect(describeFloodWait(new Error('FLOOD_WAIT_1'))).toContain('1 second');
    expect(describeFloodWait(new Error('FLOOD_WAIT_90'))).toContain('2 minutes');
  });
});
