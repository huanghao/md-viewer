import { state } from '../state';
import { saveConfig } from '../config';
import { showError, showSuccess } from '../ui/toast';

export type PrefTab = '快捷键' | '评论' | 'Agent';

interface PrefsState {
  open: boolean;
  tab: PrefTab;
}

let current: PrefsState = { open: false, tab: '评论' };
const listeners = new Set<() => void>();

// 当前标签页注册的保存逻辑；没有注册时只保存配置本身（快捷键标签页的情况）
let saver: (() => Promise<void>) | null = null;

function emit(next: Partial<PrefsState>): void {
  current = { ...current, ...next };
  listeners.forEach((l) => l());
}

export const prefsStore = {
  getState: (): PrefsState => current,
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};

export function isPreferencesOpen(): boolean {
  return current.open;
}

export function setPrefTab(tab: PrefTab): void {
  emit({ tab });
}

export function openPreferences(): void {
  emit({ open: true });
}

export function closePreferences(): void {
  saver = null;
  emit({ open: false });
}

/** 标签页挂载时注册自己的保存逻辑，卸载时传 null 撤销 */
export function registerPreferencesSaver(fn: (() => Promise<void>) | null): void {
  saver = fn;
}

export async function savePreferences(): Promise<void> {
  try {
    await (saver ?? saveConfigAndNotify)();
    closePreferences();
  } catch (err: any) {
    showError('保存失败: ' + err.message);
  }
}

export async function saveConfigAndNotify(): Promise<void> {
  await saveConfig(state.config);
  showSuccess('设置已保存');
}
