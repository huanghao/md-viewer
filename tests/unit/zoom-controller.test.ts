import { beforeEach, describe, expect, it, mock } from 'bun:test';
import {
  initZoom,
  zoomIn,
  zoomOut,
  setZoomFromInput,
  updateZoomDisplay,
} from '../../src/client/zoom-controller';
import { toolbarStore } from '../../src/client/toolbar/store';

class MemoryStorage implements Storage {
  private data = new Map<string, string>();
  get length() { return this.data.size; }
  clear() { this.data.clear(); }
  getItem(key: string) { return this.data.get(key) ?? null; }
  key(index: number) { return Array.from(this.data.keys())[index] ?? null; }
  removeItem(key: string) { this.data.delete(key); }
  setItem(key: string, value: string) { this.data.set(key, value); }
}

const storage = new MemoryStorage();
(globalThis as any).localStorage = storage;

const setPropertyMock = mock();
const mockInput = { value: '', tagName: 'INPUT' };
const getElementMock = mock(() => null);
let activeElement: any = null;
(globalThis as any).document = {
  documentElement: { style: { setProperty: setPropertyMock } },
  getElementById: getElementMock,
};
Object.defineProperty((globalThis as any).document, 'activeElement', {
  get: () => activeElement,
  set: (val: any) => { activeElement = val; },
  configurable: true,
});

beforeEach(() => {
  storage.clear();
  setPropertyMock.mockReset();
  getElementMock.mockReset();
  getElementMock.mockReturnValue(null);
  mockInput.value = '';
  activeElement = null;
});

describe('initZoom', () => {
  it('reads fontScale from storage', () => {
    storage.setItem('fontScale', '1.5');
    initZoom();
    expect(setPropertyMock).toHaveBeenCalledWith('--font-scale', '1.5');
  });

  it('defaults to 1.0 when no stored value', () => {
    initZoom();
    expect(setPropertyMock).toHaveBeenCalledWith('--font-scale', '1');
  });
});

describe('zoomIn / zoomOut (MD mode)', () => {
  beforeEach(() => initZoom());

  it('zoomIn increases fontScale by 0.25', () => {
    setPropertyMock.mockReset();
    zoomIn();
    expect(setPropertyMock).toHaveBeenCalledWith('--font-scale', '1.25');
  });

  it('zoomOut decreases fontScale by 0.25', () => {
    setPropertyMock.mockReset();
    zoomOut();
    expect(setPropertyMock).toHaveBeenCalledWith('--font-scale', '0.75');
  });
});

describe('setZoomFromInput (MD mode)', () => {
  beforeEach(() => initZoom());

  it('sets zoom from percent string', () => {
    setPropertyMock.mockReset();
    setZoomFromInput('150%');
    expect(setPropertyMock).toHaveBeenCalledWith('--font-scale', '1.5');
  });

  it('sets zoom from plain number', () => {
    setPropertyMock.mockReset();
    setZoomFromInput('75');
    expect(setPropertyMock).toHaveBeenCalledWith('--font-scale', '0.75');
  });

  it('does nothing for invalid input', () => {
    setPropertyMock.mockReset();
    setZoomFromInput('abc');
    expect(setPropertyMock).not.toHaveBeenCalled();
  });

  it('clamps to MD_ZOOM_MAX', () => {
    setPropertyMock.mockReset();
    setZoomFromInput('500%');
    expect(setPropertyMock).toHaveBeenCalledWith('--font-scale', '2');
  });
});

describe('updateZoomDisplay', () => {
  it('shows MD percentage in toolbar store', () => {
    initZoom();
    updateZoomDisplay();
    expect(toolbarStore.getState().zoomText).toBe('100%');
  });

  it('updates store even when input is focused (the toolbar keeps the draft)', () => {
    activeElement = mockInput;
    initZoom();
    updateZoomDisplay();
    expect(toolbarStore.getState().zoomText).toBe('100%');
  });

  it('force=true blurs the focused zoom input and updates value', () => {
    const blurMock = mock();
    const focusedInput = { id: 'fontScaleInput', value: 'typing...', blur: blurMock };
    activeElement = focusedInput;
    initZoom();
    updateZoomDisplay(true);
    expect(toolbarStore.getState().zoomText).toBe('100%');
    expect(blurMock).toHaveBeenCalled();
  });

});

describe('applyFontScale', () => {
  it('sets --font-scale CSS variable and persists to storage', () => {
    initZoom();
    setPropertyMock.mockReset();
    storage.clear();
    zoomIn();
    expect(setPropertyMock).toHaveBeenCalledWith('--font-scale', '1.25');
    expect(storage.getItem('fontScale')).toBe('1.25');
  });
});
