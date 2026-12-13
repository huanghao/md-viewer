import type { Hono } from "hono";
import {
  handleGetAgentSession,
  handleGetAgentActivity,
  handleGetAgentRunState,
  handleGetRunsBySession,
  handleLinkAgentSession,
  handleListAgentBackends,
  handleListPiModels,
  handleListCodexModels,
  handleListPiProviders,
  handleListWorkspaceAgentSessions,
  handleNewAgentSession,
  handleStartAgentRun,
} from "../handlers/agent-handlers.ts";

export function registerAgentRoutes(app: Hono): void {
  app.post("/api/agent/run", handleStartAgentRun);
  app.get("/api/agent/backends", handleListAgentBackends);
  app.get("/api/agent/codex-models", handleListCodexModels);
  app.get("/api/agent/pi-models", handleListPiModels);
  app.get("/api/agent/pi-providers", handleListPiProviders);
  app.get("/api/agent/runs/by-session", handleGetRunsBySession);
  app.get("/api/agent/run-state", handleGetAgentRunState);
  app.get("/api/agent/activity", handleGetAgentActivity);
  app.get("/api/agent/session", handleGetAgentSession);
  app.get("/api/agent/sessions", handleListWorkspaceAgentSessions);
  app.post("/api/agent/session/link", handleLinkAgentSession);
  app.post("/api/agent/session/new", handleNewAgentSession);
}
