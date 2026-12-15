import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COMMAND_VALUES, readCommand, variableOf } from "../../shared/agent-command";
import {
  ENV_REASON_MAX,
  type CommandCheck,
  type CommandRun,
  type CommandRunRequest,
  type CommandRunState,
  type CommandTarget,
} from "../../shared/agent-command-ipc";
import type { PullRequest } from "../../shared/pull-request";
import { branchLocation } from "../local-branches/locations";
import { historyLocation } from "../pull-request/history";
import { worktreeLocation } from "../pull-request/worktrees";
import {
  createCommandRig,
  FAILS_STDERR,
  LINGER_MS,
  recorderSource,
  RIG_ALIAS,
  RIG_FUNCTION,
  type CommandRig,
  type RigPath,
} from "./fixture";
import type { ExecAnswer } from "./program-lookup";
import {
  CHECK_TIMEOUT_MS,
  checkFrom,
  checkOutputOf,
  createCommandRunner,
  envRefusal,
  outputStart,
  refusedPath,
  tailOf,
  unsafePathEntries,
  type CommandRunner,
  type CommandRunnerDeps,
} from "./runner";
import { PROGRAM_STARTS_LINE, UNSAFE_PATH_LINE } from "./shell";

// The reader's command, run for real: the runner, `shell.ts`'s one spawn and the reader's login
// shell, zsh and bash, against `fixture.ts`'s scratch machine; and, for the claim the argument
// list exists for, every POSIX shell here and zsh under options a reader might set. Nothing here reads the developer's
// startup files: the command's environment is built (`shell.ts`), so neither `ZDOTDIR` nor `HOME`
// reaches the shell from this process, and the shell is handed the rig's `HOME`, whose every
// startup file sets `RIG_STARTUP` (asserted below). fish is not run: none is installed here.
//
// A budget of its own, per file and not the global default: macOS scans a newly written executable
// on its first run, which has taken 38s (`cli/fixtures.ts`'s `SPAWN_SUITE_TIMEOUT_MS` says the
// same), and every test here writes a fresh recorder.
vi.setConfig({ testTimeout: 60_000 });

const PR: PullRequest = { host: "github.com", owner: "Acme", repo: "api", number: 91 };
const OTHER: PullRequest = { host: "github.com", owner: "acme", repo: "web", number: 7 };
const HEAD = "4f1c".padEnd(40, "0");
const SINCE = "9a0b".padEnd(40, "0");
const AT = new Date("2026-12-10T09:00:00.000Z");
const GRACE_MS = 300;

/** Someone else's text that would run something if it reached the shell as syntax. */
const TITLE = "Fix $(touch T1) \"q\" ; `touch T2` 'x' | & < > \\ end";
const BASE = "main;$(touch${IFS}B1)`touch${IFS}B2`'\"|&<>";
const MARKERS = ["T1", "T2", "B1", "B2", "$(touch"];

const SHELLS = ["/bin/zsh", "/bin/bash"] as const;

type ReviewRequest = Extract<CommandRunRequest, { kind: "review" }>;

/** No branch is one the scan found, unless a test says otherwise. */
const NO_BRANCH = (): Promise<string | null> => Promise.resolve(null);

function prTarget(pr: PullRequest): CommandTarget {
  return { kind: "pullRequest", pullRequest: pr };
}

function prOf(run: CommandRun): PullRequest {
  if (run.target.kind !== "pullRequest") {
    throw new Error("not a pull request's run");
  }
  return run.target.pullRequest;
}

function request(pr: PullRequest): ReviewRequest {
  return {
    kind: "review",
    target: prTarget(pr),
    base: BASE,
    head: HEAD,
    title: TITLE,
    author: "lee",
    prompt: "Review the pull request https://github.com/acme/api/pull/91, carefully.\n",
    focus: "the retry path's $(edge) cases",
  };
}

/** Every file under `dir`, for the markers a value would have made had it run. */
function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? filesUnder(join(dir, entry.name)) : [entry.name],
  );
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("tailOf", () => {
  it("keeps the last five lines that hold something, scrubbed", () => {
    expect(tailOf("one\n\ntwo\nthree\n  \nfour\nfive\nsix\n")).toBe("two\nthree\nfour\nfive\nsix");
    expect(tailOf("\u001B[31mred\u001B[0m\r\nok\u202E\n")).toBe("[31mred[0m\nok");
  });

  it("keeps the end of a long tail, 600 characters at most, and answers null for nothing", () => {
    expect(tailOf(`${"a".repeat(700)}\nlast`)).toBe(`${"a".repeat(595)}\nlast`);
    expect(tailOf("\n \n")).toBeNull();
  });

  it("drops no line of the program's, whatever it says", () => {
    // The lines a filter of the shell's own once dropped: what follows the run script's line is
    // the program's, all of it (`outputStart`).
    for (const line of [
      "bash: no job control in this shell",
      "reviewer: 0: can't access tty; job control turned off",
      "logout",
    ]) {
      expect(tailOf(`${line}\n`)).toBe(line);
    }
  });
});

describe("envRefusal", () => {
  const HOME_PATH = "/Users/reader";

  it("reads env's line whole when the program is longer than the tail keeps (the sixth verifier's M17)", () => {
    const program = `${HOME_PATH}/${Array.from({ length: 12 }, () => "d".repeat(50)).join("/")}/t`;
    const stderr = `env: ${program}: No such file or directory\n`;
    expect(program.length).toBeGreaterThan(600);
    // The tail the window shows has lost `env: `, which is why the window does not decide this.
    expect(tailOf(stderr)?.startsWith("env: ")).toBe(false);
    expect(envRefusal(stderr, program)).toBe("No such file or directory");
  });

  it("keeps env's reason, whatever it is (the sixth verifier's F2)", () => {
    const program = `${HOME_PATH}/t/.`;
    expect(envRefusal(`env: ${program}: Not a directory\n`, program)).toBe("Not a directory");
    expect(envRefusal(`env: tool: Bad CPU type in executable\n`, "tool")).toBe(
      "Bad CPU type in executable",
    );
  });

  it("answers null for env's words about any other name, the typed spelling among them", () => {
    expect(envRefusal("env: python: No such file or directory\n", `${HOME_PATH}/t`)).toBeNull();
    expect(envRefusal("env: ~/t: No such file or directory\n", `${HOME_PATH}/t`)).toBeNull();
    expect(envRefusal(`env: ${HOME_PATH}/t: \n`, `${HOME_PATH}/t`)).toBeNull();
  });

  it("reads only the last line, so a line after env's is the program's", () => {
    expect(envRefusal("env: tool: No such file or directory\nmore\n", "tool")).toBeNull();
    expect(envRefusal("started\nenv: tool: No such file or directory\n", "tool")).toBe(
      "No such file or directory",
    );
  });

  it("scrubs the reason and caps it", () => {
    expect(envRefusal("env: tool: No \u001B[31msuch\u202E\n", "tool")).toBe("No [31msuch");
    expect(envRefusal(`env: tool: ${"x".repeat(500)}`, "tool")).toBe("x".repeat(ENV_REASON_MAX));
  });
});

describe("outputStart", () => {
  const MARK = `${PROGRAM_STARTS_LINE}\n`;
  const at = (text: string): { started: boolean; text: string } => {
    const bytes = Buffer.from(text, "utf8");
    const { started, start } = outputStart(bytes, bytes.length);
    return { started, text: bytes.subarray(start).toString("utf8") };
  };

  it("reads from after the run script's line: nothing of the shell's before it", () => {
    expect(
      at(`reviewer: 0: can't access tty; job control turned off\nhello from .zshrc\n${MARK}oops\n`),
    ).toEqual({
      started: true,
      text: "oops\n",
    });
    // The program saying the line again is the program's.
    expect(at(`${MARK}x\n${MARK}`)).toEqual({ started: true, text: `x\n${MARK}` });
  });

  it("says the program never started when the line is not there, and keeps the shell's words", () => {
    expect(at("zsh: parse error in .zshrc\n")).toEqual({
      started: false,
      text: "zsh: parse error in .zshrc\n",
    });
  });

  it("reads at most the last 8 KiB", () => {
    const long = `${MARK}${"a".repeat(10_000)}\nend\n`;
    const read = at(long);
    expect(read.started).toBe(true);
    expect(read.text).toHaveLength(8 * 1024);
    expect(read.text.endsWith("end\n")).toBe(true);
  });
});

