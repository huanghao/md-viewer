import { useEffect, useState, useSyncExternalStore } from 'react';
import { fmtDuration } from './format';
import { panelLayoutStore } from './panel-layout-store';
import { useAgentState } from './useAgentState';

/** 显示全局运行数，当前会话运行时标亮。 */
export function StatusLine() {
  const { runningDocuments } = useSyncExternalStore(panelLayoutStore.subscribe, panelLayoutStore.getState);
  const running = useAgentState((s) => s.running);
  const current = running ? ' · 当前会话运行中' : '';
  return <span id="agentChatStatus" className={running ? 'agent-activity is-running' : 'agent-activity'}
    title={`MDV 有 ${runningDocuments} 个文档运行中${current}`}>Agent{runningDocuments > 0 && <span className="annotation-tab-count">({runningDocuments})</span>}</span>;
}

export function RunElapsed() {
  const running = useAgentState((s) => s.running);
  const since = useAgentState((s) => s.runningSince);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running, since]);
  return running ? <span className="agent-run-elapsed" aria-label="已运行时长">{fmtDuration(Math.max(0, now - since))}</span> : null;
}
