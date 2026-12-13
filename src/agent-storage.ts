import { basename, dirname } from "path";
import { randomUUID } from "crypto";
import { existsSync } from "fs";
import { getDb } from "./annotation-db.ts";
import { getLocalAgentSession, listRecentLocalAgentSessions, type LocalAgentBackend, type LocalAgentSession } from "./local-agent-sessions.ts";
import { normalizeDocPath } from "./annotation-storage.ts";

export interface AgentSession {
  docPath: string;
  sessionId: string;
  association?: "auto";
  localBackend?: LocalAgentBackend;
  localProvider?: string;
  localModel?: string;
  running: boolean;
  runId: string | null;
  updatedAt: number;
}

interface AgentSessionRow {
  doc_path: string;
  session_id: string;
  association: string | null;
  running: number;
  run_id: string | null;
  updated_at: number;
}

function rowToSession(row: AgentSessionRow): AgentSession {
  return {
    docPath: row.doc_path,
    sessionId: row.session_id,
    ...(row.association === "auto" ? { association: "auto" as const } : {}),
    running: row.running === 1,
    runId: row.run_id,
    updatedAt: row.updated_at,
  };
}

export function getAgentSession(docPath: string): AgentSession | null {
  const path = normalizeDocPath(docPath);
  const row = getDb().query("SELECT * FROM agent_sessions WHERE doc_path = ?").get(path) as AgentSessionRow | null;
  return row ? rowToSession(row) : null;
}

/** 把文档指向某个 session id：已有记录则更新，没有则插入（running/run_id 重置为空闲）。 */
function upsertSessionId(path: string, existing: AgentSession | null, sessionId: string, association: "auto" | null = null): void {
  if (existing) {
    getDb().query("UPDATE agent_sessions SET session_id = ?, association = ?, updated_at = ? WHERE doc_path = ?").run(sessionId, association, Date.now(), path);
  } else {
    getDb().query(
      "INSERT INTO agent_sessions (doc_path, session_id, running, run_id, updated_at, association) VALUES (?, ?, 0, NULL, ?, ?)"
    ).run(path, sessionId, Date.now(), association);
  }
}

function workspaceDocPrefix(workspacePath: string): string {
  return workspacePath.endsWith("/") ? workspacePath : workspacePath + "/";
}

/** workspace 当前使用的 session id（没有显式设置过则为 null）。 */
export function getWorkspaceSessionId(workspacePath: string): string | null {
  const row = getDb().query("SELECT session_id FROM agent_workspace_sessions WHERE workspace_path = ?")
    .get(workspacePath) as { session_id: string } | null;
  return row?.session_id ?? null;
}

function putWorkspaceSessionId(workspacePath: string, sessionId: string): void {
  getDb().query(`
    INSERT INTO agent_workspace_sessions (workspace_path, session_id, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(workspace_path) DO UPDATE SET session_id = excluded.session_id, updated_at = excluded.updated_at
  `).run(workspacePath, sessionId, Date.now());
}

interface RunningSessionRun {
  id: string;
  docPath: string;
  startedAt: number;
}

/** session 当前正在运行的 run（可能由关联到同一 session 的另一个文档发起）。 */
function getRunningAgentRunForSession(sessionId: string): RunningSessionRun | null {
  const row = getDb().query(`
    SELECT id, doc_path AS docPath, started_at AS startedAt
    FROM agent_runs WHERE session_id = ? AND status = 'running'
    ORDER BY started_at DESC LIMIT 1
  `).get(sessionId) as RunningSessionRun | null;
  return row ?? null;
}

/** 该 session 当前正在运行的 run id（任意文档发起的都算）。 */
function getRunningRunIdForSession(sessionId: string): string | null {
  return getRunningAgentRunForSession(sessionId)?.id ?? null;
}

/** 该 session 是否有任意文档正在运行（同一 session 并发 --resume 会写坏 jsonl，所以锁在 session 级）。 */
export function isAgentSessionRunning(sessionId: string): boolean {
  return !!getDb().query("SELECT 1 FROM agent_sessions WHERE session_id = ? AND running = 1 LIMIT 1").get(sessionId);
}

