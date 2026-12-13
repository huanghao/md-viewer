import { closeSync, openSync, readdirSync, readSync, statSync } from "fs";
import { homedir } from "os";
import { join, resolve } from "path";
import { fileURLToPath } from "url";
import type { AgentTranscriptMsg } from "./agent-storage.ts";

export type LocalAgentBackend = "claude" | "codex" | "pi";

export interface LocalAgentSession {
  sessionId: string;
  backend: LocalAgentBackend;
  cwd: string;
  provider?: string;
  model?: string;
  updatedAt: number;
  firstPrompt: string | null;
  transcript: AgentTranscriptMsg[];
  editedPaths: Set<string>;
  mentionedPaths: Set<string>;
}

function addPath(paths: Set<string>, cwd: string, path: unknown) {
  if (typeof path === "string" && path && path.length < 4096) paths.add(resolve(cwd, path));
}

function plainText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.filter((block) => ["text", "input_text", "output_text"].includes(block?.type))
    .map((block) => block.text).filter((text) => typeof text === "string").join("\n");
}

function addCodexEdits(record: any, paths: Set<string>, cwd: string) {
  const payload = record.payload;
  const item = payload?.item;
  if (record.type === "event_msg" && payload?.type === "item_completed" && item?.type === "FileChange"
    && item.status === "completed" && item.changes && typeof item.changes === "object") {
    for (const [path, change] of Object.entries(item.changes)) {
      if (!change || typeof change !== "object" || !("type" in change) || change.type === "delete") continue;
      addPath(paths, cwd, path);
      if ("move_path" in change) addPath(paths, cwd, change.move_path);
    }
  }
  if (record.type === "event_msg" && payload?.type === "item_completed" && item?.type === "CommandExecution"
    && item.status === "completed" && item.exit_code === 0) {
    const command = Array.isArray(item.command) ? item.command.at(-1) : item.command;
    if (typeof command === "string") {
      let commandCwd = typeof item.cwd === "string" ? item.cwd : cwd;
      if (commandCwd.startsWith("file:")) {
        try { commandCwd = fileURLToPath(commandCwd); } catch { return; }
      }
      const target = command.match(/^\s*cat[ \t]+>{1,2}[ \t]*(?:"([^"]+)"|'([^']+)'|([^\s<>&|;]+))/);
      const path = target && (target[1] ?? target[2] ?? target[3]);
      if (path && !/[$`~*?]/.test(path)) addPath(paths, commandCwd, path);

      // 只认明确暂存路径、且输出确认提交成功的同一条命令。
      if (/^git commit\b/m.test(command) && /^\[[^\r\n]+ [0-9a-f]{7,40}\]/m.test(item.aggregated_output ?? "")) {
        const staged = command.match(/^git add -- ([^\r\n;&|]+)/m)?.[1] ?? "";
        for (const match of staged.matchAll(/"([^"]+)"|'([^']+)'|([^\s]+)/g)) {
          const file = match[1] ?? match[2] ?? match[3];
          if (/\.(?:md|markdown|mdx|html?)$/i.test(file) && !/[$`~*?]/.test(file)) {
            addPath(paths, commandCwd, file);
          }
        }
      }
    }
  }
  if (record.type !== "response_item" || payload?.name !== "apply_patch") return;
  const patch = payload.input ?? payload.arguments;
  if (typeof patch !== "string") return;
  for (const match of patch.matchAll(/^\*\*\* (?:Add File|Update File|Move to): (.+)$/gm)) {
    addPath(paths, cwd, match[1].trim());
  }
}

