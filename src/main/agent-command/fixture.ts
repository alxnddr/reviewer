import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as z from "zod";
import type { ShellAccount } from "./shell";

// A reader's machine in a temp directory, for the tests that run the reader's command through the
// real login shell (`runner.test.ts`), and later the driver: a scratch `HOME` whose login files put
// a scratch `bin` on PATH, and in that `bin` a few programs that record how they were started.
//
// **The scratch `HOME` is what keeps the developer's startup files out.** The command's environment
// is built (`shell.ts`), so `ZDOTDIR` never reaches the shell, and zsh, bash and the POSIX shells
// read their startup files from `HOME`: this directory's `.zshenv`, `.zprofile`, `.zshrc`,
// `.bash_profile` and `.profile`, and the system's `/etc` ones, never the developer's. Each of
// those files here sets `RIG_STARTUP`, so a recording that holds it shows the shell read this home
// and not another. Each also defines `review-alias` as an alias of `review-recorder` and
// `review_function` as a function that runs it (an underscore, because bash in POSIX mode, /bin/sh,
// refuses a function name with a `-`), which a terminal would run and a run, which starts
// only a program file, does not; and `zshrc` adds lines of a test's own to `.zshrc`, such as the
// options a reader might set that change how zsh reads a word. `path` says what the login files do
// to PATH: put the rig's `bin` in front of the system's (the default), make it the whole PATH (so a
// name that is no file in it is found nowhere, whatever `/usr/bin` holds), or add `.` after it, the
// PATH a run refuses.
//
// **The programs** are one node script under six names, chosen by the name it was started as:
// `review-recorder` records and exits 0; `review-fails` records, writes a few lines to stderr and
// exits 3; `review-says` records, writes its first argument as a line to stderr and exits 2;
// `review-stubborn` records and ignores SIGTERM until it is killed; `review-lingers` records, then
// writes a file a moment later, to show it outlived whatever stopped watching it; `review-twin`
// records and exits 0, and the startup files also define an alias of its name (`RIG_TWIN`). A
// recording is the file that ran, the argv, the working directory and the whole environment, as
// JSON, so a value arrives or does not, byte for byte, and a test can tell which of two files of
// one name started. `recorderSource` is the script, for a test that puts more copies of it elsewhere;
// `login` is text every login file runs (`.zshrc`, `.bash_profile`, `.profile`).

export const RECORDER_PROGRAMS = [
  "review-recorder",
  "review-fails",
  "review-says",
  "review-stubborn",
  "review-lingers",
  "review-twin",
] as const;

/** What `review-fails` writes to stderr before it exits 3. */
export const FAILS_STDERR = ["warming up", "", "herdr: no server", "is herdr running?"];

/** How long `review-lingers` waits before it writes its file. */
export const LINGER_MS = 1_500;

const Recording = z.object({
  program: z.string(),
  file: z.string(),
  argv: z.array(z.string()),
  cwd: z.string(),
  env: z.record(z.string(), z.string()),
  pid: z.int(),
});
export type Recording = z.infer<typeof Recording>;

export type CommandRig = {
  /** The scratch `HOME`. */
  home: string;
  /** The directory the login files put on PATH. */
  bin: string;
  /** A directory to make worktrees and app data in. */
  scratch: string;
  account: (shell: string) => ShellAccount;
  /** Every recording so far, in the order they were made. */
  recordings: () => readonly Recording[];
  /** Whether `review-lingers` started as `pid` has written its file. */
  lingered: (pid: number) => boolean;
  dispose: () => void;
};

export function recorderSource(): string {
  return `#!${process.execPath}
const { mkdirSync, writeFileSync } = require("node:fs");
const { basename, join } = require("node:path");
const program = basename(process.argv[1]);
const dir = join(process.env.HOME, "recorded");
mkdirSync(dir, { recursive: true });
const recording = {
  program,
  file: process.argv[1],
  argv: process.argv.slice(2),
  cwd: process.cwd(),
  env: { ...process.env },
  pid: process.pid,
};
writeFileSync(join(dir, Date.now() + "-" + process.pid + ".json"), JSON.stringify(recording));
if (program === "review-fails") {
  process.stderr.write(${JSON.stringify(`${FAILS_STDERR.join("\n")}\n`)});
  process.exitCode = 3;
} else if (program === "review-says") {
  process.stderr.write(process.argv[2] + "\\n");
  process.exitCode = 2;
} else if (program === "review-stubborn") {
  process.on("SIGTERM", () => {});
  setTimeout(() => {}, 60000);
} else if (program === "review-lingers") {
  setTimeout(() => {
    writeFileSync(join(process.env.HOME, "lingered-" + process.pid), "");
  }, ${LINGER_MS});
}
`;
}

/** The alias each startup file defines. */
export const RIG_ALIAS = "review-alias";

/** The function each startup file defines. */
export const RIG_FUNCTION = "review_function";

/** A program file the startup files also define an alias of, which runs `review-fails`: a
 * terminal would run the alias, Review starts the file. */
export const RIG_TWIN = "review-twin";

/** What the login files do to PATH; see the header. */
export type RigPath = "prepend" | "only" | "withDot";

/** A fresh scratch machine; `zshrc` is appended to its `.zshrc`, and `login` to every login file. */
export function createCommandRig(
  options: { zshrc?: string; path?: RigPath; login?: string } = {},
): CommandRig {
  const scratch = realpathSync.native(mkdtempSync(join(tmpdir(), "reviewer-command-")));
  const home = join(scratch, "home");
  const bin = join(scratch, "bin");
  mkdirSync(home);
  mkdirSync(bin);
  const source = recorderSource();
  for (const program of RECORDER_PROGRAMS) {
    const path = join(bin, program);
    writeFileSync(path, source);
    chmodSync(path, 0o755);
  }
  const quoted = `'${bin}'`;
  const setPath = {
    prepend: `export PATH=${quoted}:"$PATH"\n`,
    only: `export PATH=${quoted}\n`,
    withDot: `export PATH=${quoted}:"$PATH":.\n`,
  }[options.path ?? "prepend"];
  const named = `alias ${RIG_ALIAS}=review-recorder\nalias ${RIG_TWIN}=review-fails\n${RIG_FUNCTION}() { review-recorder "$@"; }\n`;
  const extra = options.login ?? "";
  const login = `export RIG_STARTUP=scratch\n${setPath}${named}${extra}`;
  writeFileSync(join(home, ".zshenv"), "export RIG_STARTUP=scratch\n");
  writeFileSync(join(home, ".zprofile"), setPath);
  writeFileSync(
    join(home, ".zshrc"),
    `export RIG_STARTUP=scratch\n${named}${extra}${options.zshrc ?? ""}\n`,
  );
  writeFileSync(join(home, ".bash_profile"), login);
  // sh, dash and ksh started as login shells.
  writeFileSync(join(home, ".profile"), login);
  const recorded = join(home, "recorded");
  return {
    home,
    bin,
    scratch,
    account: (shell) => ({ shell, home, user: "reader", tmpdir: scratch }),
    recordings: () => {
      if (!existsSync(recorded)) {
        return [];
      }
      return readdirSync(recorded)
        .toSorted()
        .map((name) => Recording.parse(JSON.parse(readFileSync(join(recorded, name), "utf8"))));
    },
    lingered: (pid) => existsSync(join(home, `lingered-${pid}`)),
    dispose: () => {
      rmSync(scratch, { recursive: true, force: true });
    },
  };
}