function isWorkspaceRunning(workspacePath: string): boolean {
  const prefix = workspaceDocPrefix(workspacePath);
  const rows = getDb().query("SELECT doc_path FROM agent_sessions WHERE running = 1").all() as Array<{ doc_path: string }>;
  return rows.some((r) => r.doc_path === workspacePath || r.doc_path.startsWith(prefix));
}

/**
 * workspace 的默认 session：显式设置过就用它；否则取该 workspace 下最近用过的文档 session
 * （老数据迁移，"关联到最近的 session"）；都没有就新建一个。结果会落库，后续稳定返回同一个。
 */
function ensureWorkspaceSessionId(workspacePath: string, seed?: string): string {
  const existing = getWorkspaceSessionId(workspacePath);
  if (existing) return existing;
  const prefix = workspaceDocPrefix(workspacePath);
  const rows = getDb().query("SELECT * FROM agent_sessions ORDER BY updated_at DESC, rowid DESC").all() as AgentSessionRow[];
  const recent = rows.find((r) => r.doc_path === workspacePath || r.doc_path.startsWith(prefix));
  const sessionId = recent?.session_id || seed || randomUUID();
  putWorkspaceSessionId(workspacePath, sessionId);
  return sessionId;
}

/**
 * 获取（或按需创建）文档对应的 session id。
 * - 文档属于某个 workspace：用 workspace 当前 session（所有文档共享），文档行同步指向它，
 *   这样运行锁和 session 列表里的"关联文档"都还是读 agent_sessions。
 * - 不属于任何 workspace：退回文档级 session；sessionIdOverride 用于手动关联到已有会话。
 */
export function ensureAgentSessionId(docPath: string, sessionIdOverride?: string, workspacePath?: string | null): string {
  const path = normalizeDocPath(docPath);
  const existing = getAgentSession(path);
  if (workspacePath) {
    const sessionId = ensureWorkspaceSessionId(workspacePath, sessionIdOverride);
    if (existing?.sessionId !== sessionId) upsertSessionId(path, existing, sessionId);
    return sessionId;
  }
  if (existing) return existing.sessionId;
  const sessionId = sessionIdOverride || randomUUID();
  upsertSessionId(path, existing, sessionId);
  return sessionId;
}

/** 文档当前生效的 session（含运行状态）：workspace 内以 workspace session 为准，运行态按 session 级算。 */
export function getEffectiveAgentSession(docPath: string, workspacePath?: string | null): AgentSession | null {
  const path = normalizeDocPath(docPath);
  const doc = getAgentSession(path);
  const wsSession = workspacePath ? getWorkspaceSessionId(workspacePath) : null;
  if (!wsSession) return doc;
  return {
    docPath: path,
    sessionId: wsSession,
    running: isAgentSessionRunning(wsSession),
    // 工程内共用会话：别的文档发起的运行也要能认出来，否则切到另一篇文档就接不上进度事件
    runId: getRunningRunIdForSession(wsSession),
    updatedAt: doc?.updatedAt ?? Date.now(),
  };
}

/** 把 workspace 的默认 session 指向某个已有 session。workspace 内有运行中的 Agent 时不允许改。 */
export function setWorkspaceAgentSession(workspacePath: string, sessionId: string): boolean {
  if (isWorkspaceRunning(workspacePath) || isAgentSessionRunning(sessionId)) return false;
  putWorkspaceSessionId(workspacePath, sessionId);
  return true;
}

/** 给 workspace 换一个全新的 session，之后该 workspace 下的文档都用它。运行中不允许换。 */
export function resetWorkspaceAgentSession(workspacePath: string): string | null {
  if (isWorkspaceRunning(workspacePath)) return null;
  const sessionId = randomUUID();
  putWorkspaceSessionId(workspacePath, sessionId);
  return sessionId;
}

/** 尝试把某文档标记为"运行中"，成功返回 true；已在运行中则返回 false（并发锁）。 */
export function tryMarkAgentRunning(docPath: string, runId: string): boolean {
  const result = getDb().query(`
    UPDATE agent_sessions AS target
    SET running = 1, run_id = ?, updated_at = ?
    WHERE target.doc_path = ?
      AND NOT EXISTS (
        SELECT 1 FROM agent_sessions AS active
        WHERE active.session_id = target.session_id AND active.running = 1
      )
  `).run(runId, Date.now(), normalizeDocPath(docPath));
  return result.changes === 1;
}

