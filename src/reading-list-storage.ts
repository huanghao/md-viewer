import { basename, dirname, resolve } from "path";
import { statSync } from "fs";
import { getDb } from "./annotation-db.ts";

export type ReadingStatus = "unread" | "read";
export const READING_COMMENT = "单独写一篇文档介绍这个";

export function readingPath(path: string): string {
  return /^https?:\/\//i.test(path) ? path : resolve(path);
}

export function listReadingItems() {
  return getDb().query(`
    SELECT path, title, status, added_at AS addedAt, source_path AS sourcePath, source_serial AS sourceSerial
    FROM reading_list ORDER BY added_at DESC, path
  `).all();
}

export function setReadingItem(path: string, status: ReadingStatus | null) {
  const db = getDb();
  if (!status) db.query("DELETE FROM reading_list WHERE path = ?").run(path);
  else db.query(`
    INSERT INTO reading_list (path, title, status, added_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(path) DO UPDATE SET status = excluded.status
  `).run(path, basename(path), status, Date.now());
}

export function addReadingDelivery(source: { path: string; id: string; serial?: number; note: string; createdAt: number },
  text: string, author: string, readingFile?: string): void {
  if (![READING_COMMENT, "单独写一篇文档来介绍"].includes(source.note.trim()) || author === "me") return;
  const links = readingFile ? [readingFile] : [...text.matchAll(/!?\[([^\]\n]+)\]\(<?([^>\n]+?)>?\)/g)]
    .filter((match) => !match[0].startsWith("!")).map((match) => match[2]);
  for (const link of links) {
    let path: string;
    try {
      const decoded = readingFile ? link.trim() : decodeURIComponent(link.trim().split("#")[0]);
      if (/^[a-z][\w+.-]*:|^\/\//i.test(decoded) || !/\.(?:md|markdown|mdx|html?)$/i.test(decoded)) continue;
      path = resolve(dirname(source.path), decoded);
      if (path === source.path) continue;
      const stat = statSync(path);
      if (!stat.isFile() || (!readingFile && stat.birthtimeMs < source.createdAt)) continue;
    } catch { continue; }
    const db = getDb();
    const seen = db.query("INSERT OR IGNORE INTO reading_deliveries (annotation_id, path) VALUES (?, ?)")
      .run(source.id, path);
    if (seen.changes) db.query(`
      INSERT OR IGNORE INTO reading_list (path, title, status, added_at, source_path, source_serial)
      VALUES (?, ?, 'unread', ?, ?, ?)
    `).run(path, basename(path), Date.now(), source.path, source.serial ?? null);
  }
}
