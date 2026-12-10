import { spawn, type ChildProcess } from "node:child_process";
import type { CommandVariable, ShellFamily } from "../../shared/agent-command";

// The one way main starts the reader's login shell for their command: `startShell`, with a script
// named from this file's one table of string literals (`SCRIPTS`: the run script and the
// first-word check, each per family) and the arguments main computed (`shared/agent-command.ts`'s
// `argvOf`). `never-submit.test.ts` holds this file's one spawn to its program and argv
// (`SPAWN_SHAPES`), holds the table to string literals that nothing writes, and holds who may import
// this file for more than its types: `runner.ts` alone (`RESTRICTED_MODULES`), which takes the line
// from main's own key, written only after the reader confirmed the exact text in main's dialog
// (`handlers.ts`).
//
// **The login shell, `-ilc`, on a constant script.** The command runs with what the reader's
// terminal has: `-l` reads the login files (`.zprofile`'s PATH, which an app started from the Dock
// does not have: launchd's PATH holds neither Homebrew prefix, the failure Sourcetree's custom
// actions are known for), and `-i` reads `.zshrc`. But the shell parses no word of the reader's or
// of a pull request's: the program and its arguments arrive as the shell's own arguments, which no
// shell reads as syntax under any option (measured in `runner.test.ts`, zsh with `sh_word_split`,
// `glob_subst` and `magic_equal_subst` set in its startup file among them). The program is the
// account's shell (`os.userInfo().shell`), held by expression like the gh probe's
// (`gh/shell-env.ts`); a shell this file has no script for (csh, tcsh) is refused before anything
// runs.
//
// **Only a program file is started: `exec /usr/bin/env -- "$@"`.** The script this replaced, `"$@"`,
// let the shell decide what the first word was: a builtin, a function, or one of zsh's reserved
// words (`typeset`, `export`, `noglob`…), which zsh honours even when it arrives as an argument, so
// `export FOO==ls` was accepted and meant `FOO=/bin/ls` to zsh; and builtins that evaluate their
// arguments (`eval`, `.`, `trap`, ksh's `test -eq` and `printf %d`) could be named. A list of such
// words to refuse was the answer before, and a verifier found it incomplete: no list here can know
// every shell's words. `env` (by its full path, so no alias or function of the reader's can stand in
// for it) knows none of them: it looks the name up as a file on the PATH, or takes a path, and
// starts that file. `exec`, so the shell becomes `env` and `env` the program, one process as
// `"$@"` was: bash runs the last command of a script with more than one in a child of its own, and
// a Stop that found the shell gone inside the grace would call off the SIGKILL and leave the
// program running (measured: `runner.test.ts`'s Stop under bash). A function, an alias, a builtin and a reserved word each answer `env: <name>: No
// such file or directory` (measured in zsh, bash, dash and ksh, `runner.test.ts`). What that gives up
// is a shell function as the program, which joins the alias: the check says "part of your shell"
// and the way out is a script. `--` ends `env`'s options; `env` still reads a leading `NAME=value`
// as a variable to set, so `readCommand` keeps `=` and a leading `-` out of the program word, and
// keeps a value out of it altogether.
//
// **And only while the PATH names full paths.** The command starts in the pull request's worktree,
// so a PATH folder that is not a full path (`.`, an empty entry, `bin`) is a folder of the pull
// request's: `env` would find the author's file of the program's name there, and so would every
// lookup the reader's program makes (a script's `#!/usr/bin/env node`). The run script therefore
// starts nothing when its own PATH holds such a folder: it writes `UNSAFE_PATH_LINE` to stderr and
// exits `UNSAFE_PATH_EXIT`, which the runner reads as that refusal. The check after Save reports
// the same thing first (`CHECK_EXIT.unsafePath`, with the PATH), and `handlers.ts` refuses a run
// while the last check says so, so the reader is told before the press and Review copies the
// prompt; the script's own test is for a PATH that changed since the check, or one the startup
// files build differently in the worktree than in the home folder, where the check runs. The
// pattern `*::*|*:[!/]*` over `:$PATH:` is an empty entry or one that does not start with `/`,
// measured in all five shells with history expansion on.
//
// The rejected shapes: the reader's line, with each placeholder turned into a quoted variable
// reference, as the script (a scanner and a shell disagreed about where a reference sat, so a title
// was split and globbed; `shared/agent-command.ts` has the account); and `"$@"` (above).
//
// **`$0`.** zsh, bash and POSIX shells take the word after the script as `$0`, which dash puts in
// front of its error messages ("reviewer: 0: can't access tty"), so it is a constant, `reviewer`,
// and the program is `$1`. fish has no such slot: what follows the script is `$argv`. The fish
// scripts are written from fish's documentation and not run: this machine has no fish.
//
// **The first-word check** asks the login shell, from the home folder, what the program's name is
// to it, the name travelling as `REVIEWER_CHECK` so nothing is quoted into the script: a PATH
// holding a folder that is not a full path (exit 5, the PATH on stdout between two NULs, because a
// startup file may print to stdout too and no path holds a NUL), an alias (3; `alias NAME`
// answers 0 for one in zsh, bash, dash and ksh, run in a subshell because ksh's `alias` ends the
// shell on a name it cannot hold, such as one with a `/`), a program file (0, its path the same
// way, which is what `env` will start), part of the shell (6: `command -v` answers a function, a builtin
// or a reserved word by its name, not a path), or nothing (4). The alias is asked first because
// zsh's `command -v` answers an alias by what it stands for, which may be a path. The name cannot
// start with `-` or hold `=` (`readCommand` refuses both), so `alias` reads it as a name, never as
// an option or a definition.
//
// **A script is a name in `SCRIPTS`, nothing else.** `ShellScript` is the table's keys, so the
// compiler refuses a string where a script goes, and the spawn's script slot is the table's entry
// for the name and nothing else. There is nothing to mint: an earlier shape, a class with a private
// constructor, was walked round three ways inside this file (a factory calling `new this`, a
// factory writing its private field, a getter appending text), and a table of literals that only
// the spawn reads has no such door. `never-submit.test.ts` (AC) holds the rest.
//
// **The environment is built, never copied.** A variable the app was launched with (a token, a
// proxy, a debug switch from whoever ran `open -a Reviewer`) never reaches the command; what it
// sees is what the reader's startup files set over the few names below, and the values, which are
// still set as `REVIEWER_*` variables for a script that prefers them. This is `gh/shell-env.ts`'s
// rule, with two differences: no `TERM=dumb`, because the reader's command may open a terminal of
// its own and the value would follow it there; and `LC_CTYPE=UTF-8`, so a title with non-ASCII
// letters reads as text in the reader's tools. PATH starts as the system's four directories; the
// login files put the reader's own in front.
//
// **Output goes to file descriptors** the caller opened (`runner.ts`'s `stdout.log` and
// `stderr.log`), not pipes. A pipe would kill the reader's program with SIGPIPE, or block it on a
// full buffer, once Reviewer stops reading or quits; with files nothing has to keep reading and
// nothing breaks at quit. `detached`, so the shell leads its own process group: Stop signals the
// group, and nothing at quit signals it at all (`process-group.ts` says why that one child is let
// outlive the app). The check is a probe whose one answer is short, so its standard output is a
// pipe the runner reads.

