import { spawn, type ChildProcess } from "node:child_process";
import { homedir, tmpdir, userInfo } from "node:os";
import * as z from "zod";
import { GH_MIN_VERSION, type GhVersion } from "../../../shared/github-posting";
import { GitHubOwner } from "../../../shared/pull-request";
import { errnoCode } from "../../../shared/errors";
import { KILL_GRACE_MS, killChild, terminateThenKill } from "../../process-group";
import type { GitHubTransport } from "../client";
import {
  ghArgv,
  GH_AUTH_STATUS,
  GH_VERSION,
  ghStdin,
  parseGhVersion,
  versionAtLeast,
  type GhCall,
} from "./call";
import { ghEnv } from "./env";
import { findGh, resolveShellEnv, type ShellEnv } from "./shell-env";
import { ghTransport, type GhReady } from "./transport";

export type GhState =
  | { kind: "missing" }
  | { kind: "tooOld" }
  | { kind: "signedOut" }
  | { kind: "ready"; login: string; version: GhVersion };

export type GhStop = "missing" | "timeout" | "cancelled" | "overflow" | "failed";
export type GhExit = { kind: "exited"; code: number } | { kind: "stopped"; why: GhStop };

export type GhRun = { stdout: ReadableStream<Uint8Array>; exit: Promise<GhExit> };

export type Gh = {
  state: () => Promise<GhState>;
  forget: () => void;
  onStale: (listener: () => void) => () => void;
  transport: GitHubTransport;
  terminateAll: () => void;
};

export type GhDeps = {
  shellEnv: (signal: AbortSignal) => Promise<ShellEnv>;
  base: Readonly<Record<string, string>>;
  home: string;
  user: string;
  cwd: string;
  isExecutable?: (path: string) => Promise<boolean>;
  maxConcurrent?: number;
  maxOutputBytes?: number;
  killGraceMs?: number;
  detectTimeoutMs?: number;
  runTimeoutMs?: number;
  now?: () => number;
};

export const DETECT_TIMEOUT_MS = 10_000;
export const REVERIFY_MS = 5 * 60 * 1000;
const RUN_TIMEOUT_MS = 30_000;
const MAX_OUTPUT_BYTES = 17 * 1024 * 1024;
const MAX_CONCURRENT = 4;
const STDOUT_QUEUE_CHUNKS = 8;

const AuthEntry = z.object({
  state: z.string(),
  active: z.boolean().optional(),
  login: z.string().optional(),
});
const AuthStatus = z.object({ hosts: z.record(z.string(), z.array(AuthEntry)) });

// With --json, gh exits 0 whatever the sign-in state; read the state, never the exit code.
export function stateFromAuthStatus(stdout: string, version: GhVersion): GhState {
  let raw: unknown;
  try {
    raw = JSON.parse(stdout);
  } catch {
    return { kind: "signedOut" };
  }
  const status = AuthStatus.safeParse(raw);
  if (!status.success) {
    return { kind: "signedOut" };
  }
  const entries = status.data.hosts["github.com"] ?? [];
  const entry = entries.find((candidate) => candidate.active === true) ?? entries[0];
  const login = GitHubOwner.safeParse(entry?.login);
  return entry?.state === "success" && login.success
    ? { kind: "ready", login: login.data, version }
    : { kind: "signedOut" };
}

async function collect(run: GhRun): Promise<{ exit: GhExit; text: string }> {
  const chunks: Uint8Array[] = [];
  const reader = run.stdout.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      chunks.push(value);
    }
  } catch {}
  return { exit: await run.exit, text: Buffer.concat(chunks).toString("utf8") };
}

type Target = { path: string; env: Record<string, string> };

type Detection = { state: GhState; target: Target | null; verifiedAt: number };

