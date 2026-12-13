import { existsSync, readdirSync, readFileSync } from "fs";
import { homedir } from "os";
import { join } from "path";
import { broadcastEvent } from "./sse.ts";
import {
  clearUnbackedRunningFlags,
  extractPromptFromCommand,
  finishAgentRun,
  getAgentRun,
  listRunningAgentRuns,
  markAgentIdle,
  type AgentTranscriptMsg,
  type RunningAgentRun,
} from "./agent-storage.ts";
import { extractToolResultText, truncate } from "./handlers/agent-handlers.ts";

/** 独立工作进程持久化新运行；旧版本遗留的 Claude 运行仍可从会话日志收尾。 */

function claudeProjectsDir(): string {
  return join(homedir(), ".claude", "projects");
}

/** claude 把会话存在 ~/.claude/projects/<编码后的 cwd>/<sessionId>.jsonl，编码规则不去猜，直接按文件名找。 */
export function findClaudeSessionFile(sessionId: string, projectsDir = claudeProjectsDir()): string | null {
  if (!existsSync(projectsDir)) return null;
  for (const dir of readdirSync(projectsDir)) {
    const file = join(projectsDir, dir, `${sessionId}.jsonl`);
    if (existsSync(file)) return file;
  }
  return null;
}

/**
 * 从 claude 会话文件里取出这次 run（时间不早于 sinceMs）的对话。
 * finished：最后一条 assistant 消息以 end_turn 结束，说明 agent 把话说完了，不是被打断。
 */
export function parseClaudeSessionJsonl(text: string, sinceMs: number): { transcript: AgentTranscriptMsg[]; finished: boolean } {
  const transcript: AgentTranscriptMsg[] = [];
  let finished = false;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let event: any;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    const ts = Date.parse(event?.timestamp ?? "");
    if (!Number.isFinite(ts) || ts < sinceMs) continue;

    if (event.type === "assistant") {
      const model = event.message?.model;
      for (const block of event.message?.content ?? []) {
        if (block.type === "thinking" && block.thinking) {
          transcript.push({ kind: "thinking", text: block.thinking, timestamp: ts, model });
        } else if (block.type === "text" && block.text) {
          transcript.push({ kind: "text", text: block.text, timestamp: ts, model });
        } else if (block.type === "tool_use") {
          const inputSummary = block.input ? truncate(JSON.stringify(block.input), 150) : "";
          transcript.push({ kind: "tool", text: `${block.name}${inputSummary ? " " + inputSummary : ""}`, timestamp: ts, model });
        }
      }
      finished = event.message?.stop_reason === "end_turn";
    } else if (event.type === "user") {
      const content = event.message?.content;
      if (Array.isArray(content)) {
        for (const block of content) {
          if (block.type === "tool_result") {
            const out = extractToolResultText(block.content);
            if (out) transcript.push({ kind: "tool-result", text: truncate(out), timestamp: ts });
          }
        }
      }
      finished = false;
    }
  }
  return { transcript, finished };
}

/** pid 还活着，并且确实是这次 run 的 agent（防止 pid 被系统回收给了别的进程）。 */
export function isRunProcessAlive(run: Pick<RunningAgentRun, "pid" | "sessionId"> & { id?: string }): boolean {
  if (!run.pid) return false;
  try {
    process.kill(run.pid, 0);
  } catch {
    return false;
  }
  const ps = Bun.spawnSync(["ps", "-p", String(run.pid), "-o", "command="]);
  const command = ps.stdout.toString();
  return ps.success && (command.includes(run.sessionId) || !!run.id && command.includes(run.id));
}

function finalizeRun(run: RunningAgentRun): "success" | "error" {
  const checkpoint = getAgentRun(run.id)?.transcript;
  if (checkpoint?.length) {
    const error = "Agent 工作进程已退出，未收到完成结果";
    finishAgentRun(run.id, { status: "error", error,
      transcript: [...checkpoint, { kind: "error", text: error, timestamp: Date.now() }] });
    markAgentIdle(run.docPath);
    broadcastEvent({ type: "agent-run-status", runId: run.id, docPath: run.docPath, status: "error" });
    return "error";
  }
  const prompt = extractPromptFromCommand(run.command);
  const transcript: AgentTranscriptMsg[] = prompt ? [{ kind: "user", text: prompt, timestamp: run.startedAt }] : [];

  const file = findClaudeSessionFile(run.sessionId);
  let status: "success" | "error" = "error";
  let error: string | undefined;
  if (file) {
    const parsed = parseClaudeSessionJsonl(readFileSync(file, "utf-8"), run.startedAt - 1000);
    transcript.push(...parsed.transcript);
    if (parsed.finished) {
      status = "success";
      transcript.push({ kind: "result", text: "✓ 完成（服务重启后从会话记录恢复）", timestamp: Date.now() });
    } else {
      error = "服务重启时运行中断，会话记录里没有完成标记";
    }
  } else {
    error = "服务重启期间运行已结束，找不到会话记录，结果未知";
  }
  if (error) transcript.push({ kind: "error", text: error, timestamp: Date.now() });

  finishAgentRun(run.id, { status, error, transcript });
  markAgentIdle(run.docPath);
  broadcastEvent({ type: "agent-run-status", runId: run.id, docPath: run.docPath, status });
  return status;
}

/** 检查所有运行记录。活的工作进程继续将进度和结果写入数据库。 */
export function recoverStuckAgentRuns(): { reattached: number; finalized: number } {
  let reattached = 0;
  let finalized = 0;
  for (const run of listRunningAgentRuns()) {
    if (isRunProcessAlive(run)) {
      reattached++;
    } else {
      finalizeRun(run);
      finalized++;
    }
  }
  clearUnbackedRunningFlags();
  return { reattached, finalized };
}
