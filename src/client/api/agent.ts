async function readJsonOrThrow(response: Response): Promise<any> {
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(data?.error || `HTTP ${response.status}`);
  }
  return data;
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
  kind: 'user' | 'text' | 'tool' | 'tool-result' | 'error' | 'result' | 'thinking';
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
  status: 'running' | 'success' | 'error';
  startedAt: number;
  finishedAt: number | null;
  usage: AgentRunUsage;
  error: string | null;
  transcript: AgentTranscriptMsg[];
}

export interface AgentSession {
  docPath: string;
  sessionId: string;
  association?: "auto";
  localBackend?: "claude" | "codex" | "pi";
  localProvider?: string;
  localModel?: string;
  running: boolean;
  runId: string | null;
  updatedAt: number;
  runningStartedAt?: number;
  runningDocPath?: string;
}

export interface AgentSessionSummary {
  localBackend?: AgentSession["localBackend"];
  sessionId: string;
  docPaths: string[];
  updatedAt: number;
  firstPrompt: string | null;
}

export interface AgentBackendStatus {
  name: string;
  description: string;
  default: boolean;
  defaultModel: string | null;
  contextWindow: number | null;
  unavailableReason: string | null;
}

export async function startAgentRun(
  path: string,
  opts?: { backend?: string; provider?: string; model?: string; prompt?: string; thinking?: string; expectedSessionId?: string | null }
): Promise<{ runId: string; sessionId: string; resumed: boolean; command: string[]; backend?: string | null }> {
  const response = await fetch('/api/agent/run', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path, backend: opts?.backend, provider: opts?.provider, model: opts?.model, prompt: opts?.prompt, thinking: opts?.thinking, expectedSessionId: opts?.expectedSessionId }),
  });
  return readJsonOrThrow(response);
}

export async function newAgentSession(path: string, carryFrom?: string): Promise<string> {
  const response = await fetch('/api/agent/session/new', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path, carryFrom }),
  });
  const data = await readJsonOrThrow(response);
  return data.sessionId;
}

export async function fetchRunsBySession(sessionId: string, path: string): Promise<AgentRun[]> {
  const response = await fetch(`/api/agent/runs/by-session?sessionId=${encodeURIComponent(sessionId)}&path=${encodeURIComponent(path)}`);
  const data = await readJsonOrThrow(response);
  return Array.isArray(data?.runs) ? data.runs : [];
}

export async function fetchAgentActivity(): Promise<number> {
  const data = await readJsonOrThrow(await fetch('/api/agent/activity'));
  return Number.isSafeInteger(data?.runningDocuments) && data.runningDocuments >= 0 ? data.runningDocuments : 0;
}

export async function fetchAgentSession(path: string): Promise<AgentSession | null> {
  const response = await fetch(`/api/agent/session?path=${encodeURIComponent(path)}`);
  const data = await readJsonOrThrow(response);
  return data?.session ?? null;
}

export async function fetchDocumentAgentSessions(path: string): Promise<AgentSessionSummary[]> {
  const response = await fetch(`/api/agent/sessions?path=${encodeURIComponent(path)}`);
  const data = await readJsonOrThrow(response);
  return Array.isArray(data?.sessions) ? data.sessions : [];
}

export async function linkAgentSession(path: string, sessionId: string): Promise<void> {
  const response = await fetch('/api/agent/session/link', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path, sessionId }),
  });
  await readJsonOrThrow(response);
}

export async function fetchAgentBackends(): Promise<AgentBackendStatus[]> {
  const response = await fetch('/api/agent/backends');
  const data = await readJsonOrThrow(response);
  return Array.isArray(data?.backends) ? data.backends : [];
}

export interface PiModel {
  id: string;
  name: string;
  contextWindow: number;
  maxTokens: number;
  reasoning: boolean;
  thinkingLevels: string[];
}

export async function fetchPiModels(provider: string): Promise<PiModel[]> {
  const response = await fetch(`/api/agent/pi-models?provider=${encodeURIComponent(provider)}`);
  const data = await readJsonOrThrow(response);
  return Array.isArray(data?.models) ? data.models : [];
}

export async function fetchPiProviders(): Promise<string[]> {
  const response = await fetch('/api/agent/pi-providers');
  const data = await readJsonOrThrow(response);
  return Array.isArray(data?.providers) ? data.providers : [];
}


export async function fetchCodexModels(): Promise<Array<{ id: string; label: string }>> {
  const data = await readJsonOrThrow(await fetch('/api/agent/codex-models'));
  if (!Array.isArray(data?.models)) throw new Error('Codex 模型目录格式无效');
  return data.models;
}


export async function fetchAgentRunState(runId: string): Promise<Pick<AgentRun, 'status' | 'transcript'>> {
  return readJsonOrThrow(await fetch(`/api/agent/run-state?runId=${encodeURIComponent(runId)}`, { cache: 'no-store' }));
}
