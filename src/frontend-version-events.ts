import { existsSync } from "fs";
import { resolve } from "path";
import { watch } from "chokidar";
import { frontendSourceVersion } from "./frontend-version.ts";
import { serveStatic, staticCandidatePaths } from "./static.ts";
import { broadcastEvent, getClients } from "./sse.ts";

export function getFrontendVersions() {
  const built = serveStatic("client.js")?.match(/^(?:"use strict";)?globalThis\.__mdvFrontendVersion="([a-f0-9]+)"/)?.[1] ?? null;
  return { source: frontendSourceVersion() ?? built, built };
}

export function watchFrontendVersions(): void {
  const inputs = ["src/client", "public/index.html", "build.ts"].map((file) => resolve(file)).filter(existsSync);
  const watcher = watch([...inputs, ...staticCandidatePaths("client.js")], {
    ignoreInitial: true,
    persistent: false,
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const publish = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!getClients().size) return;
      const versions = getFrontendVersions();
      broadcastEvent({ type: "frontend-version", ...versions });
    }, 120);
  };
  watcher.on("ready", publish).on("all", publish);
  watcher.on("error", (error) => console.error("监听前端版本失败", error));
}
