import { fileURLToPath } from "url";
import { getDataDir } from "../config.ts";
import { dirname, resolve } from "path";
import { homedir } from "os";
import { randomUUID } from "crypto";
import type { Context } from "hono";
import { broadcastEvent } from "../sse.ts";
import { listAgentBackendStatuses, resolveAgentCommand } from "../agent-backends.ts";
import { findWorkspaceForPath } from "../workspace-storage.ts";
import {
  ensureAgentSessionId,
  finishAgentRun,
  resolveDocumentAgentSession,
  createDocumentAgentSession,
  countRunningAgentDocuments,
  getAgentSession,
  getAgentRun,
  checkpointAgentRun,
  getAgentSessionContext,
  getAgentSessionOrigin,
  listRecentDocumentSessions,
  getRunsBySession,
  mergeLocalAgentRuns,
  prepareAgentRun,
  listAgentSessionsForWorkspace,
  markAgentIdle,
  setAgentRunPid,
  sessionHasHistory,
  setAgentSessionId,
  type AgentRunUsage,
  type AgentTranscriptMsg,
} from "../agent-storage.ts";
import { getLocalAgentSession } from "../local-agent-sessions.ts";
import { log } from "../utils.ts";
import { buildPiArgv, handlePiEventLine } from "../pi-agent.ts";
import { listPiModels, listPiProviders } from "../pi-models.ts";

/**
 * 以 "/" 开头的自定义消息是 slash command（比如 `/mdv doc.md 只改第三条`），必须原样放在最前面
 * 才会被识别，不能再加 [当前文档] 前缀；命令里的路径由用户/前端自己带。
 */
export function buildSentPrompt(customPrompt: string, docPath: string): string {
  if (customPrompt.startsWith("/")) return customPrompt;
  return `[当前文档: ${docPath}]\n${customPrompt}`;
}

/**
 * Agent tab 里直接对话时不会触发 mdv skill，写作/调研习惯得由 mdv 自己带上。
 * 只给官方 claude backend 加（其它 CLI 不一定认 --append-system-prompt）；
 * 每轮都要传，--resume 不会保留上一轮的 system prompt。
 */
export const AGENT_SYSTEM_PROMPT = [
  "你在 md-viewer 的 Agent tab 里工作，用户在浏览器里阅读你改的 Markdown 文档。",
  "- 涉及外部项目、论文、版本、数据等事实时，先用 WebSearch / WebFetch 联网核对再写（这两个工具可能需要先用 ToolSearch 加载）；联网失败才凭已有知识，并在文中和回复里说明。",
  "- 最终回复保持简短：改动已经在文档里，不要把改了什么再逐条复述，只说需要用户决定或没能核对的事。",
].join("\n");

export function agentSystemPromptArgs(backendName: string | null): string[] {
  return backendName === "claude" ? ["--append-system-prompt", AGENT_SYSTEM_PROMPT] : [];
}

const AGENT_OPTION_MAX_LENGTH = 128;
// 首字符不能是 "-"：这些值会作为独立 argv 元素交给子进程，以 "-" 开头就可能被当成选项（参数注入）
const AGENT_OPTION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/+-]*$/;

export type AgentRunOptions = { provider?: string; model?: string; thinking?: string };

/** 校验可选的运行参数（provider/model/thinking）。空值视为未指定。 */
export function validateAgentRunOptions(input: unknown): { ok: true; options: AgentRunOptions } | { ok: false; error: string } {
  const src = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const options: AgentRunOptions = {};
  for (const key of ["provider", "model", "thinking"] as const) {
    const raw = src[key];
    if (raw === undefined || raw === null || raw === "") continue;
    if (typeof raw !== "string") return { ok: false, error: `${key} 必须是字符串` };
    const value = raw.trim();
    if (!value) continue;
    if (value.length > AGENT_OPTION_MAX_LENGTH || !AGENT_OPTION_PATTERN.test(value)) {
      return { ok: false, error: `${key} 含有非法字符或长度超过 ${AGENT_OPTION_MAX_LENGTH}` };
    }
    options[key] = value;
  }
  return { ok: true, options };
}

