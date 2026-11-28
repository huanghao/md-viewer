export interface TocItem {
  title: string;
  level: number;       // 1=h1, 2=h2, 3=h3
  anchor?: string;     // MD 用：heading slug
  children: TocItem[];
}

function slugify(text: string): string {
  return text.toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .trim();
}

export function extractMdToc(content: string): TocItem[] {
  const lines = content.split('\n');
  const flat: TocItem[] = [];
  let inCodeBlock = false;
  const seen = new Map<string, number>();

  for (const line of lines) {
    if (line.startsWith('```')) { inCodeBlock = !inCodeBlock; continue; }
    if (inCodeBlock) continue;
    const m = line.match(/^(#{1,3})\s+(.+)/);
    if (!m) continue;
    let anchor = slugify(m[2].trim());
    const count = seen.get(anchor) ?? 0;
    seen.set(anchor, count + 1);
    if (count > 0) anchor = `${anchor}-${count}`;
    flat.push({ title: m[2].trim(), level: m[1].length, anchor, children: [] });
  }

  return buildTree(flat);
}

export function buildTree(flat: TocItem[]): TocItem[] {
  const root: TocItem[] = [];
  const stack: TocItem[] = [];
  // Clone each item so repeated buildTree calls don't accumulate children
  const nodes = flat.map(item => ({ ...item, children: [] as TocItem[] }));

  for (const node of nodes) {
    while (stack.length && stack[stack.length - 1].level >= node.level) stack.pop();
    if (stack.length === 0) {
      root.push(node);
    } else {
      stack[stack.length - 1].children.push(node);
    }
    stack.push(node);
  }

  return root;
}