export function markAgentIdle(docPath: string): void {
  const path = normalizeDocPath(docPath);
  getDb().query(
    "UPDATE agent_sessions SET running = 0, updated_at = ? WHERE doc_path = ?"
  ).run(Date.now(), path);
}

export interface RunningAgentRun {
  id: string;
  docPath: string;
  sessionId: string;
  startedAt: number;
  command: string | null;
  pid: number | null;
}

export function countRunningAgentDocuments(): number {
  const row = getDb().query("SELECT COUNT(*) AS count FROM agent_sessions WHERE running = 1")
    .get() as { count: number };
  return row.count;
}

export function listRunningAgentRuns(): RunningAgentRun[] {
  const rows = getDb().query("SELECT id, doc_path, session_id, started_at, command, pid FROM agent_runs WHERE status = 'running'")
    .all() as Array<{ id: string; doc_path: string; session_id: string; started_at: number; command: string | null; pid: number | null }>;
  return rows.map((r) => ({ id: r.id, docPath: r.doc_path, sessionId: r.session_id, startedAt: r.started_at, command: r.command, pid: r.pid }));
}

export function setAgentRunPid(runId: string, pid: number): void {
  getDb().query("UPDATE agent_runs SET pid = ? WHERE id = ?").run(pid, runId);
}

/**
 * 清掉没有任何"运行中"run 支撑的文档运行标记。服务重启后，开发时 `bun --watch` 一存文件就重启，
 * 上一次的子进程成了孤儿、再没人回写状态，这些标记会把文档锁死；还活着的孤儿 run 的标记要保留
 * （由 agent-recovery 等它结束），所以这里按"agent_runs 里是否还有对应的 running 记录"判断。
 */
export function clearUnbackedRunningFlags(): number {
  return getDb().query(`
    UPDATE agent_sessions SET running = 0, run_id = NULL
    WHERE running = 1 AND (run_id IS NULL OR run_id NOT IN (SELECT id FROM agent_runs WHERE status = 'running'))
  `).run().changes;
}

/** 把某文档手动指向另一个已有 session（多文档共享会话）。不允许在运行中改。 */
export function setAgentSessionId(docPath: string, sessionId: string): boolean {
  const path = normalizeDocPath(docPath);
  const existing = getAgentSession(path);
  if (existing?.running) return false;
  upsertSessionId(path, existing, sessionId);
  return true;
}

/** 给文档换一个全新的 session（放弃旧的关联）。运行中不允许换。 */
export function resetAgentSessionId(docPath: string): string | null {
  const path = normalizeDocPath(docPath);
  const existing = getAgentSession(path);
  if (existing?.running) return null;
  const sessionId = randomUUID();
  upsertSessionId(path, existing, sessionId);
  return sessionId;
}

export interface AgentSessionSummary {
  localBackend?: LocalAgentBackend;
  relevance?: number;
  sessionId: string;
  docPaths: string[];
  updatedAt: number;
  /** 这个 session 第一条 prompt 的预览，用于在下拉框里认人不认 id（跟 kolab 用首问预览是一个思路） */
  firstPrompt: string | null;
}

const RECENT_SESSION_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;
const RECENT_SESSION_LIMIT = 10;

/** 从保存的 CLI argv（agent_runs.command）里取出发给 agent 的 prompt，去掉 [当前文档] 前缀 */
export function extractPromptFromCommand(command: string | null): string | null {
  if (!command) return null;
  try {
    const argv: string[] = JSON.parse(command);
    // claude/kc/mc/codex 是 "-p <prompt>" 紧挨着；pi 的 flag 全部排在前面、prompt 是
    // argv 最后一项（见 pi-agent.ts buildPiArgv 的注释），两种形状都要认——不然 pi 跑出来的
    // session 这里会把 "-p" 后面那个 flag（比如 "--session-id"）错当成 prompt 预览文本
    const idx = argv.indexOf("-p");
    const afterDashP = idx >= 0 ? argv[idx + 1] : null;
    const prompt = afterDashP && !afterDashP.startsWith("-") ? afterDashP : argv[argv.length - 1];
    if (!prompt || prompt.startsWith("-")) return null;
    // 自定义 prompt 会被自动加上 [当前文档: xxx]\n 前缀（见 handleStartAgentRun），对预览没用，去掉
    const cleaned = prompt.replace(/^\[当前文档:[^\]]*\]\n/, "").trim();
    return cleaned || null;
  } catch {
    return null;
  }
}

