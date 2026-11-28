import { resolveMarkdownLinkPath } from './utils/md-link';

export interface ContentLinkDeps {
  addFileByPath: (path: string, focus?: boolean) => Promise<unknown>;
  getCurrentFile: () => string | null;
}

export function setupContentLinks(deps: ContentLinkDeps): void {
  document.getElementById('content')?.addEventListener('click', (e) => {
    const target = (e.target as HTMLElement).closest('a[href]') as HTMLAnchorElement | null;
    if (!target) return;
    const href = target.getAttribute('href') || '';
    const absPath = resolveMarkdownLinkPath(href, deps.getCurrentFile());
    if (!absPath) return;
    e.preventDefault();
    deps.addFileByPath(absPath, true);
  });
}