export function createGh(deps: GhDeps): Gh {
  const maxConcurrent = deps.maxConcurrent ?? MAX_CONCURRENT;
  const maxOutputBytes = deps.maxOutputBytes ?? MAX_OUTPUT_BYTES;
  const killGraceMs = deps.killGraceMs ?? KILL_GRACE_MS;
  const detectTimeoutMs = deps.detectTimeoutMs ?? DETECT_TIMEOUT_MS;
  const runTimeoutMs = deps.runTimeoutMs ?? RUN_TIMEOUT_MS;
  const now = deps.now ?? Date.now;

  let shell: Promise<ShellEnv> | null = null;
  let shellAsking: AbortController | null = null;
  let current: Promise<Detection> | null = null;
  let settled: Detection | null = null;
  let stale = false;

  const inFlight = new Set<() => void>();
  let active = 0;
  const waiting: (() => void)[] = [];
  const release = (): void => {
    const next = waiting.shift();
    if (next === undefined) {
      active -= 1;
    } else {
      next();
    }
  };

  const spawnRun = (
    target: Target,
    call: GhCall,
    signal: AbortSignal,
    timeoutMs: number,
  ): GhRun => {
    const exit = Promise.withResolvers<GhExit>();
    const stdin = ghStdin(call);
    let feed: ReadableStreamDefaultController<Uint8Array> | null = null;
    let child: ChildProcess | null = null;
    let stopped: GhStop | null = null;
    let finished = false;
    let holdsSlot = false;
    let cancelGrace: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const finish = (result: GhExit): void => {
      if (finished) {
        return;
      }
      finished = true;
      clearTimeout(timer);
      cancelGrace?.();
      signal.removeEventListener("abort", onAbort);
      inFlight.delete(onAbort);
      if (result.kind === "exited") {
        feed?.close();
      } else {
        feed?.error(new Error(`gh stopped: ${result.why}`));
      }
      if (holdsSlot) {
        release();
      }
      exit.resolve(result);
    };

    const stop = (why: GhStop): void => {
      if (finished || stopped !== null) {
        return;
      }
      stopped = why;
      if (child === null) {
        finish({ kind: "stopped", why });
        return;
      }
      const running = child;
      // Kill the process group: gh may start /usr/bin/security to read its keychain item.
      const kill = (killSignal: NodeJS.Signals): void => killChild(running, killSignal, true);
      if (why === "overflow") {
        kill("SIGKILL");
      } else {
        cancelGrace = terminateThenKill(kill, killGraceMs);
      }
    };
    const onAbort = (): void => stop("cancelled");

    const stdout = new ReadableStream<Uint8Array>(
      {
        start: (controller) => {
          feed = controller;
        },
        pull: () => {
          child?.stdout?.resume();
        },
        cancel: () => stop("cancelled"),
      },
      { highWaterMark: STDOUT_QUEUE_CHUNKS },
    );

    const start = (): void => {
      try {
        child = spawn(target.path, [...ghArgv(call)], {
          cwd: deps.cwd,
          env: target.env,
          stdio: [stdin === null ? "ignore" : "pipe", "pipe", "ignore"],
          detached: true,
        });
      } catch {
        finish({ kind: "stopped", why: "failed" });
        return;
      }
      const running = child;
      const out = running.stdout;
      if (out === null) {
        finish({ kind: "stopped", why: "failed" });
        return;
      }
      let bytes = 0;
      timer = setTimeout(() => stop("timeout"), timeoutMs);
      out.on("data", (chunk: Buffer) => {
        if (stopped !== null) {
          return;
        }
        bytes += chunk.length;
        if (bytes > maxOutputBytes) {
          stop("overflow");
          return;
        }
        feed?.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
        if ((feed?.desiredSize ?? 1) <= 0) {
          out.pause();
        }
      });
      running.on("error", (error) => {
        const code = errnoCode(error);
        stopped ??= code === "ENOENT" || code === "EACCES" ? "missing" : "failed";
        finish({ kind: "stopped", why: stopped });
      });
      running.on("close", (code) => {
        if (stopped !== null) {
          finish({ kind: "stopped", why: stopped });
        } else if (code === null) {
          finish({ kind: "stopped", why: "failed" });
        } else {
          finish({ kind: "exited", code });
        }
      });
      if (stdin !== null && running.stdin !== null) {
        running.stdin.on("error", () => {});
        running.stdin.end(stdin);
      }
    };

    if (signal.aborted) {
      finish({ kind: "stopped", why: "cancelled" });
      return { stdout, exit: exit.promise };
    }
    signal.addEventListener("abort", onAbort, { once: true });
    inFlight.add(onAbort);
    const go = (): void => {
      if (finished) {
        release();
        return;
      }
      holdsSlot = true;
      start();
    };
    if (active < maxConcurrent) {
      active += 1;
      go();
    } else {
      waiting.push(go);
    }
    return { stdout, exit: exit.promise };
  };

  const ask = (target: Target, call: GhCall): Promise<{ exit: GhExit; text: string }> =>
    collect(spawnRun(target, call, new AbortController().signal, detectTimeoutMs));

  const verify = async (target: Target, version: GhVersion): Promise<Detection> => {
    const status = await ask(target, GH_AUTH_STATUS);
    const state = ((): GhState => {
      switch (status.exit.kind) {
        case "stopped":
          return status.exit.why === "missing" ? { kind: "missing" } : { kind: "signedOut" };
        case "exited":
          // 4 is "no hosts, no token" from a gh that ran its sign-in check before the command.
          return status.exit.code === 4
            ? { kind: "signedOut" }
            : stateFromAuthStatus(status.text, version);
      }
    })();
    return { state, target: state.kind === "missing" ? null : target, verifiedAt: now() };
  };

  const shellOnce = (): Promise<ShellEnv> => {
    if (shell === null) {
      // A probe's signal is kept until quit: a shell it timed out may still be inside its grace.
      shellAsking?.abort();
      const controller = new AbortController();
      shellAsking = controller;
      shell = deps.shellEnv(controller.signal);
    }
    return shell;
  };

  const detect = async (): Promise<Detection> => {
    const nothing = (state: GhState): Detection => ({ state, target: null, verifiedAt: now() });
    const found = await shellOnce();
    const path = await findGh({
      shell: found,
      home: deps.home,
      user: deps.user,
      ...(deps.isExecutable === undefined ? {} : { isExecutable: deps.isExecutable }),
    });
    if (path === null) {
      return nothing({ kind: "missing" });
    }
    const target: Target = { path, env: ghEnv({ ...deps.base, ...found.env }) };
    const version = await ask(target, GH_VERSION);
    if (version.exit.kind === "stopped" && version.exit.why === "missing") {
      return nothing({ kind: "missing" });
    }
    const parsed = parseGhVersion(version.text);
    if (
      version.exit.kind !== "exited" ||
      version.exit.code !== 0 ||
      parsed === null ||
      !versionAtLeast(parsed, GH_MIN_VERSION)
    ) {
      return nothing({ kind: "tooOld" });
    }
    return verify(target, parsed);
  };

  const adopt = (next: Promise<Detection>): Promise<Detection> => {
    current = next;
    settled = null;
    void next.then((detection) => {
      if (current === next) {
        settled = detection;
      }
    });
    return next;
  };

  const detection = (): Promise<Detection> => {
    if (current === null) {
      return adopt(detect());
    }
    const kept = settled;
    if (
      kept !== null &&
      kept.target !== null &&
      kept.state.kind === "ready" &&
      (stale || now() - kept.verifiedAt >= REVERIFY_MS)
    ) {
      stale = false;
      return adopt(verify(kept.target, kept.state.version));
    }
    return current;
  };

  const ready = async (): Promise<GhReady | null> => {
    const { state, target } = await detection();
    if (state.kind !== "ready" || target === null) {
      return null;
    }
    return {
      version: state.version,
      run: (call, signal) => spawnRun(target, call, signal, runTimeoutMs),
    };
  };

  const forget = (): void => {
    current = null;
    settled = null;
    stale = false;
  };

  const staleListeners = new Set<() => void>();
  const tellStale = (): void => {
    for (const listener of staleListeners) {
      listener();
    }
  };

  return {
    state: async () => (await detection()).state,
    forget,
    onStale: (listener) => {
      staleListeners.add(listener);
      return () => {
        staleListeners.delete(listener);
      };
    },
    transport: ghTransport({
      ready,
      stale: () => {
        stale = true;
        tellStale();
      },
      forget: () => {
        forget();
        tellStale();
      },
    }),
    terminateAll: () => {
      shellAsking?.abort();
      for (const stop of inFlight) {
        stop();
      }
    },
  };
}

export function createReaderGh(options: Pick<GhDeps, "cwd">): Gh {
  const account = userInfo();
  const home = homedir();
  const temp = tmpdir();
  return createGh({
    shellEnv: (signal) =>
      resolveShellEnv({
        shell: account.shell ?? "/bin/zsh",
        home,
        user: account.username,
        tmpdir: temp,
        signal,
      }),
    base: { HOME: home, USER: account.username, LOGNAME: account.username, TMPDIR: temp },
    home,
    user: account.username,
    cwd: options.cwd,
  });
}