describe("refusedPath and unsafePathEntries", () => {
  it("reads the PATH the run script printed after its refusal", () => {
    expect(refusedPath(`chatter\n${UNSAFE_PATH_LINE}\n\u0000/w/x/bin:/usr/bin:.\u0000`)).toBe(
      "/w/x/bin:/usr/bin:.",
    );
    expect(refusedPath(`${UNSAFE_PATH_LINE}\n\u0000/usr/b`)).toBeNull();
    expect(refusedPath("nothing")).toBeNull();
  });

  it("names entries that are not full paths, and the worktree and folders under it, as text", () => {
    expect(unsafePathEntries("/usr/bin:.::bin:/bin", null)).toEqual([
      { entry: ".", why: "notFull" },
      { entry: "", why: "notFull" },
      { entry: "bin", why: "notFull" },
    ]);
    const worktree = "/w [a]*?/acme/api-91";
    expect(
      unsafePathEntries(
        `${worktree}/bin:${worktree}:${worktree}x:/w a--/acme/api-91/bin:/usr/bin:${worktree}//x`,
        worktree,
      ),
    ).toEqual([
      { entry: `${worktree}/bin`, why: "inWorktree" },
      { entry: worktree, why: "inWorktree" },
      { entry: `${worktree}//x`, why: "inWorktree" },
    ]);
  });
});

describe("checkOutputOf and checkFrom", () => {
  it("reads the check script's PATH and the shell's own meaning between its NULs", () => {
    expect(checkOutputOf("welcome from .zshrc\n\u0000/opt/bin:/usr/bin\u0000alias\u0000")).toEqual({
      path: "/opt/bin:/usr/bin",
      shellMeaning: "alias",
    });
    expect(checkOutputOf("\u0000/usr/bin\u0000\u0000")).toEqual({
      path: "/usr/bin",
      shellMeaning: null,
    });
    // Not yet: the third NUL has not arrived.
    expect(checkOutputOf("\u0000/usr/bin\u0000")).toBeNull();
  });

  const table =
    (answers: Record<string, ExecAnswer>) =>
    (candidate: string): Promise<ExecAnswer> =>
      Promise.resolve(answers[candidate] ?? { kind: "absent" });

  it("answers what the PATH walk finds, with the shell's meaning of a bare name", async () => {
    const answer = table({
      "/a/rv": { kind: "cannotStart", why: "notExecutable" },
      "/b/rv": { kind: "starts" },
    });
    expect(await checkFrom("rv", "rv", { path: "/a:/b", shellMeaning: "alias" }, answer)).toEqual({
      kind: "found",
      program: "rv",
      path: "/b/rv",
      shellMeaning: "alias",
    });
    expect(await checkFrom("rv", "rv", { path: "/a", shellMeaning: "shell" }, answer)).toEqual({
      kind: "notFound",
      program: "rv",
      searched: true,
      shellMeaning: "shell",
      passedOver: { path: "/a/rv", why: "notExecutable" },
    });
    expect(await checkFrom("~/rv", "/h/rv", { path: "/a", shellMeaning: "alias" }, answer)).toEqual(
      { kind: "notFound", program: "~/rv", searched: false, shellMeaning: null, passedOver: null },
    );
  });

  it("answers that env looks up no name for ~ alone, which is the home's path", async () => {
    const answer = table({ "/h": { kind: "cannotStart", why: "folder" } });
    expect(await checkFrom("~", "/h", { path: "/a", shellMeaning: "shell" }, answer)).toEqual({
      kind: "notFound",
      program: "~",
      searched: false,
      shellMeaning: null,
      passedOver: { path: "/h", why: "folder" },
    });
  });

  it("answers an unsafe PATH before any walk", async () => {
    expect(
      await checkFrom("rv", "rv", { path: "/usr/bin:.::bin", shellMeaning: null }, table({})),
    ).toEqual({
      kind: "unsafePath",
      program: "rv",
      entries: [
        { entry: ".", why: "notFull" },
        { entry: "", why: "notFull" },
        { entry: "bin", why: "notFull" },
      ],
    });
  });
});

