import { createStore } from '../utils/create-store';
import { showError } from '../ui/toast';

export type ReadingStatus = 'unread' | 'read';
export interface ReadingItem {
  path: string;
  title: string;
  status: ReadingStatus;
  sourcePath?: string;
  sourceSerial?: number;
}

const store = createStore<{ items: ReadingItem[] }>({ items: [] });
let request = 0;
let writes = Promise.resolve();

async function update(path?: string, status?: ReadingStatus | null) {
  const token = ++request;
  const response = await fetch('/api/reading-list', path === undefined ? undefined : {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path, status }),
  });
  if (!response.ok) throw Error((await response.json().catch(() => null))?.error || `HTTP ${response.status}`);
  const { items } = await response.json();
  if (token === request && Array.isArray(items)) store.merge({ items });
}

export const readingListStore = {
  getState: store.getState,
  subscribe: store.subscribe,
  refresh: () => update().catch(() => {}),
  set(path: string, status: ReadingStatus | null) {
    writes = writes.then(() => update(path, status))
      .catch((error: Error) => { showError(`更新待读失败：${error.message}`); });
    return writes;
  },
};
