import { readSync } from "node:fs";
import { homedir } from "node:os";
import type { StricliProcess } from "@stricli/core";
import { errnoCode, errorMessage } from "../src/shared/errors";

export type StdinRead =
  | { readonly ok: true; readonly bytes: string }
  | { readonly ok: false; readonly reason: "tty" }
  | { readonly ok: false; readonly reason: "failed"; readonly message: string };

export type StdinText = StdinRead | { readonly ok: false; readonly reason: "silent" };

export interface LocalContext {
  readonly process: StricliProcess;
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly platform: NodeJS.Platform;
  readonly home: string;
  readonly readStdinUnlessIdle: () => StdinText;
}

export function buildContext(nodeProcess: NodeJS.Process): LocalContext {
  return {
    process: {
      stdout: nodeProcess.stdout,
      stderr: nodeProcess.stderr,
      exitCode: null,
    },
    cwd: nodeProcess.cwd(),
    env: nodeProcess.env,
    platform: nodeProcess.platform,
    home: homedir(),
    readStdinUnlessIdle: () => readStdinUnlessIdle(processFd0(nodeProcess), Date.now),
  };
}

export type Fd0 = {
  readonly isTerminal: () => boolean;
  readonly read: (buffer: Uint8Array) => number;
  readonly pause: () => void;
};

export const STDIN_READ_BYTES = 64 * 1024;

const STDIN_RETRY_MS = 10;

// fd 0 is non-blocking in the bundle (node's ESM wrapper for node:process builds process.stdin),
// so EAGAIN means "not yet": loop, never readFileSync(0).
export function readStdinUnlessIdle(fd0: Fd0, now: () => number): StdinText {
  if (fd0.isTerminal()) {
    return { ok: false, reason: "tty" };
  }
  const deadline = now() + STDIN_PEEK_MS;
  const first = new Uint8Array(STDIN_READ_BYTES);
  for (;;) {
    let count: number;
    try {
      count = fd0.read(first);
    } catch (error) {
      if (errnoCode(error) !== "EAGAIN") {
        return { ok: false, reason: "failed", message: errorMessage(error) };
      }
      if (now() >= deadline) {
        return { ok: false, reason: "silent" };
      }
      fd0.pause();
      continue;
    }
    return count === 0 ? { ok: true, bytes: "" } : readToEnd(fd0, [first.subarray(0, count)]);
  }
}

function readToEnd(fd0: Fd0, pieces: Uint8Array[]): StdinRead {
  for (;;) {
    const buffer = new Uint8Array(STDIN_READ_BYTES);
    const count = readOnce(fd0, buffer);
    if (typeof count === "string") {
      return { ok: false, reason: "failed", message: count };
    }
    if (count === 0) {
      // Joined before decoding so a character split across two reads decodes whole.
      return { ok: true, bytes: Buffer.concat(pieces).toString("utf8") };
    }
    pieces.push(buffer.subarray(0, count));
  }
}

function readOnce(fd0: Fd0, buffer: Uint8Array): number | string {
  for (;;) {
    try {
      return fd0.read(buffer);
    } catch (error) {
      if (errnoCode(error) !== "EAGAIN") {
        return errorMessage(error);
      }
      fd0.pause();
    }
  }
}

export const STDIN_PEEK_MS = 200;

function processFd0(nodeProcess: NodeJS.Process): Fd0 {
  return {
    isTerminal: () => nodeProcess.stdin.isTTY === true,
    read: (buffer) => readSync(0, buffer),
    pause: () => {
      // A synchronous sleep; spawning sleep(1) would be a spawn the credentials test refuses.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, STDIN_RETRY_MS);
    },
  };
}

export const EXIT_READY = 0;
export const EXIT_PROBLEMS = 1;
export const EXIT_CANNOT_RUN = 2;

export function normalizeExitCode(raw: number | string | null | undefined): number {
  if (raw === EXIT_PROBLEMS) return EXIT_PROBLEMS;
  if (raw === EXIT_CANNOT_RUN) return EXIT_CANNOT_RUN;
  if (raw === EXIT_READY || raw === null || raw === undefined) return EXIT_READY;
  return EXIT_CANNOT_RUN;
}

export function outputErrorExitCode(error: unknown): number | null {
  return errnoCode(error) === "EPIPE" ? null : EXIT_CANNOT_RUN;
}
