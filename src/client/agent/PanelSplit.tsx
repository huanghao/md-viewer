import { useEffect, useLayoutEffect, useRef } from 'react';
import { storageGet, storageSet } from '../utils/storage';
import { agentStore } from './store';
import { useAgentState } from './useAgentState';

const SPLIT_KEY = 'md-viewer:annotation-agent-split';
const MIN = 15;
const MAX = 75;

function update(value: number, persist = false) {
  const next = Math.max(MIN, Math.min(MAX, Math.round(value)));
  agentStore.dispatch({ type: 'splitChanged', split: next });
  if (persist) storageSet(SPLIT_KEY, next);
}

export function PanelSplit() {
  const split = useAgentState((state) => state.split);
  const handle = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointerId: number; startY: number; startHeight: number; available: number } | null>(null);

  useLayoutEffect(() => {
    const saved = storageGet<number>(SPLIT_KEY, 0);
    if (saved >= MIN && saved <= MAX) agentStore.dispatch({ type: 'splitChanged', split: saved });
  }, []);

  useLayoutEffect(() => {
    const sidebar = handle.current?.closest<HTMLElement>('.annotation-sidebar');
    if (sidebar && split !== undefined) {
      sidebar.style.setProperty('--comments-flex', String(split));
      sidebar.style.setProperty('--agent-flex', String(100 - split));
      sidebar.classList.add('annotation-split-custom');
    }
  }, [split]);

  useEffect(() => {
    const onMove = (event: PointerEvent) => {
      const start = drag.current;
      if (!start || start.pointerId !== event.pointerId || !start.available) return;
      update(100 * (start.startHeight + event.clientY - start.startY) / start.available);
    };
    const onEnd = (event: PointerEvent) => {
      if (drag.current?.pointerId !== event.pointerId) return;
      drag.current = null;
      const value = agentStore.getState().split;
      if (value !== undefined) storageSet(SPLIT_KEY, value);
    };
    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerup', onEnd, true);
    window.addEventListener('pointercancel', onEnd, true);
    return () => {
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', onEnd, true);
      window.removeEventListener('pointercancel', onEnd, true);
    };
  }, []);

  return <div ref={handle} className="annotation-agent-split" role="separator" tabIndex={0}
    aria-label="调整评论和 Agent 高度" aria-orientation="horizontal" aria-controls="annotationList"
    aria-valuemin={MIN} aria-valuemax={MAX} aria-valuenow={split ?? 40}
    onPointerDown={(event) => {
      if (event.button !== 0) return;
      const comments = document.getElementById('annotationList');
      const agent = document.getElementById('annotationAgentTab');
      if (!comments || !agent) return;
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { pointerId: event.pointerId, startY: event.clientY,
        startHeight: comments.offsetHeight, available: comments.offsetHeight + agent.offsetHeight };
    }}
    onKeyDown={(event) => {
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
      event.preventDefault();
      update((split ?? 40) + (event.key === 'ArrowUp' ? -5 : 5), true);
    }}
  />;
}
