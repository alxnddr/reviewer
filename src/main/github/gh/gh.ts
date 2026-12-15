import { spawn, type ChildProcess } from "node:child_process";
import { homedir, tmpdir, userInfo } from "node:os";
import { GH_MIN_VERSION, type GhVersion } from "../../../shared/github-posting";
import { errnoCode } from "../../../shared/errors";
import { KILL_GRACE_MS, killChild, terminateThenKill } from "../../process-group";
import type { GitHubTransport } from "../client";
import { stateFromAuthStatus, type GhState } from "./auth-status";
import {
  ghArgv,
  GH_AUTH_STATUS,
  GH_VERSION,
  ghStdin,
  parseGhVersion,
  versionAtLeast,
  type GhCall,
} from "./call";
import { createDetector, type Detection, type Target } from "./detector";
import { ghEnv } from "./env";
import { findGh, resolveShellEnv, type ShellEnv } from "./shell-env";
import { ghTransport, type GhReady } from "./transport";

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

const DETECT_TIMEOUT_MS = 10_000;
const RUN_TIMEOUT_MS = 30_000;
const MAX_OUTPUT_BYTES = 17 * 1024 * 1024;
const MAX_CONCURRENT = 4;
const STDOUT_QUEUE_CHUNKS = 8;
const GH_NO_AUTH = 4;

type Slots = { take: (go: () => void) => void; release: () => void };

function createSlots(max: number): Slots {
  let active = 0;
  const waiting: (() => void)[] = [];
  return {
    take: (go) => {
      if (active < max) {
        active += 1;
        go();
      } else {
        waiting.push(go);
      }
    },
    release: () => {
      const next = waiting.shift();
      if (next === undefined) {
        active -= 1;
      } else {
        next();
      }
    },
  };
}

type Runs = {
  cwd: string;
  slots: Slots;
  inFlight: Set<() => void>;
  maxOutputBytes: number;
  killGraceMs: number;
};

type RunSpec = { target: Target; call: GhCall; signal: AbortSignal; timeoutMs: number };

type RunState = {
  runs: Runs;
  spec: RunSpec;
  exit: PromiseWithResolvers<GhExit>;
  onAbort: () => void;
  feed: ReadableStreamDefaultController<Uint8Array> | null;
  child: ChildProcess | null;
  stopped: GhStop | null;
  finished: boolean;
  holdsSlot: boolean;
  cancelGrace?: () => void;
  timer?: ReturnType<typeof setTimeout>;
};

function finish(run: RunState, result: GhExit): void {
  if (run.finished) {
    return;
  }
  run.finished = true;
  clearTimeout(run.timer);
  run.cancelGrace?.();
  run.spec.signal.removeEventListener("abort", run.onAbort);
  run.runs.inFlight.delete(run.onAbort);
  if (result.kind === "exited") {
    run.feed?.close();
  } else {
    run.feed?.error(new Error(`gh stopped: ${result.why}`));
  }
  if (run.holdsSlot) {
    run.runs.slots.release();
  }
  run.exit.resolve(result);
}

function stop(run: RunState, why: GhStop): void {
  if (run.finished || run.stopped !== null) {
    return;
  }
  run.stopped = why;
  if (run.child === null) {
    finish(run, { kind: "stopped", why });
    return;
  }
  const running = run.child;
  // Kill the process group: gh may start /usr/bin/security to read its keychain item.
  const kill = (killSignal: NodeJS.Signals): void => killChild(running, killSignal, true);
  if (why === "overflow") {
    kill("SIGKILL");
  } else {
    run.cancelGrace = terminateThenKill(kill, run.runs.killGraceMs);
  }
}

function watch(run: RunState, running: ChildProcess, out: NodeJS.ReadableStream): void {
  let bytes = 0;
  out.on("data", (chunk: Buffer) => {
    if (run.stopped !== null) {
      return;
    }
    bytes += chunk.length;
    if (bytes > run.runs.maxOutputBytes) {
      stop(run, "overflow");
      return;
    }
    run.feed?.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
    if ((run.feed?.desiredSize ?? 1) <= 0) {
      out.pause();
    }
  });
  running.on("error", (error) => {
    const code = errnoCode(error);
    run.stopped ??= code === "ENOENT" || code === "EACCES" ? "missing" : "failed";
    finish(run, { kind: "stopped", why: run.stopped });
  });
  running.on("close", (code) => {
    if (run.stopped !== null) {
      finish(run, { kind: "stopped", why: run.stopped });
    } else if (code === null) {
      finish(run, { kind: "stopped", why: "failed" });
    } else {
      finish(run, { kind: "exited", code });
    }
  });
}

