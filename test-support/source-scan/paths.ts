import { realpathSync } from "node:fs";
import { join } from "node:path";

export const ROOT = realpathSync.native(join(__dirname, "..", ".."));
export const SRC = join(ROOT, "src");
export const SCANNED = ["src/main", "src/preload", "src/shared"].map((dir) => join(ROOT, dir));
export const GITHUB_DIR = join(ROOT, "src", "main", "github");
export const IN_GITHUB = join(GITHUB_DIR, "sample.ts");
export const DOCUMENTS_FILE = join(GITHUB_DIR, "graphql-documents.ts");
export const CLIENT_FILE = join(GITHUB_DIR, "client.ts");
export const INDEX_FILE = join(ROOT, "src", "main", "index.ts");
export const NETWORK_GLOBALS_FILE = join(ROOT, "src", "main", "network-globals.ts");
export const GH_CALL_FILE = join(GITHUB_DIR, "gh", "call.ts");
export const GH_FILE = join(GITHUB_DIR, "gh", "gh.ts");
export const ENGINE_FILE = join(ROOT, "src/main/git/process-runner.ts");
