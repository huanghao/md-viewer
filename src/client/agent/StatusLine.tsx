import { useEffect, useState, useSyncExternalStore } from 'react';
import { fmtDuration } from './format';
import { panelLayoutStore } from './panel-layout-store';
import { useAgentState } from './useAgentState';

/** 显示全局运行数，当前会话运行时标亮。 */
export function StatusLine() {
  const { runningDocuments } = useSyncExternalStore(panelLayoutStore.subscribe, panelLayoutStore.getState);
  const running = useAgentState((s) => s.running);
  const docPath = useAgentState((s) => s.docPath);
  const runningDocPath = useAgentState((s) => s.runningDocPath);
  const currentDocRunning = running && !!runningDocPath && runningDocPath === docPath;
  const otherDocRunning = running && !!runningDocPath && runningDocPath !== docPath;
  const scope = currentDocRunning ? '本页运行'
    : otherDocRunning ? '别处运行'
      : running ? '运行位置未知'
        : runningDocuments > 0 ? '会话空闲' : '';
  const owner = otherDocRunning ? runningDocPath?.split(/[\\/]/).filter(Boolean).at(-1) : undefined;
  const title = [
    `MDV 有 ${runningDocuments} 个文档运行中`,
    currentDocRunning ? '当前文档正在运行此会话' : undefined,
    owner ? `此会话正在另一文档运行：${owner}` : undefined,
    !running && runningDocuments > 0 ? '当前会话空闲' : undefined,
  ].filter(Boolean).join(' · ');
  return <span id="agentChatStatus" className={`agent-activity${currentDocRunning ? ' is-running' : ''}`}
    title={title}>Agent{runningDocuments > 0 && <span className="annotation-tab-count">({runningDocuments})</span>}
    {scope && <span className="agent-activity-scope">{scope}</span>}</span>;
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