export async function handleStartAgentRun(c: Context) {
  const body = await c.req.json<{ path?: string; sessionIdOverride?: string; expectedSessionId?: string | null; backend?: string; provider?: string; model?: string; prompt?: string; thinking?: string }>().catch(() => ({}) as any);
  const rawPath = body?.path;
  if (!rawPath) return c.json({ error: "缺少 path 参数" }, 400);

  const docPath = resolve(rawPath);
  const customPrompt = body?.prompt?.trim();
  if (!customPrompt) return c.json({ error: "缺少 prompt 参数" }, 400);

  const optionsResult = validateAgentRunOptions(body);
  if (!optionsResult.ok) return c.json({ error: optionsResult.error }, 400);
  const runOptions = optionsResult.options;

  const existingSession = resolveDocumentAgentSession(docPath, findWorkspaceForPath(docPath));
  if (body.expectedSessionId !== undefined && body.expectedSessionId !== (existingSession?.sessionId ?? null)) {
    return c.json({ error: "文档关联的会话已变化，请刷新后重试" }, 409);
  }
  if (existingSession?.running) {
    return c.json({ error: "该文档已有 Agent 运行中" }, 409);
  }

  const workspacePath = findWorkspaceForPath(docPath);
  const sessionId = ensureAgentSessionId(docPath, existingSession?.sessionId ?? body?.sessionIdOverride);
  const local = getLocalAgentSession(sessionId);
  const isResume = !!local || sessionHasHistory(sessionId);
  const origin = getAgentSessionOrigin(sessionId);
  const cwd = local?.cwd ?? (origin ? (origin.workspace ?? dirname(origin.docPath)) : (workspacePath ?? dirname(docPath)));
  const previousArgv: string[] = origin ? JSON.parse(origin.command) : [];
  const sameBackend = (command: string[]) => !origin
    || JSON.stringify(previousArgv.slice(0, previousArgv.indexOf("-p"))) === JSON.stringify(command);
  const backendMismatch = () => c.json({
    error: `该会话使用 ${previousArgv.slice(0, previousArgv.indexOf("-p")).join(" ")}，请切换对应后端或新建会话`,
  }, 409);
  const context = isResume ? null : getAgentSessionContext(sessionId);
  const sentPrompt = buildSentPrompt(customPrompt, docPath)
    + (context ? `\n\n[上一会话摘录]\n${context}\n[/上一会话摘录]` : "");

  if (local && local.backend !== body.backend) {
    return c.json({ error: `该会话由 ${local.backend} 持有，请刷新会话或新建会话` }, 409);
  }
  if (body.backend === "codex" && !local) {
    return c.json({ error: "该 Codex CLI 会话的本地日志不可用" }, 409);
  }

  let argv: string[];
  let backendName: string;
  if (body.backend === "codex") {
    const binary = Bun.which("codex");
    if (!binary) return c.json({ error: "找不到 Codex CLI 可执行文件" }, 503);
    backendName = "codex";
    argv = [binary, "exec", "resume", "--json", "--skip-git-repo-check",
      ...(runOptions.model ? ["--model", runOptions.model] : []), "--", sessionId, sentPrompt];
  } else if (body.backend === "pi") {
    argv = buildPiArgv({ prompt: sentPrompt, sessionId, provider: runOptions.provider || local?.provider || "kimi-coding", model: runOptions.model, thinking: runOptions.thinking });
    if (!local && !sameBackend(argv.slice(0, 1))) return backendMismatch();
    backendName = "pi";
  } else {
    let agentCommand: string[];
    try {
      const resolved = resolveAgentCommand(body?.backend?.trim() || null);
      agentCommand = resolved.command;
      backendName = resolved.backendName;
    } catch (error: any) {
      return c.json({ error: error?.message || "Agent backend 不可用" }, 503);
    }
    if (!local && !sameBackend(agentCommand)) return backendMismatch();
    argv = [
      ...agentCommand,
      "-p", sentPrompt,
      isResume ? "--resume" : "--session-id", sessionId,
      "--output-format", "stream-json",
      "--verbose",
      ...agentSystemPromptArgs(backendName),
      ...(runOptions.model ? ["--model", runOptions.model] : []),
    ];
  }

  const runId = randomUUID();
  try {
    const prepared = prepareAgentRun(
      { id: runId, docPath, sessionId, workspacePath, command: argv },
      { kind: "user", text: customPrompt, timestamp: Date.now() },
    );
    if (!prepared) return c.json({ error: "该会话已有 Agent 运行中" }, 409);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return c.json({ error: `无法保存 Agent 运行记录：${reason}` }, 500);
  }

  try {
    const workerArgs = import.meta.path.includes("$bunfs")
      ? [process.execPath, "--internal-agent-worker", runId, backendName]
      : [process.execPath, fileURLToPath(new URL("../agent-worker.ts", import.meta.url)), runId, backendName];
    const worker = Bun.spawn(workerArgs, {
      cwd, detached: true, stdio: ["ignore", "ignore", "ignore"],
      env: { ...process.env, MDV_DATA_DIR: resolve(getDataDir()) },
    });
    setAgentRunPid(runId, worker.pid);
    worker.unref();
  } catch (error: any) {
    finishAgentRun(runId, { status: "error", error: error?.message || "启动 Agent 工作进程失败" });
    markAgentIdle(docPath);
    return c.json({ error: error?.message || "启动 Agent 工作进程失败" }, 500);
  }
  broadcastEvent({ type: "agent-run-status", runId, docPath, status: "running" });

  return c.json({ success: true, runId, sessionId, resumed: isResume, command: backendName === "pi" || backendName === "codex" ? argv : argv.slice(0, argv.indexOf("-p")), backend: backendName });
}

