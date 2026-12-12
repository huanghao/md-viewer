import { configureExternalLink } from './utils/external-link';
import { resolveMarkdownLinkPath } from './utils/md-link';

export interface ContentLinkDeps {
  addFileByPath: (path: string, focus?: boolean) => Promise<unknown>;
  getCurrentFile: () => string | null;
}

export function setupContentLinks(deps: ContentLinkDeps): void {
  const content = document.getElementById('content');
  content?.addEventListener('click', (e) => {
    // Shadow DOM 中的、包括脚本动态生成的链接也由浏览器按 target 正常打开。
    const link = e.composedPath().find((node): node is HTMLAnchorElement =>
      node instanceof HTMLAnchorElement && node.hasAttribute('href'));
    if (link) configureExternalLink(link);
  }, true);
  content?.addEventListener('click', (e) => {
    const target = (e.target as HTMLElement).closest('a[href]') as HTMLAnchorElement | null;
    if (!target) return;
    const href = target.getAttribute('href') || '';
    const absPath = resolveMarkdownLinkPath(href, deps.getCurrentFile());
    if (!absPath) return;
    e.preventDefault();
    deps.addFileByPath(absPath, true);
  });
}
