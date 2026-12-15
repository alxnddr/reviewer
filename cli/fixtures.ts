import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import type { Application, StricliProcess } from "@stricli/core";
import { run } from "@stricli/core";
import { MAX_PATCH_BYTES } from "../src/shared/node/git-diff";
import { sealedFiles } from "../src/shared/node/review-store/write";
import { ReviewArtifact } from "../src/shared/review";
import { PATCH_DIFF, REVIEW_JSON } from "../src/shared/review-files/names";
import { REVIEW_FORMAT } from "../src/shared/review-files/review-json";
import { encodeText } from "../src/shared/review-files/text";
import { filesOfArtifact } from "../src/shared/review-files/write";
import { app } from "./app";
import { normalizeExitCode, type LocalContext } from "./context";
import { draftReviewJsonText } from "./draft-write";

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export const SPAWN_SUITE_TIMEOUT_MS = 120_000;

export type ForeignRepo = { readonly path: string; readonly base: string; readonly head: string };

export type DraftParts = { comments?: unknown; layers?: unknown; overview?: unknown };

export function draftFolderOf(range: ForeignRepo, parts: DraftParts): string {
  const root = join(realpathSync(mkdtempSync(join(tmpdir(), "rvw-draft-"))), "draft");
  const { path: repo, base, head } = range;
  const files = new Map(filesOfArtifact(ReviewArtifact.parse({ repo, base, head, ...parts })));
  files.delete(PATCH_DIFF);
  const pinned = { base, head };
  const reviewJson = { format: REVIEW_FORMAT, repo, base, head, pinned } as const;
  files.set(REVIEW_JSON, encodeText(draftReviewJsonText(reviewJson)));
  writeFiles(root, files);
  return root;
}

export function writeSealedFolder(root: string, artifact: ReviewArtifact): void {
  const sealed = sealedFiles(filesOfArtifact(artifact));
  if (!sealed.ok) {
    throw new Error("the fixture did not seal");
  }
  writeFiles(root, sealed.files);
}

function writeFiles(root: string, files: ReadonlyMap<string, Uint8Array>): void {
  for (const [path, bytes] of files) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), bytes);
  }
}

export type InstalledCli = { readonly root: string; readonly bundle: string };

export type RvwResult = {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
};

export const FIXTURE_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_SYSTEM: "/dev/null",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@test.local",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@test.local",
};

export function testContext(
  process: StricliProcess,
  overrides: Partial<LocalContext> = {},
): LocalContext {
  return {
    process,
    cwd: tmpdir(),
    // RVW_HOME dropped: it overrides home, so an inherited one would write into the developer's store.
    env: { ...FIXTURE_ENV, RVW_HOME: undefined },
    platform: "darwin",
    home: tmpdir(),
    readStdinUnlessIdle: () => ({ ok: false, reason: "tty" }),
    ...overrides,
  };
}

export type CliResult = { code: number; stdout: string; stderr: string };

function capture(): { stream: Writable; text: () => string } {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(String(chunk));
      callback();
    },
  });
  return { stream, text: () => chunks.join("") };
}

export async function runCli(
  args: readonly string[],
  overrides: Partial<LocalContext> = {},
  application: Application<LocalContext> = app,
): Promise<CliResult> {
  const stdout = capture();
  const stderr = capture();
  const process: StricliProcess = { stdout: stdout.stream, stderr: stderr.stream, exitCode: null };
  await run(application, args, testContext(process, overrides));
  return {
    code: normalizeExitCode(process.exitCode),
    stdout: stdout.text(),
    stderr: stderr.text(),
  };
}

export function fixtureGit(cwd: string, ...args: readonly string[]): string {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", env: FIXTURE_ENV });
  if (result.status !== 0) {
    throw new Error(`fixture git ${args.join(" ")} failed: ${result.stderr}`);
  }
  return result.stdout;
}

function tempRoot(prefix: string): string {
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}

function write(root: string, path: string, contents: string | Uint8Array): void {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, contents);
}

export function installBundle(): InstalledCli {
  const root = tempRoot("rvw-install-");
  mkdirSync(join(root, "dist"));
  for (const artifact of ["rvw.js", "package.json"]) {
    const source = join(REPO_ROOT, "dist", artifact);
    if (!existsSync(source)) {
      throw new Error(`${source} is missing — cli/bundle.setup.ts should have built it`);
    }
    cpSync(source, join(root, "dist", artifact));
  }
  cpSync(join(REPO_ROOT, "skills"), join(root, "skills"), {
    recursive: true,
  });
  return { root, bundle: join(root, "dist", "rvw.js") };
}

export function rvw(
  cli: InstalledCli,
  repo: ForeignRepo,
  args: readonly string[],
  stdin?: string,
): RvwResult {
  const result = spawnSync("node", [cli.bundle, ...args], {
    cwd: repo.path,
    encoding: "utf8",
    // spawnSync's 1 MB default would truncate a multi-megabyte patch.
    maxBuffer: MAX_PATCH_BYTES,
    ...(stdin === undefined ? {} : { input: stdin }),
  });
  return { status: result.status ?? -1, stdout: result.stdout, stderr: result.stderr };
}

