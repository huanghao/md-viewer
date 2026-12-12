import { useEffect, useRef, useState } from 'react';
import { storageGet, storageSet } from '../utils/storage';
import { formatSessionLabel } from './format';
import { useAgentState } from './useAgentState';

export interface SessionBarActions {
  /** 返回 true 表示成功，菜单随之关闭 */
  onNewSession: (carryFrom?: string) => Promise<boolean>;
  onLinkSession: (sessionId: string) => Promise<boolean>;
}

export function SessionBar({ onNewSession, onLinkSession }: SessionBarActions) {
  const sessions = useAgentState((s) => s.sessions);
  const currentId = useAgentState((s) => s.sessionId);
  const association = useAgentState((s) => s.association);
  const loading = useAgentState((s) => s.loading);
  const running = useAgentState((s) => s.running);
  const path = useAgentState((s) => s.docPath);
  const canCarry = useAgentState((s) => s.pastRuns.some((run) =>
    run.transcript.some((message) => message.kind === 'user' || message.kind === 'text')));
  const [busy, setBusy] = useState(false);
  const [names, setNames] = useState(() => storageGet<Record<string, string>>('md-viewer:agent-session-names', {}));
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);

  // 点菜单外任意位置关闭
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('click', onDoc);
    return () => document.removeEventListener('click', onDoc);
  }, [open]);

  const current = sessions.find((s) => s.sessionId === currentId);
  const label = (session: (typeof sessions)[number]) => formatSessionLabel(session, names[session.sessionId]?.trim());
  const title = loading ? '加载会话…' : currentId
    ? `${association === 'auto' ? '自动关联' : '当前会话'} · ${current ? label(current) : `${path?.split('/').pop() ?? '文档'} (${currentId.slice(0, 8)})`}`
    : '未匹配到会话';
  const disabled = loading || running || busy || !path;

  const run = async (action: () => Promise<boolean>) => {
    setBusy(true);
    try {
      if (await action()) setOpen(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div ref={wrap} className="agent-session-control">
      <button
        className="agent-toolbar-pill"
        id="agentSessionMenuButton"
        type="button"
        title={currentId ? `${title} · ${currentId}` : title}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >{title}</button>
      {open && (
        <div className="agent-toolbar-popover agent-session-popover" id="agentSessionMenu">
          <div className="agent-session-actions">
            <button type="button" id="agentNewSessionBtn" disabled={disabled} onClick={() => void run(() => onNewSession())}>新会话</button>
            <button type="button" disabled={disabled || !currentId || !canCarry}
              onClick={() => void run(() => onNewSession(currentId ?? undefined))}>带最近片段新建</button>
          </div>
          <div className="agent-session-list">
            {sessions.map((session) => (
              <div className="agent-session-entry" key={session.sessionId}>
                <button type="button" className={`agent-session-item${session.sessionId === currentId ? ' is-current' : ''}`}
                  data-session-id={session.sessionId}
                  title={session.sessionId}
                  disabled={disabled || session.sessionId === currentId}
                  onClick={() => void run(() => onLinkSession(session.sessionId))}>
                  <span className="agent-session-title">{session.sessionId === currentId ? '当前 · ' : ''}{label(session)}</span>
                  <span className="agent-session-meta">{new Date(session.updatedAt).toLocaleString()}</span>
                </button>
                <input aria-label={`会话备注名 · ${session.sessionId.slice(0, 8)}`}
                  placeholder="备注名" maxLength={80} value={names[session.sessionId] ?? ''}
                  onInput={(event) => {
                    const next = { ...names, [session.sessionId]: event.currentTarget.value };
                    setNames(next);
                    storageSet('md-viewer:agent-session-names', next);
                  }} />
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
