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
import { draftReviewJsonText } from "./draft";

// The harness for the CLI suites that must run `rvw` the way an agent does: as the
// distributed bundle, under `node`, from a git repo that is not this checkout and has no
// `node_modules` anywhere above it. Two suites need it — `portability.test.ts` (the bundle
// resolves nothing from the repo it reviews) and `exit-gate.test.ts` (the whole authoring loop
// composed in a foreign repo) — so the build-install-spawn harness lives here once rather than
// being copied into each. Test-support only; nothing in `cli/index.ts`'s import graph reaches
// it, so it is never bundled.
//
// The in-process suites share the other half of it: `FIXTURE_ENV` (the neutralized git
// environment every fixture repo is built with, and now the environment the CLI itself spawns
// git into under test), `testContext` (the `LocalContext` those suites drive `run(...)` with),
// `runCli` (that drive itself, streams and exit code included), and `fixtureGit` (the plain
// spawn a fixture repo is stamped with). The last two carried a copy per suite until they landed
// here; the drift a copy invites is a suite quietly asserting against a different environment
// than the one it built.

// `fileURLToPath`, not `new URL(...).pathname` — the latter is not a filesystem path (it keeps
// percent-escapes, and on Windows yields `/C:/…`), the same reason `cli/skills.ts` resolves its
// root that way.
export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** The per-test *and* per-hook budget of every suite that spawns `rvw` as a real process —
 * `exit-gate`, `install-cli`, `portability`, `stdout`, `index` — set once at the top of each
 * file with `vi.setConfig`, so it covers that file's hooks and tests and no other file's.
 *
 * Vitest's 5s default is a budget for in-process code, and these suites are not that: a single
 * test chains a dozen node and git children, and under a full parallel run every one of them
 * queues behind every other worker's. Worse, macOS's `syspolicyd` scans an executable the first
 * time it runs, and `install-cli.test.ts` writes a fresh launcher into every throwaway home: a
 * two-line shell script, newly written, was measured taking 13–38s to start. Neither is a defect
 * in `rvw`, and both failed these suites intermittently at the default. 60s was tried first and
 * still failed under a full run: the first-run scan alone was then measured at 40s for one test
 * run in isolation, with the load on top. The number leaves twice that; it is per file rather
 * than the global default so that a hang in an in-process suite still fails in 5s. Same reasoning as the 30s budget
 * `src/main/pull-request/flow.test.ts` gives its git-heavy tests. */
export const SPAWN_SUITE_TIMEOUT_MS = 120_000;

/** A git repo the CLI is driven against: two commits, no dependencies, isolated from the
 * developer's git config. `path` is also the root to remove when the suite ends. */
export type ForeignRepo = { readonly path: string; readonly base: string; readonly head: string };

/** What an agent authors into a draft: the parts of a review the range does not decide. */
export type DraftParts = { comments?: unknown; layers?: unknown; overview?: unknown };

/** `parts` as a draft folder pinned to `range`, in a temp dir outside the repo, as `rvw init` and
 * `rvw add` would leave it. The folder's path is returned, for `rvw emit <path>`. */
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

/** `artifact` written at `root` as the sealed folder `rvw emit` writes. */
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

/** The bundle as an agent receives it: `dist/rvw.js` under a throwaway install root that
 * carries its skills and nothing else. `root` is the directory to remove when done. */
export type InstalledCli = { readonly root: string; readonly bundle: string };

/** One `rvw` invocation's outcome. The streams stay separate because the exit-code contract
 * is only half the claim — a refusal must also put its locator on **stderr** and leave stdout
 * free of a report nobody computed. */
export type RvwResult = {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
};

/** Fixture repos are built with the developer's git config neutralized: a global
 * `diff.noprefix` or a rename-detection setting would otherwise decide what the patch looks
 * like, and the capture must pin the wire format itself. Exported because it is also the `env`
 * a `testContext` hands the CLI, so the runs under test spawn git the same way the fixtures
 * were built — and a suite that captures its own oracle patch (`capturePatch(FIXTURE_ENV, …)`)
 * compares like with like. */