/** What the run script writes to stderr, having started nothing, when the PATH holds a folder that
 * is not a full path; written out in the scripts below, since a script is a literal. */
export const UNSAFE_PATH_LINE =
  "reviewer: PATH holds a folder that is not a full path, so nothing was started";

/** The exit status that goes with it. `env` uses 125 only for a failure of its own, which `--`
 * and a program word without `=` leave none of. */
export const UNSAFE_PATH_EXIT = 125;

/** The check script's answers, by exit status; written out in the scripts below. Any other status
 * is read as "not found". */
export const CHECK_EXIT = { found: 0, alias: 3, notFound: 4, unsafePath: 5, shell: 6 } as const;

/** The scripts, each with the words its family takes after it as `$0`. String literals only, read
 * by the spawn alone (see the header). */
const SCRIPTS = {
  run: [
    "case \":$PATH:\" in *::*|*:[!/]*) printf '%s\\n' 'reviewer: PATH holds a folder that is not a full path, so nothing was started' >&2; exit 125;; esac; exec /usr/bin/env -- \"$@\"",
    "reviewer",
  ],
  runFish: [
    "for d in $PATH; if not string match -q -- '/*' \"$d\"; printf '%s\\n' 'reviewer: PATH holds a folder that is not a full path, so nothing was started' >&2; exit 125; end; end; exec /usr/bin/env -- $argv",
  ],
  check: [
    'case ":$PATH:" in *::*|*:[!/]*) printf \'\\000%s\\000\' "$PATH"; exit 5;; esac; if (alias "$REVIEWER_CHECK") >/dev/null 2>&1; then exit 3; fi; found=$(command -v "$REVIEWER_CHECK") || exit 4; case $found in /*) printf \'\\000%s\\000\' "$found"; exit 0;; esac; exit 6',
    "reviewer",
  ],
  checkFish: [
    "for d in $PATH; if not string match -q -- '/*' \"$d\"; printf '\\0%s\\0' (string join : $PATH); exit 5; end; end; switch (type -t -- $REVIEWER_CHECK 2>/dev/null); case file; printf '\\0%s\\0' (command -s -- $REVIEWER_CHECK); exit 0; case ''; exit 4; case '*'; exit 6; end",
  ],
} as const;

