import { describe, expect, it, beforeEach } from 'bun:test';
import { Window } from 'happy-dom';
import { isSubmitKey } from '../../src/client/utils/input-keys';

let win: Window;
let K: typeof KeyboardEvent;

beforeEach(() => {
  win = new Window({ url: 'http://localhost/' });
  (globalThis as any).document = win.document;
  (globalThis as any).Event = win.Event;
  K = win.KeyboardEvent as typeof KeyboardEvent;
});

const key = (init: KeyboardEventInit) => new K('keydown', { key: 'Enter', ...init });

describe('isSubmitKey', () => {
  it('only plain Enter submits', () => {
    expect(isSubmitKey(key({ metaKey: true }))).toBe(false);
    expect(isSubmitKey(key({}))).toBe(true);
    expect(isSubmitKey(key({ shiftKey: true }))).toBe(false);
    expect(isSubmitKey(key({ repeat: true }))).toBe(false);
    expect(isSubmitKey(key({ ctrlKey: true }))).toBe(false);
    expect(isSubmitKey(key({ metaKey: true, ctrlKey: true }))).toBe(false);
    expect(isSubmitKey(key({ metaKey: true, shiftKey: true }))).toBe(false);
  });

  it('does not submit during IME composition', () => {
    expect(isSubmitKey(key({ isComposing: true }))).toBe(false);
  });
});
