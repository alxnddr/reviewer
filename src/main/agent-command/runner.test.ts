import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COMMAND_VALUES, variableOf } from "../../shared/agent-command";
import { type CommandRun, type CommandTarget } from "../../shared/agent-command-ipc";
import type { PullRequest } from "../../shared/pull-request";
import { branchLocation } from "../local-branches/locations";
import { historyLocation } from "../pull-request/history";
import { worktreeLocation } from "../pull-request/worktrees";
import {
  alive,
  AT,
  BASE,
  createCommandRig,
  FAILS_STDERR,
  filesUnder,
  HEAD,
  NO_BRANCH,
  PR,
  prOf,
  prTarget,
  request,
  TITLE,
  LINGER_MS,
  RIG_ALIAS,
  RIG_FUNCTION,
  type CommandRig,
} from "./fixture";
import type { ExecAnswer } from "./program-lookup";
import { checkFrom, checkOutputOf } from "./exec-answer";
import { envRefusal, tailOf, unsafePathEntries } from "./run-output";
import {
  CHECK_TIMEOUT_MS,
  createCommandRunner,
  outputStart,
  refusedPath,
  type CommandRunner,
  type CommandRunnerDeps,
} from "./runner";
import { PROGRAM_STARTS_LINE, UNSAFE_PATH_LINE } from "./shell";

vi.setConfig({ testTimeout: 60_000 });

const OTHER: PullRequest = { host: "github.com", owner: "acme", repo: "web", number: 7 };
const SINCE = "9a0b".padEnd(40, "0");
const GRACE_MS = 300;
const MARKERS = ["T1", "T2", "B1", "B2", "$(touch"];
const SHELLS = ["/bin/zsh", "/bin/bash"] as const;

describe("tailOf", () => {
  it("keeps the last five lines that hold something, scrubbed", () => {
    expect(tailOf("one\n\ntwo\nthree\n  \nfour\nfive\nsix\n")).toBe("two\nthree\nfour\nfive\nsix");
    expect(tailOf("\u001B[31mred\u001B[0m\r\nok\u202E\n")).toBe("[31mred[0m\nok");
  });

  it("keeps the end of a long tail, 600 characters at most, and answers null for nothing", () => {
    expect(tailOf(`${"a".repeat(700)}\nlast`)).toBe(`${"a".repeat(595)}\nlast`);
    expect(tailOf("\n \n")).toBeNull();
  });
});

describe("envRefusal", () => {
  const HOME_PATH = "/Users/reader";

  it("reads env's line whole when the program is longer than the tail keeps", () => {
    const program = `${HOME_PATH}/${Array.from({ length: 12 }, () => "d".repeat(50)).join("/")}/t`;
    const stderr = `env: ${program}: No such file or directory\n`;
    expect(program.length).toBeGreaterThan(600);
    expect(tailOf(stderr)?.startsWith("env: ")).toBe(false);
    expect(envRefusal(stderr, program)).toBe("No such file or directory");
  });

  it("keeps env's reason, whatever it is", () => {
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
    expect(
      await checkFrom(
        { program: "rv", expanded: "rv" },
        { path: "/a:/b", shellMeaning: "alias" },
        answer,
      ),
    ).toEqual({
      kind: "found",
      program: "rv",
      path: "/b/rv",
      shellMeaning: "alias",
    });
    expect(
      await checkFrom(
        { program: "rv", expanded: "rv" },
        { path: "/a", shellMeaning: "shell" },
        answer,
      ),
    ).toEqual({
      kind: "notFound",
      program: "rv",
      searched: true,
      shellMeaning: "shell",
      passedOver: { path: "/a/rv", why: "notExecutable" },
    });
    expect(
      await checkFrom(
        { program: "~/rv", expanded: "/h/rv" },
        { path: "/a", shellMeaning: "alias" },
        answer,
      ),
    ).toEqual({
      kind: "notFound",
      program: "~/rv",
      searched: false,
      shellMeaning: null,
      passedOver: null,
    });
  });

  it("answers that env looks up no name for ~ alone, which is the home's path", async () => {
    const answer = table({ "/h": { kind: "cannotStart", why: "folder" } });
    expect(
      await checkFrom(
        { program: "~", expanded: "/h" },
        { path: "/a", shellMeaning: "shell" },
        answer,
      ),
    ).toEqual({
      kind: "notFound",
      program: "~",
      searched: false,
      shellMeaning: null,
      passedOver: { path: "/h", why: "folder" },
    });
  });

  it("answers an unsafe PATH before any walk", async () => {
    expect(
      await checkFrom(
        { program: "rv", expanded: "rv" },
        { path: "/usr/bin:.::bin", shellMeaning: null },
        table({}),
      ),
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
  let changes: { count: number };
  let runner: CommandRunner;
  const started: number[] = [];

  const dirs = (): { worktrees: string; history: string; runs: string } => ({
    worktrees: join(rig.scratch, "userData", "worktrees"),
    history: join(rig.scratch, "userData", "history"),
    runs: join(rig.scratch, "userData", "runs"),
  });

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
    vi.stubEnv("RVW_TEST_SENTINEL", "from-the-test-process");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    runner.stopChecks();
    for (const pid of started.splice(0)) {
      if (alive(pid)) {
        process.kill(pid, "SIGKILL");
      }
    }
    rig.dispose();
  });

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
    expect(recording.env["RVW_TEST_SENTINEL"]).toBeUndefined();
    expect(process.env["RVW_TEST_SENTINEL"]).toBe("from-the-test-process");
    expect(recording.env["ZDOTDIR"]).toBeUndefined();
    expect(recording.env["HOME"]).toBe(rig.home);
    expect(recording.env["RIG_STARTUP"]).toBe("scratch");
    expect(recording.env["PATH"]?.split(":")[0]).toBe(rig.bin);
    expect(recording.env["TERM"]).toBeUndefined();
    expect(filesUnder(rig.scratch).filter((name) => MARKERS.some((m) => name.includes(m)))).toEqual(
      [],
    );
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