export function parseLocalAgentSession(lines: string[], backend: LocalAgentBackend, updatedAt: number): LocalAgentSession | null {
  let sessionId = "";
  let cwd = "";
  let provider: string | undefined;
  let model: string | undefined;
  let firstPrompt: string | null = null;
  const transcript: AgentTranscriptMsg[] = [];
  const editedPaths = new Set<string>();
  const mentionedPaths = new Set<string>();

  for (const line of lines) {
    let record;
    try { record = JSON.parse(line); } catch { continue; }
    if (!record || typeof record !== "object") continue;
    const payload = record.payload;
    const meta = backend === "codex" ? (record.type === "session_meta" ? payload : null) : record;
    if (typeof meta?.sessionId === "string") sessionId ||= meta.sessionId;
    if (backend !== "claude" && typeof meta?.id === "string") sessionId ||= meta.id;
    cwd ||= typeof meta?.cwd === "string" ? meta.cwd : "";
    if (!cwd) continue;
    if (backend === "codex" && record.type === "turn_context" && typeof payload?.model === "string") {
      model = payload.model;
    }
    if (backend === "claude" && record.type === "assistant" && !record.isSidechain
      && typeof record.message?.model === "string" && !record.message.model.startsWith("<")) {
      model = record.message.model;
    }
    if (backend === "pi" && record.type === "model_change") {
      if (typeof record.provider === "string") provider = record.provider;
      if (typeof record.modelId === "string") model = record.modelId;
    }

    if (backend === "codex") addCodexEdits(record, editedPaths, cwd);

    const item = payload?.item;
    const codexEventMessage = record.type === "event_msg" && payload?.type === "item_completed"
      && (item?.type === "UserMessage" || item?.type === "AgentMessage")
      ? { role: item.type === "UserMessage" ? "user" : "assistant", content: item.content } : null;
    const message = backend === "codex"
      ? codexEventMessage ?? (record.type === "response_item" && payload?.type === "message" ? payload : null)
      : record.message;
    if (!message || record.isSidechain || record.isMeta) continue;

    if (Array.isArray(message.content) && message.role === "assistant") {
      for (const block of message.content) {
        if (block?.type !== "tool_use" && block?.type !== "toolCall") continue;
        if (["Edit", "Write", "MultiEdit", "edit", "write"].includes(block.name)) {
          const input = block.input ?? block.arguments;
          addPath(editedPaths, cwd, input?.file_path ?? input?.path);
        }
      }
    }

    if (message.role !== "user" && message.role !== "assistant") continue;
    const text = plainText(message.content).trim();
    if (!text || /^<(?:environment_context|permissions|app-context|system-reminder|user_instructions)\b|^# AGENTS\.md instructions|^# Skill instructions/i.test(text)) continue;
    if (message.role === "user") firstPrompt ??= text.replace(/\s+/g, " ").slice(0, 90);
    for (const match of text.matchAll(/(?:^|[\s`"'(])((?:\.?\.?\/)?[^\s`"'()<>{}]+\.(?:md|markdown|mdx|html?))(?=$|[\s`"'):，。])/gim)) {
      addPath(mentionedPaths, cwd, match[1]);
    }
    const kind = message.role === "user" ? "user" : "text";
    const previous = transcript.at(-1);
    if (previous?.kind === kind && previous.text === text) continue;
    transcript.push({
      kind,
      text: text.slice(0, 12_000),
      timestamp: Date.parse(record.timestamp ?? message.timestamp) || Number(message.timestamp) || updatedAt,
    });
    if (transcript.length > 30) transcript.shift();
  }
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(sessionId) || !cwd || !firstPrompt) return null;
  return { sessionId, backend, cwd, provider, model, updatedAt, firstPrompt, transcript, editedPaths, mentionedPaths };
}

function jsonlFiles(dir: string, depth: number): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = join(dir, entry.name);
      if (entry.isFile() && entry.name.endsWith(".jsonl")) return [path];
      return entry.isDirectory() && depth > 0 ? jsonlFiles(path, depth - 1) : [];
    });
  } catch { return []; }
}

function sampleLines(path: string, size: number): string[] {
  const fd = openSync(path, "r");
  try {
    const read = (offset: number, bytes: number) => {
      const buffer = Buffer.alloc(bytes);
      return buffer.subarray(0, readSync(fd, buffer, 0, bytes, offset));
    };
    const headSize = 256 * 1024;
    const tailSize = 512 * 1024;
    if (size <= headSize + tailSize) return read(0, size).toString("utf8").split("\n");

    // 保留开头主题和近况。长会话中间仅保留能定位实际写入文件的记录。
    const head = read(0, headSize);
    const lines = head.toString("utf8").split("\n");
    let offset = head.lastIndexOf(10) + 1;
    if (!offset) offset = headSize;
    let pending = Buffer.alloc(0);
    let skippingLongLine = offset === headSize;
    const tailStart = size - tailSize;
    lines.pop();
    while (offset < tailStart) {
      const chunk = read(offset, Math.min(512 * 1024, tailStart - offset));
      if (!chunk.length) break;
      offset += chunk.length;
      const joined = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      let start = 0;
      for (let end = joined.indexOf(10); end >= 0; end = joined.indexOf(10, start)) {
        if (!skippingLongLine) {
          const line = joined.subarray(start, end);
          if (line.includes('"turn_context"') || line.includes('"model_change"') || line.includes('"FileChange"') || line.includes('"apply_patch"')
            || line.includes('"CommandExecution"') && (line.includes('cat >') || line.includes('git add --'))
            || (line.includes('"file_path"') || line.includes('"toolCall"')) && line.includes('"assistant"')) {
            lines.push(line.toString("utf8"));
          }
        }
        skippingLongLine = false;
        start = end + 1;
      }
      pending = skippingLongLine || joined.length - start > 2 * 1024 * 1024
        ? Buffer.alloc(0) : joined.subarray(start);
      if (joined.length - start > 2 * 1024 * 1024) skippingLongLine = true;
    }
    lines.push(...Buffer.concat([pending, read(tailStart, tailSize)]).toString("utf8").split("\n").slice(skippingLongLine ? 1 : 0));
    return lines;
  } finally { closeSync(fd); }
}

