import { createHash } from "crypto";
import { readdirSync, readFileSync } from "fs";

export function frontendSourceVersion(): string | null {
  try {
    const files = readdirSync("src/client", { recursive: true }).map(String)
      .filter((file) => /\.(ts|tsx|css)$/.test(file)).map((file) => "src/client/" + file);
    if (!files.length) return null;
    const hash = createHash("sha256");
    for (const file of [...files, "public/index.html", "build.ts"].sort()) {
      hash.update(file + "\0").update(readFileSync(file)).update("\0");
    }
    return hash.digest("hex").slice(0, 16);
  } catch {
    return null;
  }
}