export function handleListAgentBackends(c: Context) {
  // pi 是并排试用的实验性 backend，不进 ~/.config/agent-backends.yaml（那份文件是给
  // agent_client.py 之类通用调用方共享的，pi 的 argv/输出形状跟那套完全不一样，混进去
  // 反而会让别的调用方读到一条它处理不了的声明）——直接在这里拼一条合成的状态项。
  const backends = listAgentBackendStatuses();
  backends.push({
    name: "pi",
    description: "pi（earendil-works/pi）实验性接入，可跟其它 backend 对比",
    default: false,
    // pi 现在挂了多个 provider（kimi-coding/openai-codex/…），每个的默认模型都不一样，
    // 不能再给这个合成 backend 项写死一个——真正的默认模型由客户端按 provider 取模型列表的第一项决定
    defaultModel: null,
    contextWindow: null,
    unavailableReason: Bun.which("pi") ? null : "本机未安装 pi CLI",
  });
  return c.json({ backends });
}

export async function handleListCodexModels(c: Context) {
  const catalog = resolve(homedir(), "workspace/ai-usage-menubar/Scripts/ai-usage");
  try {
    const proc = Bun.spawn([catalog, "--models", "--json"], {
      stdin: "ignore", stdout: "pipe", stderr: "pipe", signal: AbortSignal.timeout(5000),
    });
    const [output, error, exit] = await Promise.all([
      new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited,
    ]);
    if (exit !== 0) throw new Error(error.trim() || `退出码 ${exit}`);
    const models = JSON.parse(output)?.codex?.models;
    if (!Array.isArray(models) || !models.length || models.some((model) =>
      typeof model?.id !== "string" || !AGENT_OPTION_PATTERN.test(model.id) || typeof model?.label !== "string")) {
      throw new Error("本机模型目录为空或格式无效");
    }
    return c.json({ models: models.map(({ id, label }) => ({ id, label })) });
  } catch (error) {
    return c.json({ error: `无法读取 Codex 模型目录：${error instanceof Error ? error.message : String(error)}` }, 503);
  }
}

