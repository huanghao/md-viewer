import { Fragment, useLayoutEffect, useRef } from 'react';
import type { AgentRun, AgentTranscriptMsg } from '../api/agent';
import { renderMath } from '../utils/math-render';
import { highlightCodeBlocks } from '../utils/code-highlight';
import { sanitizeHtml } from '../utils/html-sanitize';

import { escapeHtml } from '../utils/escape';
import { fmtDuration, fmtTime, shouldRenderMsg } from './format';
import { useAgentState } from './useAgentState';

// 助手回复按 markdown 渲染（复用正文渲染同一个 marked 实例），其它消息类型
// 保持纯文本——状态行/工具调用没有 markdown 语义，React 默认转义即可
function renderMarkdown(text: string): string {
  try {
    // 助手输出不可信，渲染前消毒，防止注入脚本或事件属性
    return sanitizeHtml((window as any).marked.parse(text));
  } catch {
    return escapeHtml(text);
  }
}

const PLAIN_KIND: Record<string, { cls: string; prefix: string }> = {
  user: { cls: 'agent-msg-user', prefix: '' },
  tool: { cls: 'agent-msg-tool', prefix: '🔧 ' },
  'tool-result': { cls: 'agent-msg-tool', prefix: '→ ' },
  error: { cls: 'agent-msg-error', prefix: '' },
  result: { cls: 'agent-msg-result', prefix: '' },
  thinking: { cls: 'agent-msg-thinking', prefix: '💭 ' },
};

function MarkdownMsg({ m }: { m: AgentTranscriptMsg }) {
  const ref = useRef<HTMLDivElement>(null);
  const html = renderMarkdown(m.text);
  useLayoutEffect(() => {
    if (!ref.current) return;
    highlightCodeBlocks(ref.current);
    renderMath(ref.current);
  }, [html]);
  return <div ref={ref} className="agent-msg agent-msg-text agent-msg-markdown" title={fmtTime(m.timestamp)} dangerouslySetInnerHTML={{ __html: html }} />;
}

function Msg({ m }: { m: AgentTranscriptMsg }) {
  const plain = PLAIN_KIND[m.kind];
  if (!plain) return <MarkdownMsg m={m} />;
  return (
    <div className={`agent-msg ${plain.cls}`} title={fmtTime(m.timestamp)}>
      {plain.prefix}{m.text}
    </div>
  );
}

function isProcessMessage(message: AgentTranscriptMsg): boolean {
  return message.kind === 'thinking' || message.kind === 'tool' || message.kind === 'tool-result';
}

function ProcessDetails({ messages }: { messages: AgentTranscriptMsg[] }) {
  const toolCalls = messages.filter((message) => message.kind === 'tool').length;
  const labels = ['执行过程'];
  if (messages.some((message) => message.kind === 'thinking')) labels.push('思考');
  if (toolCalls) labels.push(`${toolCalls} 次工具调用`);
  else if (messages.some((message) => message.kind === 'tool-result')) labels.push('工具输出');

  return (
    <details className="agent-process">
      <summary>{labels.join(' · ')}</summary>
      <div className="agent-process-log">
        {messages.map((message, i) => <Msg key={i} m={message} />)}
      </div>
    </details>
  );
}

function TurnMessages({ messages }: { messages: AgentTranscriptMsg[] }) {
  const process = messages.filter(isProcessMessage);
  const firstProcessIndex = messages.findIndex(isProcessMessage);

  return messages.map((message, i) => {
    if (i === firstProcessIndex) return <ProcessDetails key="process" messages={process} />;
    return isProcessMessage(message) ? null : <Msg key={i} m={message} />;
  });
}

function RunDivider({ run }: { run: AgentRun }) {
  const started = new Date(run.startedAt);
  const time = started.toLocaleString(undefined, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
  const duration = run.finishedAt ? fmtDuration(run.finishedAt - run.startedAt) : '运行中';
  let cmd = '';
  try {
    const executable = JSON.parse(run.command || '[]')[0];
    if (typeof executable === 'string') cmd = executable;
  } catch { /* 非 JSON 命令不展示 */ }
  if (run.source === 'local') return <div className="agent-run-divider" title={started.toLocaleString()}>{time} · 本机会话记录</div>;
  const engine = run.usage.model || cmd.split('/').pop();
  return <div className="agent-run-divider" title={[started.toLocaleString(), duration, engine].filter(Boolean).join(' · ')}>
    {[time, duration, engine].filter(Boolean).join(' · ')}
  </div>;
}

/** 距离底部不足这个值就认为用户「在跟着看」，新内容到来时自动贴底 */
const STICK_THRESHOLD = 60;

/** container 是外层可滚动的 #agentChatMessages，由它负责滚动，组件只渲染内容 */
export function Messages({ container }: { container: HTMLElement }) {
  const loading = useAgentState((s) => s.loading);
  const pastRuns = useAgentState((s) => s.pastRuns);
  const live = useAgentState((s) => s.live);
  const stick = useRef(true);

  useLayoutEffect(() => {
    const onScroll = () => { stick.current = container.scrollHeight - container.scrollTop - container.clientHeight < STICK_THRESHOLD; };
    container.addEventListener('scroll', onScroll);
    return () => container.removeEventListener('scroll', onScroll);
  }, [container]);

  useLayoutEffect(() => {
    if (stick.current) container.scrollTop = container.scrollHeight;
  }, [container, loading, pastRuns, live]);

  // 底栏（状态行、chip、输入框）高度变化会改变消息区可视高度：跟着看的时候保持贴底，不让最后一条被遮住
  useLayoutEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (stick.current) container.scrollTop = container.scrollHeight;
    });
    ro.observe(container);
    return () => ro.disconnect();
  }, [container]);

  const liveShown = live.filter(shouldRenderMsg);
  // 已经有内容可看时，后台重载不闪「加载中…」，数据到了直接替换；只有首次加载才显示占位
  if (loading && pastRuns.length === 0 && liveShown.length === 0) return <div className="agent-chat-empty">加载中…</div>;
  if (pastRuns.length === 0 && liveShown.length === 0) {
    return null;
  }
  return (
    <>
      {pastRuns.map((r) => (
        <Fragment key={r.id}>
          <RunDivider run={r} />
          <TurnMessages messages={(r.transcript ?? []).filter(shouldRenderMsg)} />
        </Fragment>
      ))}
      <TurnMessages messages={liveShown} />
    </>
  );
}