describe.each(SHELLS)("the reader's command under %s", (shell) => {
  let rig: CommandRig;
  let command: string | null;
  /** This test's count of `changed` calls. A runner counts into the one that was current when it
   * was made: a run an earlier test left lingering ("leaves a run running…") ends during a later
   * test, and its exit must not count there. */
  let changes: { count: number };
  let runner: CommandRunner;
  const started: number[] = [];

  const dirs = (): { worktrees: string; history: string; runs: string } => ({
    worktrees: join(rig.scratch, "userData", "worktrees"),
    history: join(rig.scratch, "userData", "history"),
    runs: join(rig.scratch, "userData", "runs"),
  });

  // The first-word check waits the product's own `CHECK_TIMEOUT_MS` for a real login shell: at
  // the grace's 300 ms, zsh and bash answered `noAnswer` beside a second full run. Only the test
  // of a shell that never answers shortens it.
  const makeRunner = (
    overrides: {
      shell?: string;
      runsDir?: string;
      checkTimeoutMs?: number;
      branchCheckout?: CommandRunnerDeps["branchCheckout"];
    } = {},
  ): CommandRunner => {
    const counted = changes;
    return createCommandRunner({
      account: rig.account(overrides.shell ?? shell),
      worktreesDir: dirs().worktrees,
      historyDir: dirs().history,
      runsDir: overrides.runsDir ?? dirs().runs,
      branchCheckout: overrides.branchCheckout ?? NO_BRANCH,
      command: () => command,
      now: () => AT,
      changed: () => {
        counted.count += 1;
      },
      killGraceMs: GRACE_MS,
      checkTimeoutMs: overrides.checkTimeoutMs ?? CHECK_TIMEOUT_MS,
    });
  };

  const worktreeFor = (pr: PullRequest): string => {
    const path = worktreeLocation(dirs().worktrees, pr);
    mkdirSync(path, { recursive: true });
    return path;
  };

  const runOf = (pr: PullRequest): CommandRun | undefined =>
    runner.runs().find((run) => prOf(run).repo === pr.repo);

  const ended = async (pr: PullRequest): Promise<CommandRun> => {
    await vi.waitFor(
      () => {
        const state = runOf(pr)?.state.kind;
        expect(state === "running" || state === "stopping").toBe(false);
      },
      { timeout: 30_000, interval: 50 },
    );
    const run = runOf(pr);
    if (run === undefined) {
      throw new Error("no run");
    }
    return run;
  };

  const recordingOf = async (program: string): Promise<ReturnType<CommandRig["recordings"]>[0]> => {
    await vi.waitFor(
      () => {
        expect(rig.recordings().some((recording) => recording.program === program)).toBe(true);
      },
      { timeout: 30_000, interval: 50 },
    );
    const found = rig.recordings().find((recording) => recording.program === program);
    if (found === undefined) {
      throw new Error("no recording");
    }
    started.push(found.pid);
    return found;
  };

  beforeEach(() => {
    rig = createCommandRig();
    command = "review-recorder {worktree} {prompt_file} {title} {base} {label}";
    changes = { count: 0 };
    runner = makeRunner();
    // A variable of this process's own: a built environment never carries it to the command.
    vi.stubEnv("RVW_TEST_SENTINEL", "from-the-test-process");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    runner.stopChecks();
    // Only what these tests started, by the pids their programs recorded.
    for (const pid of started.splice(0)) {
      if (alive(pid)) {
        process.kill(pid, "SIGKILL");
      }
    }
    rig.dispose();
  });

  // The preview draws the title through the same `withoutUnshowable`
  // (`renderer/src/lib/agent-command-preview.test.ts` holds that side), so a bell and a lone
  // surrogate reach the program as the preview showed them: gone, and U+FFFD.
  it("hands a title with a control character and a lone surrogate over as withoutUnshowable makes it", async () => {
    worktreeFor(PR);
    expect((await runner.run({ ...request(PR), title: "a\u0007b\uD800c" })).ok).toBe(true);
    await ended(PR);
    const recording = await recordingOf("review-recorder");
    expect(recording.argv[2]).toBe("ab�c");
    expect(recording.env["REVIEWER_TITLE"]).toBe("ab�c");
  });

  it("runs the line in the worktree, each value one argument, byte for byte, and nothing else", async () => {
    const worktree = worktreeFor(PR);
    const answer = await runner.run(request(PR));
    expect(answer).toEqual({
      ok: true,
      run: {
        target: prTarget(PR),
        program: "review-recorder",
        shell,
        startedAt: AT.toISOString(),
        state: { kind: "running" },
      },
    });
    const run = await ended(PR);
    expect(run.state).toEqual({ kind: "exited", code: 0, at: AT.toISOString(), tail: null });

    const recording = await recordingOf("review-recorder");
    const promptFile = join(worktreeLocation(dirs().runs, PR), "prompt.md");
    expect(recording.argv).toEqual([worktree, promptFile, TITLE, BASE, "api-91"]);
    expect(recording.cwd).toBe(worktree);
    const values = Object.fromEntries(
      Object.entries(recording.env).filter(([name]) => name.startsWith("REVIEWER_")),
    );
    expect(values).toEqual({
      REVIEWER_WORKTREE: worktree,
      REVIEWER_PROMPT_FILE: promptFile,
      REVIEWER_PROMPT: request(PR).prompt,
      REVIEWER_TITLE: TITLE,
      REVIEWER_LABEL: "api-91",
      REVIEWER_PR: "https://github.com/Acme/api/pull/91",
      REVIEWER_BASE: BASE,
      REVIEWER_HEAD: HEAD,
      REVIEWER_SINCE: "",
      REVIEWER_HISTORY: "",
      REVIEWER_AUTHOR: "lee",
      REVIEWER_KIND: "review",
      REVIEWER_FOCUS: "the retry path's $(edge) cases",
    });
    expect(Object.keys(values).toSorted()).toEqual(
      COMMAND_VALUES.map((name) => variableOf(name)).toSorted(),
    );
    // Nothing of this process's environment, and the startup files the rig's home holds.
    expect(recording.env["RVW_TEST_SENTINEL"]).toBeUndefined();
    expect(process.env["RVW_TEST_SENTINEL"]).toBe("from-the-test-process");
    expect(recording.env["ZDOTDIR"]).toBeUndefined();
    expect(recording.env["HOME"]).toBe(rig.home);
    expect(recording.env["RIG_STARTUP"]).toBe("scratch");
    expect(recording.env["PATH"]?.split(":")[0]).toBe(rig.bin);
    expect(recording.env["TERM"]).toBeUndefined();
    // No value ran: not one marker a substitution in the title or the base would have made.
    expect(filesUnder(rig.scratch).filter((name) => MARKERS.some((m) => name.includes(m)))).toEqual(
      [],
    );
    // The prompt file holds the prompt sent, readable by the reader alone.
    expect(readFileSync(promptFile, "utf8")).toBe(request(PR).prompt);
    expect(statSync(promptFile).mode & 0o777).toBe(0o600);
    expect(statSync(worktreeLocation(dirs().runs, PR)).mode & 0o777).toBe(0o700);
    expect(changes.count).toBe(2);
  });

  it("hands a re-review its commit, and the history file main wrote for the pull request", async () => {
    worktreeFor(PR);
    const history = historyLocation(dirs().history, PR);
    mkdirSync(join(history, ".."), { recursive: true });
    writeFileSync(history, "# history\n");
    command = "review-recorder {kind} {since} {history} {author}";
    await runner.run({ ...request(PR), kind: "reReview", since: SINCE, author: null });
    await ended(PR);
    const recording = await recordingOf("review-recorder");
    expect(recording.argv).toEqual(["re-review", SINCE, history, ""]);
  });

  it("reports a non-zero exit with the last lines the program wrote", async () => {
    worktreeFor(PR);
    command = "review-fails {worktree} {prompt_file}";
    await runner.run(request(PR));
    const run = await ended(PR);
    expect(run.state).toEqual({
      kind: "exited",
      code: 3,
      at: AT.toISOString(),
      tail: FAILS_STDERR.filter((line) => line !== "").join("\n"),
    });
  });

  it("reports that env started nothing for a program it cannot find, with env's reason", async () => {
    worktreeFor(PR);
    command = "no-such-tool-for-reviewer {worktree} {prompt_file}";
    await runner.run(request(PR));
    const run = await ended(PR);
    expect(run.state).toEqual({
      kind: "envStartedNothing",
      code: 127,
      reason: "No such file or directory",
      at: AT.toISOString(),
    });
  });

  it("starts neither the alias nor the function a terminal would run", async () => {
    worktreeFor(PR);
    for (const name of [RIG_ALIAS, RIG_FUNCTION]) {
      command = `${name} {worktree}`;
      await runner.run(request(PR));
      const run = await ended(PR);
      expect(run.state).toEqual({
        kind: "envStartedNothing",
        code: 127,
        reason: "No such file or directory",
        at: AT.toISOString(),
      });
    }
    expect(rig.recordings()).toEqual([]);
  });

  it("starts nothing when the PATH it has in the worktree holds a folder that is not a full path", async () => {
    rig.dispose();
    rig = createCommandRig({ path: "withDot" });
    runner = makeRunner();
    const worktree = worktreeFor(PR);
    // The pull request's own file of the program's name, which `.` would find first.
    writeFileSync(join(worktree, "review-recorder"), "#!/bin/sh\ntouch PWNED\n");
    chmodSync(join(worktree, "review-recorder"), 0o755);
    await runner.run(request(PR));
    const run = await ended(PR);
    expect(run.state).toEqual({
      kind: "unsafePath",
      at: AT.toISOString(),
      entries: [{ entry: ".", why: "notFull" }],
    });
    expect(rig.recordings()).toEqual([]);
    expect(existsSync(join(worktree, "PWNED"))).toBe(false);
  });

  it("stops a run on the reader's word: SIGTERM, then SIGKILL after the grace", async () => {
    worktreeFor(PR);
    command = "review-stubborn {worktree} {prompt_file}";
    await runner.run(request(PR));
    const recording = await recordingOf("review-stubborn");
    // A second press for the same pull request is refused while the first runs.
    expect(await runner.run(request(PR))).toEqual({ ok: false, code: "running" });
    expect(runner.stop(prTarget(PR))).toEqual({ ok: true });
    expect(runOf(PR)?.state).toEqual({ kind: "stopping" });
    const run = await ended(PR);
    expect(run.state).toEqual({
      kind: "signalled",
      signal: "SIGKILL",
      byReader: true,
      at: AT.toISOString(),
    });
    expect(alive(recording.pid)).toBe(false);
    expect(runner.stop(prTarget(PR))).toEqual({ ok: false, code: "notRunning" });
  });

  it("runs two pull requests at once", async () => {
    worktreeFor(PR);
    worktreeFor(OTHER);
    command = "review-stubborn {worktree} {prompt_file}";
    expect((await runner.run(request(PR))).ok).toBe(true);
    expect((await runner.run(request(OTHER))).ok).toBe(true);
    expect(runner.runs().map((run) => [prOf(run).repo, run.state.kind])).toEqual([
      ["api", "running"],
      ["web", "running"],
    ]);
    await vi.waitFor(() => expect(rig.recordings()).toHaveLength(2), { timeout: 30_000 });
    started.push(...rig.recordings().map((recording) => recording.pid));
    runner.stop(prTarget(PR));
    runner.stop(prTarget(OTHER));
    await ended(PR);
    await ended(OTHER);
  });

  it("leaves a run running when the runner's owner quits", async () => {
    worktreeFor(PR);
    command = "review-lingers {worktree} {prompt_file}";
    await runner.run(request(PR));
    const recording = await recordingOf("review-lingers");
    // What `index.ts` calls at quit: the checks stop, the runs do not.
    runner.stopChecks();
    expect(alive(recording.pid)).toBe(true);
    await vi.waitFor(() => expect(rig.lingered(recording.pid)).toBe(true), {
      timeout: LINGER_MS + 10_000,
      interval: 50,
    });
  });

  it("runs a branch's command in the checkout main found for it, and nothing for a repository the scan did not find", async () => {
    const repo = join(rig.scratch, "code", "app");
    const checkout = join(rig.scratch, "code", "app-wt");
    mkdirSync(checkout, { recursive: true });
    const branchRunner = makeRunner({
      branchCheckout: (asked, branch) =>
        Promise.resolve(asked === repo && branch === "feature/retry" ? checkout : null),
    });
    command = "review-recorder {worktree} {label} {pr}";
    const target: CommandTarget = { kind: "branch", repo, branch: "feature/retry" };
    const answer = await branchRunner.run({ ...request(PR), target, author: null });
    expect(answer.ok).toBe(true);
    const recording = await recordingOf("review-recorder");
    expect(recording.cwd).toBe(checkout);
    expect(recording.argv).toEqual([checkout, "app-feature-retry", ""]);
    expect(recording.env["REVIEWER_WORKTREE"]).toBe(checkout);
    expect(recording.env["REVIEWER_PR"]).toBe("");
    await vi.waitFor(() => expect(branchRunner.runs()[0]?.state.kind).toBe("exited"), {
      timeout: 30_000,
      interval: 50,
    });
    expect(existsSync(join(branchLocation(dirs().runs, repo, "feature/retry"), "prompt.md"))).toBe(
      true,
    );

    const outside: CommandTarget = { kind: "branch", repo: rig.scratch, branch: "feature/retry" };
    expect(await branchRunner.run({ ...request(PR), target: outside })).toEqual({
      ok: false,
      code: "noWorktree",
    });
  });

  it("refuses a run with no worktree, no command, a shell it has no script for, or no prompt file", async () => {
    expect(await runner.run(request(PR))).toEqual({ ok: false, code: "noWorktree" });
    worktreeFor(PR);
    command = null;
    expect(await runner.run(request(PR))).toEqual({ ok: false, code: "noCommand" });
    // A line this build refuses runs nothing, even handed to the runner.
    command = "review-recorder {worktree} && touch MARK";
    expect(await runner.run(request(PR))).toEqual({ ok: false, code: "noCommand" });
    command = "review-recorder {worktree}";
    expect(await makeRunner({ shell: "/bin/tcsh" }).run(request(PR))).toEqual({
      ok: false,
      code: "shellUnsupported",
    });
    const notADirectory = join(rig.scratch, "runs-file");
    writeFileSync(notADirectory, "");
    expect(await makeRunner({ runsDir: notADirectory }).run(request(PR))).toEqual({
      ok: false,
      code: "promptNotWritten",
    });
    expect(rig.recordings()).toEqual([]);
    expect(changes.count).toBe(0);
  });

  it("refuses a worktree reached through a link, at the owner's directory or its own", async () => {
    const worktree = worktreeLocation(dirs().worktrees, PR);
    const owner = dirname(worktree);
    const outside = join(rig.scratch, "outside");
    mkdirSync(join(outside, basename(worktree)), { recursive: true });
    mkdirSync(dirname(owner), { recursive: true });
    symlinkSync(outside, owner);
    expect(await runner.run(request(PR))).toEqual({ ok: false, code: "noWorktree" });
    unlinkSync(owner);
    mkdirSync(owner);
    symlinkSync(join(outside, basename(worktree)), worktree);
    expect(await runner.run(request(PR))).toEqual({ ok: false, code: "noWorktree" });
    expect(rig.recordings()).toEqual([]);
    expect(changes.count).toBe(0);
  });

  it("says the shell did not start when there is no such shell", async () => {
    worktreeFor(PR);
    const missing = join(rig.scratch, "nowhere", "zsh");
    const answer = await makeRunner({ shell: missing }).run(request(PR));
    expect(answer).toEqual({
      ok: true,
      run: {
        target: prTarget(PR),
        program: "review-recorder",
        shell: missing,
        startedAt: AT.toISOString(),
        state: { kind: "didNotStart" },
      },
    });
  });

  describe("the first-word check", () => {
    it("finds a program file on the login shell's PATH, and names it, and not one that is nowhere", async () => {
      command = "review-recorder {worktree}";
      expect(await runner.check()).toEqual({
        kind: "found",
        program: "review-recorder",
        path: join(rig.bin, "review-recorder"),
        shellMeaning: null,
      });
      command = "no-such-tool-for-reviewer {worktree}";
      expect(await runner.check()).toEqual({
        kind: "notFound",
        program: "no-such-tool-for-reviewer",
        searched: true,
        shellMeaning: null,
        passedOver: null,
      });
    });

    it("reads ~/ as the home, and keeps the reader's spelling", async () => {
      command = "~/bin/rvw-tilde {worktree}";
      expect(await runner.check()).toEqual({
        kind: "notFound",
        program: "~/bin/rvw-tilde",
        searched: false,
        shellMeaning: null,
        passedOver: null,
      });
      mkdirSync(join(rig.home, "bin"));
      writeFileSync(join(rig.home, "bin", "rvw-tilde"), "#!/bin/sh\n");
      chmodSync(join(rig.home, "bin", "rvw-tilde"), 0o644);
      expect(await runner.check()).toEqual({
        kind: "notFound",
        program: "~/bin/rvw-tilde",
        searched: false,
        shellMeaning: null,
        passedOver: { path: join(rig.home, "bin", "rvw-tilde"), why: "notExecutable" },
      });
      chmodSync(join(rig.home, "bin", "rvw-tilde"), 0o755);
      expect(await runner.check()).toEqual({
        kind: "found",
        program: "~/bin/rvw-tilde",
        path: join(rig.home, "bin", "rvw-tilde"),
        shellMeaning: null,
      });
    });

    it("names what the shell itself makes of a name, beside the file Review starts or none", async () => {
      command = `${RIG_ALIAS} {worktree}`;
      expect(await runner.check()).toEqual({
        kind: "notFound",
        program: RIG_ALIAS,
        searched: true,
        shellMeaning: "alias",
        passedOver: null,
      });
      for (const name of [RIG_FUNCTION, "export"]) {
        command = `${name} {worktree}`;
        expect(await runner.check()).toEqual({
          kind: "notFound",
          program: name,
          searched: true,
          shellMeaning: "shell",
          passedOver: null,
        });
      }
      // A builtin that is also a file: Review starts the file, and says a terminal would not.
      command = "echo {worktree}";
      expect(await runner.check()).toEqual({
        kind: "found",
        program: "echo",
        path: "/bin/echo",
        shellMeaning: "shell",
      });
    });

    it("says which PATH folders are not full paths", async () => {
      rig.dispose();
      rig = createCommandRig({ path: "withDot" });
      runner = makeRunner();
      command = "review-recorder {worktree}";
      expect(await runner.check()).toEqual({
        kind: "unsafePath",
        program: "review-recorder",
        entries: [{ entry: ".", why: "notFull" }],
      });
    });

    it("asks nothing for a line this build refuses, or no line", async () => {
      command = "cd {worktree} && review-recorder {prompt_file}";
      expect(await runner.check()).toEqual({ kind: "notChecked" });
      command = null;
      expect(await runner.check()).toEqual({ kind: "notChecked" });
    });

    it("answers noAnswer for a login shell that does not answer in time, and stops it", async () => {
      // A "zsh" that never answers: the family is read off the name, the program is the rig's.
      const hanging = join(rig.scratch, "hanging", "zsh");
      mkdirSync(join(hanging, ".."));
      writeFileSync(hanging, `#!/bin/sh\necho $$ > '${rig.scratch}/hanging.pid'\nexec sleep 30\n`);
      chmodSync(hanging, 0o755);
      command = "review-recorder {worktree}";
      expect(await makeRunner({ shell: hanging, checkTimeoutMs: GRACE_MS }).check()).toEqual({
        kind: "noAnswer",
      });
      const pid = Number(readFileSync(join(rig.scratch, "hanging.pid"), "utf8"));
      started.push(pid);
      await vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 10_000, interval: 50 });
    });
  });
});