export const FIXTURE_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_SYSTEM: "/dev/null",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@test.local",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@test.local",
};

/** The context an in-process suite drives `run(...)` with: the capturing streams it built,
 * every other seam defaulted to something hermetic, and whichever of them the test is actually
 * about overridden. The defaults are as load-bearing as the overrides — `cwd` is a directory
 * that is deliberately *not* a repo, so a verb reaching for a defaulted range fails loudly
 * instead of quietly reviewing this checkout; `home` likewise points away from the developer's;
 * `platform` is the one platform Reviewer ships for; and `readStdinUnlessIdle` says "a terminal,
 * nothing piped", so a suite that means to pipe a text has to say so. */
export function testContext(
  process: StricliProcess,
  overrides: Partial<LocalContext> = {},
): LocalContext {
  return {
    process,
    cwd: tmpdir(),
    // `RVW_HOME` dropped rather than inherited: it *overrides* `home` in `reviewsDir`, so a
    // developer who has it set would otherwise have an `--out`-less emit write into their real
    // store no matter where `home` points. A suite that is about the override sets it back.
    env: { ...FIXTURE_ENV, RVW_HOME: undefined },
    platform: "darwin",
    home: tmpdir(),
    readStdinUnlessIdle: () => ({ ok: false, reason: "tty" }),
    ...overrides,
  };
}

/** One in-process run's outcome, in the same three parts `RvwResult` reports for a spawned
 * one: the exit code the entrypoint would have set, and the two channels kept apart, because
 * "which stream did it say that on" is half of every assertion here. */
export type CliResult = { code: number; stdout: string; stderr: string };

/** A stream that keeps what was written to it, so a run's output is read back as the bytes a
 * terminal would have received rather than through a spy on `write`. */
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

/** Drive `rvw` the way the shipped entrypoint drives it — Stricli's `run` over a `LocalContext`
 * — but against capturing streams, so the whole contract (0 ready / 1 problems / 2 cannot-run,
 * and which channel carried the words) is asserted in-process with no spawn. `overrides` is the
 * seam the run is about; `application` is only for the suites that stand up a trimmed or
 * throwing application to prove the wiring *around* a command rather than a command. */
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

/** Plain `git` in a fixture repo, under `FIXTURE_ENV` and throwing on a non-zero exit — a
 * fixture that half-built itself must fail where it was built, not later as an assertion about
 * something else. Named apart from `cli/git.ts`'s `git` on purpose: that one is the hardened
 * runner under test, this one is the thing that stamps the history it runs against. */
export function fixtureGit(cwd: string, ...args: readonly string[]): string {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", env: FIXTURE_ENV });
  if (result.status !== 0) {
    throw new Error(`fixture git ${args.join(" ")} failed: ${result.stderr}`);
  }
  return result.stdout;
}

/** `mkdtemp` under macOS's `/var/folders` symlink; the real path is what `git rev-parse
 * --show-toplevel` reports, so a fixture that compares against the artifact's `repo` must
 * resolve it here rather than assert on a path git will never print. */
function tempRoot(prefix: string): string {
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}

function write(root: string, path: string, contents: string | Uint8Array): void {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, contents);
}

/** Install the distributed bundle — with its skills — into a throwaway root that has no
 * `node_modules` above it. If `rvw` silently resolved `@pierre/diffs` from Reviewer's own
 * `node_modules`, this copy would break, which is exactly the regression it guards. The
 * `<root>/dist/rvw.js` + `<root>/skills` layout is the one `rvw skills` resolves
 * against, so it is preserved rather than flattened. `dist/package.json` travels with
 * the bundle: it is what declares the ESM the bundle is written in, so an install without it
 * would only run on a Node new enough to guess. That this install synthesizes the layout is
 * why `portability.test.ts` also reads `electron-builder.yml` — a manifest copied here and not
 * into the packaged app is the drift a green suite once hid.
 *
 * Copy only: `cli/bundle.setup.ts` built `dist/rvw.js` before any worker started, so nothing is
 * writing it while suites running in parallel read it. */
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

