import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { ReadingList } from './reading-list/ReadingList';

export function mountReadingList(openFile: (path: string) => Promise<unknown>): void {
  const host = document.getElementById('readingListHost');
  if (host) createRoot(host).render(createElement(ReadingList, { openFile }));
}
