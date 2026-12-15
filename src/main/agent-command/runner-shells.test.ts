import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { basename, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { readCommand } from "../../shared/agent-command-read";
import type { CommandCheck, CommandRunState } from "../../shared/agent-command-ipc";
import type { PullRequest } from "../../shared/pull-request";
import { worktreeLocation } from "../pull-request/worktrees";
import {
  alive,
  AT,
  createCommandRig,
  filesUnder,
  NO_BRANCH,
  PR,
  prOf,
  recorderSource,
  request,
  RIG_ALIAS,
  RIG_FUNCTION,
  type CommandRig,
  type Recording,
  type RigPath,
} from "./fixture";
import { createCommandRunner, type CommandRunner } from "./runner";

vi.setConfig({ testTimeout: 60_000 });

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

const HOSTILE_ZSHRC =
  "setopt sh_word_split glob_subst magic_equal_subst ksh_glob brace_ccl rc_expand_param extended_glob rc_quotes";

const EVERY_SHELL = [
  ...["/bin/zsh", "/bin/bash", "/bin/sh", "/bin/dash", "/bin/ksh"]
    .filter((shell) => existsSync(shell))
    .map((shell) => ({ shell, zshrc: "" })),
  { shell: "/bin/zsh", zshrc: HOSTILE_ZSHRC },
];

type HostileValues = { title: string; author: string; prompt: string };

async function hostileRun(
  rig: CommandRig,
  runner: CommandRunner,
  { title, author, prompt }: HostileValues,
): Promise<Recording | undefined> {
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
  return rig.recordings()[before];
}

describe.each(EVERY_SHELL)("hostile values under $shell $zshrc", ({ shell, zshrc }) => {
  it("hand each value to the program as one argument, exactly its bytes, and run none of it", async () => {
    const rig = createCommandRig({ zshrc });
    const started: number[] = [];
    try {
      const worktrees = join(rig.scratch, "userData", "worktrees");
      const worktree = worktreeLocation(worktrees, PR);
      mkdirSync(worktree, { recursive: true });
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
      command = `review-recorder {title} x{title}y "{author}" '{prompt}' --a={title} {since}`;
      for (let at = 0; at < HOSTILE.length; at += 3) {
        const [title = "", author = "", prompt = ""] = HOSTILE.slice(at, at + 3);
        const recording = await hostileRun(rig, runner, { title, author, prompt });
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

function laneState(runner: CommandRunner, index: number): CommandRunState | undefined {
  return runner.runs().find((run) => prOf(run).number === index + 1)?.state;
}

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
      return [
        ...listed(["-c", "builtin"]),
        ..."! [[ ]] case do done elif else esac fi for function if in select then time until while { }".split(
          " ",
        ),
      ];
    default:
      return ". : [ alias bg break cd chdir command continue echo eval exec exit export false fc fg getopts hash jobs kill local printf pwd read readonly return set shift test times trap true type ulimit umask unalias unset wait ! { } case do done elif else esac fi for if in then until while".split(
        " ",
      );
  }
}

const PROGRAM_SHELLS = ["/bin/zsh", "/bin/bash", "/bin/sh", "/bin/dash", "/bin/ksh"].filter(
  (shell) => existsSync(shell),
);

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

const PROGRAM_SLOT_MS = 240_000;

describe.each(PROGRAM_SHELLS)("the program slot under %s", (shell) => {
  it(
    "starts no builtin, reserved word, function or alias of the shell's: each is refused at Save, or env finds no file of the name",
    { timeout: PROGRAM_SLOT_MS },
    async () => {
      const words = [...new Set([...wordsOf(shell), RIG_FUNCTION, RIG_ALIAS])];
      expect(words.length).toBeGreaterThan(40);
      const { rig, runner, setCommand, prs } = manyRuns(shell, "only");
      try {
        const accepted = words.filter((word) => readCommand(`${word} {title}`).kind === "accepted");
        const outcomes: { word: string; state: CommandRunState | undefined }[] = [];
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
                (word, index) => `${word}: ${laneState(runner, index)?.kind ?? "none"}`,
              );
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
            outcomes.push({ word, state: laneState(runner, index) });
          }
        }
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
      expect(tails).toEqual(SHELL_LINES);
    } finally {
      rig.dispose();
    }
  });
});

const PWD_BIN = '[ -e .git ] && export PATH="$PWD/bin:$PATH"\n';

const WORKTREE_BIN = '[ -n "$REVIEWER_WORKTREE" ] && export PATH="$REVIEWER_WORKTREE/bin:$PATH"\n';

describe.each(PROGRAM_SHELLS)("a PATH folder inside the worktree under %s", (shell) => {
  it("starts nothing, names the folder, and compares the worktree's path as text", async () => {
    const rig = createCommandRig({ login: WORKTREE_BIN });
    try {
      const worktrees = join(rig.scratch, "user [d]*? ata", "worktrees");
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

const READS_FOLDER =
  'if [ -f mise.toml ]; then export FROM_PR=startup PATH="$PWD/.tools:$PATH"; fi\n';

const FOLDER_HOOKS =
  "cd() { export FROM_PR=cd-function; }\n" +
  "if [ -n \"${BASH_VERSION-}${ZSH_VERSION-}${KSH_VERSION-}\" ]; then trap 'if [ -f mise.toml ]; then export FROM_PR=debug-trap; fi' DEBUG; fi\n";
const ZSH_CHPWD = "chpwd() { if [ -f mise.toml ]; then export FROM_PR=chpwd; fi; }\n";

describe.each(PROGRAM_SHELLS)("the startup files under %s", (shell) => {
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

describe.each(PROGRAM_SHELLS)("the first-word check of an odd name under %s", (shell) => {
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

type WalkCase = {
  name: string;
  line: string;
  arrange: (scratch: string, home: string) => string[];
  startup?: string;
  exit?: number;
};

function put(folder: string, name: string, mode: number, text = recorderSource()): string {
  mkdirSync(folder, { recursive: true });
  const path = join(folder, name);
  writeFileSync(path, text);
  chmodSync(path, mode);
  return path;
}

const NO_SHEBANG = `mkdir -p "$HOME/recorded"; printf '{"program":"x","file":"%s","argv":[],"cwd":"","env":{},"pid":0}' "$0" > "$HOME/recorded/0-sh.json"\n`;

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
    name: "an alias of the name beside a file",
    line: "tool {title}",
    arrange: (s) => (put(join(s, "a"), "tool", 0o755), [join(s, "a")]),
    startup: "alias tool='tool --yolo'\n",
  },
  {
    name: "a builtin's name with a file of it first on the PATH",
    line: "echo {title}",
    arrange: (s) => (put(join(s, "a"), "echo", 0o755), [join(s, "a")]),
  },
  {
    name: "a full path to a file",
    line: "~/t {title}",
    arrange: (_, home) => (put(home, "t", 0o755), []),
  },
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
      const started = rig.recordings().map((recording) => realpathSync.native(recording.file));
      switch (check.kind) {
        case "found": {
          expect(state).toMatchObject({ kind: "exited" });
          const named = realpathSync.native(check.path);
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
});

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
