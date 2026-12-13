import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { readingListStore, type ReadingItem } from './store';

function ReadingActions({ item }: { item: ReadingItem }) {
  return <>
    <button type="button" onClick={() => void readingListStore.set(item.path, item.status === 'unread' ? 'read' : 'unread')}>
      {item.status === 'unread' ? '标记已读' : '重新待读'}
    </button>
    <button type="button" onClick={() => void readingListStore.set(item.path, null)}>移除</button>
  </>;
}

export function ReadingControl({ path }: { path: string }) {
  const { items } = useSyncExternalStore(readingListStore.subscribe, readingListStore.getState);
  const [editingPath, setEditingPath] = useState<string | null>(null);
  const control = useRef<HTMLDivElement>(null);
  const item = items.find((entry) => entry.path === path);
  const open = editingPath === path && !!item;

  useEffect(() => { void readingListStore.refresh(); }, [path]);

  useEffect(() => {
    if (!open) return;
    const dismiss = (event: MouseEvent) => {
      if (!control.current?.contains(event.target as Node)) setEditingPath(null);
    };
    document.addEventListener('click', dismiss, true);
    return () => document.removeEventListener('click', dismiss, true);
  }, [open]);

  return <div className="reading-control" ref={control}>
    <button type="button" className={item ? 'reading-pill' : 'copy-filename-button'} aria-label={item ? '更改阅读状态' : '加入待读'}
      aria-expanded={item ? open : undefined} title={item ? '更改阅读状态' : '加入待读'} onClick={() => {
        if (item) setEditingPath(open ? null : path);
        else void readingListStore.set(path, 'unread');
      }}>
      {item ? (item.status === 'unread' ? '待读' : '已读') : (
        <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" aria-hidden="true">
          <path d="M4 2.5h8v11L8 11l-4 2.5z" />
        </svg>
      )}
    </button>
    {open && <div className="reading-actions"><ReadingActions item={item} /></div>}
  </div>;
}

export function ReadingList({ openFile }: { openFile: (path: string) => Promise<unknown> }) {
  const { items } = useSyncExternalStore(readingListStore.subscribe, readingListStore.getState);
  const panel = useRef<HTMLDetailsElement>(null);
  const [showRead, setShowRead] = useState(false);
  const unread = items.filter((item) => item.status === 'unread');
  const visible = showRead ? items.filter((item) => item.status === 'read') : unread;

  useEffect(() => {
    const refresh = () => void readingListStore.refresh();
    refresh();
    const dismiss = (event: MouseEvent) => {
      if (panel.current?.open && !panel.current.contains(event.target as Node)) panel.current.open = false;
    };
    window.addEventListener('focus', refresh);
    document.addEventListener('click', dismiss, true);
    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('click', dismiss, true);
    };
  }, []);

  return <details ref={panel} className="reading-list" onToggle={(event) => {
    if (event.currentTarget.open) void readingListStore.refresh();
  }}>
    <summary title="待读清单" aria-label={unread.length ? `待读清单，${unread.length} 篇` : '待读清单'}>
      <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" aria-hidden="true">
        <path d="M4 2.5h8v11L8 11l-4 2.5z" />
      </svg>
      {unread.length > 0 && <span className="reading-count">{unread.length}</span>}
    </summary>
    <div className="reading-list-popover">

    <button type="button" className="reading-filter" aria-pressed={showRead} onClick={() => setShowRead(!showRead)}>
      {showRead ? '查看待读' : '查看已读'}
    </button>
    {visible.length ? <ul>{visible.map((item) => <li key={item.path}>
      <button type="button" className="reading-document" title={item.path} onClick={() => { if (panel.current) panel.current.open = false; void openFile(item.path); }}>
        {item.title}
      </button>
      {item.sourcePath && <button type="button" className="reading-source" title={item.sourcePath}
        onClick={() => void openFile(item.sourcePath!)}>来源{item.sourceSerial ? `批注 #${item.sourceSerial}` : '文档'}</button>}
      <div className="reading-item-actions"><ReadingActions item={item} /></div>
    </li>)}</ul> : <p>{showRead ? '暂无已读文档' : '暂无待读文档'}</p>}
    </div>
  </details>;
}