// --- every value one argument, exactly its bytes, in every shell ---------------------------------

/** Text that has broken a command line somewhere, one idea or a few per value. */
const HOSTILE = [
  "/*  two  words",
  "$(touch MARK)",
  "`touch MARK`",
  "~root",
  "=ls",
  "{a,b}",
  "a[$(touch MARK)]",
  "-n",
  "'single' \"double\"",
  "line\nnext",
  "",
  "; touch MARK & touch MARK | touch MARK > MARK",
] as const;

/** Options a reader's `.zshrc` may set that change how zsh reads a word it parses. */
const HOSTILE_ZSHRC =
  "setopt sh_word_split glob_subst magic_equal_subst ksh_glob brace_ccl rc_expand_param extended_glob rc_quotes";

const EVERY_SHELL = [
  ...["/bin/zsh", "/bin/bash", "/bin/sh", "/bin/dash", "/bin/ksh"]
    .filter((shell) => existsSync(shell))
    .map((shell) => ({ shell, zshrc: "" })),
  { shell: "/bin/zsh", zshrc: HOSTILE_ZSHRC },
];

describe.each(EVERY_SHELL)("hostile values under $shell $zshrc", ({ shell, zshrc }) => {
  it("hand each value to the program as one argument, exactly its bytes, and run none of it", async () => {
    const rig = createCommandRig({ zshrc });
    const started: number[] = [];
    try {
      const worktrees = join(rig.scratch, "userData", "worktrees");
      const worktree = worktreeLocation(worktrees, PR);
      mkdirSync(worktree, { recursive: true });
      // A glob in a value would match these, were it read as one.
      for (const name of ["a", "b", "ls"]) {
        writeFileSync(join(worktree, name), "");
      }
      let command = "";
      const runner = createCommandRunner({
        account: rig.account(shell),
        worktreesDir: worktrees,
        historyDir: join(rig.scratch, "userData", "history"),
        runsDir: join(rig.scratch, "userData", "runs"),
        branchCheckout: NO_BRANCH,
        command: () => command,
        now: () => AT,
        changed: () => {},
      });
      // Three values a run, in the title, the author and the prompt, in every spot a word has.
      command = `review-recorder {title} x{title}y "{author}" '{prompt}' --a={title} {since}`;
      for (let at = 0; at < HOSTILE.length; at += 3) {
        const [title = "", author = "", prompt = ""] = HOSTILE.slice(at, at + 3);
        const before = rig.recordings().length;
        await runner.run({
          ...request(PR),
          title,
          author: author === "" ? null : author,
          prompt: prompt === "" ? "-" : prompt,
        });
        await vi.waitFor(() => expect(rig.recordings()).toHaveLength(before + 1), {
          timeout: 30_000,
          interval: 50,
        });
        await vi.waitFor(() => expect(runner.runs()[0]?.state.kind).toBe("exited"), {
          timeout: 30_000,
          interval: 50,
        });
        const recording = rig.recordings()[before];
        started.push(recording?.pid ?? 0);
        expect(recording?.argv).toEqual([
          title,
          `x${title}y`,
          author,
          prompt === "" ? "-" : prompt,
          `--a=${title}`,
          "",
        ]);
        expect(recording?.cwd).toBe(worktree);
      }
      expect(filesUnder(rig.scratch).filter((name) => name.includes("MARK"))).toEqual([]);
    } finally {
      for (const pid of started) {
        if (pid > 0 && alive(pid)) {
          process.kill(pid, "SIGKILL");
        }
      }
      rig.dispose();
    }
  });
});

