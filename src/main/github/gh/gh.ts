import { spawn, type ChildProcess } from "node:child_process";
import { homedir, tmpdir, userInfo } from "node:os";
import * as z from "zod";
import { GitHubOwner } from "../../../shared/pull-request";
import { errnoCode } from "../../../shared/errors";
import { KILL_GRACE_MS, killChild, terminateThenKill } from "../../process-group";
import {
  ghArgv,
  GH_MIN_VERSION,
  parseGhVersion,
  versionAtLeast,
  type GhCall,
  type GhVersion,
} from "./call";
import { ghEnv } from "./env";
import { findGh, resolveShellEnv, type ShellEnv } from "./shell-env";

// The reader's `gh`: whether it is there and signed in, and running it. The one module that
// spawns `gh` (`never-submit.test.ts` holds that), argv only, never a shell, and only the command
// lines `call.ts` writes.
//
// **The token never comes here.** Reviewer asks `gh` to make each request (`gh api`) and reads
// the answer; it never runs `gh auth token`, never reads gh's configuration files or the
// keychain, and never sets a token variable for the child (`env.ts` builds its environment). The
// sign-in, its refresh and the account switch stay gh's. This is not a security boundary against
// other programs — anything running as the reader can run `gh auth token` itself — it is what
// keeps a `repo`-scoped token out of Reviewer's memory, crash records and IPC.
//
// **Detection** (`state`), once and then kept until `recheck` or `forget`: the setting (`useGh`
// off is `off`), a binary (`shell-env.ts`'s `findGh`, or `missing`), `gh --version` at
// `GH_MIN_VERSION` or newer (else `tooOld` — older ones have no machine-readable `auth status`),
// then `gh auth status --json hosts --hostname github.com --active`, read for its `state`, never
// its exit code, which is 0 whatever the sign-in's state. Each answers within `DETECT_TIMEOUT_MS`:
// `auth status` makes a request per account and gh sets no timeout of its own.
//
// **Running** (`run`): stdout streams back as it arrives (a diff is megabytes, and `client.ts`'s
// cap must be able to stop it early), a GraphQL body goes in on stdin, and the child is stopped
// on an abort, a timeout or an output past `MAX_OUTPUT_BYTES` — SIGTERM to its process group,
// then SIGKILL after `KILL_GRACE_MS` (`process-group.ts`, shared with git). The group, because a
// gh may start `/usr/bin/security` to read its keychain item. gh is killed mid-refresh only on a
// timeout or quit; a refresh interrupted that way can cost the reader one `gh auth refresh`.
// At most `MAX_CONCURRENT` run at once — each is a process and a keychain read, and GitHub's
// secondary limits count concurrent requests — and the rest wait their turn. Every child is
// tracked, and `terminateAll` (wired to quit) stops them.

/** Why the reader's gh cannot be used, or who it is signed in as. */
export type GhState =
  | { kind: "off" }
  | { kind: "missing" }
  | { kind: "tooOld" }
  | { kind: "signedOut"; why: GhSignedOutWhy }
  | { kind: "ready"; login: string; version: GhVersion };

/** What `auth status` said instead of `success`: no sign-in for github.com at all, a token GitHub
 * refused, no answer in time, or an expiring token whose refresh token has expired too. */
export type GhSignedOutWhy = "none" | "error" | "timeout" | "refreshExpired";

/** Why a run ended without an exit code of gh's own. */
export type GhStop = "missing" | "timeout" | "cancelled" | "overflow" | "failed";
export type GhExit = { kind: "exited"; code: number } | { kind: "stopped"; why: GhStop };

/** A gh run: its stdout as it arrives — which errors, rather than ending, when the run was
 * stopped, so a cut-off body never reads as a whole one — and how it ended. */
export type GhRun = { stdout: ReadableStream<Uint8Array>; exit: Promise<GhExit> };

export type GhRunOptions = { signal: AbortSignal; stdin?: string; timeoutMs?: number };

export type Gh = {
  /** Detection, kept once answered. */
  state: () => Promise<GhState>;
  /** Detection from scratch: the shell asked again, gh found again. */
  recheck: () => Promise<GhState>;
  /** Drop the kept state, so the next `state` detects again — after GitHub refused gh's sign-in
   * (a 401) or gh said it has none (exit 4). The shell's answer is kept. */
  forget: () => void;
  run: (call: GhCall, options: GhRunOptions) => GhRun;
  /** Stops every gh in flight; wired to quit. */
  terminateAll: () => void;
};

