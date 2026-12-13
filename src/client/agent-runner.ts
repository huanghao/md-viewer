import { readingListStore } from './reading-list/store';
import { state } from './state';
import {
  fetchAgentSession,
  fetchAgentActivity,
  fetchAgentRunState,
  fetchRunsBySession,
  fetchDocumentAgentSessions,
  linkAgentSession,
  newAgentSession,
} from './api/agent';
import { showError, showSuccess } from './ui/toast';
import { hydrateAnnotationsFromRemote } from './annotation/persistence';
import { panelLayoutStore } from './agent/panel-layout-store';
import { agentStore } from './agent/store';
import { mountAgentViews } from './agent/mount';

/**
 * Agent 面板的控制层：会话加载/切换、SSE 事件入口。
 * 状态在 agent/store.ts，视图是 agent/ 下的 React 组件，这里不碰 DOM。
 */

const S = () => agentStore.getState();
let loadToken = 0;

export async function onAgentTabActivated(path: string | null): Promise<void> {
  ++loadToken;
  agentStore.dispatch({ type: 'docChanged', path });
  if (path) await reloadConversation(path);
}

async function reloadConversation(path: string): Promise<void> {
  const token = ++loadToken;
  agentStore.dispatch({ type: 'loadStarted' });

  try {
    const session = await fetchAgentSession(path);
    if (token !== loadToken) return;
    agentStore.dispatch({ type: 'sessionFetched', session, now: Date.now() });

    const [runs, sessions] = await Promise.all([
      session ? fetchRunsBySession(session.sessionId, path) : [],
      fetchDocumentAgentSessions(path),
    ]);
    if (token !== loadToken) return;
    agentStore.dispatch({ type: 'loaded', runs, sessions, updatedAt: session?.updatedAt, now: Date.now() });
  } catch (err: any) {
    if (token !== loadToken) return;
    showError(err?.message || '加载会话失败');
    agentStore.dispatch({ type: 'loaded', runs: [], sessions: [], now: Date.now() });
  }
}

// ==================== 会话操作 ====================

async function createNewAgentSession(carryFrom?: string): Promise<boolean> {
  const path = S().docPath;
  if (!path) return false;
  try {
    await newAgentSession(path, carryFrom);
    showSuccess('已为当前文档新建会话');
    if (S().docPath === path) await reloadConversation(path);
    return true;
  } catch (err: any) {
    showError(err?.message || '操作失败');
    return false;
  }
}

async function linkAgentSessionById(sessionId: string): Promise<boolean> {
  const path = S().docPath;
  if (!path || !sessionId) return false;
  try {
    await linkAgentSession(path, sessionId);
    showSuccess('已切换当前文档的会话');
    if (S().docPath === path) await reloadConversation(path);
    return true;
  } catch (err: any) {
    showError(err?.message || '操作失败');
    return false;
  }
}

let activityToken = 0;

export async function refreshAgentActivity(): Promise<void> {
  const token = ++activityToken;
  try {
    const count = await fetchAgentActivity();
    if (token === activityToken) panelLayoutStore.setRunningDocuments(count);
  } catch (error) {
    console.error('读取 Agent 运行数失败', error);
  }
}

function refreshLocalConversation(): void {
  const { docPath, localBackend, running, loading } = S();
  if (docPath && localBackend && !running && !loading) void reloadConversation(docPath);
}

let runPoll: ReturnType<typeof setInterval> | undefined;
let activityPoll: ReturnType<typeof setInterval> | undefined;
let pollingRun = false;

async function pollCurrentRun(): Promise<void> {
  const { runId, docPath } = S();
  if (!runId || !docPath || pollingRun) return;
  pollingRun = true;
  try {
    const snapshot = await fetchAgentRunState(runId);
    if (S().runId !== runId || S().docPath !== docPath) return;
    if (snapshot.status === 'running') {
      if (snapshot.transcript?.length && JSON.stringify(snapshot.transcript) !== JSON.stringify(S().live)) {
        agentStore.dispatch({ type: 'runSnapshot', transcript: snapshot.transcript });
      }
    } else if (snapshot.status === 'success' || snapshot.status === 'error') {
      handleAgentRunStatusEvent({ runId, docPath, status: snapshot.status });
    }
  } catch { /* 服务重启期间继续用已显示的内容，下次心跳恢复 */ }
  finally { pollingRun = false; }
}

export function initAgentRunner(): void {
  window.removeEventListener('focus', refreshLocalConversation);
  window.addEventListener('focus', refreshLocalConversation);
  void refreshAgentActivity();
  clearInterval(runPoll);
  clearInterval(activityPoll);
  runPoll = setInterval(() => void pollCurrentRun(), 1000);
  activityPoll = setInterval(() => void refreshAgentActivity(), 4000);
  mountAgentViews({
    onNewSession: createNewAgentSession,
    onLinkSession: linkAgentSessionById,
    onRefreshSessions: async () => {
      const path = S().docPath;
      if (!path || S().loading) return;
      if (!S().sessionId) {
        await reloadConversation(path);
        return;
      }
      try {
        const sessions = await fetchDocumentAgentSessions(path);
        if (path === S().docPath) agentStore.dispatch({ type: 'sessionsRefreshed', sessions });
      } catch (err: any) {
        showError(err?.message || '加载近期会话失败');
      }
    },
  });
}

export function stopAgentPolling(): void {
  clearInterval(runPoll);
  clearInterval(activityPoll);
  window.removeEventListener('focus', refreshLocalConversation);
}

// ==================== SSE ====================

export function handleAgentProgressEvent(data: { runId: string; docPath: string; event: any }): void {
  if (data.runId !== S().runId) return;
  agentStore.dispatch({ type: 'progress', event: data.event, now: Date.now() });
}

export function handleAgentRunStatusEvent(data: { runId: string; docPath: string; status: string; usage?: any }): void {
  void refreshAgentActivity();
  if (data.status === 'running') {
    if (data.docPath === S().docPath && !S().running && !S().loading) void reloadConversation(data.docPath);
    return;
  }
  void readingListStore.refresh();
  if (data.runId !== S().runId) return;
  // 成功态由 run 分隔条 / 统计条展示；不再额外插入一条“完成”消息，占用一行。
  agentStore.dispatch({ type: 'runFinished', ok: data.status === 'success', now: Date.now() });
  // agent 处理批注会通过 CLI 往库里写回复，运行结束后刷新当前文档的评论
  if (data.docPath === state.currentFile) void hydrateAnnotationsFromRemote(data.docPath);

  // 这一轮结束后，把它并入历史
  const docPath = S().docPath;
  if (docPath) void reloadConversation(docPath);
}
