import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { storageGet, storageSet } from '../utils/storage';
import { formatSessionLabel } from './format';
import { sessionStats } from './session-stats';
import { useAgentState } from './useAgentState';

export interface SessionBarActions {
  /** 返回 true 表示成功，菜单随之关闭 */
  onNewSession: (carryFrom?: string) => Promise<boolean>;
  onLinkSession: (sessionId: string) => Promise<boolean>;
  onRefreshSessions: () => Promise<void>;
}

export function SessionBar({ onNewSession, onLinkSession, onRefreshSessions }: SessionBarActions) {
  const sessions = useAgentState((s) => s.sessions);
  const currentId = useAgentState((s) => s.sessionId);
  const association = useAgentState((s) => s.association);
  const loading = useAgentState((s) => s.loading);
  const running = useAgentState((s) => s.running);
  const runningDocPath = useAgentState((s) => s.runningDocPath);
  const path = useAgentState((s) => s.docPath);
  const runs = useAgentState((s) => s.pastRuns);
  const canCarry = runs.some((run) =>
    run.transcript.some((message) => message.kind === 'user' || message.kind === 'text'));
  const [busy, setBusy] = useState(false);
  const [names, setNames] = useState(() => storageGet<Record<string, string>>('md-viewer:agent-session-names', {}));
  const [editing, setEditing] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const editor = useRef<HTMLInputElement>(null);
  const wrap = useRef<HTMLDivElement>(null);

  // 点菜单外任意位置关闭
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) { setOpen(false); setEditing(null); }
    };
    document.addEventListener('click', onDoc, true);
    return () => document.removeEventListener('click', onDoc, true);
  }, [open]);

  useLayoutEffect(() => {
    const header = wrap.current?.closest('.annotation-tabs');
    const sidebar = header?.closest('.annotation-sidebar');
    const popover = menu.current;
    if (!open || !header || !sidebar || !popover) return;
    const place = () => {
      const anchor = header.getBoundingClientRect();
      const bounds = sidebar.getBoundingClientRect();
      const below = bounds.bottom - anchor.bottom;
      const above = anchor.top - bounds.top;
      const upward = below < 220 && above > below;
      popover.classList.toggle('opens-up', upward);
      popover.style.setProperty('--session-list-height', `${Math.max(48, (upward ? above : below) - 45)}px`);
    };
    place();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place);
    observer?.observe(sidebar);
    const split = document.getElementById('annotationList');
    if (split) observer?.observe(split);
    return () => observer?.disconnect();
  }, [open]);

  const current = sessions.find((s) => s.sessionId === currentId);
  const label = (session: (typeof sessions)[number]) => formatSessionLabel(session, names[session.sessionId]?.trim());
  const currentName = (currentId && names[currentId]?.trim())
    || (current && formatSessionLabel(current)) || path?.split('/').pop() || '会话';
  const title = loading ? '加载会话…' : currentId
    ? `${association === 'auto' ? '自动关联' : '当前会话'} · ${current ? label(current) : path?.split('/').pop() ?? '文档'}`
    : '未匹配到会话';
  const currentDocRunning = running && (!runningDocPath || runningDocPath === path);
  const disabled = loading || currentDocRunning || busy || !path;

  const saveName = (sessionId: string) => {
    if (!editor.current) return;
    const next = { ...names, [sessionId]: editor.current.value.trim() };
    setNames(next);
    storageSet('md-viewer:agent-session-names', next);
    setEditing(null);
  };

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
      <div className="agent-session-trigger-row">
        <button
          className="agent-toolbar-pill"
          id="agentSessionMenuButton"
          type="button"
          title={[title, currentId, sessionStats(runs)].filter(Boolean).join('\n')}
          aria-label={title}
          aria-expanded={open}
          onClick={() => {
            if (!open) void onRefreshSessions();
            else setEditing(null);
            setOpen(!open);
          }}
        >
          <span className="agent-session-title">{currentId ? currentName : title}</span>
          {currentId && <code className="agent-session-id">{currentId.slice(0, 8)}</code>}
        </button>
        <button type="button" id="agentNewSessionBtn" className="agent-toolbar-icon-btn agent-session-new"
          aria-label="新建会话" title={currentDocRunning ? '当前文档的 Agent 运行中，结束后可新建会话' : '新建会话'}
          disabled={disabled} onClick={() => void run(() => onNewSession())}>＋</button>
      </div>
      {open && (
        <div className="agent-toolbar-popover agent-session-popover" id="agentSessionMenu" ref={menu}>
          <div className="agent-session-actions">
            <button type="button" disabled={disabled || !currentId || !canCarry}
              onClick={() => void run(() => onNewSession(currentId ?? undefined))}>带最近片段新建</button>
          </div>
          <div className="agent-session-list">
            {sessions.map((session) => (
              <div className="agent-session-entry" key={session.sessionId}>
                {editing === session.sessionId ? (
                  <input ref={editor} autoFocus aria-label="会话名称" maxLength={80}
                    defaultValue={names[session.sessionId] ?? ''}
                    title="⌘ Enter 保存，Esc 取消"
                    onKeyDown={(event) => {
                      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                      if (event.key === 'Escape') {
                        event.stopPropagation();
                        setEditing(null);
                      }
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        if (event.metaKey) saveName(session.sessionId);
                      }
                    }} />
                ) : (
                  <button type="button" className={`agent-session-item${session.sessionId === currentId ? ' is-current' : ''}`}
                    data-session-id={session.sessionId}
                    title={[label(session), session.localBackend, new Date(session.updatedAt).toLocaleString()]
                      .filter(Boolean).join(' · ')}
                    disabled={disabled || session.sessionId === currentId}
                    onClick={() => void run(() => onLinkSession(session.sessionId))}>
                    <span className="agent-session-title">{session.sessionId === currentId ? '当前 · ' : ''}{label(session)}</span>
                    <span className="agent-session-meta">
                      {new Date(session.updatedAt).toLocaleDateString(undefined, { month: 'numeric', day: 'numeric' })}
                    </span>
                  </button>
                )}
                <code className="agent-session-id" title={session.sessionId}>{session.sessionId.slice(0, 8)}</code>
                <button type="button" className="agent-session-edit"
                  aria-label={editing === session.sessionId ? '保存会话名称' : '编辑会话名称'}
                  title={editing === session.sessionId ? '保存会话名称' : '编辑会话名称'}
                  onClick={() => editing === session.sessionId ? saveName(session.sessionId) : setEditing(session.sessionId)}>
                  <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" aria-hidden="true">
                    <path d={editing === session.sessionId ? 'm3 8 3 3 7-7' : 'm3 10 7.5-7.5 3 3L6 13H3v-3Zm6-6 3 3'} />
                  </svg>
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