function start(run: RunState): void {
  const { target, call, timeoutMs } = run.spec;
  const stdin = ghStdin(call);
  try {
    run.child = spawn(target.path, [...ghArgv(call)], {
      cwd: run.runs.cwd,
      env: target.env,
      stdio: [stdin === null ? "ignore" : "pipe", "pipe", "ignore"],
      detached: true,
    });
  } catch {
    finish(run, { kind: "stopped", why: "failed" });
    return;
  }
  const running = run.child;
  if (running.stdout === null) {
    finish(run, { kind: "stopped", why: "failed" });
    return;
  }
  run.timer = setTimeout(() => stop(run, "timeout"), timeoutMs);
  watch(run, running, running.stdout);
  if (stdin !== null && running.stdin !== null) {
    running.stdin.on("error", () => {});
    running.stdin.end(stdin);
  }
}

function spawnRun(runs: Runs, spec: RunSpec): GhRun {
  const run: RunState = {
    runs,
    spec,
    exit: Promise.withResolvers<GhExit>(),
    onAbort: () => stop(run, "cancelled"),
    feed: null,
    child: null,
    stopped: null,
    finished: false,
    holdsSlot: false,
  };
  const stdout = new ReadableStream<Uint8Array>(
    {
      start: (controller) => {
        run.feed = controller;
      },
      pull: () => {
        run.child?.stdout?.resume();
      },
      cancel: () => stop(run, "cancelled"),
    },
    { highWaterMark: STDOUT_QUEUE_CHUNKS },
  );
  if (spec.signal.aborted) {
    finish(run, { kind: "stopped", why: "cancelled" });
    return { stdout, exit: run.exit.promise };
  }
  spec.signal.addEventListener("abort", run.onAbort, { once: true });
  runs.inFlight.add(run.onAbort);
  runs.slots.take(() => {
    if (run.finished) {
      runs.slots.release();
      return;
    }
    run.holdsSlot = true;
    start(run);
  });
  return { stdout, exit: run.exit.promise };
}

type Answer = { exit: GhExit; text: string };

async function collect(run: GhRun): Promise<Answer> {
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

type Ask = (target: Target, call: GhCall) => Promise<Answer>;

function signedInState(status: Answer, version: GhVersion): GhState {
  switch (status.exit.kind) {
    case "stopped":
      return status.exit.why === "missing" ? { kind: "missing" } : { kind: "signedOut" };
    case "exited":
      // 4 is "no hosts, no token" from a gh that ran its sign-in check before the command.
      return status.exit.code === GH_NO_AUTH
        ? { kind: "signedOut" }
        : stateFromAuthStatus(status.text, version);
  }
}

type Probe = { deps: GhDeps; ask: Ask; now: () => number };

async function verify(probe: Probe, target: Target, version: GhVersion): Promise<Detection> {
  const state = signedInState(await probe.ask(target, GH_AUTH_STATUS), version);
  return { state, target: state.kind === "missing" ? null : target, verifiedAt: probe.now() };
}

async function detect(probe: Probe, shell: Promise<ShellEnv>): Promise<Detection> {
  const { deps } = probe;
  const nothing = (state: GhState): Detection => ({ state, target: null, verifiedAt: probe.now() });
  const found = await shell;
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
  const version = await probe.ask(target, GH_VERSION);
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
  return verify(probe, target, parsed);
}

export function createGh(deps: GhDeps): Gh {
  const runs: Runs = {
    cwd: deps.cwd,
    slots: createSlots(deps.maxConcurrent ?? MAX_CONCURRENT),
    inFlight: new Set(),
    maxOutputBytes: deps.maxOutputBytes ?? MAX_OUTPUT_BYTES,
    killGraceMs: deps.killGraceMs ?? KILL_GRACE_MS,
  };
  const detectTimeoutMs = deps.detectTimeoutMs ?? DETECT_TIMEOUT_MS;
  const runTimeoutMs = deps.runTimeoutMs ?? RUN_TIMEOUT_MS;
  const ask: Ask = (target, call) =>
    collect(
      spawnRun(runs, {
        target,
        call,
        signal: new AbortController().signal,
        timeoutMs: detectTimeoutMs,
      }),
    );
  const probe: Probe = { deps, ask, now: deps.now ?? Date.now };
  const detector = createDetector({
    shellEnv: deps.shellEnv,
    detect: (shell) => detect(probe, shell),
    verify: (target, version) => verify(probe, target, version),
    now: probe.now,
  });
  const ready = async (): Promise<GhReady | null> => {
    const { state, target } = await detector.detection();
    if (state.kind !== "ready" || target === null) {
      return null;
    }
    return {
      version: state.version,
      run: (call, signal) => spawnRun(runs, { target, call, signal, timeoutMs: runTimeoutMs }),
    };
  };
  const staleListeners = new Set<() => void>();
  const tellStale = (): void => {
    for (const listener of staleListeners) {
      listener();
    }
  };
  return {
    state: async () => (await detector.detection()).state,
    forget: detector.forget,
    onStale: (listener) => {
      staleListeners.add(listener);
      return () => {
        staleListeners.delete(listener);
      };
    },
    transport: ghTransport({
      ready,
      stale: () => {
        detector.markStale();
        tellStale();
      },
      forget: () => {
        detector.forget();
        tellStale();
      },
    }),
    terminateAll: () => {
      detector.stopProbe();
      for (const stopRun of runs.inFlight) {
        stopRun();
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
