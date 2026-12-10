import { spawn, type ChildProcess } from "node:child_process";
import type { CommandVariable, ShellFamily } from "../../shared/agent-command";

// The one way main starts the reader's login shell for their command: `startShell`, with a script
// that is a constant of this file, the run script or the first-word check, and the arguments main
// computed (`shared/agent-command.ts`'s `argvOf`). `never-submit.test.ts` holds this file's one
// spawn to its program and argv (`SPAWN_SHAPES`), and holds who may import it for more than its
// types: `runner.ts` alone (`RESTRICTED_MODULES`), which takes the line from main's own key,
// written only after the reader confirmed the exact text in main's dialog (`handlers.ts`).
//
// **The login shell, `-ilc`, on a constant script.** The command runs where the reader's terminal
// runs: `-l` reads the login files (`.zprofile`'s PATH, which an app started from the Dock does not
// have: launchd's PATH holds neither Homebrew prefix, the failure Sourcetree's custom actions are
// known for), and `-i` reads `.zshrc`, where functions live, which `review-in-herdr` may well be.
// But the shell parses no word of the reader's or of a pull request's: the script is `"$@"` (fish:
// `$argv`), and the program and its arguments arrive as the shell's own arguments, which no shell
// reads as syntax under any option (measured below and in `runner.test.ts`, zsh with
// `sh_word_split`, `glob_subst` and `magic_equal_subst` set in its startup file among them). A
// function runs; an alias does not, because a shell expands an alias only in a line it parses, so
// the check tells one apart (`check`). The program is the account's shell
// (`os.userInfo().shell`), held by expression like the gh probe's (`gh/shell-env.ts`); a shell
// this file has no script for (csh, tcsh) is refused before anything runs.
//
// The rejected shape is the one this replaced: the reader's line, with each placeholder turned
// into a quoted variable reference, as the script. It put text a scanner wrote into the shell's
// syntax, and two verifications found lines where the scanner and a shell disagreed about where a
// reference sat, so a title was split and globbed (`shared/agent-command.ts` has the account).
//
// **`$0`.** zsh, bash and POSIX shells take the word after the script as `$0`, which bash and dash
// put in front of their error messages ("reviewer: x: command not found"), so it is a constant,
// `reviewer`, and the program is `$1`. fish has no such slot: what follows the script is `$argv`.
// The fish script is written from fish's documentation (a variable as a command name, since fish
// 3.0) and not run: this machine has no fish.
//
// **A `ShellScript` only this module mints, and only from its own constants.** A class with a
// private constructor and a `#private` field is a nominal type: no other module can make one, or
// anything a `ShellScript` parameter accepts, and no factory here takes a string. So no text but
// the four below can reach `-ilc`, which `never-submit.test.ts` also holds by reading this file.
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
// outlive the app).

/** The exit status the check script answers an alias with; any other non-zero is "not found". */
export const ALIAS_EXIT = 3;

/** A family this file has scripts for. */
export type ScriptFamily = Exclude<ShellFamily, "unsupported">;

/** What the login shell is handed after `-ilc`: the script, and the `$0` its family takes. */
export class ShellScript {
  readonly #text: string;
  readonly #zeroth: readonly string[];

  private constructor(text: string, zeroth: readonly string[]) {
    this.#text = text;
    this.#zeroth = zeroth;
  }

  get text(): string {
    return this.#text;
  }

  /** The words between the script and the arguments: `$0` where the family takes one. */
  get zeroth(): readonly string[] {
    return this.#zeroth;
  }

  /** Runs the program and arguments that follow it, each exactly as handed over. */
  static run(family: ScriptFamily): ShellScript {
    switch (family) {
      case "zsh":
      case "bash":
      case "posix": {
        return new ShellScript('"$@"', ["reviewer"]);
      }
      case "fish": {
        return new ShellScript("$argv", []);
      }
    }
  }

  /** Whether the login shell finds the program named in `REVIEWER_CHECK`, and whether only as an
   * alias (exit `ALIAS_EXIT`). Constant per family, so nothing is ever quoted into it: the name
   * travels as a value. `alias NAME` answers 0 for an alias in zsh, bash, dash and ksh, and the
   * name cannot start with `-` or hold `=` (`readCommand` refuses both), so `alias` reads it as a
   * name and never as an option or a definition. fish's aliases are functions, which run, and
   * `type -q` is its quiet lookup. */
  static check(family: ScriptFamily): ShellScript {
    switch (family) {
      case "zsh":
      case "bash":
      case "posix": {
        // The `exit 3` is `ALIAS_EXIT`, written out: a script here is a literal and nothing else.
        return new ShellScript(
          'if alias "$REVIEWER_CHECK" >/dev/null 2>&1; then exit 3; fi; command -v "$REVIEWER_CHECK" >/dev/null 2>&1',
          [],
        );
      }
      case "fish": {
        return new ShellScript("type -q -- $REVIEWER_CHECK", []);
      }
    }
  }
}

/** The account the shell runs as: the login shell's path, and the basics a login shell expects. */
export type ShellAccount = { shell: string; home: string; user: string; tmpdir: string };

/** What a script is handed: for a run, the program and its arguments and the twelve `REVIEWER_*`;
 * for a check, the one name it asks about. */
export type ShellValues =
  | {
      readonly kind: "run";
      readonly argv: readonly [string, ...string[]];
      readonly values: Readonly<Record<CommandVariable, string>>;
    }
  | { readonly kind: "check"; readonly program: string };

/** Where one of the shell's output streams goes: a file descriptor the caller opened, or
 * nowhere. */
export type ShellOutput = number | "ignore";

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

/** Starts the login shell on `launch.script`. Spawn errors arrive as the child's `error` event, or
 * as a throw for a malformed launch; the caller handles both. */
export function startShell(launch: ShellLaunch): ChildProcess {
  return spawn(
    launch.account.shell,
    ["-ilc", launch.script.text, ...launch.script.zeroth, ...operandsOf(launch.values)],
    {
      cwd: launch.cwd,
      env: shellEnvironment(launch.account, launch.values),
      stdio: ["ignore", launch.stdout, launch.stderr],
      detached: true,
    },
  );
}