type PausedStdin = { readonly stdin: string; readonly pauseMs: number };

export async function rvwWithPausedStdin(
  cli: InstalledCli,
  repo: ForeignRepo,
  args: readonly string[],
  { stdin, pauseMs }: PausedStdin,
): Promise<RvwResult> {
  const child = spawn("node", [cli.bundle, ...args], { cwd: repo.path });
  const stdout: string[] = [];
  const stderr: string[] = [];
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => stdout.push(chunk));
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => stderr.push(chunk));
  child.stdin.on("error", () => {});
  const half = Math.floor(stdin.length / 2);
  child.stdin.write(stdin.slice(0, half), () => {
    setTimeout(() => child.stdin.end(stdin.slice(half)), pauseMs);
  });
  const status = await new Promise<number>((settle) => {
    child.on("close", (code) => settle(code ?? -1));
  });
  return { status, stdout: stdout.join(""), stderr: stderr.join("") };
}

function commitPair(root: string, writeHead: (root: string) => void): ForeignRepo {
  fixtureGit(root, "add", "-A");
  fixtureGit(root, "commit", "-qm", "base");
  const base = fixtureGit(root, "rev-parse", "HEAD").trim();

  writeHead(root);
  fixtureGit(root, "add", "-A");
  fixtureGit(root, "commit", "-qm", "head");
  const head = fixtureGit(root, "rev-parse", "HEAD").trim();

  return { path: root, base, head };
}

function initRepo(prefix: string): string {
  const root = tempRoot(prefix);
  fixtureGit(root, "init", "-q", "-b", "main", ".");
  return root;
}

export function minimalRepo(unchanged: Readonly<Record<string, string>> = {}): ForeignRepo {
  const root = initRepo("rvw-foreign-");
  write(root, "a.txt", "one\ntwo\nthree\n");
  for (const [path, contents] of Object.entries(unchanged)) {
    write(root, path, contents);
  }
  return commitPair(root, (head) => write(head, "a.txt", "one\nTWO\nthree\nfour\n"));
}

const BULK_LINES = 20_000;
const BULK_PADDING = "x".repeat(48);

function bulkContents(rewritten: boolean): string {
  const lines = Array.from({ length: BULK_LINES }, (_, index) => {
    const marker = rewritten && index % 2 === 0 ? "changed " : "";
    return `line ${index + 1} ${marker}${BULK_PADDING}`;
  });
  return `${lines.join("\n")}\n`;
}

export const BULK_COVERABLE_LINES = BULK_LINES;

export function bulkyRepo(): ForeignRepo {
  const root = initRepo("rvw-bulky-");
  write(root, "bulk.txt", bulkContents(false));
  return commitPair(root, (head) => write(head, "bulk.txt", bulkContents(true)));
}

const ENGINE_BASE = Array.from({ length: 20 }, (_, index) => `l${index + 1}`).join("\n");
const ENGINE_HEAD = ENGINE_BASE.replace("l2\n", "l2 changed\n").replace("l18\n", "l18 changed\n");
const PNG_BASE = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
const PNG_HEAD = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0xfe]);

export function walkthroughRepo(): ForeignRepo {
  const root = initRepo("rvw-walkthrough-");
  write(root, "assets/logo.png", PNG_BASE);
  write(root, "docs/CHANGELOG.md", "# Changelog\n");
  write(root, "src/engine.ts", `${ENGINE_BASE}\n`);
  write(root, "src/old-name.ts", "moved\ncontent\n");
  write(root, "src/util.ts", "u1\nu2\nu3\n");

  return commitPair(root, (head) => {
    write(head, "assets/logo.png", PNG_HEAD);
    write(head, "docs/CHANGELOG.md", "# Changelog\n\n- the forgotten line\n");
    write(head, "src/engine.ts", `${ENGINE_HEAD}\n`);
    write(head, "src/util.ts", "u1\nu2 changed\nu3\n");
    fixtureGit(head, "mv", "src/old-name.ts", "src/new-name.ts");
  });
}

function isRouteMap(word: string): boolean {
  const root = app.root;
  if (!("getRoutingTargetForInput" in root)) {
    return false;
  }
  const target = root.getRoutingTargetForInput(word);
  return target !== undefined && "getRoutingTargetForInput" in target;
}

export function commandsIn(text: string): { verb: string; rest: string }[] {
  return [...text.matchAll(/\brvw ([a-z]+)(?: ([a-z]+))?([^`\n]*)/gu)].map((match) => {
    const [, first = "", second, rest = ""] = match;
    return second !== undefined && isRouteMap(first)
      ? { verb: `${first} ${second}`, rest }
      : { verb: first, rest: `${second === undefined ? "" : ` ${second}`}${rest}` };
  });
}
