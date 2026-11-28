import { readFileSync, existsSync, statSync, readdirSync } from "fs";
import { resolve, basename, relative } from "path";
import { fuzzyScore } from './client/utils/fuzzy-search';

// ==================== 日志 ====================

export function log(msg: string) {
  const time = new Date().toLocaleTimeString();
  console.log(`[${time}] ${msg}`);
}

// ==================== 文件相关 ====================

export function isMarkdown(path: string): boolean {
  return path.endsWith(".md") || path.endsWith(".markdown");
}

export function isHtml(path: string): boolean {
  return path.endsWith(".html") || path.endsWith(".htm");
}

export function isJson(path: string): boolean {
  const lower = path.toLowerCase();
  return lower.endsWith(".json") || lower.endsWith(".jsonl");
}

export function isSupportedTextFile(path: string): boolean {
  const lower = path.toLowerCase();
  return isMarkdown(lower) || isHtml(lower) || isJson(lower);
}

export function isUrl(path: string): boolean {
  try {
    const url = new URL(path);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

type TextFileResult = { content: string; error?: string; unsupported?: boolean };

function decodeText(bytes: Uint8Array): TextFileResult {
  if (!bytes.includes(0)) {
    try {
      return { content: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes) };
    } catch {
      // Invalid UTF-8 is not renderable text.
    }
  }
  return { content: "", error: "文件不是有效的 UTF-8 文本", unsupported: true };
}

export function readMarkdownFile(path: string): TextFileResult {
  return readTextFile(path);
}

export function readTextFile(path: string): TextFileResult {
  try {
    if (!existsSync(path)) {
      return { content: "", error: `文件不存在: ${path}` };
    }
    return decodeText(readFileSync(path));
  } catch (e) {
    return { content: "", error: `读取失败: ${e}` };
  }
}

export function getLastModified(path: string): number | undefined {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return undefined;
  }
}

interface FileListCache {
  files: string[];
  expiresAt: number;
}

const fileListCache = new Map<string, FileListCache>();
const FILE_LIST_CACHE_TTL = 30_000; // 30 秒
const FILE_LIST_CACHE_MAX_ENTRIES = 200;

function pruneFileListCache(now = Date.now()): void {
  for (const [dir, cached] of fileListCache) {
    if (cached.expiresAt <= now) fileListCache.delete(dir);
  }
  while (fileListCache.size > FILE_LIST_CACHE_MAX_ENTRIES) {
    const oldest = fileListCache.keys().next().value;
    if (oldest === undefined) break;
    fileListCache.delete(oldest);
  }
}

export function getFileList(dir: string): string[] {
  const now = Date.now();
  pruneFileListCache(now);
  const cached = fileListCache.get(dir);
  if (cached && cached.expiresAt > now) {
    fileListCache.delete(dir);
    fileListCache.set(dir, cached);
    return cached.files;
  }
  try {
    const files = readdirSync(dir, { recursive: true }) as string[];
    const result = files
      .filter((f) => isSupportedTextFile(f.toLowerCase()))
      .map((f) => resolve(dir, f))
      .sort();
    fileListCache.set(dir, { files: result, expiresAt: now + FILE_LIST_CACHE_TTL });
    return result;
  } catch {
    return [];
  }
}

export function invalidateFileListCache(dir: string): void {
  fileListCache.delete(dir);
}

export function getFileListCacheSizeForTesting(): number {
  pruneFileListCache();
  return fileListCache.size;
}

interface SearchCandidate {
  path: string;
  root: string;
  score: number;
}

function scoreFileMatch(query: string, filePath: string, root: string): number {
  const name = basename(filePath);
  const rel = relative(root, filePath);
  const nameScore = fuzzyScore(name, query);
  if (nameScore !== 0) return nameScore + 100;
  return fuzzyScore(rel, query);
}

