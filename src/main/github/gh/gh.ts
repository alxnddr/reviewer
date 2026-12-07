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

// The reader's `gh`: whether it is there and signed in, and running it. The one module that
// spawns `gh` (`never-submit.test.ts` holds that), argv only, never a shell, and only the command
// lines `call.ts` writes: its one `spawn` takes `ghArgv(call)` and writes `ghStdin(call)`, and
// nothing else reaches the child.
//
// **Nothing outside this file can run gh.** What leaves `createGh` is a `Gh`: the state, the
// rechecks, and `transport` — `gh/transport.ts` over this file's runner, which takes only what
// `client.ts` sends and turns it into a call through `call.ts`'s `ghCallFor`. The runner itself
// is not on the object. An earlier `Gh` had a public `run(call, { stdin })`, and the code that
// held one (`github/handlers.ts`) could send any body under a call `ghCallFor` had approved; a
// value typed `any` still satisfies a branded type, so the run surface is kept off the object
// rather than trusted to the brand alone.
//
// **The token never comes here.** Reviewer asks `gh` to make each request (`gh api`) and reads
// the answer; it never runs `gh auth token`, never reads gh's configuration files or the
// keychain, and never sets a token variable for the child (`env.ts` builds its environment). The
// sign-in, its refresh and the account switch stay gh's. This is not a security boundary against
// other programs — anything running as the reader can run `gh auth token` itself — it is what
// keeps a `repo`-scoped token out of Reviewer's memory, crash records and IPC. `auth status`'s
// answer is parsed into the three fields read (`AuthEntry`) and its text goes nowhere else: not
// into a state, an error, a log line or an answer to the window.
//
// **Detection** (`state`), once and then kept: the setting (`useGh` off is `off`), a binary (the
// gh the reader chose in Settings, else `shell-env.ts`'s `findGh`, or `missing`), `gh --version`
// at `GH_MIN_VERSION` or newer (else `tooOld` — older ones have no machine-readable `auth
// status`), then `gh auth status --json hosts --hostname github.com --active`, read for its
// `state`, never its exit code, which is 0 whatever the sign-in's state. Each answers within
// `DETECT_TIMEOUT_MS`: `auth status` makes a request per account and gh sets no timeout of its
// own. The binary a detection found travels with its answer (`Detection`), so a run always spawns
// the gh whose sign-in the state names: a detection that was overtaken — the reader chose another
// gh while the first was still asking — resolves into a promise nobody holds any more and cannot
// change what runs.
//
// **The sign-in is read again** with one `auth status` (`verify`), not a whole detection: after
// GitHub answers 401 or gh exits 4 (`gh/transport.ts` marks the state stale), and on the next ask
// once a ready answer is `REVERIFY_MS` old — the window asks on focus (`App.tsx`), so a `gh auth
// switch` in a terminal reaches the login shown and the key every cache uses (`client.ts`'s
// `authScope` is `gh:<login>`) by the next return to the window. A run that finds the binary gone
// (`missing`) forgets the detection whole, so the next call falls back to a token or anonymous.
// Either way the run also tells whoever listens (`onStale`): `connection.ts` asks again at once
// and tells the window when the answer differs, so a refused post is not followed by a window
// still offering Post.
//
// **Running**: stdout streams back as it arrives (a diff is megabytes, and `client.ts`'s cap must
// be able to stop it early), a GraphQL call's body goes in on stdin, and the child is stopped on
// an abort, a timeout or an output past `MAX_OUTPUT_BYTES` — SIGTERM to its process group, then
// SIGKILL after `KILL_GRACE_MS` (`process-group.ts`, shared with git). The group, because a gh
// may start `/usr/bin/security` to read its keychain item. gh is killed mid-refresh only on a
// timeout or quit; a refresh interrupted that way can cost the reader one `gh auth login`. At
// most `MAX_CONCURRENT` run at once — each is a process and a keychain read, and GitHub's
// secondary limits count concurrent requests — and the rest wait their turn. Every child this
// module starts is tracked — each gh, and the login shell detection asks — and `terminateAll`
// (wired to quit) stops them all.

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

export type Gh = {
  /** Detection, kept once answered; the sign-in read again once stale or `REVERIFY_MS` old. */
  state: () => Promise<GhState>;
  /** Detection from scratch: the shell asked again, gh found again. */
  recheck: () => Promise<GhState>;
  /** Drop the kept state, so the next `state` detects again — after the reader chose another gh
   * or turned it off. The shell's answer is kept. */
  forget: () => void;
  /** Calls `listener` each time a run found the kept state stale — GitHub refused gh's sign-in,
   * gh said it has none, or gh is gone — so the next ask reads it again. Answers unsubscribe. */
  onStale: (listener: () => void) => () => void;
  /** `client.ts`'s requests, made by this gh (`gh/transport.ts`). The only way to run it. */
  transport: GitHubTransport;
  /** Stops every gh in flight, and the login shell if detection is asking it; wired to quit. */
  terminateAll: () => void;
};

export type GhDeps = {
  /** Asks the reader's login shell (`shell-env.ts`'s `resolveShellEnv`), stopping when `signal`
   * aborts; kept per launch here. */
  shellEnv: (signal: AbortSignal) => Promise<ShellEnv>;
  /** Whether to use gh at all, read at each detection. */
  useGh: () => boolean;
  /** The gh the reader chose in Settings, checked again (`chosen-gh.ts`), or null for "find it". */
  chosenGh: () => Promise<string | null>;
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
  runTimeoutMs?: number;
  now?: () => number;
};

