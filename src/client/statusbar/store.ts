import { createStore } from '../utils/create-store';

export type ConnectionStatus = 'connecting' | 'connected' | 'disconnected' | 'failed';

export interface StatusbarState {
  charCount: number;
  createdAt?: number;
  gitCreatedAt?: number;
  connection: ConnectionStatus;
  versionNotice?: { hash: string; ready: boolean };
}

const store = createStore<StatusbarState>({ charCount: 0, connection: 'connecting' });

export const statusbarStore = {
  getState: store.getState,
  subscribe: store.subscribe,
  setFile(charCount: number, createdAt?: number, gitCreatedAt?: number): void {
    store.merge({ charCount, createdAt, gitCreatedAt });
  },
  setFrontendVersions({ source, built }: { source?: string | null; built?: string | null }): void {
    const loaded = (globalThis as { __mdvFrontendVersion?: string }).__mdvFrontendVersion;
    const versionNotice = source && loaded !== source ? { hash: source, ready: built === source } : undefined;
    const previous = store.getState().versionNotice;
    if (versionNotice?.hash !== previous?.hash || versionNotice?.ready !== previous?.ready) {
      store.merge({ versionNotice });
    }
  },
  setConnection(connection: ConnectionStatus): void {
    store.merge({ connection });
  },
};