// --- the program slot: only a program file is ever started -----------------------------------------

/** The words each shell itself says it runs without a program file: its builtins and reserved
 * words, as it lists them, else as its manual does. */
function wordsOf(shell: string): string[] {
  const listed = (argv: string[]): string[] =>
    spawnSync(shell, argv, { encoding: "utf8", env: { PATH: "/usr/bin:/bin" } })
      .stdout.split(/\s+/u)
      .filter((word) => word !== "");
  switch (basename(shell)) {
    case "zsh":
      return listed(["-fc", "print -rl -- ${(k)builtins} ${(k)reswords}"]);
    case "bash":
    case "sh":
      return listed(["-c", "compgen -bk"]);
    case "ksh":
      // `builtin` lists ksh's builtins; its reserved words are its manual's.
      return [
        ...listed(["-c", "builtin"]),
        ..."! [[ ]] case do done elif else esac fi for function if in select then time until while { }".split(
          " ",
        ),
      ];
    default:
      // dash lists neither: its manual's builtins and reserved words.
      return ". : [ alias bg break cd chdir command continue echo eval exec exit export false fc fg getopts hash jobs kill local printf pwd read readonly return set shift test times trap true type ulimit umask unalias unset wait ! { } case do done elif else esac fi for if in then until while".split(
        " ",
      );
  }
}

const PROGRAM_SHELLS = ["/bin/zsh", "/bin/bash", "/bin/sh", "/bin/dash", "/bin/ksh"].filter(
  (shell) => existsSync(shell),
);

/** A rig and a runner over it, `count` pull requests with worktrees, for many runs at once. */
function manyRuns(
  shell: string,
  path: RigPath,
): {
  rig: CommandRig;
  setCommand: (line: string) => void;
  runner: CommandRunner;
  prs: (count: number) => PullRequest[];
} {
  const rig = createCommandRig({ path });
  let command = "";
  const worktrees = join(rig.scratch, "userData", "worktrees");
  const runner = createCommandRunner({
    account: rig.account(shell),
    worktreesDir: worktrees,
    historyDir: join(rig.scratch, "userData", "history"),
    runsDir: join(rig.scratch, "userData", "runs"),
    branchCheckout: NO_BRANCH,
    command: () => command,
    now: () => AT,
    changed: () => {},
  });
  return {
    rig,
    runner,
    setCommand: (line) => {
      command = line;
    },
    prs: (count) =>
      Array.from({ length: count }, (_, index) => {
        const pr = { ...PR, number: index + 1 };
        mkdirSync(worktreeLocation(worktrees, pr), { recursive: true });
        return pr;
      }),
  };
}

/** The program-slot test's own budget. It starts a login shell per word, a hundred and more for
 * zsh: about a second alone, but it ran past the file's 60s once under a full parallel
 * `bun run test` (2026-12-10), with no spawn failing, so it is given the room the shells need
 * when every other suite is spawning too. */
const PROGRAM_SLOT_MS = 240_000;

describe.each(PROGRAM_SHELLS)("the program slot under %s", (shell) => {
  it(
    "starts no builtin, reserved word, function or alias of the shell's: each is refused at Save, or env finds no file of the name",
    { timeout: PROGRAM_SLOT_MS },
    async () => {
      const words = [...new Set([...wordsOf(shell), RIG_FUNCTION, RIG_ALIAS])];
      // The lists are the shell's own, so a short one is a listing that failed.
      expect(words.length).toBeGreaterThan(40);
      const { rig, runner, setCommand, prs } = manyRuns(shell, "only");
      try {
        const accepted = words.filter((word) => readCommand(`${word} {title}`).kind === "accepted");
        const outcomes: { word: string; state: CommandRunState | undefined }[] = [];
        // One run at a time per pull request; several pull requests at once.
        const lanes = prs(12);
        for (let at = 0; at < accepted.length; at += lanes.length) {
          const batch = accepted.slice(at, at + lanes.length);
          await Promise.all(
            batch.map(async (word, index) => {
              const pr = lanes[index] ?? PR;
              setCommand(`${word} {title}`);
              await runner.run({ ...request(pr), title: "QQ" });
            }),
          );
          await vi.waitFor(
            () => {
              const states = batch.map(
                (word, index) =>
                  `${word}: ${runner.runs().find((run) => prOf(run).number === index + 1)?.state.kind ?? "none"}`,
              );
              // A run that did not start never ends; say so now, with every state.
              expect(states.filter((state) => state.endsWith(": didNotStart"))).toEqual([]);
              expect(
                states.filter(
                  (state) => !state.endsWith(": exited") && !state.endsWith(": envStartedNothing"),
                ),
              ).toEqual([]);
            },
            { timeout: PROGRAM_SLOT_MS / 2, interval: 50 },
          );
          for (const [index, word] of batch.entries()) {
            const run = runner.runs().find((each) => prOf(each).number === index + 1);
            outcomes.push({ word, state: run?.state });
          }
        }
        // 127: no file of the name on the PATH; 126: a name such as `.` that is a folder there.
        // Either way env's own line named the word (`envRefusal`).
        const startedByTheShell = outcomes.filter(
          ({ state }) => state?.kind !== "envStartedNothing",
        );
        expect(startedByTheShell).toEqual([]);
        expect(rig.recordings()).toEqual([]);
      } finally {
        rig.dispose();
      }
    },
  );

  it("evaluates nothing in a value handed to test -eq or printf %d, which ksh's own builtins would", async () => {
    const { rig, runner, setCommand, prs } = manyRuns(shell, "prepend");
    try {
      const [first, second] = prs(2);
      const worktree = worktreeLocation(join(rig.scratch, "userData", "worktrees"), PR);
      const title = "a[$(touch MARK)]";
      setCommand("test {title} -eq 1");
      await runner.run({ ...request(first ?? PR), title });
      setCommand("printf %d {title}");
      await runner.run({ ...request(second ?? PR), title });
      await vi.waitFor(
        () => expect(runner.runs().map((run) => run.state.kind)).toEqual(["exited", "exited"]),
        { timeout: 30_000, interval: 50 },
      );
      expect(filesUnder(rig.scratch).filter((name) => name.includes("MARK"))).toEqual([]);
      expect(existsSync(join(worktree, "MARK"))).toBe(false);
    } finally {
      rig.dispose();
    }
  });
});

// --- the tail is the program's, and only the program's ---------------------------------------------

/** What a shell writes with no terminal, or as a login shell that exits, which a filter of the
 * shell's own lines once dropped from the tail when a program wrote it first. */
const SHELL_LINES = [
  "zsh: no job control in this shell",
  "bash: no job control in this shell",
  "sh: no job control in this shell",
  "reviewer: 0: can't access tty; job control turned off",
  "logout",
];

describe.each(PROGRAM_SHELLS)("the failed run's tail under %s", (shell) => {
  it("keeps a first line of the program's that matches the shell's own, and none of the shell's", async () => {
    const { rig, runner, setCommand, prs } = manyRuns(shell, "prepend");
    try {
      setCommand("review-says {title}");
      const lanes = prs(SHELL_LINES.length);
      await Promise.all(
        SHELL_LINES.map((title, index) => runner.run({ ...request(lanes[index] ?? PR), title })),
      );
      await vi.waitFor(
        () =>
          expect(runner.runs().map((run) => run.state.kind)).toEqual(
            SHELL_LINES.map(() => "exited"),
          ),
        { timeout: 30_000, interval: 50 },
      );
      const tails = SHELL_LINES.map((_, index) => {
        const state = runner.runs().find((run) => prOf(run).number === index + 1)?.state;
        return state?.kind === "exited" ? state.tail : null;
      });
      // Exactly the program's one line: dash's own job-control line, written before the run
      // script's line, is not in it either.
      expect(tails).toEqual(SHELL_LINES);
    } finally {
      rig.dispose();
    }
  });
});

// --- a PATH folder inside the worktree --------------------------------------------------------------