/** A script the login shell may be handed: a name in `SCRIPTS`. */
export type ShellScript = keyof typeof SCRIPTS;

/** A family this file has scripts for. */
export type ScriptFamily = Exclude<ShellFamily, "unsupported">;

/** The script that starts the program and arguments that follow it, each exactly as handed over. */
export function runScript(family: ScriptFamily): ShellScript {
  switch (family) {
    case "zsh":
    case "bash":
    case "posix":
      return "run";
    case "fish":
      return "runFish";
  }
}

/** The script that says what `REVIEWER_CHECK` names to the login shell (see the header). */
export function checkScript(family: ScriptFamily): ShellScript {
  switch (family) {
    case "zsh":
    case "bash":
    case "posix":
      return "check";
    case "fish":
      return "checkFish";
  }
}

/** The account the shell runs as: the login shell's path, and the basics a login shell expects. */
export type ShellAccount = { shell: string; home: string; user: string; tmpdir: string };

/** What a script is handed: for a run, the program and its arguments and the twelve `REVIEWER_*`
 * (the run script with check values would start `env` with no program, which prints the
 * environment it was given; the check script with a run's ignores the arguments);
 * for a check, the one name it asks about. */
export type ShellValues =
  | {
      readonly kind: "run";
      readonly argv: readonly [string, ...string[]];
      readonly values: Readonly<Record<CommandVariable, string>>;
    }
  | { readonly kind: "check"; readonly program: string };

/** Where one of the shell's output streams goes: a file descriptor the caller opened, a pipe the
 * caller reads (the check's answer), or nowhere. */
export type ShellOutput = number | "pipe" | "ignore";

export type ShellLaunch = {
  account: ShellAccount;
  script: ShellScript;
  values: ShellValues;
  /** The working directory: the pull request's worktree for a run, the home for a check. */
  cwd: string;
  stdout: ShellOutput;
  stderr: ShellOutput;
};

/** The shell's environment, from nothing: the account, a system PATH its login files extend, two
 * switches that keep common startup files from asking questions or starting a tmux server, the
 * text encoding, and the values. */
export function shellEnvironment(
  account: ShellAccount,
  values: ShellValues,
): Record<string, string> {
  const base: Record<string, string> = {
    HOME: account.home,
    USER: account.user,
    LOGNAME: account.user,
    SHELL: account.shell,
    TMPDIR: account.tmpdir,
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    // Oh My Zsh's updater asks a question at startup; tmux plugins start a server.
    DISABLE_AUTO_UPDATE: "true",
    ZSH_TMUX_AUTOSTART: "false",
    LC_CTYPE: "UTF-8",
  };
  switch (values.kind) {
    case "run": {
      return { ...base, ...values.values };
    }
    case "check": {
      return { ...base, REVIEWER_CHECK: values.program };
    }
  }
}

/** The arguments after the script: the program and its arguments for a run, none for a check. */
function operandsOf(values: ShellValues): readonly string[] {
  switch (values.kind) {
    case "run": {
      return values.argv;
    }
    case "check": {
      return [];
    }
  }
}

/** Starts the login shell on the script `launch.script` names. Spawn errors arrive as the child's
 * `error` event, or as a throw for a malformed launch; the caller handles both. */
export function startShell(launch: ShellLaunch): ChildProcess {
  return spawn(
    launch.account.shell,
    ["-ilc", ...SCRIPTS[launch.script], ...operandsOf(launch.values)],
    {
      cwd: launch.cwd,
      env: shellEnvironment(launch.account, launch.values),
      stdio: ["ignore", launch.stdout, launch.stderr],
      detached: true,
    },
  );
}
