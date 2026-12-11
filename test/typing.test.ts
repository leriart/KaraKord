import { describe, expect, it, vi, afterEach } from 'vitest';
import { startTyping } from '../src/util/typing.js';

afterEach(() => {
  vi.useRealTimers();
});

describe('startTyping', () => {
  it('marca escribiendo al instante y refresca cada 8 segundos', () => {
    vi.useFakeTimers();
    let count = 0;
    const channel = { sendTyping: () => { count += 1; return Promise.resolve(); } };
    const handle = startTyping(channel);
    expect(count).toBe(1);
    vi.advanceTimersByTime(8_000);
    expect(count).toBe(2);
    handle.stop();
    vi.advanceTimersByTime(16_000);
    expect(count).toBe(2);
  });

  it('no falla si el canal no admite typing', () => {
    const handle = startTyping(null);
    expect(() => handle.stop()).not.toThrow();
  });
});
