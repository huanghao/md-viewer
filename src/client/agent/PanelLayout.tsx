import { useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { syncAnnotationScrollWithContent } from '../annotation-layout';
import { panelLayoutStore } from './panel-layout-store';

export function PanelLayout() {
  const { layout, tab, count } = useSyncExternalStore(panelLayoutStore.subscribe, panelLayoutStore.getState);
  const root = useRef<HTMLDivElement>(null);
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

  const label = <>评论{count > 0 && <span className="annotation-tab-count">({count})</span>}</>;

  return (
    <div className="annotation-layout-controls" ref={root}>
      <div className="annotation-layout-tabs">
        {tabs ? (
          <>
            <button type="button" aria-pressed={tab === 'comments'} aria-controls="annotationList"
              onClick={() => panelLayoutStore.setTab('comments')}>{label}</button>
            <button type="button" aria-pressed={tab === 'agent'} aria-controls="annotationAgentTab"
              onClick={() => panelLayoutStore.setTab('agent')}>Agent</button>
          </>
        ) : <span className="annotation-tab">{label}</span>}
      </div>
      <button type="button" className="annotation-layout-toggle"
        title={tabs ? '切换到上下布局' : '切换到双标签布局'}
        onClick={() => panelLayoutStore.setLayout(tabs ? 'stacked' : 'tabs')}>
        {tabs ? '上下布局' : '双标签'}
      </button>
    </div>
  );
}