export function handleListPiModels(c: Context) {
  const provider = c.req.query("provider") || "kimi-coding";
  return c.json({ models: listPiModels(provider) });
}

export function handleListPiProviders(c: Context) {
  return c.json({ providers: listPiProviders() });
}

export function extractToolResultText(content: any): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((c: any) => (c?.type === "text" ? c.text : "")).filter(Boolean).join("\n");
  }
  return "";
}

export function truncate(text: string, max = 400): string {
  return text.length > max ? text.slice(0, max) + "…" : text;
}

// human-readable token 数，跟客户端 agent-runner.ts 的 fmtTokens 保持一致：不展示价格
// （单价不确定，展示金额容易误导），这段文本会直接存进 transcript_json，历史记录里也不该带 $
function fmtTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M tokens`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, "")}k tokens`;
  return `${n} tokens`;
}

export function codexEventAsStreamJson(line: string): string | null {
  let event;
  try { event = JSON.parse(line); } catch { return null; }
  if (event?.type === "item.completed" && event.item?.type === "agent_message" && typeof event.item.text === "string") {
    return JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: event.item.text }] } });
  }
  if (event?.type === "turn.completed") return JSON.stringify({ type: "result", usage: event.usage });
  if (event?.type === "turn.failed") {
    return JSON.stringify({ type: "result", is_error: true, result: event.error?.message || "Codex CLI 回合失败" });
  }
  return null;
}

export async function streamAgentRun(
  proc: Bun.Subprocess<"ignore", "pipe", "pipe">,
  ctx: { runId: string; docPath: string; sessionId: string; initialPrompt: string },
  codex = false,
) {
  const { runId, docPath, sessionId, initialPrompt } = ctx;
  let finalized = false;
  const transcript: AgentTranscriptMsg[] = [{ kind: "user", text: initialPrompt, timestamp: Date.now() }];

  const stderr = new Response(proc.stderr).text().catch(() => "");
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for await (const chunk of proc.stdout as any as AsyncIterable<Uint8Array>) {
      const previousLength = transcript.length;
      buffer += decoder.decode(chunk, { stream: true });
      let idx: number;
      while ((idx = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!line) continue;
        const eventLine = codex ? codexEventAsStreamJson(line) : line;
        if (eventLine && !finalized) finalized = handleAgentEventLine(eventLine, runId, docPath, sessionId, transcript);
      }
      if (!finalized && transcript.length !== previousLength) checkpointAgentRun(runId, transcript);
    }
  } catch (error: any) {
    log(`⚠️ agent run ${runId} stdout 读取失败: ${error?.message || error}`);
  }

  const exitCode = await proc.exited;

  if (!finalized) {
    const stderrText = await stderr;
    const status = exitCode === 0 && !codex ? "success" : "error";
    const error = status === "success" ? undefined
      : (stderrText || (codex && exitCode === 0 ? "Codex CLI 未返回回合完成事件" : `退出码 ${exitCode}`));
    if (error) transcript.push({ kind: "error", text: error, timestamp: Date.now() });
    finishAgentRun(runId, { status, error, transcript });
    markAgentIdle(docPath);
    broadcastEvent({ type: "agent-run-status", runId, docPath, status });
  }
}