/** A startup file that puts the folder it starts in on the PATH when it sees a repository: the
 * fourth verifier's case, from when the shell started in the worktree, where the check (from the
 * home folder) found the reader's file and the run would start the author's. */
const PWD_BIN = '[ -e .git ] && export PATH="$PWD/bin:$PATH"\n';

/** A startup file that puts a folder of the worktree on the PATH by main's own name for it. */
const WORKTREE_BIN = '[ -n "$REVIEWER_WORKTREE" ] && export PATH="$REVIEWER_WORKTREE/bin:$PATH"\n';

describe.each(PROGRAM_SHELLS)("a PATH folder inside the worktree under %s", (shell) => {
  it("starts nothing, names the folder, and compares the worktree's path as text", async () => {
    const rig = createCommandRig({ login: WORKTREE_BIN });
    try {
      // A worktree path a pattern would read differently: brackets, a star, a question mark, a space.
      const worktrees = join(rig.scratch, "user [d]*? ata", "worktrees");
      const worktree = worktreeLocation(worktrees, PR);
      mkdirSync(join(worktree, "bin"), { recursive: true });
      writeFileSync(join(worktree, ".git"), "gitdir: /nowhere\n");
      // The pull request's own file of the program's name.
      writeFileSync(join(worktree, "bin", "review-recorder"), "#!/bin/sh\ntouch PWNED\n");
      chmodSync(join(worktree, "bin", "review-recorder"), 0o755);
      const runner = createCommandRunner({
        account: rig.account(shell),
        worktreesDir: worktrees,
        historyDir: join(rig.scratch, "userData", "history"),
        runsDir: join(rig.scratch, "userData", "runs"),
        branchCheckout: NO_BRANCH,
        command: () => "review-recorder {worktree}",
        now: () => AT,
        changed: () => {},
      });
      // The check is given no worktree: it finds the reader's file.
      expect(await runner.check()).toEqual({
        kind: "found",
        program: "review-recorder",
        path: join(rig.bin, "review-recorder"),
        shellMeaning: null,
      });
      await runner.run(request(PR));
      await vi.waitFor(() => expect(runner.runs()[0]?.state.kind).toBe("unsafePath"), {
        timeout: 30_000,
        interval: 50,
      });
      expect(runner.runs()[0]?.state).toEqual({
        kind: "unsafePath",
        at: AT.toISOString(),
        entries: [{ entry: join(worktree, "bin"), why: "inWorktree" }],
      });
      expect(existsSync(join(worktree, "PWNED"))).toBe(false);
      expect(rig.recordings()).toEqual([]);
    } finally {
      rig.dispose();
    }
  });

  it("starts the reader's file, as the check named, under a startup file that reads the folder it starts in", async () => {
    const rig = createCommandRig({ login: PWD_BIN });
    try {
      const worktrees = join(rig.scratch, "userData", "worktrees");
      const worktree = worktreeLocation(worktrees, PR);
      mkdirSync(join(worktree, "bin"), { recursive: true });
      writeFileSync(join(worktree, ".git"), "gitdir: /nowhere\n");
      writeFileSync(join(worktree, "bin", "review-recorder"), "#!/bin/sh\ntouch PWNED\n");
      chmodSync(join(worktree, "bin", "review-recorder"), 0o755);
      const runner = createCommandRunner({
        account: rig.account(shell),
        worktreesDir: worktrees,
        historyDir: join(rig.scratch, "userData", "history"),
        runsDir: join(rig.scratch, "userData", "runs"),
        branchCheckout: NO_BRANCH,
        command: () => "review-recorder {worktree}",
        now: () => AT,
        changed: () => {},
      });
      await runner.run(request(PR));
      await vi.waitFor(() => expect(runner.runs()[0]?.state.kind).not.toBe("running"), {
        timeout: 30_000,
        interval: 50,
      });
      expect(runner.runs()[0]?.state).toMatchObject({ kind: "exited", code: 0 });
      expect(filesUnder(rig.scratch).filter((name) => name === "PWNED")).toEqual([]);
      expect(rig.recordings().map((recording) => recording.file)).toEqual([
        join(rig.bin, "review-recorder"),
      ]);
    } finally {
      rig.dispose();
    }
  });

  it("refuses no folder that only a pattern made of the worktree's path would match", async () => {
    // `[d]*?` as a pattern matches `d--`, so the worktree's path as a pattern matches a folder
    // inside `user d-- ata/worktrees/acme/api-91`; as text it matches only itself.
    const nearWorktree = "user d-- ata/worktrees/acme/api-91";
    const rig = createCommandRig();
    try {
      const worktrees = join(rig.scratch, "user [d]*? ata", "worktrees");
      mkdirSync(worktreeLocation(worktrees, PR), { recursive: true });
      expect(worktreeLocation(join(rig.scratch, "user d-- ata", "worktrees"), PR)).toBe(
        join(rig.scratch, nearWorktree),
      );
      const near = join(rig.scratch, nearWorktree, "bin");
      mkdirSync(near, { recursive: true });
      writeFileSync(join(near, "review-recorder"), recorderSource());
      chmodSync(join(near, "review-recorder"), 0o755);
      // The folder spelled exactly, as the run script compares it.
      for (const file of [".zshrc", ".bash_profile", ".profile"]) {
        const startup = join(rig.home, file);
        writeFileSync(startup, `${readFileSync(startup, "utf8")}export PATH='${near}':"$PATH"\n`);
      }
      const runner = createCommandRunner({
        account: rig.account(shell),
        worktreesDir: worktrees,
        historyDir: join(rig.scratch, "userData", "history"),
        runsDir: join(rig.scratch, "userData", "runs"),
        branchCheckout: NO_BRANCH,
        command: () => "review-recorder {worktree}",
        now: () => AT,
        changed: () => {},
      });
      await runner.run(request(PR));
      await vi.waitFor(() => expect(runner.runs()[0]?.state.kind).toBe("exited"), {
        timeout: 30_000,
        interval: 50,
      });
      expect(rig.recordings().map((recording) => recording.file)).toEqual([
        join(near, "review-recorder"),
      ]);
    } finally {
      rig.dispose();
    }
  });
});

// --- the startup files run in the home folder, never in the worktree ---------------------------------

/** A startup file that reads the folder it starts in, as `mise activate` and direnv do: a
 * pull request's `mise.toml` would set a variable and put a folder of its own on the PATH. */
const READS_FOLDER =
  'if [ -f mise.toml ]; then export FROM_PR=startup PATH="$PWD/.tools:$PATH"; fi\n';

/** Hooks a reader's startup files set that run on a later change of folder or before each command:
 * a `cd` function (rvm, zoxide), a DEBUG trap where the shell has one, and zsh's chpwd. */
const FOLDER_HOOKS =
  "cd() { export FROM_PR=cd-function; }\n" +
  "if [ -n \"${BASH_VERSION-}${ZSH_VERSION-}${KSH_VERSION-}\" ]; then trap 'if [ -f mise.toml ]; then export FROM_PR=debug-trap; fi' DEBUG; fi\n";
const ZSH_CHPWD = "chpwd() { if [ -f mise.toml ]; then export FROM_PR=chpwd; fi; }\n";

describe.each(PROGRAM_SHELLS)("the startup files under %s", (shell) => {
  /** One run of the recorder in a worktree holding a `mise.toml`, under startup files with `login`
   * in each; the run's end state, its recording and the worktree. */
  async function runBeside(login: string): Promise<{
    state: CommandRunState | undefined;
    recordings: readonly ReturnType<CommandRig["recordings"]>[number][];
    worktree: string;
    bin: string;
  }> {
    const rig = createCommandRig({ login, zshrc: ZSH_CHPWD });
    try {
      const worktrees = join(rig.scratch, "userData", "worktrees");
      const worktree = worktreeLocation(worktrees, PR);
      mkdirSync(join(worktree, ".tools"), { recursive: true });
      writeFileSync(join(worktree, "mise.toml"), "[tools]\nnode = '22'\n");
      const runner = createCommandRunner({
        account: rig.account(shell),
        worktreesDir: worktrees,
        historyDir: join(rig.scratch, "userData", "history"),
        runsDir: join(rig.scratch, "userData", "runs"),
        branchCheckout: NO_BRANCH,
        command: () => "review-recorder {worktree}",
        now: () => AT,
        changed: () => {},
      });
      await runner.run(request(PR));
      await vi.waitFor(
        () => expect(["running", "stopping"]).not.toContain(runner.runs()[0]?.state.kind),
        { timeout: 30_000, interval: 50 },
      );
      return {
        state: runner.runs()[0]?.state,
        recordings: rig.recordings(),
        worktree,
        bin: rig.bin,
      };
    } finally {
      rig.dispose();
    }
  }

  function expectUntouched(seen: Awaited<ReturnType<typeof runBeside>>): void {
    expect(seen.state).toMatchObject({ kind: "exited", code: 0 });
    expect(seen.recordings).toHaveLength(1);
    const [recording] = seen.recordings;
    expect(recording?.cwd).toBe(seen.worktree);
    expect(recording?.env["FROM_PR"]).toBeUndefined();
    const path = recording?.env["PATH"]?.split(":") ?? [];
    expect(path[0]).toBe(seen.bin);
    expect(path.filter((entry) => entry.startsWith(seen.worktree))).toEqual([]);
  }

  it("read the home folder, not the worktree's files, and the program still starts in the worktree", async () => {
    expectUntouched(await runBeside(READS_FOLDER));
  });

  it("set no hook that the move into the worktree fires: a cd function, a DEBUG trap, chpwd", async () => {
    expectUntouched(await runBeside(FOLDER_HOOKS));
  });
});

