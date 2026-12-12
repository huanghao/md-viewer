// TDD: 工具栏按钮通过 data-action 驱动，不依赖 window.*
import { describe, expect, it, beforeEach, afterEach, mock } from 'bun:test';
import { Window } from 'happy-dom';
import { initToolbarActions, type ToolbarCallbacks } from '../../src/client/main-actions';

let win: Window;
let doc: Document;

beforeEach(() => {
  win = new Window({ url: 'http://localhost/' });
  doc = win.document as unknown as Document;
  (globalThis as any).document = doc;
  (globalThis as any).window = win;
  doc.body.innerHTML = '';
});

afterEach(() => {
  doc.body.innerHTML = '';
  win.close();
});

function makeCallbacks(): ToolbarCallbacks {
  return {
    addFile: mock(() => {}),
    handleUnifiedInputSubmit: mock((_v?: string) => {}),
    dismissQuickActionConfirm: mock(() => {}),
    refreshFile: mock((_path: string) => {}),
  };
}
