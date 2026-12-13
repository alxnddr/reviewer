import { readSync } from "node:fs";
import { homedir } from "node:os";
import type { StricliProcess } from "@stricli/core";
import { errnoCode, errorMessage } from "../src/shared/errors";

// The context Stricli threads into every command as `this`, plus the one place the
// CLI's exit-code contract is normalized. Stricli owns argument scanning, routing, and
// help; the command bodies own the review domain (reused, never re-derived) and their
// own stdout/stderr/exit code through this context. Keeping the process behind a
// narrow interface is also what lets the command tests drive `run(...)` against
// capturing streams instead of the real process.
//
// Which is why the interface carries the whole process surface a verb reads, not just the
// streams. The working directory a range defaults from, `$RVW_HOME`, the home directory under
// it, the platform the launcher branches on and the draft on fd 0 were each read from the
// global `process` inside a command body, so proving any of them meant mutating the real
// process — `chdir`, a redefined `isTTY`, a redefined `platform` — or building a git repo in a
// temp dir for an assertion that was never about git. They are fields now: the entrypoint fills
// them from the real process, a test fills them with what it is proving, and the command bodies
// read one interface either way.

/** What fd 0 had for us, or why it had nothing. The two failures stay distinct because they
 * mean opposite things to a caller: `tty` is a terminal on fd 0 — nothing was piped and nothing
 * ever will be, so the read would never complete — while `failed` is fd 0 refusing a read that
 * was legitimately attempted. The sentence each becomes is the command's to write. */
export type StdinRead =
  | { readonly ok: true; readonly bytes: string }
  | { readonly ok: false; readonly reason: "tty" }
  | { readonly ok: false; readonly reason: "failed"; readonly message: string };

/** A text read off fd 0 for a verb that needs one and must not wait for it (`rvw add`): what
 * `StdinRead` holds, or `silent` — the pipe still open and nothing on it by `STDIN_PEEK_MS`. */
export type StdinText = StdinRead | { readonly ok: false; readonly reason: "silent" };

/** The command context: the process streams Stricli needs, the settable `exitCode` a command
 * uses to declare its outcome, and the rest of the process a verb is allowed to know about.
 * Extends nothing app-specific — the CLI is a thin shell, so there is no session/db to carry. */
export interface LocalContext {
  readonly process: StricliProcess;
  /** Where the caller is standing: the directory an omitted `--repo` resolves its work-tree
   * toplevel from. A value rather than a getter because `rvw` runs one command and exits — the
   * directory it started in is the one it resolves against. */
  readonly cwd: string;
  /** The environment: `$RVW_HOME` (where an artifact lands when `--out` is omitted) and the
   * base every spawned git's hardened env is built from. Stricli's own `process.env` field is
   * deliberately left unset — those are its two `STRICLI_*` variables, and honoring them would
   * be a behaviour change nobody asked for; this is the CLI's own environment. */
  readonly env: NodeJS.ProcessEnv;
  /** The platform the launcher branches on: Reviewer ships for darwin, and everywhere else the
   * caller is told how to open the artifact by hand. */
  readonly platform: NodeJS.Platform;
  /** The home directory the default reviews dir hangs under (`~/.rvw/reviews`). */
  readonly home: string;
  /** The draft on stdin, read whole. A function rather than a field because reading fd 0 is an
   * effect, and one no verb performs unless the caller actually asked for a piped draft. */
  readonly readStdin: () => StdinRead;
  /** What fd 0 holds within `STDIN_PEEK_MS` (`StdinPeek`). Asked only when a draft folder was found
   * and nothing named a draft, where a piped JSON draft would otherwise be ignored without a word
   * (`peekStdin` says why it is bounded). */
  readonly peekStdin: () => StdinPeek;
  /** A text on fd 0, read whole once it starts, refused as `silent` when nothing has come by
   * `STDIN_PEEK_MS` (`readStdinUnlessIdle` says why). */
  readonly readStdinUnlessIdle: () => StdinText;
}

/** Adapt the real Node process to the interface above for the shipped entrypoint. The streams
 * are the real ones (output reaches the terminal); `exitCode` starts `null` so Stricli's `??=`
 * fills it, and the entrypoint reads it back to set the real `process.exitCode` — so this
 * wrapper needs no write-through to `process`. `null` (not `undefined`) because Stricli types
 * the field `number | string | null`. `home` comes from `homedir()` rather than `$HOME`, which
 * is the one field the process object does not carry. */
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
    readStdin: () => readWholeStdin(processFd0(nodeProcess)),
    peekStdin: () => peekStdin(processFd0(nodeProcess), Date.now),
    readStdinUnlessIdle: () => readStdinUnlessIdle(processFd0(nodeProcess), Date.now),
  };
}

/** The three effects reading fd 0 is made of, injected so the loop below is proven without a
 * real pipe (`context.test.ts`). `read` has `fs.readSync`'s contract: the count of bytes it put
 * in `buffer`, 0 at the end of input, and a throw carrying an errno code. */
export type Fd0 = {
  readonly isTerminal: () => boolean;
  readonly read: (buffer: Uint8Array) => number;
  /** Block for a moment before fd 0 is asked again. */
  readonly pause: () => void;
};