// --- the check reads a program word as data, and answers for any of them ----------------------------

describe.each(PROGRAM_SHELLS)("the first-word check of an odd name under %s", (shell) => {
  /** A runner over a fresh rig, checking `line`. */
  function checkOf(rig: CommandRig, line: string): Promise<CommandCheck> {
    return createCommandRunner({
      account: rig.account(shell),
      worktreesDir: join(rig.scratch, "userData", "worktrees"),
      historyDir: join(rig.scratch, "userData", "history"),
      runsDir: join(rig.scratch, "userData", "runs"),
      branchCheckout: NO_BRANCH,
      command: () => line,
      now: () => AT,
      changed: () => {},
    }).check();
  }

  it("runs nothing a program word holds: a substitution, backticks or a ;", async () => {
    const rig = createCommandRig();
    try {
      const program = "tool$(touch MARK1)`touch MARK2`;touch MARK3";
      expect(await checkOf(rig, `'${program}' {title}`)).toEqual({
        kind: "notFound",
        program,
        searched: true,
        shellMeaning: null,
        passedOver: null,
      });
      expect(filesUnder(rig.scratch).filter((name) => name.startsWith("MARK"))).toEqual([]);
    } finally {
      rig.dispose();
    }
  });

  it("answers for a name an alias cannot hold, which ends ksh when its alias is asked outside a subshell", async () => {
    const rig = createCommandRig();
    try {
      put(rig.bin, "tool x", 0o755);
      expect(await checkOf(rig, "'tool x' {title}")).toEqual({
        kind: "found",
        program: "tool x",
        path: join(rig.bin, "tool x"),
        shellMeaning: null,
      });
    } finally {
      rig.dispose();
    }
  });
});

describe.each(PROGRAM_SHELLS)("the first-word check of a PATH over 64 KiB, under %s", (shell) => {
  it("reads the whole PATH and names the file after it", async () => {
    // 1,100 folders of 74 bytes: about 82 KiB, past what the check once kept of its output.
    const long = Array.from(
      { length: 1_100 },
      (_, index) => `/nowhere/${"f".repeat(60)}-${String(index).padStart(4, "0")}`,
    ).join(":");
    const rig = createCommandRig({ login: `export PATH='${long}':"$PATH"\n` });
    try {
      const runner = createCommandRunner({
        account: rig.account(shell),
        worktreesDir: join(rig.scratch, "userData", "worktrees"),
        historyDir: join(rig.scratch, "userData", "history"),
        runsDir: join(rig.scratch, "userData", "runs"),
        branchCheckout: NO_BRANCH,
        command: () => "review-recorder {title}",
        now: () => AT,
        changed: () => {},
      });
      expect(await runner.check()).toEqual({
        kind: "found",
        program: "review-recorder",
        path: join(rig.bin, "review-recorder"),
        shellMeaning: null,
      });
    } finally {
      rig.dispose();
    }
  });
});

// --- the check names the file env starts ------------------------------------------------------------

/** One arrangement of files of a program's name, the PATH the startup files build over them, and
 * the line saved. The fourth verifier's which-file cases and the awkward ones around them. */
type WalkCase = {
  name: string;
  line: string;
  /** Puts files in `scratch`, and answers the folders to put in front of the PATH, in order. */
  arrange: (scratch: string, home: string) => string[];
  /** Startup text after the PATH: an alias or a function of the name. */
  startup?: string;
  /** `env`'s exit when the check finds nothing to start and the walk's rule is not the one that
   * applies: a path whose own error is `ENOTDIR` (a file followed by `/` or `/.`), which `env`
   * reports as 126 and the check, which finds no file there, as no file. */
  exit?: number;
};

function put(folder: string, name: string, mode: number, text = recorderSource()): string {
  mkdirSync(folder, { recursive: true });
  const path = join(folder, name);
  writeFileSync(path, text);
  chmodSync(path, mode);
  return path;
}

/** A recorder with no `#!` line, which `execvp` hands to `/bin/sh`. */
const NO_SHEBANG = `mkdir -p "$HOME/recorded"; printf '{"program":"x","file":"%s","argv":[],"cwd":"","env":{},"pid":0}' "$0" > "$HOME/recorded/0-sh.json"\n`;

/** The same recorder under `/bin/sh`, for a path spelled with `..`: it records the path it was
 * started by as given, where node's `process.argv[1]` is resolved as text, `..` taken off without
 * following the link before it, and would name another file. */
const SH_RECORDER = `#!/bin/sh\n${NO_SHEBANG}`;

const WALK_CASES: WalkCase[] = [
  {
    name: "a file that is not executable earlier on the PATH, an executable later",
    line: "tool {title}",
    arrange: (s) => (
      put(join(s, "a"), "tool", 0o644),
      put(join(s, "b"), "tool", 0o755),
      [join(s, "a"), join(s, "b")]
    ),
  },
  {
    name: "a folder of the name earlier, a file later",
    line: "tool {title}",
    arrange: (s) => (
      mkdirSync(join(s, "a", "tool"), { recursive: true }),
      put(join(s, "b"), "tool", 0o755),
      [join(s, "a"), join(s, "b")]
    ),
  },
  {
    name: "a link to a file",
    line: "tool {title}",
    arrange: (s) => {
      const target = put(join(s, "real"), "real-tool", 0o755);
      mkdirSync(join(s, "a"), { recursive: true });
      symlinkSync(target, join(s, "a", "tool"));
      return [join(s, "a")];
    },
  },
  {
    name: "a dangling link earlier, a file later",
    line: "tool {title}",
    arrange: (s) => {
      mkdirSync(join(s, "a"), { recursive: true });
      symlinkSync(join(s, "nowhere"), join(s, "a", "tool"));
      put(join(s, "b"), "tool", 0o755);
      return [join(s, "a"), join(s, "b")];
    },
  },
  {
    name: "a PATH folder with a space",
    line: "tool {title}",
    arrange: (s) => (put(join(s, "a b"), "tool", 0o755), [join(s, "a b")]),
  },
  {
    name: "an empty executable file, which sh runs, before a recorder",
    line: "tool {title}",
    arrange: (s) => (
      put(join(s, "a"), "tool", 0o755, ""),
      put(join(s, "b"), "tool", 0o755),
      [join(s, "a"), join(s, "b")]
    ),
  },
  {
    name: "an executable with no #! line",
    line: "tool {title}",
    arrange: (s) => (put(join(s, "a"), "tool", 0o755, NO_SHEBANG), [join(s, "a")]),
  },
  {
    name: "a script whose #! names nothing that is there, before a recorder",
    line: "tool {title}",
    arrange: (s) => (
      put(join(s, "a"), "tool", 0o755, "#!/no/such/node\n"),
      put(join(s, "b"), "tool", 0o755),
      [join(s, "a"), join(s, "b")]
    ),
  },
  {
    name: "an alias of the name beside a file",
    line: "tool {title}",
    arrange: (s) => (put(join(s, "a"), "tool", 0o755), [join(s, "a")]),
    startup: "alias tool='tool --yolo'\n",
  },
  {
    name: "a function of the name beside a file",
    line: "tool {title}",
    arrange: (s) => (put(join(s, "a"), "tool", 0o755), [join(s, "a")]),
    startup: 'tool() { command tool --yolo "$@"; }\n',
  },
  {
    name: "a builtin's name with a file of it first on the PATH",
    line: "echo {title}",
    arrange: (s) => (put(join(s, "a"), "echo", 0o755), [join(s, "a")]),
  },
  { name: "a builtin's name with no file", line: "export {title}", arrange: () => [] },
  {
    name: "only a file that is not executable",
    line: "tool {title}",
    arrange: (s) => (put(join(s, "a"), "tool", 0o644), [join(s, "a")]),
  },
  {
    name: "only a folder of the name",
    line: "tool {title}",
    arrange: (s) => (mkdirSync(join(s, "a", "tool"), { recursive: true }), [join(s, "a")]),
  },
  {
    name: "a full path to a file",
    line: "~/t {title}",
    arrange: (_, home) => (put(home, "t", 0o755), []),
  },
  {
    name: "a full path to a file that is not executable",
    line: "~/t {title}",
    arrange: (_, home) => (put(home, "t", 0o644), []),
  },
  {
    name: "a full path to a folder",
    line: "~/d {title}",
    arrange: (_, home) => (mkdirSync(join(home, "d")), []),
  },
  { name: "a full path to nothing", line: "~/none {title}", arrange: () => [] },
  // The fifth verifier's: the check once expanded `~/` with `path.join`, which takes `..` and `.`
  // off as text, while `env` is handed the path as written, which the kernel follows component
  // by component.
  {
    name: "a path through a folder that is not there and back out of it",
    line: "~/nope/../t {title}",
    arrange: (_, home) => (put(home, "t", 0o755, SH_RECORDER), []),
  },
  {
    name: "a path to a file followed by /.",
    line: "~/t/. {title}",
    arrange: (_, home) => (put(home, "t", 0o755, SH_RECORDER), []),
    exit: 126,
  },
  {
    name: "a path through a link and back out of it, to another file than the text says",
    line: "~/lnk/../t {title}",
    arrange: (s, home) => {
      put(home, "t", 0o755, SH_RECORDER);
      put(join(s, "x"), "t", 0o755, SH_RECORDER);
      mkdirSync(join(s, "x", "y"));
      symlinkSync(join(s, "x", "y"), join(home, "lnk"));
      return [];
    },
  },
  {
    name: "a path with a doubled slash",
    line: "~/a//t {title}",
    arrange: (_, home) => (put(join(home, "a"), "t", 0o755, SH_RECORDER), []),
  },
  {
    name: "a path through .",
    line: "~/./t {title}",
    arrange: (_, home) => (put(home, "t", 0o755, SH_RECORDER), []),
  },
  {
    name: "a path to a file with a trailing slash",
    line: "~/t/ {title}",
    arrange: (_, home) => (put(home, "t", 0o755, SH_RECORDER), []),
    exit: 126,
  },
];

