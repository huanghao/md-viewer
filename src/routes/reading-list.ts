import type { Hono } from "hono";
import { listReadingItems, readingPath, setReadingItem } from "../reading-list-storage.ts";

export function registerReadingListRoutes(app: Hono): void {
  app.get("/api/reading-list", (c) => c.json({ items: listReadingItems() }));
  app.post("/api/reading-list", async (c) => {
    const body = await c.req.json().catch(() => null);
    if (typeof body?.path !== "string" || !body.path.trim()
      || !["unread", "read", null].includes(body.status)) {
      return c.json({ error: "无效的待读条目" }, 400);
    }
    setReadingItem(readingPath(body.path), body.status);
    return c.json({ items: listReadingItems() });
  });
}