/** How much one read asks fd 0 for: macOS's pipe buffer, so a full pipe is one read. */
export const STDIN_READ_BYTES = 64 * 1024;

/** How long to wait before asking a non-blocking fd 0 again. Long enough that a writer paused
 * for seconds costs a hundred wakeups a second, not a core; short enough that a writer merely a
 * little behind costs a draft nothing a caller would notice. */
const STDIN_RETRY_MS = 10;

/** fd 0, read synchronously and whole — which is what lets a command body stay a plain
 * synchronous function, the same posture as every other read in the CLI, and what lets the
 * entrypoint set `process.exitCode` and let the loop drain with nothing holding it open.
 *
 * The terminal check comes first and is the guard worth having: with a terminal on fd 0 the read
 * can never complete, so `rvw` would hang forever with nothing on either stream — the one failure
 * an agent cannot act on.
 *
 * Then a loop, never one `readFileSync(0)`, because fd 0 is non-blocking in every ordinary run of
 * `rvw`, and a read of a non-blocking pipe that catches up with a writer still writing throws
 * `EAGAIN`, which means "nothing yet", not "failed". `readFileSync` gives up on the first one, so
 * `rvw emit` failed "cannot read draft from stdin: EAGAIN" at random for a draft larger than the
 * pipe, and most of the time for one of megabytes, through a plain `cat draft | rvw emit`. Here
 * `EAGAIN` pauses and asks again, and any other error fails as it always did. The loop is the
 * whole fix, so it must stay: without it the paused-writer test in `exit-gate.test.ts` fails with
 * exactly that `EAGAIN`.
 *
 * Why fd 0 is non-blocking: node builds `process.stdin` the first time its getter is read, and
 * for a pipe that is a stream which sets O_NONBLOCK on the pipe. The bundle reads the getter while
 * it loads, before any line of `cli/` runs. `dist/rvw.js` imports `node:process` as an ES module
 * (the instance found is `vfile`'s `lib/minproc.js`), and node's ES module wrapper for a builtin
 * copies every export of it, `stdin` included. That is the bundler's and node's doing, so no edit
 * under `cli/` can prevent it, and any dependency could add another such import. Two beliefs were
 * tested and found false: that reading `process.stdin.isTTY` here was the cause (the getter has
 * already been read by then, and asking `tty.isatty(0)` instead changed nothing), and that a node
 * parent which touched its own `process.stdin` hands its child a non-blocking fd 0 (node's spawn
 * gives the child a blocking one).
 *
 * The pause is `Atomics.wait` on a buffer nobody notifies: a sleep that keeps the read
 * synchronous. Rejected: asking again at once (a core spinning for as long as the writer is
 * slow), `spawnSync` of `sleep` (a program run for a timer, and a spawn shape
 * `no-github-credentials.test.ts` would rightly refuse), reading `process.stdin` as a stream (an
 * asynchronous command body), and turning O_NONBLOCK off (node has no `fcntl`, and reopening
 * `/dev/stdin` on macOS shares the flag). */
export function readWholeStdin(fd0: Fd0): StdinRead {
  if (fd0.isTerminal()) {
    return { ok: false, reason: "tty" };
  }
  return readToEnd(fd0, []);
}

/** fd 0 as `readWholeStdin` reads it, except that a pipe still open with nothing on it by
 * `STDIN_PEEK_MS` is `silent` instead of waited on. For `rvw add`, whose text is required and
 * whose caller may have forgotten the `< body.md`: an agent's shell often hands a child an open
 * stdin nobody writes to or closes, and a read to the end of that hangs the call with nothing on
 * either stream (measured: killed after 5 s, nothing written). Only the first byte has a deadline.
 * Once anything arrives the read goes on to the end of input, through a slow writer's pauses, as
 * `readWholeStdin` does, because a writer that has started is no idle stdin. */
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

/** The rest of fd 0 after `pieces`, to the end of input. */
function readToEnd(fd0: Fd0, pieces: Uint8Array[]): StdinRead {
  for (;;) {
    // A fresh buffer per read, because the one before it is held in `pieces`.
    const buffer = new Uint8Array(STDIN_READ_BYTES);
    const count = readOnce(fd0, buffer);
    if (typeof count === "string") {
      return { ok: false, reason: "failed", message: count };
    }
    if (count === 0) {
      // Joined before decoding: a character split across two reads decodes whole.
      return { ok: true, bytes: Buffer.concat(pieces).toString("utf8") };
    }
    pieces.push(buffer.subarray(0, count));
  }
}

/** One read of fd 0 that returns something: the byte count, or why it failed. `EAGAIN` is
 * waited through here, so it never reaches the caller as either. */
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

/** How long `peekStdin` waits for a first byte that is not whitespace. A pipe's writer
 * (`cat draft.json |`, `jq … |`) has written by the time the bundle has loaded, so this is slack
 * for a slow one; and it is the whole cost of a folder emit in a shell whose stdin is open and
 * silent, so it stays well under a second. */
export const STDIN_PEEK_MS = 200;