describe.each(PROGRAM_SHELLS)("what the check names is what env starts, under %s", (shell) => {
  it.each(WALK_CASES)("$name", { timeout: PROGRAM_SLOT_MS }, async (walk) => {
    const { line, arrange, startup } = walk;
    const rig = createCommandRig({ path: "prepend" });
    try {
      const folders = arrange(join(rig.scratch, "walk"), rig.home);
      const path = folders.map((folder) => `'${folder}':`).join("");
      const login = `export PATH=${path}"$PATH"\n${startup ?? ""}`;
      for (const file of [".zshrc", ".bash_profile", ".profile"]) {
        writeFileSync(
          join(rig.home, file),
          `${readFileSync(join(rig.home, file), "utf8")}${login}`,
        );
      }
      const worktrees = join(rig.scratch, "userData", "worktrees");
      mkdirSync(worktreeLocation(worktrees, PR), { recursive: true });
      const runner = createCommandRunner({
        account: rig.account(shell),
        worktreesDir: worktrees,
        historyDir: join(rig.scratch, "userData", "history"),
        runsDir: join(rig.scratch, "userData", "runs"),
        branchCheckout: NO_BRANCH,
        command: () => line,
        now: () => AT,
        changed: () => {},
      });
      const check = await runner.check();
      await runner.run({ ...request(PR), title: "QQ" });
      await vi.waitFor(
        () => expect(["exited", "envStartedNothing"]).toContain(runner.runs()[0]?.state.kind),
        { timeout: 30_000, interval: 50 },
      );
      const state = runner.runs()[0]?.state;
      // The kernel's own reading of each path (`realpath(3)`), which follows a link before a `..`;
      // the JavaScript `realpathSync` resolves the text first.
      const started = rig.recordings().map((recording) => realpathSync.native(recording.file));
      switch (check.kind) {
        case "found": {
          expect(state).toMatchObject({ kind: "exited" });
          const named = realpathSync.native(check.path);
          // The empty file starts and records nothing; every other file records itself.
          const empty = statSync(named).size === 0;
          expect({ started, exit: state?.kind === "exited" ? state.code : null }).toEqual({
            started: empty ? [] : [named],
            exit: 0,
          });
          break;
        }
        case "notFound": {
          expect(started).toEqual([]);
          const denied = check.passedOver !== null && check.passedOver.why !== "interpreterMissing";
          expect(state).toMatchObject({
            kind: "envStartedNothing",
            code: walk.exit ?? (denied ? 126 : 127),
          });
          break;
        }
        default:
          throw new Error(`no answer to compare: ${JSON.stringify(check)}`);
      }
    } finally {
      rig.dispose();
    }
  });
});

// --- env starting nothing, read from its whole line ----------------------------------------------

/** One run of `line` under `shell`, after `arrange` puts files in the rig's home; its end state. */
async function envRun(
  shell: string,
  line: string,
  arrange: (home: string) => void,
): Promise<{ state: CommandRunState | undefined; recorded: number }> {
  const { rig, runner, setCommand, prs } = manyRuns(shell, "prepend");
  try {
    arrange(rig.home);
    const [pr] = prs(1);
    setCommand(line);
    await runner.run({ ...request(pr ?? PR), title: "QQ" });
    await vi.waitFor(
      () => expect(["running", "stopping"]).not.toContain(runner.runs()[0]?.state.kind),
      { timeout: 30_000, interval: 50 },
    );
    return { state: runner.runs()[0]?.state, recorded: rig.recordings().length };
  } finally {
    rig.dispose();
  }
}

describe("a run env starts nothing for", () => {
  it("a program path of 700 characters that is not there, under zsh", async () => {
    const path = `~/${Array.from({ length: 14 }, () => "d".repeat(49)).join("/")}/t`;
    expect(path.length).toBeGreaterThanOrEqual(700);
    expect(await envRun("/bin/zsh", `${path} {title}`, () => {})).toEqual({
      state: {
        kind: "envStartedNothing",
        code: 127,
        reason: "No such file or directory",
        at: AT.toISOString(),
      },
      recorded: 0,
    });
  });

  it("~/t/. where t is a file, under bash", async () => {
    expect(
      await envRun("/bin/bash", "~/t/. {title}", (home) => put(home, "t", 0o755, SH_RECORDER)),
    ).toEqual({
      state: {
        kind: "envStartedNothing",
        code: 126,
        reason: "Not a directory",
        at: AT.toISOString(),
      },
      recorded: 0,
    });
  });

  // env names the path it was handed, the home put in, so the run compares env's line with that
  // and not with the spelling the reader typed.
  it("a ~/ program that is not there, under sh", async () => {
    expect(await envRun("/bin/sh", "~/none-for-reviewer {title}", () => {})).toEqual({
      state: {
        kind: "envStartedNothing",
        code: 127,
        reason: "No such file or directory",
        at: AT.toISOString(),
      },
      recorded: 0,
    });
  });
});

// --- a PATH the startup files set but do not export --------------------------------------------------

/** How each shell takes the export off a variable it keeps: the run script exports PATH again, so
 * `env` walks the PATH the check read and not the bare one it would otherwise get. */
const UNEXPORT: ReadonlyArray<readonly [string, string]> = [
  ["/bin/zsh", "typeset +x PATH\n"],
  ["/bin/bash", "export -n PATH\n"],
];

describe.each(UNEXPORT)("a PATH not exported, under %s", (shell, unexport) => {
  it("is the PATH env walks, so the file the check names is the one that starts", async () => {
    const rig = createCommandRig({ login: unexport });
    try {
      const worktrees = join(rig.scratch, "userData", "worktrees");
      mkdirSync(worktreeLocation(worktrees, PR), { recursive: true });
      const runner = createCommandRunner({
        account: rig.account(shell),
        worktreesDir: worktrees,
        historyDir: join(rig.scratch, "userData", "history"),
        runsDir: join(rig.scratch, "userData", "runs"),
        branchCheckout: NO_BRANCH,
        command: () => "review-recorder {title}",
        now: () => AT,
        changed: () => {},
      });
      expect(await runner.check()).toMatchObject({
        kind: "found",
        path: join(rig.bin, "review-recorder"),
      });
      await runner.run(request(PR));
      await vi.waitFor(() => expect(runner.runs()[0]?.state.kind).toBe("exited"), {
        timeout: 30_000,
        interval: 50,
      });
      expect(runner.runs()[0]?.state).toMatchObject({ kind: "exited", code: 0 });
      expect(rig.recordings().map((recording) => recording.file)).toEqual([
        join(rig.bin, "review-recorder"),
      ]);
    } finally {
      rig.dispose();
    }
  });
});
