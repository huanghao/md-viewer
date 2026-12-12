import { afterEach, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { listLocalAgentSessions, parseLocalAgentSession } from "../../src/local-agent-sessions";
import { mergeLocalAgentRuns, type AgentRun } from "../../src/agent-storage";
import { codexEventAsStreamJson } from "../../src/handlers/agent-handlers";

const id = "77234831-f1e1-4264-ae42-a2bbcb7db932";
const metadata = { type: "session_meta", payload: { id, cwd: "/tmp/project" } };
const user = { type: "event_msg", payload: { type: "item_completed",
  item: { type: "UserMessage", content: [{ type: "text", text: "整理全国 GDP 数据" }] } } };
const edited = { type: "event_msg", payload: { type: "item_completed", item: {
  type: "FileChange", status: "completed", changes: {
    "行业体量浏览器.html": { type: "add", content: "<!doctype html>" },
    "deleted.md": { type: "delete" },
  },
} } };

it("recognizes Codex text and completed file changes", () => {
  const session = parseLocalAgentSession([metadata, user, edited].map((record) => JSON.stringify(record)), "codex", 1000)!;
  expect(session.sessionId).toBe(id);
  expect(session.firstPrompt).toBe("整理全国 GDP 数据");
  expect([...session.editedPaths]).toEqual(["/tmp/project/行业体量浏览器.html"]);
});

it("recognizes completed shell redirection without treating reads as edits", () => {
  const commands = [
    ["cat > '行业体量浏览器.html' <<'EOF'\n<html>\nEOF", 0],
    ["cat read.html", 0],
    ["cat > failed.html", 1],
  ].map(([command, exit_code]) => ({ type: "event_msg", payload: { type: "item_completed", item: {
    type: "CommandExecution", status: "completed",
    cwd: "file:///tmp/project", command: ["/bin/zsh", "-lc", command], exit_code,
  } } }));
  const session = parseLocalAgentSession([metadata, user, ...commands].map((record) => JSON.stringify(record)), "codex", 1000)!;
  expect([...session.editedPaths]).toEqual(["/tmp/project/行业体量浏览器.html"]);
});

it("reports the latest recorded Codex model for a session", () => {
  const old = { type: "turn_context", payload: { model: "previous-model" } };
  const recent = { type: "turn_context", payload: { model: "current-model" } };
  const session = parseLocalAgentSession([metadata, user, old, recent].map((record) => JSON.stringify(record)), "codex", 1000)!;
  expect(session.model).toBe("current-model");
});

let temp = "";
const oldRoot = process.env.CODEX_HOME;
afterEach(() => {
  if (temp) rmSync(temp, { recursive: true, force: true });
  temp = "";
  if (oldRoot === undefined) delete process.env.CODEX_HOME;
  else process.env.CODEX_HOME = oldRoot;
});

it("finds a file creation in the middle of a long Codex log", () => {
  temp = mkdtempSync(join(tmpdir(), "mdv-local-session-"));
  process.env.CODEX_HOME = temp;
  const path = join(temp, "sessions", "2026", "12", "12", `rollout-${id}.jsonl`);
  mkdirSync(dirname(path), { recursive: true });
  const filler = JSON.stringify({ type: "ignored", payload: "x".repeat(6000) }) + "\n";
  writeFileSync(path, [metadata, user].map((line) => JSON.stringify(line)).join("\n") + "\n"
    + filler.repeat(100) + JSON.stringify(edited) + "\n" + filler.repeat(110));
  expect(listLocalAgentSessions().find((session) => session.sessionId === id)?.editedPaths)
    .toContain("/tmp/project/行业体量浏览器.html");
});

it("converts native Codex CLI messages and reports turn failure reasons", () => {
  expect(codexEventAsStreamJson('{"type":"item.completed","item":{"type":"agent_message","text":"完成"}}'))
    .toContain('"text":"完成"');
  expect(JSON.parse(codexEventAsStreamJson('{"type":"turn.failed","error":{"message":"session missing"}}')!))
    .toEqual({ type: "result", is_error: true, result: "session missing" });
});

it("uses explicit document paths from a successful commit in the session", () => {
  const command = {
    type: "event_msg", payload: { type: "item_completed", item: {
      type: "CommandExecution", status: "completed", exit_code: 0,
      command: ["sh", "-lc", "git add -- '行业说明.md'\ngit commit -m '更新说明'"],
      aggregated_output: "[main 7ea2952] 更新说明",
    } },
  };
  const session = parseLocalAgentSession([metadata, user, command].map((record) => JSON.stringify(record)), "codex", 1000)!;
  expect([...session.editedPaths]).toEqual(["/tmp/project/行业说明.md"]);
});

it("keeps CLI messages around a failed MDV resume and avoids duplicating captured runs", () => {
  const local = parseLocalAgentSession([metadata, user].map((record) => JSON.stringify(record)), "codex", 0)!;
  const reply = (text: string, timestamp: number) => ({ kind: "text" as const, text, timestamp });
  local.transcript = [
    reply("旧终端回复", 5), reply("新的终端回复", 25), reply("MDV 答复", 35), reply("终端最后一轮", 60),
  ];
  const base: Pick<AgentRun, "sessionId" | "docPath" | "workspacePath" | "command" | "usage"> = {
    sessionId: id, docPath: "/tmp/project/a.md", workspacePath: null, command: "[]", usage: {},
  };
  const runs: AgentRun[] = [
    { ...base, id: "locked", status: "error", startedAt: 10, finishedAt: 15, error: "active writer", transcript: [] },
    { ...base, id: "resumed", status: "success", startedAt: 30, finishedAt: 40, error: null, transcript: [reply("MDV 答复", 36)] },
  ];
  const merged = mergeLocalAgentRuns(runs, local, base.docPath);
  expect(merged.map((run) => [run.startedAt, run.status])).toEqual([
    [5, "success"], [10, "error"], [25, "success"], [30, "success"], [60, "success"],
  ]);
  expect(merged.flatMap((run) => run.transcript.map((message) => message.text))).toEqual([
    "旧终端回复", "新的终端回复", "MDV 答复", "终端最后一轮",
  ]);
});
