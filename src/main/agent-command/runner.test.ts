import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COMMAND_VALUES, readCommand, variableOf } from "../../shared/agent-command";
import type {
  CommandRun,
  CommandRunRequest,
  CommandRunState,
} from "../../shared/agent-command-ipc";
import type { PullRequest } from "../../shared/pull-request";
import { historyLocation } from "../pull-request/history";
import { worktreeLocation } from "../pull-request/worktrees";
import {
  createCommandRig,
  FAILS_STDERR,
  LINGER_MS,
  RIG_ALIAS,
  RIG_FUNCTION,
  type CommandRig,
  type RigPath,
} from "./fixture";
import { checkAnswer, createCommandRunner, tailOf, type CommandRunner } from "./runner";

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

function request(pr: PullRequest): ReviewRequest {
  return {
    kind: "review",
    pullRequest: pr,
    base: BASE,
    head: HEAD,
    title: TITLE,
    author: "lee",
    prompt: "Review the pull request https://github.com/acme/api/pull/91, carefully.\n",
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
    expect(tailOf("one\n\ntwo\nthree\n  \nfour\nfive\nsix\n", "zsh", true)).toBe(
      "two\nthree\nfour\nfive\nsix",
    );
    expect(tailOf("\u001B[31mred\u001B[0m\r\nok‮\n", "zsh", true)).toBe("[31mred[0m\nok");
  });

  it("keeps the end of a long tail, 600 characters at most", () => {
    const tail = tailOf(`${"a".repeat(700)}\nlast`, "zsh", true);
    expect(tail).toBe(`${"a".repeat(595)}\nlast`);
  });

  it("drops the logout bash writes on an explicit exit, and answers null for nothing", () => {
    expect(tailOf("herdr: no server\nlogout\n", "bash", true)).toBe("herdr: no server");
    expect(tailOf("logout\n", "bash", true)).toBeNull();
    expect(tailOf("\n \n", "zsh", true)).toBeNull();
  });

  it("drops the line a shell writes first with no terminal, as measured, and nothing else", () => {
    // bash and sh name themselves; dash puts the run's $0 in front. zsh and ksh write none.
    expect(tailOf("bash: no job control in this shell\nherdr: no server\n", "bash", true)).toBe(
      "herdr: no server",
    );
    expect(tailOf("sh: no job control in this shell\n", "sh", true)).toBeNull();
    expect(
      tailOf("reviewer: 0: can't access tty; job control turned off\nx: failed\n", "dash", true),
    ).toBe("x: failed");
    // Only as the file's first line: a program that writes it later wrote it.
    expect(tailOf("x\nbash: no job control in this shell\n", "bash", true)).toBe(
      "x\nbash: no job control in this shell",
    );
    expect(tailOf("bash: no job control in this shell\n", "bash", false)).toBe(
      "bash: no job control in this shell",
    );
    // Another shell's name is not this shell's line.
    expect(tailOf("bash: no job control in this shell\n", "zsh", true)).toBe(
      "bash: no job control in this shell",
    );
  });
});

