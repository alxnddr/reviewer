import type { CommandRun } from "../../../shared/agent-command-ipc";
import { withoutUnshowable } from "../../../shared/unshowable";
import type { PressCommand, RunRefusal } from "../stores/agent-command";
import {
  named,
  namedFirst,
  PULL_REQUEST_SETTINGS_PLACE,
  unsafeEntriesPhrase,
  type CommandName,
} from "./agent-command-words";

// The line under a press of Review once the reader has a command (`components/CommandRunLine.tsx`),
// as data: its sentence, whether it offers Stop, which copy it offers, and the program's last lines.
// One function for the queue's row, Review Pull Request…'s result and the overview's callout, so a
// run reads the same wherever it is drawn.
//
// **What it says comes first from this surface's own press, then from the run.** A press main
// refused says what Review did instead (copied the prompt, or has it ready when the copy was
// skipped because the reader left), because that is what happened on this press; otherwise the
// pull request's latest run, wherever it was started, says where it is. Neither: no line.
//
// **"Still running" is ten seconds in**, with Stop: a run that is still going after that is either
// an agent starting (herdr's `agent start` waits up to 30 s) or a program waiting on something,
// and only the reader knows which. There is no timeout: the program is theirs. The seconds come
// from the caller's clock, which ticks once a second while a run is out.
//
// **An ended run offers Copy prompt**, which writes the clipboard on that press, the reader's own
// act: a run that failed leaves the prompt one press away, and one that finished may still be
// wanted by hand. The last lines a failed program wrote are its own words, so they are handed on
// as main scrubbed them and drawn as a block, never as Reviewer's sentence.

/** When a running line starts saying how long, with Stop. */
export const STILL_RUNNING_MS = 10_000;

/** The copy a line offers: none; `copy` (the prompt is ready, the clipboard was not written);
 * `copyAgain` (the press copied it); `copyPrompt` (a run started, nothing was copied). */
export type RunLineCopy = "copy" | "copyAgain" | "copyPrompt" | null;

export type RunLine = {
  sentence: string;
  /** The sentence names `PULL_REQUEST_SETTINGS_PLACE`, drawn as the link there. */
  settingsLink: boolean;
  stop: boolean;
  copy: RunLineCopy;
  /** The program's last lines, as written, for a run that stopped with an error. */
  tail: string | null;
};

export type RunLineInput = {
  /** The pull request's latest run, from the command store, or null. */
  run: CommandRun | null;
  /** What this surface's last press came to, or null for none here. */
  press: PressCommand | null;
  /** Whether this surface's press put the prompt on the clipboard. */
  onClipboard: boolean;
  /** The program the reader's saved line starts, for a refusal, which has no run to name it. */
  name: CommandName;
  now: number;
};

function line(sentence: string, copy: RunLineCopy, extra: Partial<RunLine> = {}): RunLine {
  return { sentence, settingsLink: false, stop: false, copy, tail: null, ...extra };
}

/** The line, or null when there is nothing to say. */
export function runLine({ run, press, onClipboard, name, now }: RunLineInput): RunLine | null {
  if (press?.kind === "refused") {
    return refusedLine(press.code, name, onClipboard);
  }
  if (press?.kind === "none" || run === null) {
    return null;
  }
  return runStateLine(run, now);
}

/** What a refused press did instead, as the end of a sentence ("…, so Reviewer copied the
 * prompt.") and as a sentence of its own, for a refusal whose first sentence already has a "so". */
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

/** "34 s", "2 min". */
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

/** `env`'s codes when it starts nothing: 127 with no file of the name to start, 126 with one it
 * passed over (a folder, a file that is not executable). A program's own exit may be either, and
 * a script's own `env` writes the same words about another name: a `#!/usr/bin/env python` script
 * with no `python` exits 127 with `env: python: No such file or directory`, after Settings had
 * named the script. So a line reads as `env` starting nothing only when it names the program word
 * the run handed `env` (`CommandRun.startedAs`), exactly; any other is the program's own, shown
 * with its exit code and its lines. */
const NOT_FOUND = 127;
const NOT_RUNNABLE = 126;

/** Whether the run's last line is `env` saying it could not start `startedAs`, for `reason`. The
 * tail was scrubbed by main (`withoutUnshowable`), so the word is too before the two are compared. */
function envSaid(tail: string | null, startedAs: string, reason: string): boolean {
  const last = tail?.split("\n").at(-1);
  return last === `env: ${withoutUnshowable(startedAs)}: ${reason}`;
}

function exitedLine(run: CommandRun, code: number, tail: string | null): RunLine {
  const name: CommandName = { program: run.program };
  if (code === 0) {
    return line(`${namedFirst(name)} finished.`, "copyPrompt");
  }
  if (code === NOT_FOUND && envSaid(tail, run.startedAs, "No such file or directory")) {
    return line(
      `There was no program named ${named(name)} to start. ${PULL_REQUEST_SETTINGS_PLACE} says what Reviewer finds.`,
      "copyPrompt",
      { settingsLink: true },
    );
  }
  if (code === NOT_RUNNABLE && envSaid(tail, run.startedAs, "Permission denied")) {
    return line(
      `${namedFirst(name)} didn't start: the file of that name can't be run. ${PULL_REQUEST_SETTINGS_PLACE} says why.`,
      "copyPrompt",
      { settingsLink: true },
    );
  }
  return line(`${namedFirst(name)} stopped with exit code ${code}.`, "copyPrompt", { tail });
}
