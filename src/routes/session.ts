import type { Hono } from "hono";
import {
  handleEvents,
  handleGetSessionState,
  handleUpdateSessionState,
} from "../handlers/session-handlers.ts";

export function registerSessionRoutes(app: Hono): void {
  // Older CLI binaries use this endpoint to detect the running server.
  app.get("/api/config", (c) => c.json({}));
  app.get("/api/events", handleEvents);
  app.get("/api/session-state", handleGetSessionState);
  app.post("/api/session-state", handleUpdateSessionState);
}
