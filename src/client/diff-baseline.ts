import { fetchSnapshot } from './api/snapshots';
import { isHtmlFile } from './utils/file-type';
import type { FileData, FileInfo } from './types';

const prefix = 'mdv:diff-baseline:';
const maxAgeMs = 14 * 24 * 60 * 60 * 1000;

interface StoredBaseline {
  content: string;
  modified: number;
  lastAccessedAt?: number;
}

function pruneDiffBaselines(now = Date.now()): void {
  try {
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const key = sessionStorage.key(i);
      if (!key?.startsWith(prefix)) continue;
      const raw = sessionStorage.getItem(key);
      if (!raw) continue;
      try {
        const baseline = JSON.parse(raw) as StoredBaseline;
        if (typeof baseline.content !== 'string' || typeof baseline.modified !== 'number') {
          sessionStorage.removeItem(key);
        } else if (typeof baseline.lastAccessedAt !== 'number') {
          // 旧版没有时间戳，给现存基线从升级时起两周宽限。
          baseline.lastAccessedAt = now;
          sessionStorage.setItem(key, JSON.stringify(baseline));
        } else if (now - baseline.lastAccessedAt >= maxAgeMs) {
          sessionStorage.removeItem(key);
        }
      } catch {
        sessionStorage.removeItem(key);
      }
    }
  } catch { /* 浏览器存储不可用时仍可使用内存中的 Diff */ }
}

export function rememberDiffBaseline(file: FileInfo): void {
  try {
    const now = Date.now();
    pruneDiffBaselines(now);
    const key = prefix + file.path;
    if (file.content.length > 512_000) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, JSON.stringify({
      content: file.content,
      modified: file.displayedModified,
      lastAccessedAt: now,
    } satisfies StoredBaseline));
  } catch { /* 浏览器存储不可用时仍可使用内存中的 Diff */ }
}

export function forgetDiffBaseline(path: string): void {
  try { sessionStorage.removeItem(prefix + path); } catch { /* storage unavailable */ }
}

export async function restoreFileContents(entry: FileInfo, latest: FileData, checkSnapshot = false): Promise<void> {
  pruneDiffBaselines();
  let baseline: StoredBaseline | null = null;
  try { baseline = JSON.parse(sessionStorage.getItem(prefix + entry.path) ?? 'null'); } catch { /* storage unavailable */ }
  let content = baseline?.modified === entry.displayedModified && typeof baseline.content === 'string'
    ? baseline.content : undefined;
  const displayedModified = entry.displayedModified;
  if (content === undefined && !entry.isRemote && !isHtmlFile(entry.path)
    && (checkSnapshot || latest.lastModified > displayedModified || entry.lastModified > displayedModified)) {
    try { content = (await fetchSnapshot(entry.path))?.content; } catch { /* 快照读取失败时使用磁盘内容 */ }
  }
  const changed = content !== undefined && content !== latest.content;
  entry.content = changed ? content : latest.content;
  entry.pendingContent = changed ? latest.content : undefined;
  entry.lastModified = Math.max(entry.lastModified, latest.lastModified);
  entry.displayedModified = changed ? displayedModified : latest.lastModified;
  entry.isMissing = false;
}