/** `auth status` makes one request per account; gh sets no timeout on it. */
export const DETECT_TIMEOUT_MS = 10_000;
/** How old a ready answer may be before the next ask reads the sign-in again: the window asks on
 * focus, and this is the interval its own refresh of a pull request keeps (`lib/focus-refresh.ts`'s
 * `FOCUS_REFRESH_MS`), so one return to the window costs at most one `auth status`. */
export const REVERIFY_MS = 5 * 60 * 1000;
/** A backstop: `client.ts`'s own timeout (15 s, the body included) stops a call first. */
const RUN_TIMEOUT_MS = 30_000;
/** Past the largest answer `client.ts` reads (a 16 MiB diff) and its head: the client's cap
 * stops a read first, and this one stops a gh nobody is reading. */
const MAX_OUTPUT_BYTES = 17 * 1024 * 1024;
const MAX_CONCURRENT = 4;
/** How many chunks of stdout wait unread before gh is paused. */
const STDOUT_QUEUE_CHUNKS = 8;

/** `gh auth status --json hosts`, cut to what is read. An unknown `state` is not a parse
 * failure: it is a sign-in gh does not call `success`. `z.object` drops every other key — a
 * `token` field, should a gh ever print one, is gone at the parse. */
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

/** Where a found gh runs from, and with what. */
type Target = { path: string; env: Record<string, string> };

/** One detection's answer: the state, and — when gh answered at all — the binary that gave it
 * and when its sign-in was last read. */
type Detection = { state: GhState; target: Target | null; verifiedAt: number };

export function createGh(deps: GhDeps): Gh {
  const maxConcurrent = deps.maxConcurrent ?? MAX_CONCURRENT;
  const maxOutputBytes = deps.maxOutputBytes ?? MAX_OUTPUT_BYTES;
  const killGraceMs = deps.killGraceMs ?? KILL_GRACE_MS;
  const detectTimeoutMs = deps.detectTimeoutMs ?? DETECT_TIMEOUT_MS;
  const runTimeoutMs = deps.runTimeoutMs ?? RUN_TIMEOUT_MS;
  const now = deps.now ?? Date.now;

  let shell: Promise<ShellEnv> | null = null;
  /** The login shell's stop, while detection is asking it. */
  let shellAsking: AbortController | null = null;
  /** The detection every ask is answered from, and what it settled to once it has. */
  let current: Promise<Detection> | null = null;
  let settled: Detection | null = null;
  /** The next ask reads the sign-in again first (a 401, gh's exit 4). */
  let stale = false;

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
          // Killed by a signal nobody here sent.
          finish({ kind: "stopped", why: "failed" });
        } else {
          finish({ kind: "exited", code });
        }
      });
      if (stdin !== null && running.stdin !== null) {
        // A gh that exits before reading its input closes the pipe; its exit says what happened.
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

  const ask = (target: Target, call: GhCall): Promise<{ exit: GhExit; text: string }> =>
    collect(spawnRun(target, call, new AbortController().signal, detectTimeoutMs));

  /** The sign-in `target` reports now, for a gh already found at `version`. */
  const verify = async (target: Target, version: GhVersion): Promise<Detection> => {
    const status = await ask(target, GH_AUTH_STATUS);
    const state = ((): GhState => {
      switch (status.exit.kind) {
        case "stopped":
          if (status.exit.why === "missing") {
            return { kind: "missing" };
          }
          return status.exit.why === "timeout"
            ? { kind: "signedOut", why: "timeout" }
            : { kind: "signedOut", why: "error" };
        case "exited":
          // With `--json` gh exits 0 whatever the sign-in's state; 4 is "no hosts, no token" from
          // a gh that ran its sign-in check before the command.
          return status.exit.code === 4
            ? { kind: "signedOut", why: "none" }
            : stateFromAuthStatus(status.text, version);
      }
    })();
    return { state, target: state.kind === "missing" ? null : target, verifiedAt: now() };
  };

  const shellOnce = (): Promise<ShellEnv> => {
    if (shell === null) {
      // The last probe's signal is kept until quit, not until it answers: a shell it timed out may
      // still be inside its grace. A new probe stops the old one, whose detection is already
      // replaced.
      shellAsking?.abort();
      const controller = new AbortController();
      shellAsking = controller;
      shell = deps.shellEnv(controller.signal);
    }
    return shell;
  };

  const detect = async (): Promise<Detection> => {
    const nothing = (state: GhState): Detection => ({ state, target: null, verifiedAt: now() });
    if (!deps.useGh()) {
      return nothing({ kind: "off" });
    }
    const chosen = await deps.chosenGh();
    const found = await shellOnce();
    const path =
      chosen ??
      (await findGh({
        shell: found,
        home: deps.home,
        user: deps.user,
        ...(deps.isExecutable === undefined ? {} : { isExecutable: deps.isExecutable }),
      }));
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

  /** Makes `next` the detection every ask is answered from, and keeps what it settles to — unless
   * another has replaced it by then, in which case its answer goes nowhere. */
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
    recheck: async () => {
      shell = null;
      forget();
      return (await detection()).state;
    },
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
      // Each stop removes itself; a Set visits what is left.
      for (const stop of inFlight) {
        stop();
      }
    },
  };
}

/** The app's gh: the reader's login shell asked for where gh is and how it runs, this process's
 * account for the rest, and `cwd` (userData — no repository) to run it in. */
export function createReaderGh(options: Pick<GhDeps, "cwd" | "useGh" | "chosenGh">): Gh {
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
    useGh: options.useGh,
    chosenGh: options.chosenGh,
    base: { HOME: home, USER: account.username, LOGNAME: account.username, TMPDIR: temp },
    home,
    user: account.username,
    cwd: options.cwd,
  });
}