export type GhDeps = {
  /** Asks the reader's login shell (`shell-env.ts`'s `resolveShellEnv`); kept per launch here. */
  shellEnv: () => Promise<ShellEnv>;
  /** The two settings, read at each detection. */
  settings: () => { useGh: boolean; ghPath: string };
  /** HOME, USER, LOGNAME, TMPDIR of this process: what the child gets when the shell says
   * nothing (`env.ts` takes the shell's values over these). */
  base: Readonly<Record<string, string>>;
  home: string;
  user: string;
  /** Where gh runs: a directory that is no git repository, so nothing in it fills a
   * placeholder. */
  cwd: string;
  /** For the tests; the defaults otherwise. */
  isExecutable?: (path: string) => Promise<boolean>;
  maxConcurrent?: number;
  maxOutputBytes?: number;
  killGraceMs?: number;
  detectTimeoutMs?: number;
};

/** `auth status` makes one request per account; gh sets no timeout on it. */
export const DETECT_TIMEOUT_MS = 10_000;
/** A backstop: `client.ts`'s own timeout (15 s, the body included) stops a call first. */
const RUN_TIMEOUT_MS = 30_000;
/** Past the largest answer `client.ts` reads (a 16 MiB diff) and its head: the client's cap
 * stops a read first, and this one stops a gh nobody is reading. */
const MAX_OUTPUT_BYTES = 17 * 1024 * 1024;
const MAX_CONCURRENT = 4;
/** How many chunks of stdout wait unread before gh is paused. */
const STDOUT_QUEUE_CHUNKS = 8;

/** `gh auth status --json hosts`, cut to what is read. An unknown `state` is not a parse
 * failure: it is a sign-in gh does not call `success`. */
const AuthEntry = z.object({
  state: z.string(),
  active: z.boolean().optional(),
  login: z.string().optional(),
});
const AuthStatus = z.object({ hosts: z.record(z.string(), z.array(AuthEntry)) });

/** The github.com sign-in `auth status` reported, as a state. */
export function stateFromAuthStatus(stdout: string, version: GhVersion): GhState {
  let raw: unknown;
  try {
    raw = JSON.parse(stdout);
  } catch {
    return { kind: "signedOut", why: "error" };
  }
  const status = AuthStatus.safeParse(raw);
  if (!status.success) {
    return { kind: "signedOut", why: "error" };
  }
  const entries = status.data.hosts["github.com"] ?? [];
  const entry = entries.find((candidate) => candidate.active === true) ?? entries[0];
  if (entry === undefined) {
    return { kind: "signedOut", why: "none" };
  }
  switch (entry.state) {
    case "success": {
      const login = GitHubOwner.safeParse(entry.login);
      return login.success
        ? { kind: "ready", login: login.data, version }
        : { kind: "signedOut", why: "error" };
    }
    case "timeout":
      return { kind: "signedOut", why: "timeout" };
    case "refresh_expired":
      return { kind: "signedOut", why: "refreshExpired" };
    default:
      return { kind: "signedOut", why: "error" };
  }
}

/** A run's stdout read whole, and how it ended — for detection's two small answers. */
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
  } catch {
    // A stopped run errors its stream; the exit says why.
  }
  return { exit: await run.exit, text: Buffer.concat(chunks).toString("utf8") };
}

/** Where a resolved gh runs from, and with what. */
type Resolved = { path: string; env: Record<string, string> };