export async function streamPiAgentRun(
  proc: Bun.Subprocess<"ignore", "pipe", "pipe">,
  ctx: { runId: string; docPath: string; sessionId: string; initialPrompt: string }
) {
  const { runId, docPath, initialPrompt } = ctx;
  let finalized = false;
  const transcript: AgentTranscriptMsg[] = [{ kind: "user", text: initialPrompt, timestamp: Date.now() }];

  const onFinish = (result: { status: "success" | "error"; usage: AgentRunUsage; error?: string }) => {
    finalized = true;
    finishAgentRun(runId, { ...result, transcript });
    markAgentIdle(docPath);
    broadcastEvent({ type: "agent-run-status", runId, docPath, status: result.status, usage: result.usage });
  };

  const stderr = new Response(proc.stderr).text().catch(() => "");
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for await (const chunk of proc.stdout as any as AsyncIterable<Uint8Array>) {
      const previousLength = transcript.length;
      buffer += decoder.decode(chunk, { stream: true });
      let idx: number;
      while ((idx = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!line) continue;
        // onProgress 把 pi 的事件归一化成 claude 那套 assistant/user 形状再广播，
        // 前端 handleAgentProgressEvent 不用认识 pi 的格式就能实时展示，不用改客户端代码
        handlePiEventLine(line, transcript, onFinish, (evt) => {
          broadcastEvent({ type: "agent-progress", runId, docPath, event: evt });
        });
      }
      if (!finalized && transcript.length !== previousLength) checkpointAgentRun(runId, transcript);
    }
  } catch (error: any) {
    log(`⚠️ pi run ${runId} stdout 读取失败: ${error?.message || error}`);
  }

  const exitCode = await proc.exited;

  if (!finalized) {
    const stderrText = await stderr;
    const status = exitCode === 0 ? "success" : "error";
    const error = exitCode === 0 ? undefined : (stderrText || `退出码 ${exitCode}`);
    if (error) transcript.push({ kind: "error", text: error, timestamp: Date.now() });
    finishAgentRun(runId, { status, error, transcript });
    markAgentIdle(docPath);
    broadcastEvent({ type: "agent-run-status", runId, docPath, status });
  }
}

/** 处理一行 stream-json 事件，累积到 transcript；返回 true 表示这行已经把这次运行标记为结束（result 事件）。
 * export 是为了让 tests/unit/agent-handlers-claude-event.test.ts 能直接调用——内部会真的
 * 写 agent_runs/agent_sessions（走跟 streamAgentRun 一样的 finishAgentRun/markAgentIdle），
 * 测试跟 agent-storage-session-lock.test.ts 一样靠 MDV_DATA_DIR 换临时库隔离，
 * 不需要 mock，SSE 广播在没有连接的 client 时本来就是空操作。 */
export function handleAgentEventLine(line: string, runId: string, docPath: string, sessionId: string, transcript: AgentTranscriptMsg[]): boolean {
  let event: any;
  try {
    event = JSON.parse(line);
  } catch {
    return false;
  }

  broadcastEvent({ type: "agent-progress", runId, docPath, event });

  const now = Date.now();
  if (event?.type === "assistant") {
    const model = event.message?.model;
    for (const block of event.message?.content ?? []) {
      if (block.type === "thinking" && block.thinking) {
        transcript.push({ kind: "thinking", text: block.thinking, timestamp: now, model });
      } else if (block.type === "text" && block.text) {
        transcript.push({ kind: "text", text: block.text, timestamp: now, model });
      } else if (block.type === "tool_use") {
        const inputSummary = block.input ? truncate(JSON.stringify(block.input), 150) : "";
        transcript.push({ kind: "tool", text: `${block.name}${inputSummary ? " " + inputSummary : ""}`, timestamp: now, model });
      }
    }
  } else if (event?.type === "user") {
    for (const block of event.message?.content ?? []) {
      if (block.type === "tool_result") {
        const text = extractToolResultText(block.content);
        if (text) transcript.push({ kind: "tool-result", text: truncate(text), timestamp: now });
      }
    }
  }

  if (event?.type !== "result") return false;

  const usage: AgentRunUsage = {
    inputTokens: event.usage?.input_tokens,
    outputTokens: event.usage?.output_tokens,
    cacheCreationTokens: event.usage?.cache_creation_input_tokens,
    cacheReadTokens: event.usage?.cache_read_input_tokens,
    costUsd: event.total_cost_usd,
    model: Object.keys(event.modelUsage || {})[0],
  };
  const status = event.is_error ? "error" : "success";
  const tokens = (usage.inputTokens || 0) + (usage.outputTokens || 0);
  if (event.is_error) transcript.push({ kind: "error", text: String(event.result ?? ""), timestamp: now });
  else transcript.push({ kind: "result", text: `✓ 完成${tokens ? " · " + fmtTokens(tokens) : ""}`, timestamp: now });
  finishAgentRun(runId, { status, usage, error: event.is_error ? String(event.result ?? "") : undefined, transcript });
  markAgentIdle(docPath);
  broadcastEvent({ type: "agent-run-status", runId, docPath, status, usage });
  return true;
}

