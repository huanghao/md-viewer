import { useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { StatusLine } from './StatusLine';
import { syncAnnotationScrollWithContent } from '../annotation-layout';
import { panelLayoutStore } from './panel-layout-store';

export function PanelLayout() {
  const { layout, tab, count } = useSyncExternalStore(panelLayoutStore.subscribe, panelLayoutStore.getState);
  const root = useRef<HTMLDivElement>(null);
  const commentsHost = document.getElementById('annotationCommentsTitle');
  const agentHost = document.getElementById('annotationAgentTitle');
  const toggleHost = document.getElementById('annotationLayoutToggle');
  const tabs = layout === 'tabs';

  useLayoutEffect(() => { panelLayoutStore.load(); }, []);

  useLayoutEffect(() => {
    const sidebar = root.current?.closest<HTMLElement>('.annotation-sidebar');
    if (!sidebar) return;
    sidebar.dataset.panelLayout = layout;
    sidebar.dataset.panelTab = tab;
    if (tabs && tab === 'agent') document.getElementById('annotationFilterMenu')?.classList.add('hidden');
    else syncAnnotationScrollWithContent();
  }, [layout, tab, tabs]);

  const commentsLabel = <>评论{count > 0 && <span className="annotation-tab-count">({count})</span>}</>;

  return (
    <div ref={root} hidden>
      {commentsHost && createPortal(tabs ? (
        <button type="button" className="annotation-layout-tab" aria-pressed={tab === 'comments'} aria-controls="annotationList"
          onClick={() => panelLayoutStore.setTab('comments')}>{commentsLabel}</button>
      ) : <span className="annotation-toolbar-label">{commentsLabel}</span>, commentsHost)}
      {agentHost && createPortal(tabs ? (
        <button type="button" className="annotation-layout-tab" aria-pressed={tab === 'agent'} aria-controls="annotationAgentTab"
          onClick={() => panelLayoutStore.setTab('agent')}><StatusLine /></button>
      ) : <span className="annotation-toolbar-label"><StatusLine /></span>, agentHost)}
      {toggleHost && createPortal(
        <button type="button" className="annotation-icon-btn annotation-layout-toggle"
          title={tabs ? '切换到上下布局' : '切换到双标签布局'}
          aria-label={tabs ? '切换到上下布局' : '切换到双标签布局'}
          onClick={() => panelLayoutStore.setLayout(tabs ? 'stacked' : 'tabs')}>
          <svg viewBox="0 0 16 16" aria-hidden="true" stroke="currentColor" style={{ fill: 'none' }}>
            {tabs ? <path d="M2.5 8h11" /> : <path d="M2.5 6h11M7 2.5V6" />}
            <rect x="2.5" y="2.5" width="11" height="11" rx="1.5" />
          </svg>
        </button>, toggleHost)}
    </div>
  );
}
