import { spawn, type ChildProcess } from "node:child_process";
import { readCommand, type CommandVariable, type ShellFamily } from "../../shared/agent-command";

// The one way main starts the reader's login shell for their command: `startShell`, with a script
// that is either the reader's saved line, read into a script by `readCommand`, or one of the
// constant first-word checks. `never-submit.test.ts` holds this file's one spawn to its program and
// argv (`SPAWN_SHAPES`), and holds who may import it for more than its types: `runner.ts` alone
// (`RESTRICTED_MODULES`), which takes the line from main's own key, written only after the reader
// confirmed the exact text in main's dialog (`handlers.ts`).
//
// **The login shell, `-ilc`.** The reader writes the line they would type in their terminal, so it
// runs where their terminal runs it: `-l` reads the login files (`.zprofile`'s PATH, which an app
// started from the Dock does not have: launchd's PATH holds neither Homebrew prefix, the failure
// Sourcetree's custom actions are known for), and `-i` reads `.zshrc`, where aliases and functions
// live, which `review-in-herdr` may well be. The program is the account's shell
// (`os.userInfo().shell`), held by expression like the gh probe's (`gh/shell-env.ts`); a shell
// whose quoting the script is not written for (csh, tcsh) is refused before anything runs.
//
// **A `ShellScript` only this module mints.** The script is the reader's text and quoted references
// to `REVIEWER_*` variables, nothing else (`shared/agent-command.ts` says why that keeps a pull
// request's title or branch out of the shell's syntax). A class with a private constructor and a
// `#private` field is a nominal type: no other module can make one, or anything a `ShellScript`
// parameter accepts, without calling a factory here, and only `runner.ts` may import this file.
// So a string built anywhere else cannot reach `-ilc`.
//
// **The environment is built, never copied.** A variable the app was launched with (a token, a
// proxy, a debug switch from whoever ran `open -a Reviewer`) never reaches the command; what it
// sees is what the reader's startup files set over the few names below, and the values. This is
// `gh/shell-env.ts`'s rule, with two differences: no `TERM=dumb`, because the reader's command may
// open a terminal of its own and the value would follow it there; and `LC_CTYPE=UTF-8`, so a title
// with non-ASCII letters reads as text in the reader's tools. PATH starts as the system's four
// directories; the login files put the reader's own in front.
//
// **Output goes to file descriptors** the caller opened (`runner.ts`'s `stdout.log` and
// `stderr.log`), not pipes. A pipe would kill the reader's program with SIGPIPE, or block it on a
// full buffer, once Reviewer stops reading or quits; with files nothing has to keep reading and
// nothing breaks at quit. `detached`, so the shell leads its own process group: Stop signals the
// group, and nothing at quit signals it at all (`process-group.ts` says why that one child is let
// outlive the app).

/** What the login shell is handed after `-ilc`. */
export class ShellScript {
  readonly #text: string;

  private constructor(text: string) {
    this.#text = text;
  }

  get text(): string {
    return this.#text;
  }

  /** The reader's saved line as their shell runs it: `readCommand`'s script, every `{name}` a
   * quoted reference to its variable. */
  static ofCommand(command: string, family: ShellFamily): ShellScript {
    return new ShellScript(readCommand(command, family).script);
  }

  /** Whether the login shell finds the program named in `REVIEWER_CHECK`. Constant per family, so
   * nothing is ever quoted into it: the name travels as a value. fish has no `command -v` that
   * keeps quiet on a miss, and `type -q` is its way. */
  static check(family: ScriptFamily): ShellScript {
    switch (family) {
      case "zsh":
      case "bash":
      case "posix": {
        return new ShellScript('command -v -- "$REVIEWER_CHECK" >/dev/null 2>&1');
      }
      case "fish": {
        return new ShellScript("type -q -- $REVIEWER_CHECK");
      }
    }
  }
}

/** A family whose quoting the script is written for. */
export type ScriptFamily = Exclude<ShellFamily, "unsupported">;

/** The account the shell runs as: the login shell's path, and the basics a login shell expects. */
export type ShellAccount = { shell: string; home: string; user: string; tmpdir: string };

/** The values a script reads: the twelve `REVIEWER_*` of a run, or the one name a check asks
 * about. */
export type ShellValues =
  | { readonly kind: "run"; readonly values: Readonly<Record<CommandVariable, string>> }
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

/** Starts the login shell on `launch.script`. Spawn errors arrive as the child's `error` event, or
 * as a throw for a malformed launch; the caller handles both. */
export function startShell(launch: ShellLaunch): ChildProcess {
  return spawn(launch.account.shell, ["-ilc", launch.script.text], {
    cwd: launch.cwd,
    env: shellEnvironment(launch.account, launch.values),
    stdio: ["ignore", launch.stdout, launch.stderr],
    detached: true,
  });
}
