import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// Built once before the workers start, so no suite reads a half-written bundle.
export default function setup(): void {
  const build = spawnSync("bun", ["run", "build:cli"], { cwd: REPO_ROOT, encoding: "utf8" });
  if (build.status !== 0) {
    throw new Error(`build:cli failed: ${build.stderr}`);
  }
}
