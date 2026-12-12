import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { KILL_GRACE_MS, killChild, terminateThenKill } from "../../process-group";

// Where the reader's `gh` is, and the environment their own terminal would run it with — found
// once per launch, and again when the reader asks (`gh.ts`'s `recheck`).
//
// **Why a login shell.** An app started from the Dock has launchd's PATH, which holds neither
// Homebrew prefix, and none of what the reader's `.zprofile` and `.zshrc` set: `XDG_CONFIG_HOME`
// or `GH_CONFIG_DIR` (where gh keeps its sign-in — a gh run without them reports "not logged in"
// for a reader who is), a proxy, a CA file. A fixed list of install paths finds the binary but
// none of that. So `resolveShellEnv` asks the reader's own shell, the way VS Code and Zed do:
// `$SHELL -ilc` with a constant script that prints `command -v gh` and `env -0` between NUL
// sentinels, so whatever `.zshrc` prints (a banner, a prompt's escape codes) is skipped. stdin is
// closed, so a prompt in a startup file (an update question, a `read`) gets end-of-file rather
// than waiting; the shell runs in a process group of its own, which is stopped once the answer
// is in, after five seconds without one (SIGTERM, then SIGKILL after `KILL_GRACE_MS`: the rule
// `process-group.ts` keeps for every child), and at once when the caller's signal aborts — `gh.ts`
// aborts it from `terminateAll`, so quitting mid-probe does not leave the reader's shell, or
// whatever its startup files started, running after Reviewer is gone. Its output is capped. Any
// failure is an empty answer, and the fixed list below still runs. Only `gh/env.ts`'s allowlist
// of what this finds ever reaches gh.
//
// **The shell's own environment** is built, not inherited: a variable the app was launched with
// (`open -a Reviewer` from a shell that exports a token, a proxy, a debug switch) never reaches
// the shell, so it never reaches gh. What gh sees is what the reader's startup files set.
//
// **Which gh** (`findGh`), when the reader has not chosen one in Settings ▸ GitHub
// (`chosen-gh.ts`): the shell's `command -v gh`, then the places installers put it. An absolute
// path to a regular executable file, or nothing. The shell's answer is spawned as given, not with
// symlinks resolved, as gh itself prefers, so a Homebrew upgrade keeps working.

/** What the login shell said: its environment (empty when it could not be read) and where it
 * finds gh, if it does. */
export type ShellEnv = { env: Record<string, string>; gh: string | null };

const NO_SHELL: ShellEnv = { env: {}, gh: null };

/** How long a login shell may take. Typical startup files take well under a second; nvm or
 * conda can take a few. */
export const SHELL_TIMEOUT_MS = 5_000;
/** An environment is a few kilobytes; past this the shell is printing something else. */
const SHELL_MAX_OUTPUT_BYTES = 256 * 1024;

const START = "\0RVW-ENV-START\0";
const END = "\0RVW-ENV-END\0";

/** The one script the shell runs: a constant, so nothing is ever quoted into it. */
const SHELL_SCRIPT =
  "printf '\\0RVW-ENV-START\\0'; command -v gh; printf '\\0'; command env -0; printf '\\0RVW-ENV-END\\0'";

/** The shell's answer, read between the sentinels: `command -v gh`'s line, a NUL, then `env -0`'s
 * NUL-terminated `NAME=value` entries. Null when the sentinels are not both there. */
export function shellEnvFrom(stdout: string): ShellEnv | null {
  const start = stdout.indexOf(START);
  const end = stdout.indexOf(END, start + START.length);
  if (start === -1 || end === -1) {
    return null;
  }
  const [found = "", ...entries] = stdout.slice(start + START.length, end).split("\0");
  const env: Record<string, string> = {};
  for (const entry of entries) {
    const equals = entry.indexOf("=");
    if (equals > 0) {
      env[entry.slice(0, equals)] = entry.slice(equals + 1);
    }
  }
  const gh = found.trim();
  return { env, gh: isAbsolute(gh) ? gh : null };
}

export type ShellEnvOptions = {
  /** The reader's login shell (`os.userInfo().shell`). */
  shell: string;
  home: string;
  user: string;
  tmpdir: string;
  /** Stops the shell at once — quit. */
  signal: AbortSignal;
  timeoutMs?: number;
  killGraceMs?: number;
};

