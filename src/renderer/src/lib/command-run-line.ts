import type { CommandRun, CommandRunState } from "../../../shared/agent-command-ipc";
import type { PressCommand, RunRefusal } from "../stores/agent-command";
import {
  named,
  namedFirst,
  PULL_REQUEST_SETTINGS_PLACE,
  unsafeEntriesPhrase,
  type CommandName,
} from "./agent-command-words";

export const STILL_RUNNING_MS = 10_000;

export type RunLineCopy = "copy" | "copyAgain" | "copyPrompt" | null;

export type RunLine = {
  sentence: string;
  settingsLink: boolean;
  stop: boolean;
  copy: RunLineCopy;
  tail: string | null;
};

export type RunLineInput = {
  run: CommandRun | null;
  press: PressCommand | null;
  onClipboard: boolean;
  name: CommandName;
  now: number;
};

function line(sentence: string, copy: RunLineCopy, extra: Partial<RunLine> = {}): RunLine {
  return { sentence, settingsLink: false, stop: false, copy, tail: null, ...extra };
}

export function runLine({ run, press, onClipboard, name, now }: RunLineInput): RunLine | null {
  if (press?.kind === "refused") {
    return refusedLine(press.code, name, onClipboard);
  }
  if (press?.kind === "none" || run === null) {
    return null;
  }
  return runStateLine(run, now);
}

type Instead = { clause: string; sentence: string };

function insteadOf(onClipboard: boolean): Instead {
  return onClipboard
    ? { clause: "so Reviewer copied the prompt.", sentence: "Reviewer copied the prompt instead." }
    : { clause: "so the prompt is ready.", sentence: "The prompt is ready." };
}

function refusedLine(code: RunRefusal, name: CommandName, onClipboard: boolean): RunLine {
  const copy: RunLineCopy = onClipboard ? "copyAgain" : "copy";
  const instead = insteadOf(onClipboard);
  switch (code) {
    case "exposed":
      return line(`Commands are off for this run of Reviewer, ${instead.clause}`, copy);
    case "shellUnsupported":
      return line(`Reviewer can't run commands in your login shell, ${instead.clause}`, copy);
    case "noCommand":
      return line(`Your command was removed, ${instead.clause}`, copy);
    case "unsafePath":
      return line(
        `Your PATH holds a folder that isn't a full path, so ${named(name)} didn't run. ${instead.sentence} ${PULL_REQUEST_SETTINGS_PLACE} says which folder.`,
        copy,
        { settingsLink: true },
      );
    case "running":
      return line(
        `${namedFirst(name)} from your last press is still running, ${instead.clause}`,
        copy,
      );
    case "noWorktree":
      return line(
        `The pull request's worktree is gone, so ${named(name)} didn't run. ${instead.sentence}`,
        copy,
      );
    case "promptNotWritten":
      return line(
        `Reviewer couldn't write the prompt file, so ${named(name)} didn't run. ${instead.sentence}`,
        copy,
      );
    case "unexpected":
      return line(`Reviewer couldn't start ${named(name)}, ${instead.clause}`, copy);
  }
}

export function elapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min`;
}

function runStateLine(run: CommandRun, now: number): RunLine {
  const name: CommandName = { program: run.program };
  const state = run.state;
  switch (state.kind) {
    case "running": {
      const ran = now - Date.parse(run.startedAt);
      return ran < STILL_RUNNING_MS
        ? line(`Running ${named(name)}.`, null)
        : line(`${namedFirst(name)} is still running (${elapsed(ran)}).`, null, { stop: true });
    }
    case "stopping":
      return line(`Stopping ${named(name)}…`, null);
    case "exited":
      return exitedLine(run, state.code, state.tail);
    case "envStartedNothing":
      return envLine(name, state);
    case "signalled":
      return state.byReader
        ? line(`Stopped ${named(name)}.`, "copyPrompt")
        : line(`${namedFirst(name)} was ended by a signal (${state.signal}).`, "copyPrompt");
    case "didNotStart":
      return line(`Reviewer couldn't start your login shell, ${run.shell}.`, "copyPrompt");
    case "unsafePath":
      return state.entries.length === 0
        ? line(
            `${namedFirst(name)} didn't start: your PATH held a folder that isn't a full path, or one inside the pull request's worktree. Check again in ${PULL_REQUEST_SETTINGS_PLACE} to see which.`,
            "copyPrompt",
            { settingsLink: true },
          )
        : line(
            `${namedFirst(name)} didn't start: your PATH held ${unsafeEntriesPhrase(state.entries)}, where it would find the author's files. Take it out of your PATH in your shell's startup files.`,
            "copyPrompt",
          );
  }
}

type EnvStartedNothing = Extract<CommandRunState, { kind: "envStartedNothing" }>;

function envLine(name: CommandName, state: EnvStartedNothing): RunLine {
  switch (state.code) {
    case 127:
      return line(
        `There was no program named ${named(name)} to start. ${PULL_REQUEST_SETTINGS_PLACE} says what Reviewer finds.`,
        "copyPrompt",
        { settingsLink: true },
      );
    case 126:
      return line(
        `${namedFirst(name)} didn't start. The system said "${state.reason}". ${PULL_REQUEST_SETTINGS_PLACE} says what Reviewer finds.`,
        "copyPrompt",
        { settingsLink: true },
      );
  }
}

function exitedLine(run: CommandRun, code: number, tail: string | null): RunLine {
  const name: CommandName = { program: run.program };
  if (code === 0) {
    return line(`${namedFirst(name)} finished.`, "copyPrompt");
  }
  return line(`${namedFirst(name)} stopped with exit code ${code}.`, "copyPrompt", { tail });
}
