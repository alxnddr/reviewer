import { spawn, type ChildProcess } from "node:child_process";
import type { CommandVariable, ShellFamily } from "../../shared/agent-command";

export const UNSAFE_PATH_LINE =
  "reviewer: PATH holds a folder that is not a full path or is inside the worktree, so nothing was started";

export const UNSAFE_PATH_EXIT = 125;

export const PROGRAM_STARTS_LINE =
  "reviewer: the program starts here; what follows is its own output";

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

export type ShellScript = keyof typeof SCRIPTS;

export type ScriptFamily = Exclude<ShellFamily, "unsupported">;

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

export type ShellAccount = { shell: string; home: string; user: string; tmpdir: string };

export type ShellValues =
  | {
      readonly kind: "run";
      readonly argv: readonly [string, ...string[]];
      readonly values: Readonly<Record<CommandVariable, string>>;
    }
  | { readonly kind: "check"; readonly program: string };

export type ShellOutput = number | "pipe" | "ignore";

export type ShellLaunch = {
  account: ShellAccount;
  script: ShellScript;
  values: ShellValues;
  stdout: ShellOutput;
  stderr: ShellOutput;
};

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

export function startShell(launch: ShellLaunch): ChildProcess {
  return spawn(
    launch.account.shell,
    ["-ilc", ...SCRIPTS[launch.script], ...operandsOf(launch.values)],
    {
      cwd: launch.account.home,
      env: shellEnvironment(launch.account, launch.values),
      stdio: ["ignore", launch.stdout, launch.stderr],
      detached: true,
    },
  );
}
