import { afterEach, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { resetDbForTesting } from "../../src/annotation-db";
import { appendAnnotationReply, upsertAnnotation } from "../../src/annotation-storage";
import { listReadingItems, READING_COMMENT, setReadingItem } from "../../src/reading-list-storage";

let temp = "";
const previous = process.env.MDV_DATA_DIR;
afterEach(() => {
  resetDbForTesting();
  if (previous === undefined) delete process.env.MDV_DATA_DIR;
  else process.env.MDV_DATA_DIR = previous;
  if (temp) rmSync(temp, { recursive: true, force: true });
});

it("queues delivered documents once, and preserves read and removal on repeated replies", () => {
  temp = mkdtempSync(join(tmpdir(), "mdv-reading-"));
  process.env.MDV_DATA_DIR = temp;
  resetDbForTesting();
  const source = join(temp, "source.md");
  const delivered = join(temp, "新文档.md");
  writeFileSync(delivered, "# 概念");
  const ref = { id: "reading-comment" };
  expect(upsertAnnotation(source, { ...ref, note: READING_COMMENT, quote: "概念", start: 0, length: 2, createdAt: Date.now() - 1000 }).ok).toBe(true);
  expect(listReadingItems()).toEqual([]);
  expect(appendAnnotationReply(source, ref, "还在写", "codex").ok).toBe(true);
  expect(listReadingItems()).toEqual([]);
  expect(appendAnnotationReply(source, ref, "[介绍](新文档.md)", "codex").ok).toBe(true);
  expect(listReadingItems()).toMatchObject([{ path: delivered, status: "unread", sourcePath: source }]);
  setReadingItem(delivered, "read");
  appendAnnotationReply(source, ref, "已交付", "codex", delivered);
  expect(listReadingItems()).toMatchObject([{ path: delivered, status: "read" }]);
  setReadingItem(delivered, null);
  appendAnnotationReply(source, ref, "已交付", "codex", delivered);
  expect(listReadingItems()).toEqual([]);
  setReadingItem(delivered, "unread");
  expect(listReadingItems()).toMatchObject([{ path: delivered, status: "unread" }]);
});
