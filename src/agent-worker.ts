import { finishAgentRun, getAgentRun, markAgentIdle } from "./agent-storage.ts";
import { streamAgentRun, streamPiAgentRun } from "./handlers/agent-handlers.ts";

export async function runAgentWorker(runId: string, backend: string): Promise<void> {
  const run = getAgentRun(runId);
  if (!run || run.status !== "running") return;
  const ctx = { runId, sessionId: run.sessionId, docPath: run.docPath, initialPrompt: run.transcript[0]?.text ?? "" };
  try {
    const proc = Bun.spawn(JSON.parse(run.command) as string[], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    if (backend === "pi") await streamPiAgentRun(proc, ctx);
    else await streamAgentRun(proc, ctx, backend === "codex");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const transcript = getAgentRun(runId)?.transcript ?? run.transcript;
    finishAgentRun(runId, { status: "error", error: message,
      transcript: [...transcript, { kind: "error", text: message, timestamp: Date.now() }] });
    markAgentIdle(run.docPath);
  }
}

if (import.meta.main && !import.meta.path.includes("$bunfs")) await runAgentWorker(Bun.argv[2], Bun.argv[3]);
