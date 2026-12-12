import { storageGet, storageSet } from '../utils/storage';

const LAYOUT_KEY = 'md-viewer:annotation-layout';
const TAB_KEY = 'md-viewer:annotation-tab';
type Layout = 'stacked' | 'tabs';
type Tab = 'comments' | 'agent';
let state: { layout: Layout; tab: Tab; count: number; runningDocuments: number } = { layout: 'stacked', tab: 'comments', count: 0, runningDocuments: 0 };
const listeners = new Set<() => void>();

function update(partial: Partial<typeof state>) {
  state = { ...state, ...partial };
  listeners.forEach((listener) => listener());
}

export const panelLayoutStore = {
  getState: () => state,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
  load() {
    update({
      layout: storageGet<string>(LAYOUT_KEY, 'stacked') === 'tabs' ? 'tabs' : 'stacked',
      tab: storageGet<string>(TAB_KEY, 'comments') === 'agent' ? 'agent' : 'comments',
    });
  },
  setLayout(layout: Layout) {
    storageSet(LAYOUT_KEY, layout);
    update({ layout });
  },
  setTab(tab: Tab) {
    storageSet(TAB_KEY, tab);
    update({ tab });
  },
  setRunningDocuments(runningDocuments: number) {
    if (runningDocuments !== state.runningDocuments) update({ runningDocuments });
  },
  setCount(count: number) {
    if (count !== state.count) update({ count });
  },
};