/** session 第一次运行时发的 prompt（预览用，截断到 60 字） */
function getSessionFirstPrompt(sessionId: string): string | null {
  const row = getDb()
    .query(`SELECT command FROM agent_runs WHERE session_id = ? ORDER BY started_at ASC LIMIT 1`)
    .get(sessionId) as { command: string | null } | null;
  const prompt = extractPromptFromCommand(row?.command ?? null);
  if (!prompt) return null;
  return prompt.length > 60 ? prompt.slice(0, 60) + "…" : prompt;
}

/**
 * 列出某 workspace 下所有已关联的 session（用于"关联到已有会话"的选择列表）。
 * 按 session_id 去重——同一个 session 可能被多个文档指向（比如 B 关联了 A 的 session），
 * 不去重的话下拉框里会出现「看起来不同、实际是同一个」的重复项，只能靠比 session id
 * 前缀才能看出来是同一个，这里直接在数据层面合并掉。
 */
export function listAgentSessionsForWorkspace(workspacePath: string): AgentSessionSummary[] {
  const rows = getDb().query("SELECT * FROM agent_sessions ORDER BY updated_at DESC").all() as AgentSessionRow[];
  const prefix = workspacePath.endsWith("/") ? workspacePath : workspacePath + "/";
  const inWorkspace = rows.filter((r) => r.doc_path === workspacePath || r.doc_path.startsWith(prefix));

  const bySession = new Map<string, AgentSessionSummary>();
  for (const row of inWorkspace) {
    const existing = bySession.get(row.session_id);
    if (existing) {
      existing.docPaths.push(row.doc_path);
      existing.updatedAt = Math.max(existing.updatedAt, row.updated_at);
    } else {
      bySession.set(row.session_id, {
        sessionId: row.session_id,
        docPaths: [row.doc_path],
        updatedAt: row.updated_at,
        firstPrompt: null,
      });
    }
  }
  // 刚新建、还没跑过的当前 session 没有任何文档行，也要出现在列表里，否则切换后看不到"当前"
  const current = getWorkspaceSessionId(workspacePath);
  if (current && !bySession.has(current)) {
    const row = getDb().query("SELECT updated_at FROM agent_workspace_sessions WHERE workspace_path = ?")
      .get(workspacePath) as { updated_at: number };
    bySession.set(current, { sessionId: current, docPaths: [], updatedAt: row.updated_at, firstPrompt: null });
  }
  const summaries = Array.from(bySession.values());
  for (const s of summaries) s.firstPrompt = getSessionFirstPrompt(s.sessionId);
  summaries.sort((a, b) => b.updatedAt - a.updatedAt);
  return summaries;
}