export function createGh(deps: GhDeps): Gh {
  const maxConcurrent = deps.maxConcurrent ?? MAX_CONCURRENT;
  const maxOutputBytes = deps.maxOutputBytes ?? MAX_OUTPUT_BYTES;
  const killGraceMs = deps.killGraceMs ?? KILL_GRACE_MS;
  const detectTimeoutMs = deps.detectTimeoutMs ?? DETECT_TIMEOUT_MS;

  let shell: Promise<ShellEnv> | null = null;
  let detected: Promise<GhState> | null = null;
  let resolved: Resolved | null = null;

  /** Each in-flight run's stop, for `terminateAll`. */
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

  const spawnRun = (target: Resolved, argv: readonly string[], options: GhRunOptions): GhRun => {
    const exit = Promise.withResolvers<GhExit>();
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
      options.signal.removeEventListener("abort", onAbort);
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
      const kill = (signal: NodeJS.Signals): void => killChild(running, signal, true);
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
        child = spawn(target.path, [...argv], {
          cwd: deps.cwd,
          env: target.env,
          stdio: [options.stdin === undefined ? "ignore" : "pipe", "pipe", "ignore"],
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
      timer = setTimeout(() => stop("timeout"), options.timeoutMs ?? RUN_TIMEOUT_MS);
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
          // Killed by a signal nobody here sent.
          finish({ kind: "stopped", why: "failed" });
        } else {
          finish({ kind: "exited", code });
        }
      });
      if (options.stdin !== undefined && running.stdin !== null) {
        // A gh that exits before reading its input closes the pipe; its exit says what happened.
        running.stdin.on("error", () => {});
        running.stdin.end(options.stdin);
      }
    };

    if (options.signal.aborted) {
      finish({ kind: "stopped", why: "cancelled" });
      return { stdout, exit: exit.promise };
    }
    options.signal.addEventListener("abort", onAbort, { once: true });
    inFlight.add(onAbort);
    const go = (): void => {
      // Stopped while it waited: the slot it was handed goes straight to the next.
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

  const detect = async (): Promise<GhState> => {
    const settings = deps.settings();
    if (!settings.useGh) {
      resolved = null;
      return { kind: "off" };
    }
    shell ??= deps.shellEnv();
    const found = await shell;
    const path = await findGh({
      override: settings.ghPath,
      shell: found,
      home: deps.home,
      user: deps.user,
      ...(deps.isExecutable === undefined ? {} : { isExecutable: deps.isExecutable }),
    });
    if (path === null) {
      resolved = null;
      return { kind: "missing" };
    }
    const target: Resolved = { path, env: ghEnv({ ...deps.base, ...found.env }) };
    const ask = (call: GhCall): Promise<{ exit: GhExit; text: string }> =>
      collect(
        spawnRun(target, ghArgv(call), {
          signal: new AbortController().signal,
          timeoutMs: detectTimeoutMs,
        }),
      );

    const version = await ask({ kind: "version" });
    if (version.exit.kind === "stopped" && version.exit.why === "missing") {
      resolved = null;
      return { kind: "missing" };
    }
    const parsed = parseGhVersion(version.text);
    if (
      version.exit.kind !== "exited" ||
      version.exit.code !== 0 ||
      parsed === null ||
      !versionAtLeast(parsed, GH_MIN_VERSION)
    ) {
      resolved = null;
      return { kind: "tooOld" };
    }

    const status = await ask({ kind: "authStatus" });
    resolved = target;
    switch (status.exit.kind) {
      case "stopped":
        return status.exit.why === "timeout"
          ? { kind: "signedOut", why: "timeout" }
          : { kind: "signedOut", why: "error" };
      case "exited":
        // With `--json` gh exits 0 whatever the sign-in's state; 4 is "no hosts, no token" from
        // a gh that ran its sign-in check before the command.
        return status.exit.code === 4
          ? { kind: "signedOut", why: "none" }
          : stateFromAuthStatus(status.text, parsed);
    }
  };

  return {
    state: () => {
      detected ??= detect();
      return detected;
    },
    recheck: () => {
      shell = null;
      detected = detect();
      return detected;
    },
    forget: () => {
      detected = null;
    },
    run: (call, options) =>
      resolved === null
        ? {
            stdout: new ReadableStream({
              start: (controller) => controller.error(new Error("gh")),
            }),
            exit: Promise.resolve({ kind: "stopped", why: "missing" }),
          }
        : spawnRun(resolved, ghArgv(call), options),
    terminateAll: () => {
      // Each stop removes itself; a Set visits what is left.
      for (const stop of inFlight) {
        stop();
      }
    },
  };
}

/** The app's gh: the reader's login shell asked for where gh is and how it runs, this process's
 * account for the rest, and `cwd` (userData — no repository) to run it in. */
export function createReaderGh(options: { cwd: string; settings: GhDeps["settings"] }): Gh {
  const account = userInfo();
  const home = homedir();
  const temp = tmpdir();
  return createGh({
    shellEnv: () =>
      resolveShellEnv({
        shell: account.shell ?? "/bin/zsh",
        home,
        user: account.username,
        tmpdir: temp,
      }),
    settings: options.settings,
    base: { HOME: home, USER: account.username, LOGNAME: account.username, TMPDIR: temp },
    home,
    user: account.username,
    cwd: options.cwd,
  });
}
