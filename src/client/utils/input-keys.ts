/**
 * 文本输入框的统一按键约定（个人工具）：
 * - 提交型多行框用 Enter 提交，Shift+Enter 换行
 * - Emacs 编辑键（见 emacs-keys.ts）
 */
import { initEmacsKeys } from './emacs-keys';

/** 是否为「提交」按键：只认普通 Enter；输入法组词中的 Enter 不算。 */
export function isSubmitKey(e: KeyboardEvent): boolean {
  return e.key === 'Enter' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey
    && !e.isComposing && e.keyCode !== 229 && !e.repeat;
}

export function initInputKeys(): void {
  initEmacsKeys();
}
