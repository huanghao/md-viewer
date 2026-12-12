export function configureExternalLink(link: Element): boolean {
  const href = link.getAttribute('href');
  if (!href) return false;

  let url: URL;
  try {
    url = new URL(href, window.location.href);
  } catch {
    return false;
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.origin === window.location.origin) return false;

  const rel = new Set((link.getAttribute('rel') ?? '').toLowerCase().split(/\s+/).filter(Boolean));
  rel.delete('opener');
  rel.add('noopener');
  rel.add('noreferrer');
  link.setAttribute('target', '_blank');
  link.setAttribute('rel', [...rel].join(' '));
  return true;
}