/** Invoke the installed bundle under **Node** from inside the foreign repo — the interpreter
 * an agent's machine has, and the one that catches the shebang regression (`bun build` stamps
 * a `#!/usr/bin/env bun` entrypoint bun-only, and the bundle then throws inside Stricli's
 * router under Node). The repo's own path is the cwd, so an omitted `--repo` means what an
 * agent means. `stdin` is what makes the piped-draft path testable at all: `rvw emit` reads fd
 * 0, which only a real child process has. */
export function rvw(
  cli: InstalledCli,
  repo: ForeignRepo,
  args: readonly string[],
  stdin?: string,
): RvwResult {
  const result = spawnSync("node", [cli.bundle, ...args], {
    cwd: repo.path,
    encoding: "utf8",
    // The same cap the CLI's own git runner uses, not `spawnSync`'s 1 MB default: a suite that
    // proves a multi-megabyte patch reaches the pipe intact must be able to *read* it, and the
    // default would kill the child with ENOBUFS and report the truncation as the harness's.
    maxBuffer: MAX_PATCH_BYTES,
    ...(stdin === undefined ? {} : { input: stdin }),
  });
  return { status: result.status ?? -1, stdout: result.stdout, stderr: result.stderr };
}

/** `rvw` as `rvw()` runs it, but with stdin written by a writer slower than the reader: the first
 * half of `stdin`, then — once the child has taken that half in (the write's callback, which waits
 * for the pipe to accept it) — a pause of `pauseMs`, then the rest and the end. During the pause
 * the child has read everything there is and the writer is still there. fd 0 is non-blocking in
 * every run of the bundle (`readWholeStdin` in context.ts says why), so that read throws `EAGAIN`,
 * which `rvw` must wait through rather than fail on. `spawnSync`'s `input` hands the whole draft
 * over at once and an agent's shell need not. */
export async function rvwWithPausedStdin(
  cli: InstalledCli,
  repo: ForeignRepo,
  args: readonly string[],
  stdin: string,
  pauseMs: number,
): Promise<RvwResult> {
  const child = spawn("node", [cli.bundle, ...args], { cwd: repo.path });
  const stdout: string[] = [];
  const stderr: string[] = [];
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => stdout.push(chunk));
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => stderr.push(chunk));
  // A child that gave up mid-draft closes its end, and the rest of the write is then an `EPIPE`
  // on this side: the child's exit status is the outcome, not the harness's lost write.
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

/** Stamp a two-commit history over whatever `writeHead` changes, and return both endpoints as
 * full shas. Shas rather than branch names because a test that names its endpoints exactly is
 * a test whose assertions cannot be satisfied by the wrong commit; the *defaults* are what
 * `emit.test.ts` and `live-range.test.ts` drive against a two-branch fixture. */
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

/** The smallest foreign repo that still has both sides of a diff: one file, one rewritten line
 * and one appended line. Enough to prove the bundle runs and captures a real range. `unchanged`
 * adds files the change leaves alone, for a reference or a `<Code>` read at the head. */
export function minimalRepo(unchanged: Readonly<Record<string, string>> = {}): ForeignRepo {
  const root = initRepo("rvw-foreign-");
  write(root, "a.txt", "one\ntwo\nthree\n");
  for (const [path, contents] of Object.entries(unchanged)) {
    write(root, path, contents);
  }
  return commitPair(root, (head) => write(head, "a.txt", "one\nTWO\nthree\nfour\n"));
}