export function searchFilesInRoots(query: string, roots: string[], limit: number = 50): string[] {
  const normalizedQuery = query.trim().toLowerCase();
  if (!normalizedQuery) return [];

  const uniqueRoots: string[] = [];
  const seenRoots = new Set<string>();

  for (const root of roots) {
    const resolved = resolve(root);
    if (seenRoots.has(resolved)) continue;
    seenRoots.add(resolved);
    uniqueRoots.push(resolved);
  }

  const candidates: SearchCandidate[] = [];
  const seenPaths = new Set<string>();

  for (const root of uniqueRoots) {
    const files = getFileList(root);
    for (const filePath of files) {
      if (seenPaths.has(filePath)) continue;
      const score = scoreFileMatch(normalizedQuery, filePath, root);
      if (score === 0) continue;
      seenPaths.add(filePath);
      candidates.push({ path: filePath, root, score });
    }
  }

  candidates.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const relA = relative(a.root, a.path);
    const relB = relative(b.root, b.path);
    if (relA.length !== relB.length) return relA.length - relB.length;
    return a.path.localeCompare(b.path);
  });

  return candidates.slice(0, limit).map((item) => item.path);
}

// ==================== 远程文件相关 ====================

// 支持的文本 content-type 白名单
const SUPPORTED_TEXT_TYPES = [
  "text/markdown",
  "text/x-markdown",
  "text/html",
  "text/plain",
  "text/x-plain",
  "application/xhtml+xml",
  "application/octet-stream", // 有些服务器用默认类型
];

const UNSUPPORTED_TYPES = [
  "text/css",
  "text/javascript",
  "application/javascript",
  "application/json",
];

export function isSupportedContentType(contentType: string): { supported: boolean; reason?: string } {
  const type = contentType.toLowerCase().split(";")[0].trim();
  
  // 检查是否在支持列表
  if (SUPPORTED_TEXT_TYPES.includes(type)) {
    return { supported: true };
  }
  
  // 检查是否明确不支持
  if (UNSUPPORTED_TYPES.includes(type) || (type !== "" && !type.startsWith("text/"))) {
    return { 
      supported: false, 
      reason: `不支持的文件类型: ${contentType}` 
    };
  }
  
  return { supported: true };
}

export async function checkRemoteContentType(url: string): Promise<{ ok: boolean; contentType?: string; error?: string }> {
  try {
    // 先用 HEAD 预检
    const headResponse = await fetch(url, {
      method: "HEAD",
      headers: {
        "User-Agent": "MD-Viewer/1.0",
      },
    });
    
    if (!headResponse.ok) {
      return { ok: false, error: `HTTP ${headResponse.status}: ${headResponse.statusText}` };
    }
    
    const contentType = headResponse.headers.get("content-type") || "";
    const check = isSupportedContentType(contentType);
    
    if (!check.supported) {
      return { ok: false, contentType, error: check.reason };
    }
    
    return { ok: true, contentType };
  } catch (e: any) {
    return { ok: false, error: `预检失败: ${e.message}` };
  }
}

export async function fetchRemoteMarkdown(url: string): Promise<{ content: string; error?: string; contentType?: string }> {
  // 先预检 content-type
  const check = await checkRemoteContentType(url);
  if (!check.ok) {
    return { content: "", error: check.error };
  }
  
  try {
    const response = await fetch(url, {
      headers: {
        "User-Agent": "MD-Viewer/1.0",
      },
    });
    if (!response.ok) {
      return { content: "", error: `HTTP ${response.status}: ${response.statusText}` };
    }
    
    const contentType = response.headers.get("content-type") || "";
    const typeCheck = isSupportedContentType(contentType);
    if (!typeCheck.supported) return { content: "", error: typeCheck.reason };
    const { content, error } = decodeText(new Uint8Array(await response.arrayBuffer()));
    return { content, error, contentType };
  } catch (e: any) {
    return { content: "", error: `请求失败: ${e.message}` };
  }
}
