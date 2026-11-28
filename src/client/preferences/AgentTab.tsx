import { Fragment, useEffect, useState } from 'react';
import { fetchAgentBackends, type AgentBackendStatus } from '../api/agent';

export function AgentTab() {
  const [backends, setBackends] = useState<AgentBackendStatus[] | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    void fetchAgentBackends().then(setBackends).catch((err: Error) => {
      setError('读取 Agent Backend 失败：' + err.message);
    });
  }, []);

  return (
    <div className="settings-group">
      <div className="settings-group-title">Agent Backend</div>
      <div className="settings-section-desc">
        默认从 <code>~/.config/agent-backends.yaml</code> 读取 backend，并通过 shim 隔离 <code>ANTHROPIC_*</code> 等环境变量。
      </div>
      <div className="settings-kv-grid">
        {error ? <div className="settings-danger">{error}</div> : backends === null ? null : backends.length === 0 ? (
          <div className="settings-section-desc">没有发现可用 backend，将回退到 <code>claude</code>。</div>
        ) : backends.map((b) => (
          <Fragment key={b.name}>
            <div>{b.default ? '默认' : 'Backend'}</div>
            <div>
              <strong>{b.name}</strong>
              {b.description ? ` · ${b.description}` : ''}
              {b.contextWindow ? ` · ${b.contextWindow.toLocaleString()} ctx` : ''}
              <br />
              {b.unavailableReason
                ? <span className="settings-danger">不可用：{b.unavailableReason}</span>
                : <span>可用</span>}
            </div>
          </Fragment>
        ))}
      </div>
    </div>
  );
}
