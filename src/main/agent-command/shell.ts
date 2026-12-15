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
// such file or directory` when no file of that name is on the PATH, and when one is, `env` starts
// that file (measured in zsh, bash, dash and ksh, `runner.test.ts`). What that gives up is a shell
// function as the program, which joins the alias: the check names the file Review will start and
// says the terminal would run the shell's instead, or that there is none, and the way out is a
// script. `--` ends `env`'s options; `env` still reads a leading `NAME=value`
// as a variable to set, so `readCommand` keeps `=` and a leading `-` out of the program word, and
// keeps a value out of it altogether.
//
// **The startup files run in the home folder; the program in the worktree.** The shell starts in
// the home, as the check does, so a per-folder tool a startup file activates (`mise activate`,
// direnv) reads none of the pull request's files and the PATH the run builds is the check's
// (measured: mise drops its tool folders from PATH in a folder with an untrusted `mise.toml`). The
// script then moves into `REVIEWER_WORKTREE` with every hook a startup file could leave off: the
// DEBUG trap cleared first (it runs before each command, `exec` included), zsh's `cd -q` (no chpwd
// hooks), and `builtin`/`command` past a `cd` function; fish's `block -g` holds its PWD handlers,
// and `exec` comes before the block is lifted. A failed move exits with `cd`'s own words.
//
// **And only while the PATH names full paths outside the worktree.** The command starts in the
// pull request's worktree, so a PATH folder that is not a full path (`.`, an empty entry, `bin`)
// is a folder of the pull request's: `env` would find the author's file of the program's name
// there, and so would every lookup the reader's program makes (a script's `#!/usr/bin/env node`).
// So is a full path inside the worktree, which a startup file that names `$REVIEWER_WORKTREE` puts
// there (a verifier's case, from when the shell started in the worktree: a startup file that added
// `$PWD/bin` on seeing a `.git`). The run script therefore starts nothing when its own
// PATH holds such a folder: it writes `UNSAFE_PATH_LINE` and then its PATH between two NULs to
// stderr and exits `UNSAFE_PATH_EXIT`, which the runner reads as that refusal and names the folders
// from. The check after Save reports the first kind first (`checkAnswer`, from the PATH it prints),
// and `handlers.ts` refuses a run while the last check says so, so the reader is told before the
// press and Review copies the prompt; the script's own test is for a PATH that changed since the
// check, or one a startup file builds from `$REVIEWER_WORKTREE`, which the check, given no
// worktree, does not see. The pattern over `:$PATH:` is an empty entry, one that does not start with `/`,
// the worktree itself, or a folder under it: `*::*|*:[!/]*|*:"$W":*|*:"$W"/*`, the worktree being
// `REVIEWER_WORKTREE` (main's own path, which is where the pull request's files are whatever folder
// a startup file moves to). Quoted, so its characters are compared as they are, never read as a
// pattern: measured in all five shells with a worktree path holding `[`, `*`, `?` and a space, and
// under zsh's and bash's glob options; bash's `nocasematch` makes the comparison ignore case, which
// on a case-insensitive disk refuses the same folder spelled otherwise, and refuses nothing less.
// A startup file that spells the worktree otherwise than main does (a leading `//`, through a
// linked parent, in another case, without `/private`) is not refused: the comparison is of text,
// and that spelling is the reader's own file's.
// `export PATH` first, so the PATH the script reads is the one `env` gets: a startup file that
// un-exports it would otherwise leave `env` on its built-in `/usr/bin:/bin`.
//
// **The program's output starts at a line of the script's.** Just before `exec`, the script writes
// `PROGRAM_STARTS_LINE` to stdout and to stderr, so the runner's tail of a failed run is what
// follows it in each file: what the program wrote and nothing of the shell's. Before it, dash
// writes `reviewer: 0: can't access tty; job control turned off` with no terminal (measured under
// this spawn: zsh, bash, sh and ksh write nothing), and a startup file may write anything; after
// it there is no shell left to write, because `exec` replaced it (bash's `logout` is written only
// by a login shell that exits, measured). A filter of the shell's known lines, the shape this
// replaced, dropped a first line of the program's that matched one.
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
// **The first-word check asks the shell only for its PATH**, from the home folder, and main finds
// the file in it the way `env` will (`program-lookup.ts`, `execvp`'s walk), so what Settings says
// it will start is decided by the lookup the run performs. The check this replaced asked the shell
// (`alias`, `command -v`) what the name was, and a verifier found the two disagreeing: an alias or
// a function of a name that is also a file on PATH read as "its run would fail" and Review started
// the file; dash's `command -v` named a file that is not executable while `env` started a later
// one; ksh's quoted a path holding a space, which then read as part of the shell. The script prints
// its PATH and, after it, whether the shell also knows a bare name as an alias (`alias NAME`
// answers 0 for one in zsh, bash, dash and ksh, run in a subshell because ksh's `alias` ends the
// shell on a name it cannot hold) or as part of itself (`command -v` with PATH emptied finds only a
// function, a builtin or a reserved word, measured in all five shells), each between NULs, because
// a startup file may print to stdout too and neither a PATH nor that word holds a NUL. That second
// answer says only what a terminal would run instead of the file; it never decides what Review
// starts. The name travels as `REVIEWER_CHECK`, so nothing is quoted into the script, and it
// cannot start with `-` or hold `=` (`readCommand` refuses both), so `alias` reads it as a name.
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
 * is not a full path or is inside the worktree; then the PATH between two NULs. Written out in the
 * scripts below, since a script is a literal. */
