import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { Window } from 'happy-dom';
import { setupAnnotationInteractions } from '../../src/client/annotation/interactions';

const KEYS = ['window', 'document', 'Event', 'HTMLElement', 'MouseEvent', 'CustomEvent'] as const;
const saved: Record<string, any> = {};

beforeAll(() => {
  const win = new Window({ url: 'http://localhost/' });
  for (const k of KEYS) {
    saved[k] = (globalThis as any)[k];
    (globalThis as any)[k] = k === 'window' ? win : (win as any)[k];
  }
});

afterAll(() => {
  for (const k of KEYS) (globalThis as any)[k] = saved[k];
});

describe('setupAnnotationInteractions', () => {
  it('passes the current document path to the text selection handler', async () => {
    document.body.innerHTML = '<div id="content" data-current-file="/notes.md"></div>';
    const paths: Array<string | null> = [];
    setupAnnotationInteractions({ handleSelectionForAnnotation: (path) => paths.push(path) });

    document.dispatchEvent(new MouseEvent('mouseup'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(paths).toEqual(['/notes.md']);
  });
});
