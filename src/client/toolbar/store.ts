import { createStore } from '../utils/create-store';


export interface ToolbarState {
  /** 面包屑显示的文件路径；null 表示不显示 */
  breadcrumbPath: string | null;
  canGoBack: boolean;
  canGoForward: boolean;
  diffVisible: boolean;
  diffActive: boolean;
  refreshVisible: boolean;
  /** 缩放输入框显示的文字，如 "100%" */
  zoomText: string;
}

const store = createStore<ToolbarState>({
  breadcrumbPath: null,
  canGoBack: false,
  canGoForward: false,
  diffVisible: false,
  diffActive: false,
  refreshVisible: false,
  zoomText: '100%',
});

function set(patch: Partial<ToolbarState>): void {
  // 值没变就不通知，避免每次文件刷新都重绘整个工具栏
  const current = store.getState();
  if (Object.entries(patch).every(([k, v]) => current[k as keyof ToolbarState] === v)) return;
  store.merge(patch);
}

let documentHistory: string[] = [];
let cursor = -1;
let pending = Promise.resolve();

function updateHistoryButtons() {
  set({ canGoBack: cursor > 0, canGoForward: cursor + 1 < documentHistory.length });
}

export const toolbarStore = {
  getState: store.getState,
  subscribe: store.subscribe,
  setBreadcrumb(path: string | null): void {
    if (path && documentHistory[cursor] !== path) {
      documentHistory = [...documentHistory.slice(0, cursor + 1), path].slice(-100);
      cursor = documentHistory.length - 1;
    }
    set({ breadcrumbPath: path });
    updateHistoryButtons();
  },
  navigate(direction: -1 | 1, open: (path: string) => Promise<boolean>): Promise<void> {
    const step = pending.then(async () => {
      const next = cursor + direction;
      const path = documentHistory[next];
      if (!path) return;
      const previous = cursor;
      cursor = next;
      updateHistoryButtons();
      try {
        if (await open(path)) return;
      } finally {
        if (cursor === next && store.getState().breadcrumbPath !== path) {
          cursor = previous;
          updateHistoryButtons();
        }
      }
    });
    pending = step.catch(() => {});
    return step;
  },
  setDiff(patch: { visible?: boolean; active?: boolean }): void {
    set({ diffVisible: patch.visible ?? store.getState().diffVisible, diffActive: patch.active ?? store.getState().diffActive });
  },
  setRefreshVisible(visible: boolean): void {
    set({ refreshVisible: visible });
  },
  setZoomText(text: string): void {
    set({ zoomText: text });
  },
};
