import { createStore } from '../utils/create-store';
import type { TocItem } from '../toc-extractor';
import type { TocActiveKey } from './logic';

export type TocStatus = 'idle' | 'loading' | 'empty' | 'ready';

export interface TocState {
  status: TocStatus;
  items: TocItem[];
  /** 标题栏（“目录”与收起按钮）是否显示；出现过一次后保持，与原来的行为一致 */
  headerShown: boolean;
  active: TocActiveKey | null;
  onJump: ((item: TocItem) => void) | null;
}

const store = createStore<TocState>({
  status: 'idle',
  items: [],
  headerShown: false,
  active: null,
  onJump: null,
});

export const tocStore = {
  getState: store.getState,
  subscribe: store.subscribe,
  setLoading(): void {
    store.merge({ status: 'loading', items: [], active: null, onJump: null });
  },
  setEmpty(): void {
    store.merge({ status: 'empty', items: [], active: null, onJump: null });
  },
  setItems(items: TocItem[], onJump: (item: TocItem) => void): void {
    store.merge({ status: 'ready', items, headerShown: true, active: null, onJump });
  },
  /** 恢复初始状态（仅供测试复位单例使用） */
  reset(): void {
    store.replace({ status: 'idle', items: [], headerShown: false, active: null, onJump: null });
  },
  setActive(active: TocActiveKey | null): void {
    const current = store.getState().active;
    if (current?.title === active?.title) return;
    store.merge({ active });
  },
};
