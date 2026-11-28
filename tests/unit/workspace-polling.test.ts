import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import { scheduleWorkspacePolling } from '../../src/client/workspace-polling';

let originalWindow: typeof window;
let originalDocument: Document;
let browser: { hidden: boolean };
let onVisibilityChange: (() => void) | undefined;
let timers: Map<number, () => void>;

beforeEach(() => {
  originalWindow = globalThis.window;
  originalDocument = globalThis.document;
  onVisibilityChange = undefined;
  browser = { hidden: false };
  timers = new Map();
  let nextTimer = 0;
  const fakeDocument = {
    get hidden() { return browser.hidden; },
    addEventListener(event: string, listener: () => void) {
      expect(event).toBe('visibilitychange');
      onVisibilityChange = listener;
    },
  };
  globalThis.document = fakeDocument as unknown as Document;
  globalThis.window = {
    setInterval(callback: () => void, delay: number) {
      expect(delay).toBe(5000);
      const timer = nextTimer++;
      timers.set(timer, callback);
      return timer;
    },
    clearInterval(timer: number) {
      timers.delete(timer);
    },
  } as unknown as Window & typeof globalThis;
});

afterEach(() => {
  globalThis.window = originalWindow;
  globalThis.document = originalDocument;
});

function setHidden(hidden: boolean): void {
  browser.hidden = hidden;
  onVisibilityChange!();
}

describe('workspace polling visibility', () => {
  it('stops the timer when hidden and scans immediately on returning', async () => {
    const scan = mock(async () => {});
    scheduleWorkspacePolling(scan);
    expect(timers.size).toBe(1);
    expect(scan).not.toHaveBeenCalled();

    const tick = [...timers.values()][0];
    setHidden(true);
    expect(timers.size).toBe(0);
    tick();
    expect(scan).not.toHaveBeenCalled();

    setHidden(false);
    expect(timers.size).toBe(1);
    expect(scan).toHaveBeenCalledTimes(1);
    await Promise.resolve();
  });

  it('queues one catch-up scan if the previous scan is still running', async () => {
    browser.hidden = true;
    const scan = mock(async () => {});
    let finish!: () => void;
    scan.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));

    scheduleWorkspacePolling(scan);
    expect(timers.size).toBe(0);
    setHidden(false);
    setHidden(true);
    setHidden(false);
    expect(scan).toHaveBeenCalledTimes(1);
    expect(timers.size).toBe(1);

    finish();
    await Promise.resolve();
    expect(scan).toHaveBeenCalledTimes(2);
    await Promise.resolve();
  });
});