/** Ask the reader's login shell. Never rejects: any failure is an empty answer. */
export function resolveShellEnv(options: ShellEnvOptions): Promise<ShellEnv> {
  const env = {
    HOME: options.home,
    USER: options.user,
    LOGNAME: options.user,
    SHELL: options.shell,
    TMPDIR: options.tmpdir,
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    // Oh My Zsh's updater asks a question at startup; tmux plugins start a server.
    DISABLE_AUTO_UPDATE: "true",
    ZSH_TMUX_AUTOSTART: "false",
    TERM: "dumb",
  };
  return new Promise((resolve) => {
    if (options.signal.aborted) {
      resolve(NO_SHELL);
      return;
    }
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(options.shell, ["-ilc", SHELL_SCRIPT], {
        cwd: options.home,
        env,
        stdio: ["ignore", "pipe", "ignore"],
        detached: true,
      });
    } catch {
      resolve(NO_SHELL);
      return;
    }
    const running = child;
    const kill = (signal: NodeJS.Signals): void => killChild(running, signal, true);
    const chunks: Buffer[] = [];
    let bytes = 0;
    let settled = false;
    let exited = false;
    let cancelGrace: (() => void) | undefined;
    const settle = (answer: ShellEnv): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      // Whatever the shell left running — a `sleep` in `.zshrc`, a daemon holding stdout — goes
      // with its group; and a shell still running past its answer or its time is stopped the
      // way every child is, its SIGKILL called off if it exits inside the grace.
      if (exited) {
        kill("SIGTERM");
      } else {
        cancelGrace = terminateThenKill(kill, options.killGraceMs ?? KILL_GRACE_MS);
      }
      resolve(answer);
    };
    // Heard until the shell is gone, not until it answers: a quit inside the grace after a
    // timeout must still stop a shell that ignored the SIGTERM, since the SIGKILL timer dies with
    // the app.
    const onAbort = (): void => {
      settle(NO_SHELL);
      // Quit: no grace, nothing waits for it.
      cancelGrace?.();
      kill("SIGKILL");
    };
    options.signal.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => settle(NO_SHELL), options.timeoutMs ?? SHELL_TIMEOUT_MS);
    child.stdout?.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > SHELL_MAX_OUTPUT_BYTES) {
        settle(NO_SHELL);
        return;
      }
      chunks.push(chunk);
      // Answered once the end sentinel is out: a daemon `.zshrc` started may hold stdout open
      // long after the shell itself is done.
      const text = Buffer.concat(chunks).toString("utf8");
      if (text.includes(END)) {
        settle(shellEnvFrom(text) ?? NO_SHELL);
      }
    });
    child.on("error", () => {
      exited = true;
      settle(NO_SHELL);
    });
    child.on("close", () => {
      exited = true;
      cancelGrace?.();
      options.signal.removeEventListener("abort", onAbort);
      settle(shellEnvFrom(Buffer.concat(chunks).toString("utf8")) ?? NO_SHELL);
    });
  });
}

/** Where installers put gh on macOS (and a few Linux ones), in the order they are tried. */
export function fixedGhPaths(home: string, user: string): readonly string[] {
  return [
    "/opt/homebrew/bin/gh",
    "/usr/local/bin/gh",
    "/opt/local/bin/gh",
    join(home, ".nix-profile", "bin", "gh"),
    `/etc/profiles/per-user/${user}/bin/gh`,
    "/run/current-system/sw/bin/gh",
    join(home, ".local", "bin", "gh"),
    join(home, "bin", "gh"),
  ];
}

/** Whether `path` is a regular file this process may execute. */
export async function isExecutableFile(path: string): Promise<boolean> {
  try {
    await access(path, constants.X_OK);
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

export type GhSearch = {
  shell: ShellEnv;
  home: string;
  user: string;
  isExecutable?: (path: string) => Promise<boolean>;
};

/** The gh to run when the reader chose none, or null when there is none. */
export async function findGh(search: GhSearch): Promise<string | null> {
  const executable = search.isExecutable ?? isExecutableFile;
  const candidates = [
    ...(search.shell.gh === null ? [] : [search.shell.gh]),
    ...fixedGhPaths(search.home, search.user),
  ];
  for (const candidate of candidates) {
    if (await executable(candidate)) {
      return candidate;
    }
  }
  return null;
}