export const UNSAFE_PATH_LINE =
  "reviewer: PATH holds a folder that is not a full path or is inside the worktree, so nothing was started";

/** The exit status that goes with it. `env` uses 125 only for a failure of its own, which `--`
 * and a program word without `=` leave none of. */
export const UNSAFE_PATH_EXIT = 125;

/** The line the run script writes to stdout and stderr just before `exec`: what follows it in
 * each file is the program's own output (see the header). */
export const PROGRAM_STARTS_LINE =
  "reviewer: the program starts here; what follows is its own output";

/** The scripts, each with the words its family takes after it as `$0`. String literals only, read
 * by the spawn alone (see the header). */
const SCRIPTS = {
  run: [
    'export PATH; trap - DEBUG 2>/dev/null || :; if [ -n "${ZSH_VERSION-}" ]; then builtin cd -q -- "$REVIEWER_WORKTREE"; else command \\cd -- "$REVIEWER_WORKTREE"; fi || exit; case ":$PATH:" in *::*|*:[!/]*|*:"$REVIEWER_WORKTREE":*|*:"$REVIEWER_WORKTREE"/*) printf \'%s\\n\\000%s\\000\' \'reviewer: PATH holds a folder that is not a full path or is inside the worktree, so nothing was started\' "$PATH" >&2; exit 125;; esac; printf \'%s\\n\' \'reviewer: the program starts here; what follows is its own output\'; printf \'%s\\n\' \'reviewer: the program starts here; what follows is its own output\' >&2; exec /usr/bin/env -- "$@"',
    "reviewer",
  ],
  runFish: [
    "block -g; builtin cd -- $REVIEWER_WORKTREE; or exit 1; for d in $PATH; if not string match -q -- '/*' \"$d\"; or test \"$d\" = \"$REVIEWER_WORKTREE\"; or test (string sub -l (string length -- \"$REVIEWER_WORKTREE/\") -- \"$d\") = \"$REVIEWER_WORKTREE/\"; printf '%s\\n\\0%s\\0' 'reviewer: PATH holds a folder that is not a full path or is inside the worktree, so nothing was started' (string join : $PATH) >&2; exit 125; end; end; printf '%s\\n' 'reviewer: the program starts here; what follows is its own output'; printf '%s\\n' 'reviewer: the program starts here; what follows is its own output' >&2; exec /usr/bin/env -- $argv",
  ],
  check: [
    'export PATH; k=; case $REVIEWER_CHECK in */*) ;; *) if (alias "$REVIEWER_CHECK") >/dev/null 2>&1; then k=alias; elif (PATH=/var/empty; command -v "$REVIEWER_CHECK") >/dev/null 2>&1; then k=shell; fi;; esac; printf \'\\000%s\\000%s\\000\' "$PATH" "$k"',
    "reviewer",
  ],
  checkFish: [
    "set k; if not string match -q -- '*/*' $REVIEWER_CHECK; if functions -q -- $REVIEWER_CHECK; or builtin -q -- $REVIEWER_CHECK; set k shell; end; end; printf '\\0%s\\0%s\\0' (string join : $PATH) \"$k\"",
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
      // The home, never the worktree: see the header.
      cwd: launch.account.home,
      env: shellEnvironment(launch.account, launch.values),
      stdio: ["ignore", launch.stdout, launch.stderr],
      detached: true,
    },
  );
}
