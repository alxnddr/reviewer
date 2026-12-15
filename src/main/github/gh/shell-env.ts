import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { KILL_GRACE_MS, killChild, terminateThenKill } from "../../process-group";

export type ShellEnv = { env: Record<string, string>; gh: string | null };

const NO_SHELL: ShellEnv = { env: {}, gh: null };

export const SHELL_TIMEOUT_MS = 5_000;
const SHELL_MAX_OUTPUT_BYTES = 256 * 1024;

const START = "\0RVW-ENV-START\0";
const END = "\0RVW-ENV-END\0";

const SHELL_SCRIPT =
  "printf '\\0RVW-ENV-START\\0'; command -v gh; printf '\\0'; command env -0; printf '\\0RVW-ENV-END\\0'";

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
  shell: string;
  home: string;
  user: string;
  tmpdir: string;
  signal: AbortSignal;
  timeoutMs?: number;
  killGraceMs?: number;
};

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
      // Whatever .zshrc left running (a sleep, a daemon holding stdout) goes with the group.
      if (exited) {
        kill("SIGTERM");
      } else {
        cancelGrace = terminateThenKill(kill, options.killGraceMs ?? KILL_GRACE_MS);
      }
      resolve(answer);
    };
    // Heard until the shell is gone: a quit inside the grace must still stop a shell that ignored SIGTERM.
    const onAbort = (): void => {
      settle(NO_SHELL);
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
      // Answered once the end sentinel is out: a daemon .zshrc started may hold stdout open.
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
