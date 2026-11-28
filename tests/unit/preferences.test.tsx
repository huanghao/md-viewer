import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test';
import { Window } from 'happy-dom';
import { act } from 'react';

const KEYS = ['window', 'document', 'Event', 'HTMLElement', 'localStorage', 'requestAnimationFrame'] as const;
const saved: Record<string, any> = {};

beforeAll(() => {
  const win = new Window({ url: 'http://localhost/' });
  for (const k of KEYS) {
    saved[k] = (globalThis as any)[k];
    (globalThis as any)[k] = k === 'window' ? win : (win as any)[k];
  }
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
});

afterAll(() => {
  for (const k of KEYS) (globalThis as any)[k] = saved[k];
  delete (globalThis as any).IS_REACT_ACT_ENVIRONMENT;
  globalThis.fetch = realFetch;
});

const { state } = await import('../../src/client/state');
const { loadConfig } = await import('../../src/client/config');
const { showPreferences, closePreferences, isPreferencesOpen } = await import('../../src/client/ui/preferences');
const { setPrefTab } = await import('../../src/client/preferences/controller');

// 偏好设置里的异步标签页（评论、Agent）会请求后端，这里统一返回空数据
const realFetch = globalThis.fetch;
globalThis.fetch = (async () => new Response('[]', { headers: { 'Content-Type': 'application/json' } })) as any;

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
}

const overlay = () => document.getElementById('preferencesOverlay');
const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T | null;

afterEach(async () => {
  await act(async () => closePreferences());
  await flush();
});

describe('偏好设置对话框', () => {
  it('打开后展示三个标签页，关闭后对话框消失', async () => {
    await act(async () => showPreferences());
    await flush();
    expect(isPreferencesOpen()).toBe(true);
    expect(overlay()).not.toBeNull();
    const navItems = [...document.querySelectorAll('.preferences-nav-item')].map((n) => n.textContent?.trim());
    expect(navItems).toEqual(['快捷键', '评论', 'Agent']);

    await act(async () => closePreferences());
    await flush();
    expect(isPreferencesOpen()).toBe(false);
    expect(overlay()).toBeNull();
  });

  it('撤销偏好在评论标签页中保存', async () => {
    state.config.optimisticUndo = true;
    await act(async () => {
      setPrefTab('评论');
      showPreferences();
    });
    await flush();

    const undo = byId<HTMLInputElement>('optimisticUndoCheckbox')!;
    expect(undo.checked).toBe(true);
    await act(async () => undo.click());
    expect(undo.checked).toBe(false);
    await act(async () => byId<HTMLButtonElement>('prefSave')!.click());
    await flush();

    expect(isPreferencesOpen()).toBe(false);
    expect(loadConfig().optimisticUndo).toBe(false);
  });

  it('快捷键标签页展示重置按钮', async () => {
    await act(async () => showPreferences());
    await flush();
    await act(async () => setPrefTab('快捷键'));
    await flush();
    expect(byId('resetAllBindingsBtn')).not.toBeNull();
  });
});