/** 最近两周的运行和本地 CLI 记录参与候选；当前关联会话作为固定项保留。 */
export function listRecentDocumentSessions(path: string, workspace: string | null): AgentSessionSummary[] {
  const scope = workspace ?? dirname(path);
  const prefix = workspaceDocPrefix(scope);
  const cutoff = Date.now() - RECENT_SESSION_WINDOW_MS;
  const rows = getDb().query(`
    SELECT session_id, doc_path, MAX(updated_at) AS updated_at, MAX(has_run) AS has_run
    FROM (
      SELECT session_id, doc_path, updated_at, 0 AS has_run FROM agent_sessions
      WHERE updated_at >= ? AND (doc_path = ? OR substr(doc_path, 1, length(?)) = ?)
      UNION ALL
      SELECT session_id, doc_path, COALESCE(finished_at, started_at), 1 FROM agent_runs
      WHERE COALESCE(finished_at, started_at) >= ? AND (doc_path = ? OR substr(doc_path, 1, length(?)) = ?)
    )
    GROUP BY session_id, doc_path
    ORDER BY updated_at DESC, session_id, doc_path
  `).all(cutoff, path, prefix, prefix, cutoff, path, prefix, prefix) as
    Array<Pick<AgentSessionRow, "session_id" | "doc_path" | "updated_at"> & { has_run: number }>;
  const sessions = new Map<string, AgentSessionSummary>();
  for (const row of rows) {
    const relevance = row.doc_path === path && row.has_run ? 2 : 0;
    const session = sessions.get(row.session_id);
    if (session) {
      session.docPaths.push(row.doc_path);
      session.relevance = Math.max(session.relevance ?? 0, relevance);
    } else sessions.set(row.session_id, {
      sessionId: row.session_id, docPaths: [row.doc_path], updatedAt: row.updated_at, firstPrompt: null, relevance,
    });
  }
  const currentSession = getAgentSession(path);
  const currentId = currentSession?.sessionId;
  const localSessions = listRecentLocalAgentSessions(cutoff, RECENT_SESSION_LIMIT);
  for (const local of localSessions) {
    const { sessionId, cwd, backend, firstPrompt, updatedAt, editedPaths, mentionedPaths } = local;
    const relevance = editedPaths.has(path) ? 3 : mentionedPaths.has(path) ? 1 : 0;
    if (!relevance && cwd !== scope && !cwd.startsWith(prefix) && !sessions.has(sessionId)) continue;
    const existing = sessions.get(sessionId);
    sessions.set(sessionId, {
      sessionId, firstPrompt, localBackend: backend,
      docPaths: [...new Set([...(existing?.docPaths ?? []), ...editedPaths])].slice(0, 30),
      updatedAt: Math.max(updatedAt, existing?.updatedAt ?? 0),
      relevance: Math.max(relevance, existing?.relevance ?? 0),
    });
  }
  // 保留当前指向的会话，哪怕它超过两周；它不参与自动匹配，只保证当前会话仍可识别和编辑别名。
  if (currentId && !sessions.has(currentId) && currentSession) {
    sessions.set(currentId, {
      sessionId: currentId,
      docPaths: [path],
      updatedAt: currentSession.updatedAt,
      firstPrompt: getSessionFirstPrompt(currentId),
      relevance: 0,
    });
  }
  const candidatePool = [...sessions.values()].sort((a, b) =>
    (b.relevance ?? 0) - (a.relevance ?? 0) || b.updatedAt - a.updatedAt).slice(0, RECENT_SESSION_LIMIT * 2);
  const current = currentId ? sessions.get(currentId) : undefined;
  if (current && !candidatePool.includes(current)) {
    candidatePool.pop();
    candidatePool.push(current);
  }
  const filename = basename(path).toLowerCase();
  for (const session of candidatePool) {
    session.firstPrompt ??= getSessionFirstPrompt(session.sessionId);
    session.relevance = Math.max(session.relevance ?? 0,
      !session.localBackend && session.firstPrompt?.toLowerCase().includes(filename) ? 1 : 0);
  }
  const ranked = candidatePool.sort((a, b) =>
    (b.relevance ?? 0) - (a.relevance ?? 0) || b.updatedAt - a.updatedAt);
  const recent = ranked.slice(0, RECENT_SESSION_LIMIT);
  if (current && !recent.includes(current)) {
    if (recent.length >= RECENT_SESSION_LIMIT) recent.pop();
    recent.unshift(current);
  }
  return recent;
}

export function resolveDocumentAgentSession(path: string, workspace: string | null): AgentSession | null {
  path = normalizeDocPath(path);
  let session = getAgentSession(path);
  if (!session || (session.association === "auto" && !session.running && !sessionHasHistory(session.sessionId))) {
    const candidates = listRecentDocumentSessions(path, workspace);
    const match = candidates.find((candidate) => candidate.relevance);
    const currentMatch = candidates.find((candidate) => candidate.sessionId === session?.sessionId);
    if (match && (!session || (match.relevance ?? 0) > (currentMatch?.relevance ?? 0))) {
      upsertSessionId(path, session, match.sessionId, "auto");
      session = getAgentSession(path);
    }
  }
  if (!session) return null;
  const local = getLocalAgentSession(session.sessionId);
  const runningRun = getRunningAgentRunForSession(session.sessionId);
  return {
    ...session,
    localBackend: local?.backend,
    localProvider: local?.provider,
    localModel: local?.model,
    running: !!runningRun,
    runId: runningRun?.id ?? null,
    runningStartedAt: runningRun?.startedAt,
    runningDocPath: runningRun?.docPath,
  };
}