function sessionRoots(): Array<[LocalAgentBackend, string, number]> {
  return [
    ["claude", join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "projects"), 1],
    ["codex", join(process.env.CODEX_HOME || join(homedir(), ".codex"), "sessions"), 3],
    ["pi", join(process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent"), "sessions"), 1],
  ];
}

let catalog: LocalAgentSession[] = [];
let expiresAt = 0;
let activeRoots = "";
let recentCatalog: LocalAgentSession[] = [];
let recentExpiresAt = 0;
let recentCatalogKey = "";
let cached = new Map<string, { stamp: number; size: number; session: LocalAgentSession | null }>();
const sessionPathById = new Map<string, { path: string; backend: LocalAgentBackend; stamp: number; size: number; session: LocalAgentSession }>();

function parseCachedSession(backend: LocalAgentBackend, path: string, size: number, stamp: number): LocalAgentSession | null {
  const previous = cached.get(path);
  const session = previous?.stamp === stamp && previous.size === size
    ? previous.session : parseLocalAgentSession(sampleLines(path, size), backend, stamp);
  cached.set(path, { stamp, size, session });
  return session;
}

/** 只读 session 日志，按 mtime 缓存解析结果，避免在每次换文档时重读大型日志。 */
export function listLocalAgentSessions(): LocalAgentSession[] {
  const roots = sessionRoots();
  const rootKey = JSON.stringify(roots);
  if (rootKey === activeRoots && Date.now() < expiresAt) return catalog;
  activeRoots = rootKey;
  const next: typeof cached = new Map();
  catalog = roots.flatMap(([backend, root, depth]) => jsonlFiles(root, depth).flatMap((path) => {
    try {
      const { size, mtimeMs: stamp } = statSync(path);
      return [{ path, size, stamp }];
    } catch { return []; }
  }).sort((a, b) => b.stamp - a.stamp).slice(0, 80).flatMap(({ path, size, stamp }) => {
    try {
      const session = parseCachedSession(backend, path, size, stamp);
      next.set(path, { stamp, size, session });
      return session ? [session] : [];
    } catch { return []; }
  }));
  cached = next;
  expiresAt = Date.now() + 2000;
  return catalog;
}

/** 供文档自动关联使用：只读取近两周内最新的有限数量日志，避免解析整批历史会话。 */
export function listRecentLocalAgentSessions(since: number, limit: number): LocalAgentSession[] {
  const roots = sessionRoots();
  const key = `${JSON.stringify(roots)}:${limit}`;
  if (key === recentCatalogKey && Date.now() < recentExpiresAt) return recentCatalog;
  recentCatalogKey = key;
  const files = roots.flatMap(([backend, root, depth]) => jsonlFiles(root, depth).flatMap((path) => {
    try {
      const { size, mtimeMs: stamp } = statSync(path);
      return stamp >= since ? [{ backend, path, size, stamp }] : [];
    } catch { return []; }
  })).sort((a, b) => b.stamp - a.stamp).slice(0, limit);
  recentCatalog = files.flatMap(({ backend, path, size, stamp }) => {
    try {
      const session = parseCachedSession(backend, path, size, stamp);
      return session ? [session] : [];
    } catch { return []; }
  });
  recentExpiresAt = Date.now() + 2000;
  return recentCatalog;
}

export function getLocalAgentSession(id: string) {
  const recent = recentCatalog.find((session) => session.sessionId === id)
    ?? catalog.find((session) => session.sessionId === id);
  if (recent) return recent;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return undefined;

  const previous = sessionPathById.get(id);
  if (previous) {
    try {
      const { size, mtimeMs: stamp } = statSync(previous.path);
      if (stamp === previous.stamp && size === previous.size) return previous.session;
      const session = parseCachedSession(previous.backend, previous.path, size, stamp);
      if (session?.sessionId === id) {
        sessionPathById.set(id, { ...previous, size, stamp, session });
        return session;
      }
    } catch { /* log may have moved since the cache was filled */ }
    sessionPathById.delete(id);
  }

  for (const [backend, root, depth] of sessionRoots()) {
    const path = jsonlFiles(root, depth).find((file) => file.endsWith(`${id}.jsonl`));
    if (!path) continue;
    try {
      const { size, mtimeMs: stamp } = statSync(path);
      const session = parseCachedSession(backend, path, size, stamp);
      if (session?.sessionId === id) {
        sessionPathById.set(id, { path, backend, size, stamp, session });
        if (sessionPathById.size > 500) sessionPathById.delete(sessionPathById.keys().next().value!);
        return session;
      }
    } catch { /* log may have moved since directory scan */ }
  }
  return undefined;
}
