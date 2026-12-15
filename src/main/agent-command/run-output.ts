import { constants as osConstants } from "node:os";
import {
  ENV_REASON_MAX,
  type CommandRunState,
  type EnvExit,
  type UnsafePathEntry,
} from "../../shared/agent-command-ipc";
import { withoutUnshowable } from "../../shared/unshowable";

const TAIL_LINES = 5;
const TAIL_MAX = 600;

export const ENV_NOT_FOUND = 127;
export const ENV_CANNOT_START = 126;

export type OutputEnd =
  | { kind: "tail"; tail: string | null }
  | { kind: "unsafePath"; path: string | null }
  | { kind: "envStartedNothing"; code: EnvExit; reason: string };

export type Exit = { code: number | null; signal: NodeJS.Signals | null };

export type Ending = {
  stopRequested: boolean;
  at: string;
  worktree: string;
  output: (code: number) => Promise<OutputEnd>;
};

export function tailOf(text: string): string | null {
  const kept = withoutUnshowable(text)
    .split("\n")
    .filter((line) => line.trim() !== "");
  const tail = kept.slice(-TAIL_LINES).join("\n");
  if (tail === "") {
    return null;
  }
  return tail.length > TAIL_MAX ? tail.slice(-TAIL_MAX) : tail;
}

export function envRefusal(stderr: string, program: string): string | null {
  const body = stderr.endsWith("\n") ? stderr.slice(0, -1) : stderr;
  const last = body.slice(body.lastIndexOf("\n") + 1);
  const opening = `env: ${program}: `;
  if (!last.startsWith(opening)) {
    return null;
  }
  const reason = withoutUnshowable(last.slice(opening.length)).slice(0, ENV_REASON_MAX);
  return reason === "" ? null : reason;
}

export function unsafePathEntries(path: string, worktree: string | null): UnsafePathEntry[] {
  return path.split(":").flatMap((entry): UnsafePathEntry[] => {
    if (!entry.startsWith("/")) {
      return [{ entry, why: "notFull" }];
    }
    const inside = worktree !== null && (entry === worktree || entry.startsWith(`${worktree}/`));
    return inside ? [{ entry, why: "inWorktree" }] : [];
  });
}

function signalOfExitCode(code: number): string | null {
  const number = code - 128;
  const found = Object.entries(osConstants.signals).find(([, value]) => value === number);
  return found === undefined ? null : found[0];
}

function stateOfOutput(end: OutputEnd, code: number, ending: Ending): CommandRunState {
  const { at } = ending;
  switch (end.kind) {
    case "unsafePath":
      return {
        kind: "unsafePath",
        at,
        entries: end.path === null ? [] : unsafePathEntries(end.path, ending.worktree),
      };
    case "envStartedNothing":
      return { kind: "envStartedNothing", code: end.code, reason: end.reason, at };
    case "tail":
      return { kind: "exited", code, at, tail: end.tail };
  }
}

export async function endedState({ code, signal }: Exit, ending: Ending): Promise<CommandRunState> {
  const { stopRequested, at } = ending;
  if (code === null) {
    return { kind: "signalled", signal: signal ?? "unknown", byReader: stopRequested, at };
  }
  const reported = stopRequested ? signalOfExitCode(code) : null;
  if (reported !== null) {
    return { kind: "signalled", signal: reported, byReader: true, at };
  }
  if (code === 0) {
    return { kind: "exited", code, at, tail: null };
  }
  return stateOfOutput(await ending.output(code), code, ending);
}