export function getAgentSessionContext(sessionId: string): string | null {
  const row = getDb().query("SELECT context FROM agent_session_context WHERE session_id = ?")
    .get(sessionId) as { context: string } | null;
  return row?.context ?? null;
}

export function createDocumentAgentSession(path: string, sourceId?: string): string | null {
  const db = getDb();
  return db.transaction(() => {
    if (!sourceId) return resetAgentSessionId(path);
    const rows = db.query(`
      SELECT * FROM agent_runs WHERE session_id = ? AND status != 'running'
      ORDER BY started_at DESC, rowid DESC LIMIT 2
    `).all(sourceId);
    const messages = (rows.length ? rows.reverse().flatMap((row) => rowToRun(row).transcript)
      : getLocalAgentSession(sourceId)?.transcript ?? [])
      .filter((message) => message.kind === "user" || message.kind === "text")
      .slice(-4)
      .map((message) => `${message.kind === "user" ? "用户" : "Agent"}：${message.text.slice(-800)}`);
    if (!messages.length) return null;
    const sessionId = resetAgentSessionId(path);
    if (sessionId) {
      db.query("INSERT INTO agent_session_context (session_id, context) VALUES (?, ?)")
        .run(sessionId, messages.join("\n\n"));
    }
    return sessionId;
  })();
}

/**
 * 清掉指向已经不存在的文档的 session 关联（doc_path 对应文件已被删除/移走）。
 * 只删 agent_sessions 这张"指针表"，不动 agent_runs——运行历史是审计日志，别的文档
 * 如果还指着同一个 session 也不受影响。服务启动时跑一次即可，不需要更高频率。
 */
export function pruneOrphanedAgentSessions(): number {
  const rows = getDb().query("SELECT doc_path FROM agent_sessions WHERE running = 0").all() as Array<{ doc_path: string }>;
  let removed = 0;
  for (const row of rows) {
    if (!existsSync(row.doc_path)) {
      getDb().query("DELETE FROM agent_sessions WHERE doc_path = ?").run(row.doc_path);
      removed++;
    }
  }
  return removed;
}

export interface AgentRunUsage {
  inputTokens?: number;
  outputTokens?: number;
  cacheCreationTokens?: number;
  cacheReadTokens?: number;
  costUsd?: number;
  model?: string;
}

export interface AgentTranscriptMsg {
  kind: "user" | "text" | "tool" | "tool-result" | "error" | "result" | "thinking";
  text: string;
  timestamp: number;
  model?: string;
}

export interface AgentRun {
  source?: "local";
  id: string;
  docPath: string;
  sessionId: string;
  workspacePath: string | null;
  command: string;
  status: "running" | "success" | "error";
  startedAt: number;
  finishedAt: number | null;
  usage: AgentRunUsage;
  error: string | null;
  transcript: AgentTranscriptMsg[];
}

type NewAgentRun = {
  id: string;
  docPath: string;
  sessionId: string;
  workspacePath: string | null;
  command: string[];
};

export function insertAgentRun(run: NewAgentRun): void {
  getDb().query(`
    INSERT INTO agent_runs (id, doc_path, session_id, workspace_path, command, status, started_at)
    VALUES (?, ?, ?, ?, ?, 'running', ?)
  `).run(run.id, normalizeDocPath(run.docPath), run.sessionId, run.workspacePath, JSON.stringify(run.command), Date.now());
}

export function prepareAgentRun(run: NewAgentRun, initialMessage: AgentTranscriptMsg): boolean {
  return getDb().transaction(() => {
    if (!tryMarkAgentRunning(run.docPath, run.id)) return false;
    insertAgentRun(run);
    checkpointAgentRun(run.id, [initialMessage]);
    return true;
  })();
}