/** The bytes JSON allows between tokens: a stdin holding only these holds no draft. */
const JSON_WHITESPACE = new Set([0x20, 0x09, 0x0a, 0x0d]);

/** What a bounded look at fd 0 found: `text`, a byte that is not JSON whitespace; `none`, a
 * terminal, or the end of input with nothing but whitespace before it; `silent`, the deadline
 * passed with the pipe still open, which is either an agent's idle stdin or a writer slower than
 * the deadline — the two cannot be told apart without waiting. `rvw emit` takes `silent` for no
 * draft and names the draft it read instead of warning (its header says why). */
export type StdinPeek = "text" | "none" | "silent";

/** What fd 0 holds, decided within `STDIN_PEEK_MS`.
 *
 * Bounded because the reason `rvw emit` stopped reading stdin once a draft folder exists still
 * holds: an agent's shell often hands a child an open stdin nobody writes to or closes, and a
 * read to the end would hang the one call that needs no input. Not reading it at all was the
 * other failure: a JSON draft piped beside a stale folder was dropped, and the folder emitted
 * with exit 0. So this reads only until it has its answer: the first byte that is not
 * whitespace (`text`), the end of input (`none`), or the deadline with nothing more arriving
 * (`silent`). A pipe that stays silent is not taken for a draft, but it is not the end of input
 * either: a draft that arrives a second later is still dropped, so it is not called `none`, and a
 * caller that treats it as no draft does so knowing one may have been on its way. `EAGAIN` is fd 0 being non-blocking
 * (`readWholeStdin` says why it always is), which is what lets the deadline be kept at all. The
 * bytes read are dropped: the answer is used only to refuse, never to read the draft. */
export function peekStdin(fd0: Fd0, now: () => number): StdinPeek {
  if (fd0.isTerminal()) {
    return "none";
  }
  const deadline = now() + STDIN_PEEK_MS;
  const buffer = new Uint8Array(STDIN_READ_BYTES);
  for (;;) {
    let count: number;
    try {
      count = fd0.read(buffer);
    } catch (error) {
      if (errnoCode(error) !== "EAGAIN") {
        return "none";
      }
      if (now() >= deadline) {
        return "silent";
      }
      fd0.pause();
      continue;
    }
    if (count === 0) {
      return "none";
    }
    if (buffer.subarray(0, count).some((byte) => !JSON_WHITESPACE.has(byte))) {
      return "text";
    }
    if (now() >= deadline) {
      return "silent";
    }
  }
}

/** The process's own fd 0. The terminal question is `process.stdin.isTTY`, read off the process
 * `buildContext` was given so a test can declare a terminal without touching the real one. It
 * builds nothing: the bundle read the getter while it loaded (see `readWholeStdin`), and the getter
 * hands back the stream it built then. The bytes come from `readSync` on fd 0, never from that
 * stream. */
function processFd0(nodeProcess: NodeJS.Process): Fd0 {
  return {
    isTerminal: () => nodeProcess.stdin.isTTY === true,
    read: (buffer) => readSync(0, buffer),
    pause: () => {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, STDIN_RETRY_MS);
    },
  };
}

// The CLI's entire public contract is these three codes: 0 ready, 1 ran and found problems,
// 2 the shell itself could not run. Commands declare their outcome by
// setting `this.process.exitCode` to one of these; the app wiring maps every other
// path onto them (see `normalizeExitCode` and the app's `determineExitCode`).
export const EXIT_READY = 0;
export const EXIT_PROBLEMS = 1;
export const EXIT_CANNOT_RUN = 2;

/** Collapse the raw `process.exitCode` left after a run into the 0/1/2 contract. A
 * command's own 0/1/2 passes through unchanged. Stricli's argument-scan and routing
 * failures (a bad verb, an unparseable/missing argument) surface as its *negative*
 * ExitCode values, which are not part of our contract and mean "could not run", so they
 * map to 2. A command body that *throws* is handled earlier by the app's
 * `determineExitCode` (Stricli's own `CommandRunError` is a positive 1 that must not be
 * read as our "problems"), so it never reaches here as a bare 1. Any other unexpected
 * value collapses to 2 rather than leaking out uncontained. */
export function normalizeExitCode(raw: number | string | null | undefined): number {
  if (raw === EXIT_PROBLEMS) return EXIT_PROBLEMS;
  if (raw === EXIT_CANNOT_RUN) return EXIT_CANNOT_RUN;
  if (raw === EXIT_READY || raw === null || raw === undefined) return EXIT_READY;
  return EXIT_CANNOT_RUN;
}

/** What a failed write to stdout or stderr does to the exit code: nothing, when the reader went
 * away (`EPIPE` — `rvw diff | head` closing the pipe once it has its lines), and cannot-run for
 * anything else. A reader that stops reading has not made the run fail: the command finished and
 * set its own code, the bytes nobody wanted are dropped, and `| head` behaves as it does for every
 * other tool. Any other write error means output the caller asked for was lost, so the run could
 * not do its job. Returns the code to set, or null to leave the command's own. */
export function outputErrorExitCode(error: unknown): number | null {
  return errnoCode(error) === "EPIPE" ? null : EXIT_CANNOT_RUN;
}