export function handleGetAgentRunState(c: Context) {
  const runId = c.req.query("runId");
  if (!runId) return c.json({ error: "缺少 runId 参数" }, 400);
  const run = getAgentRun(runId);
  if (!run) return c.json({ error: "运行记录不存在" }, 404);
  c.header("Cache-Control", "no-store");
  return c.json({ status: run.status, transcript: run.transcript });
}

export function handleGetAgentActivity(c: Context) {
  return c.json({ runningDocuments: countRunningAgentDocuments() });
}

export function handleGetAgentSession(c: Context) {
  const path = c.req.query("path");
  if (!path) return c.json({ error: "缺少 path 参数" }, 400);
  const docPath = resolve(path);
  return c.json({ session: resolveDocumentAgentSession(docPath, findWorkspaceForPath(docPath)) });
}

export function handleListWorkspaceAgentSessions(c: Context) {
  const path = c.req.query("path");
  if (path) {
    const docPath = resolve(path);
    return c.json({ sessions: listRecentDocumentSessions(docPath, findWorkspaceForPath(docPath)) });
  }
  const workspace = c.req.query("workspace");
  if (!workspace) return c.json({ error: "缺少 workspace 参数" }, 400);
  return c.json({ sessions: listAgentSessionsForWorkspace(resolve(workspace)) });
}

export async function handleLinkAgentSession(c: Context) {
  const body = await c.req.json<{ path?: string; sessionId?: string }>().catch(() => ({}) as any);
  if (!body?.path || !body?.sessionId) return c.json({ error: "缺少 path / sessionId 参数" }, 400);
  const docPath = resolve(body.path);
  const candidates = listRecentDocumentSessions(docPath, findWorkspaceForPath(docPath));
  if (!candidates.some((session) => session.sessionId === body.sessionId)) {
    return c.json({ error: "该会话已不在近期列表中" }, 404);
  }
  const ok = setAgentSessionId(docPath, body.sessionId);
  if (!ok) return c.json({ error: "有 Agent 运行中，无法切换会话" }, 409);
  return c.json({ ok: true });
}

export async function handleNewAgentSession(c: Context) {
  const body = await c.req.json<{ path?: string; carryFrom?: string }>().catch(() => ({}) as any);
  if (!body?.path) return c.json({ error: "缺少 path 参数" }, 400);
  const docPath = resolve(body.path);
  const current = resolveDocumentAgentSession(docPath, findWorkspaceForPath(docPath));
  if (body.carryFrom && body.carryFrom !== current?.sessionId) {
    return c.json({ error: "当前会话已变化，请刷新后重试" }, 409);
  }
  const sessionId = createDocumentAgentSession(docPath, body.carryFrom);
  if (!sessionId) return c.json({ error: "会话正在运行，或没有可携带的对话片段" }, 409);
  return c.json({ ok: true, sessionId });
}

export async function handleGetRunsBySession(c: Context) {
  const sessionId = c.req.query("sessionId");
  if (!sessionId) return c.json({ error: "缺少 sessionId 参数" }, 400);
  const runs = getRunsBySession(sessionId);
  const path = c.req.query("path");
  if (!path) return c.json({ runs });
  const docPath = resolve(path);
  if (getAgentSession(docPath)?.sessionId !== sessionId) {
    return c.json({ error: "当前文档未关联该会话" }, 404);
  }
  const local = getLocalAgentSession(sessionId);
  return c.json({ runs: local ? mergeLocalAgentRuns(runs, local, docPath) : runs });
}