export function finishAgentRun(id: string, result: {
  status: "success" | "error";
  usage?: AgentRunUsage;
  error?: string;
  transcript?: AgentTranscriptMsg[];
}): void {
  getDb().query(`
    UPDATE agent_runs SET
      status = ?, finished_at = ?, input_tokens = ?, output_tokens = ?,
      cache_creation_tokens = ?, cache_read_tokens = ?, cost_usd = ?, model = ?, error = ?, transcript_json = ?
    WHERE id = ?
  `).run(
    result.status,
    Date.now(),
    result.usage?.inputTokens ?? null,
    result.usage?.outputTokens ?? null,
    result.usage?.cacheCreationTokens ?? null,
    result.usage?.cacheReadTokens ?? null,
    result.usage?.costUsd ?? null,
    result.usage?.model ?? null,
    result.error ?? null,
    result.transcript ? JSON.stringify(result.transcript) : null,
    id
  );
}

function rowToRun(row: any): AgentRun {
  return {
    id: row.id,
    docPath: row.doc_path,
    sessionId: row.session_id,
    workspacePath: row.workspace_path,
    command: row.command,
    status: row.status,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    usage: {
      inputTokens: row.input_tokens ?? undefined,
      outputTokens: row.output_tokens ?? undefined,
      cacheCreationTokens: row.cache_creation_tokens ?? undefined,
      cacheReadTokens: row.cache_read_tokens ?? undefined,
      costUsd: row.cost_usd ?? undefined,
      model: row.model ?? undefined,
    },
    error: row.error,
    transcript: row.transcript_json ? JSON.parse(row.transcript_json) : [],
  };
}

export function getAgentRun(id: string): AgentRun | null {
  const row = getDb().query("SELECT * FROM agent_runs WHERE id = ?").get(id);
  return row ? rowToRun(row) : null;
}

export function checkpointAgentRun(id: string, transcript: AgentTranscriptMsg[]): void {
  getDb().query("UPDATE agent_runs SET transcript_json = ? WHERE id = ? AND status = 'running'")
    .run(JSON.stringify(transcript), id);
}

export function sessionHasHistory(sessionId: string): boolean {
  const row = getDb().query("SELECT 1 FROM agent_runs WHERE session_id = ? LIMIT 1").get(sessionId);
  return !!row;
}

/** CLI 会话由创建它的后端和工作目录持有。 */
export function getAgentSessionOrigin(sessionId: string): { command: string; docPath: string; workspace: string | null } | null {
  return getDb().query(`
    SELECT command, doc_path AS docPath, workspace_path AS workspace
    FROM agent_runs WHERE session_id = ? ORDER BY started_at ASC, rowid ASC LIMIT 1
  `).get(sessionId) as { command: string; docPath: string; workspace: string | null } | null;
}

/** 某个 session 的完整历史（跨文档，按发生顺序），用于连续对话视图。 */
export function getRunsBySession(sessionId: string, limit = 200): AgentRun[] {
  const rows = getDb().query(
    "SELECT * FROM agent_runs WHERE session_id = ? ORDER BY started_at DESC, rowid DESC LIMIT ?"
  ).all(sessionId, limit) as any[];
  return rows.reverse().map(rowToRun);
}

/** 将 CLI 消息按发生时间放到 MDV 运行之间。启动失败的运行没有捕获 CLI 历史。 */
export function mergeLocalAgentRuns(runs: AgentRun[], local: LocalAgentSession, docPath: string): AgentRun[] {
  const result: AgentRun[] = [];
  const messages = [...local.transcript].sort((a, b) => a.timestamp - b.timestamp);
  let index = 0;
  const appendBefore = (timestamp: number) => {
    const from = index;
    while (index < messages.length && messages[index].timestamp < timestamp) index++;
    if (from === index) return;
    const transcript = messages.slice(from, index);
    const startedAt = transcript[0].timestamp;
    result.push({
      id: `local-${local.sessionId}-${startedAt}-${from}`,
      source: "local", docPath, sessionId: local.sessionId, workspacePath: local.cwd, command: "[]",
      status: "success", startedAt, finishedAt: transcript.at(-1)!.timestamp,
      usage: {}, error: null, transcript,
    });
  };

  for (const run of runs) {
    appendBefore(run.startedAt);
    result.push(run);
    const captured = run.status === "running" || run.transcript.some((message) => message.kind === "text");
    if (captured) {
      const end = run.finishedAt ?? Infinity;
      while (index < messages.length && messages[index].timestamp <= end) index++;
    }
  }
  appendBefore(Infinity);
  return result;
}