describe("checkAnswer", () => {
  it("reads the check script's exit and the text between its two NULs", () => {
    expect(checkAnswer("rv", 0, "welcome from .zshrc\n\u0000/opt/bin/rv\u0000")).toEqual({
      kind: "found",
      program: "rv",
      path: "/opt/bin/rv",
    });
    // Not yet: the path has not arrived.
    expect(checkAnswer("rv", 0, "\u0000/opt/bi")).toBeNull();
    expect(checkAnswer("rv", 5, "\u0000/usr/bin:.::bin:/bin\u0000")).toEqual({
      kind: "unsafePath",
      program: "rv",
      entries: [".", "", "bin"],
    });
    expect(checkAnswer("rv", 3, "")).toEqual({ kind: "alias", program: "rv" });
    expect(checkAnswer("rv", 6, "")).toEqual({ kind: "shell", program: "rv" });
    expect(checkAnswer("rv", 4, "")).toEqual({ kind: "notFound", program: "rv" });
    expect(checkAnswer("rv", 1, "")).toEqual({ kind: "notFound", program: "rv" });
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

  const makeRunner = (overrides: { shell?: string; runsDir?: string } = {}): CommandRunner => {
    const counted = changes;
    return createCommandRunner({
      account: rig.account(overrides.shell ?? shell),
      worktreesDir: dirs().worktrees,
      historyDir: dirs().history,
      runsDir: overrides.runsDir ?? dirs().runs,
      command: () => command,
      now: () => AT,
      changed: () => {
        counted.count += 1;
      },
      killGraceMs: GRACE_MS,
      checkTimeoutMs: GRACE_MS,
    });
  };

  const worktreeFor = (pr: PullRequest): string => {
    const path = worktreeLocation(dirs().worktrees, pr);
    mkdirSync(path, { recursive: true });
    return path;
  };

  const runOf = (pr: PullRequest): CommandRun | undefined =>
    runner.runs().find((run) => run.pullRequest.repo === pr.repo);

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
        pullRequest: PR,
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

  it("reports 127 for a program env cannot find, with env's words and none of the shell's", async () => {
    worktreeFor(PR);
    command = "no-such-tool-for-reviewer {worktree} {prompt_file}";
    await runner.run(request(PR));
    const run = await ended(PR);
    expect(run.state).toEqual({
      kind: "exited",
      code: 127,
      at: AT.toISOString(),
      tail: "env: no-such-tool-for-reviewer: No such file or directory",
    });
  });

  it("starts neither the alias nor the function a terminal would run", async () => {
    worktreeFor(PR);
    for (const name of [RIG_ALIAS, RIG_FUNCTION]) {
      command = `${name} {worktree}`;
      await runner.run(request(PR));
      const run = await ended(PR);
      expect(run.state).toEqual({
        kind: "exited",
        code: 127,
        at: AT.toISOString(),
        tail: `env: ${name}: No such file or directory`,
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
    expect(run.state).toEqual({ kind: "unsafePath", at: AT.toISOString() });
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
    expect(runner.stop(PR)).toEqual({ ok: true });
    expect(runOf(PR)?.state).toEqual({ kind: "stopping" });
    const run = await ended(PR);
    expect(run.state).toEqual({
      kind: "signalled",
      signal: "SIGKILL",
      byReader: true,
      at: AT.toISOString(),
    });
    expect(alive(recording.pid)).toBe(false);
    expect(runner.stop(PR)).toEqual({ ok: false, code: "notRunning" });
  });

  it("runs two pull requests at once", async () => {
    worktreeFor(PR);
    worktreeFor(OTHER);
    command = "review-stubborn {worktree} {prompt_file}";
    expect((await runner.run(request(PR))).ok).toBe(true);
    expect((await runner.run(request(OTHER))).ok).toBe(true);
    expect(runner.runs().map((run) => [run.pullRequest.repo, run.state.kind])).toEqual([
      ["api", "running"],
      ["web", "running"],
    ]);
    await vi.waitFor(() => expect(rig.recordings()).toHaveLength(2), { timeout: 30_000 });
    started.push(...rig.recordings().map((recording) => recording.pid));
    runner.stop(PR);
    runner.stop(OTHER);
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
        pullRequest: PR,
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
      });
      command = "no-such-tool-for-reviewer {worktree}";
      expect(await runner.check()).toEqual({
        kind: "notFound",
        program: "no-such-tool-for-reviewer",
      });
    });

    it("reads ~/ as the home, and keeps the reader's spelling", async () => {
      command = "~/bin/rvw-tilde {worktree}";
      expect(await runner.check()).toEqual({ kind: "notFound", program: "~/bin/rvw-tilde" });
      mkdirSync(join(rig.home, "bin"));
      writeFileSync(join(rig.home, "bin", "rvw-tilde"), "#!/bin/sh\n");
      chmodSync(join(rig.home, "bin", "rvw-tilde"), 0o755);
      expect(await runner.check()).toEqual({
        kind: "found",
        program: "~/bin/rvw-tilde",
        path: join(rig.home, "bin", "rvw-tilde"),
      });
    });

    it("tells an alias, a function and a word of the shell's own from a program", async () => {
      command = `${RIG_ALIAS} {worktree}`;
      expect(await runner.check()).toEqual({ kind: "alias", program: RIG_ALIAS });
      for (const name of [RIG_FUNCTION, "echo", "export", "typeset", "time", "eval"]) {
        command = `${name} {worktree}`;
        expect({ name, check: await runner.check() }).toEqual({
          name,
          check: { kind: "shell", program: name },
        });
      }
    });

    it("says which PATH folders are not full paths", async () => {
      rig.dispose();
      rig = createCommandRig({ path: "withDot" });
      runner = makeRunner();
      command = "review-recorder {worktree}";
      expect(await runner.check()).toEqual({
        kind: "unsafePath",
        program: "review-recorder",
        entries: ["."],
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
      expect(await makeRunner({ shell: hanging }).check()).toEqual({ kind: "noAnswer" });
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
                  `${word}: ${runner.runs().find((run) => run.pullRequest.number === index + 1)?.state.kind ?? "none"}`,
              );
              // A run that did not start never ends; say so now, with every state.
              expect(states.filter((state) => state.endsWith(": didNotStart"))).toEqual([]);
              expect(states.filter((state) => !state.endsWith(": exited"))).toEqual([]);
            },
            { timeout: PROGRAM_SLOT_MS / 2, interval: 50 },
          );
          for (const [index, word] of batch.entries()) {
            const run = runner.runs().find((each) => each.pullRequest.number === index + 1);
            outcomes.push({ word, state: run?.state });
          }
        }
        // 127: no file of the name on the PATH; 126: a name such as `.` that is a folder there.
        // The last line is env's: what came before is the startup files'.
        const startedByTheShell = outcomes.filter(
          ({ word, state }) =>
            state?.kind !== "exited" ||
            !(
              (state.code === 127 || state.code === 126) &&
              state.tail?.split("\n").at(-1)?.startsWith(`env: ${word}: `) === true
            ),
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