// The oversized fixture: a range whose diff is measured in megabytes, so a suite can assert
// that all of stdout survives the pipe. Size is the entire point — macOS's pipe buffer is 64 KB
// and stdout-to-a-pipe is asynchronous, so a patch that fits in the buffer proves nothing about
// whether the entrypoint flushes what it wrote (see cli/index.ts).
//
// Every *other* line is rewritten rather than a contiguous block, and that shape is load-bearing
// too: it yields one changed span per changed line instead of one span for the whole file, so
// `rvw check --coverage --json` — the other verb that can outgrow the buffer — has a report worth
// megabytes to print rather than four lines.
const BULK_LINES = 20_000;
const BULK_PADDING = "x".repeat(48);

function bulkContents(rewritten: boolean): string {
  const lines = Array.from({ length: BULK_LINES }, (_, index) => {
    const marker = rewritten && index % 2 === 0 ? "changed " : "";
    return `line ${index + 1} ${marker}${BULK_PADDING}`;
  });
  return `${lines.join("\n")}\n`;
}

/** The coverable changed-line count of `bulkyRepo`'s range — half the file's lines, counted on
 * both the deletion and the addition side, so `BULK_LINES / 2 * 2`. Exported so a suite can
 * assert a coverage report arrived *whole* rather than as a prefix that happened to parse. */
export const BULK_COVERABLE_LINES = BULK_LINES;

/** A foreign repo whose `base...head` patch is well past 1 MB: one file, half its lines
 * rewritten. `bulk.txt` is text (a binary blob would be non-coverable and produce no patch body
 * at all), and there is only one file because what is being measured is bytes on stdout, not
 * the classification of a change. */
export function bulkyRepo(): ForeignRepo {
  const root = initRepo("rvw-bulky-");
  write(root, "bulk.txt", bulkContents(false));
  return commitPair(root, (head) => write(head, "bulk.txt", bulkContents(true)));
}

// The exit-gate fixture: a change shaped like a real one, so the gate exercises every
// classification it needs rather than a happy two-liner.
//
//   assets/logo.png    binary      — non-coverable, and never reported as a gap
//   docs/CHANGELOG.md  additions   — the file easy to forget: the coverage gap the gate catches
//   src/engine.ts      two hunks   — a multi-hunk file, both sides, far apart
//   src/new-name.ts    pure rename — non-coverable (100% similarity: content untouched)
//   src/util.ts        one hunk    — a second coverable file, so "covered" is not one file's luck
//
// Eight coverable changed lines in total. The line numbers are asserted, not assumed: every
// anchor the gate authors is checked to fall inside a span `rvw diff --json` actually printed.
const ENGINE_BASE = Array.from({ length: 20 }, (_, index) => `l${index + 1}`).join("\n");
const ENGINE_HEAD = ENGINE_BASE.replace("l2\n", "l2 changed\n").replace("l18\n", "l18 changed\n");
const PNG_BASE = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
const PNG_HEAD = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0xfe]);

/** The multi-file, multi-hunk foreign repo the exit gate walks: a coverage gap to find, two
 * non-coverable files to report honestly, and enough real line numbers that an anchor must be
 * read rather than guessed. */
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

/** Whether `rvw <word>` routes to a route map of its own (`rvw add`), whose next word names the
 * command — read off the app, so a route map added later is read the same way with no edit here. */
function isRouteMap(word: string): boolean {
  const root = app.root;
  if (!("getRoutingTargetForInput" in root)) {
    return false;
  }
  const target = root.getRoutingTargetForInput(word);
  return target !== undefined && "getRoutingTargetForInput" in target;
}

/** The commands `text` writes out: `rvw <verb>` to the end of its code span or line, where a verb
 * is one word, or two when the first is a route map (`rvw add finding`). */
export function commandsIn(text: string): { verb: string; rest: string }[] {
  return [...text.matchAll(/\brvw ([a-z]+)(?: ([a-z]+))?([^`\n]*)/gu)].map((match) => {
    const [, first = "", second, rest = ""] = match;
    return second !== undefined && isRouteMap(first)
      ? { verb: `${first} ${second}`, rest }
      : { verb: first, rest: `${second === undefined ? "" : ` ${second}`}${rest}` };
  });
}
