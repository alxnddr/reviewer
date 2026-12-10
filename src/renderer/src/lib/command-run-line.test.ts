import { describe, expect, it } from "vitest";
import type { CommandRun, CommandRunState } from "../../../shared/agent-command-ipc";
import { githubPullRequestOf } from "../../../shared/pull-request";
import type { PressCommand } from "../stores/agent-command";
import { elapsed, runLine, STILL_RUNNING_MS, type RunLine } from "./command-run-line";

// The line under a press of Review, one test per row of the design's table (A.5 as amended): what
// a run says in each state, what a refused press says it did instead, and which copy each offers.

const PR = githubPullRequestOf({ owner: "acme", repo: "api" }, 91);
const STARTED = "2026-12-10T10:00:00.000Z";
const AT = Date.parse(STARTED);
const HERDR = { program: "review-in-herdr" } as const;
const STARTED_PRESS: PressCommand = { kind: "started" };

function run(state: CommandRunState): CommandRun {
  return {
    pullRequest: PR,
    program: "review-in-herdr",
    startedAs: "review-in-herdr",
    shell: "/bin/zsh",
    startedAt: STARTED,
    state,
  };
}

function said(sentence: string, extra: Partial<RunLine> = {}): RunLine {
  return { sentence, settingsLink: false, stop: false, copy: "copyPrompt", tail: null, ...extra };
}

const ENDED = { at: "2026-12-10T10:00:05.000Z" };

describe("runLine, for a run", () => {
  it("says it is running, under ten seconds", () => {
    expect(
      runLine({
        run: run({ kind: "running" }),
        press: STARTED_PRESS,
        onClipboard: false,
        name: HERDR,
        now: AT + STILL_RUNNING_MS - 1,
      }),
    ).toEqual(said("Running review-in-herdr.", { copy: null }));
  });

  it("says how long and offers Stop from ten seconds on", () => {
    expect(
      runLine({
        run: run({ kind: "running" }),
        press: STARTED_PRESS,
        onClipboard: false,
        name: HERDR,
        now: AT + 34_000,
      }),
    ).toEqual(said("review-in-herdr is still running (34 s).", { copy: null, stop: true }));
  });

  it("says it is stopping", () => {
    expect(
      runLine({
        run: run({ kind: "stopping" }),
        press: null,
        onClipboard: false,
        name: HERDR,
        now: AT,
      }),
    ).toEqual(said("Stopping review-in-herdr…", { copy: null }));
  });

  it("says it finished, with Copy prompt", () => {
    expect(
      runLine({
        run: run({ kind: "exited", code: 0, tail: null, ...ENDED }),
        press: STARTED_PRESS,
        onClipboard: false,
        name: HERDR,
        now: AT,
      }),
    ).toEqual(said("review-in-herdr finished."));
  });

  it("sends the reader to Settings when env could not find the program (127)", () => {
    expect(
      runLine({
        run: run({
          kind: "exited",
          code: 127,
          tail: "env: review-in-herdr: No such file or directory",
          ...ENDED,
        }),
        press: null,
        onClipboard: false,
        name: HERDR,
        now: AT,
      }),
    ).toEqual(
      said(
        "There was no program named review-in-herdr to start. Settings ▸ Pull requests says what Reviewer finds.",
        { settingsLink: true },
      ),
    );
  });

  it("says env found a file of the name it could not run (126)", () => {
    expect(
      runLine({
        run: run({
          kind: "exited",
          code: 126,
          tail: "env: review-in-herdr: Permission denied",
          ...ENDED,
        }),
        press: null,
        onClipboard: false,
        name: HERDR,
        now: AT,
      }),
    ).toEqual(
      said(
        "review-in-herdr didn't start: the file of that name can't be run. Settings ▸ Pull requests says why.",
        { settingsLink: true },
      ),
    );
  });

  it("reads 127 and 126 from the program itself as its own exit, with its last lines", () => {
    // A script whose own command was not found exits 127 too; that is not env's word.
    for (const code of [127, 126]) {
      const tail = "review-in-herdr: line 4: herdr: command not found";
      expect(
        runLine({
          run: run({ kind: "exited", code, tail, ...ENDED }),
          press: null,
          onClipboard: false,
          name: HERDR,
          now: AT,
        }),
      ).toEqual(said(`review-in-herdr stopped with exit code ${code}.`, { tail }));
    }
  });

  it("reads env's words about another name as the program's own: a script whose interpreter is missing", () => {
    // `#!/usr/bin/env python` with no python: the script started, and its own env answered.
    for (const [code, tail] of [
      [127, "env: python: No such file or directory"],
      [126, "env: node: Permission denied"],
    ] as const) {
      expect(
        runLine({
          run: run({ kind: "exited", code, tail, ...ENDED }),
          press: null,
          onClipboard: false,
          name: HERDR,
          now: AT,
        }),
      ).toEqual(said(`review-in-herdr stopped with exit code ${code}.`, { tail }));
    }
  });

  it("knows env's words about a program written from the home folder, which env names by its full path", () => {
    expect(
      runLine({
        run: {
          ...run({
            kind: "exited",
            code: 127,
            tail: "env: /Users/me/bin/review: No such file or directory",
            ...ENDED,
          }),
          program: "~/bin/review",
          startedAs: "/Users/me/bin/review",
        },
        press: null,
        onClipboard: false,
        name: { program: "~/bin/review" },
        now: AT,
      }),
    ).toEqual(
      said(
        "There was no program named ~/bin/review to start. Settings ▸ Pull requests says what Reviewer finds.",
        { settingsLink: true },
      ),
    );
  });

  it("gives any other exit code with the program's last lines", () => {
    expect(
      runLine({
        run: run({ kind: "exited", code: 3, tail: "herdr: no server", ...ENDED }),
        press: null,
        onClipboard: false,
        name: HERDR,
        now: AT,
      }),
    ).toEqual(said("review-in-herdr stopped with exit code 3.", { tail: "herdr: no server" }));
  });

  it("says the reader stopped it", () => {
    expect(
      runLine({
        run: run({ kind: "signalled", signal: "SIGTERM", byReader: true, ...ENDED }),
        press: null,
        onClipboard: false,
        name: HERDR,
        now: AT,
      }),
    ).toEqual(said("Stopped review-in-herdr."));
  });

  it("names a signal the reader did not send", () => {
    expect(
      runLine({
        run: run({ kind: "signalled", signal: "SIGKILL", byReader: false, ...ENDED }),
        press: null,
        onClipboard: false,
        name: HERDR,
        now: AT,
      }),
    ).toEqual(said("review-in-herdr was ended by a signal (SIGKILL)."));
  });

  it("names the login shell that could not start", () => {
    expect(
      runLine({
        run: run({ kind: "didNotStart" }),
        press: null,
        onClipboard: false,
        name: HERDR,
        now: AT,
      }),
    ).toEqual(said("Reviewer couldn't start your login shell, /bin/zsh."));
  });

  it("says the run script started nothing because of the PATH, and names the folders", () => {
    const ended = (entries: Extract<CommandRunState, { kind: "unsafePath" }>["entries"]) =>
      runLine({
        run: run({ kind: "unsafePath", entries, ...ENDED }),
        press: null,
        onClipboard: false,
        name: HERDR,
        now: AT,
      });
    expect(ended([{ entry: "/w/acme/api-91/bin", why: "inWorktree" }])).toEqual(
      said(
        `review-in-herdr didn't start: your PATH held "/w/acme/api-91/bin", a folder inside the pull request's worktree, where it would find the author's files. Take it out of your PATH in your shell's startup files.`,
      ),
    );
    expect(
      ended([
        { entry: ".", why: "notFull" },
        { entry: "/w/acme/api-91/bin", why: "inWorktree" },
      ])?.sentence,
    ).toContain(
      `held ".", a folder that isn't a full path, and "/w/acme/api-91/bin", a folder inside`,
    );
    // The script's PATH could not be read back.
    expect(ended([])).toEqual(
      said(
        "review-in-herdr didn't start: your PATH held a folder that isn't a full path, or one inside the pull request's worktree. Check again in Settings ▸ Pull requests to see which.",
        { settingsLink: true },
      ),
    );
  });

  it("draws nothing with no run and no press, or for a press that only copied", () => {
    expect(
      runLine({ run: null, press: null, onClipboard: false, name: HERDR, now: AT }),
    ).toBeNull();
    expect(
      runLine({
        run: run({ kind: "running" }),
        press: { kind: "none" },
        onClipboard: true,
        name: HERDR,
        now: AT,
      }),
    ).toBeNull();
  });
});

describe("runLine, for a press main refused", () => {
  const refused = (code: Extract<PressCommand, { kind: "refused" }>["code"], onClipboard = true) =>
    runLine({
      run: null,
      press: { kind: "refused", code },
      onClipboard,
      name: HERDR,
      now: AT,
    });

  it("says commands are off on an exposed run, and that it copied the prompt", () => {
    expect(refused("exposed")).toEqual(
      said("Commands are off for this run of Reviewer, so Reviewer copied the prompt.", {
        copy: "copyAgain",
      }),
    );
  });

  it("says the prompt is ready, with Copy, when the copy was skipped", () => {
    expect(refused("exposed", false)).toEqual(
      said("Commands are off for this run of Reviewer, so the prompt is ready.", { copy: "copy" }),
    );
  });

  it("says the prompt file could not be written", () => {
    expect(refused("promptNotWritten")).toEqual(
      said(
        "Reviewer couldn't write the prompt file, so review-in-herdr didn't run. Reviewer copied the prompt instead.",
        { copy: "copyAgain" },
      ),
    );
  });

  it("says the command was removed meanwhile", () => {
    expect(refused("noCommand")).toEqual(
      said("Your command was removed, so Reviewer copied the prompt.", { copy: "copyAgain" }),
    );
  });

  it("says the worktree is gone", () => {
    expect(refused("noWorktree", false)).toEqual(
      said(
        "The pull request's worktree is gone, so review-in-herdr didn't run. The prompt is ready.",
        {
          copy: "copy",
        },
      ),
    );
  });

  it("says the last press's run is still going", () => {
    expect(refused("running")).toEqual(
      said(
        "review-in-herdr from your last press is still running, so Reviewer copied the prompt.",
        {
          copy: "copyAgain",
        },
      ),
    );
  });

  it("says the login shell is one Reviewer does not run commands in", () => {
    expect(refused("shellUnsupported")).toEqual(
      said("Reviewer can't run commands in your login shell, so Reviewer copied the prompt.", {
        copy: "copyAgain",
      }),
    );
  });

  it("says the PATH holds a folder that is not a full path, and that Settings says which", () => {
    expect(refused("unsafePath")).toEqual(
      said(
        "Your PATH holds a folder that isn't a full path, so review-in-herdr didn't run. Reviewer copied the prompt instead. Settings ▸ Pull requests says which folder.",
        { copy: "copyAgain", settingsLink: true },
      ),
    );
  });

  it("says Reviewer could not start it when the call itself failed", () => {
    expect(refused("unexpected")).toEqual(
      said("Reviewer couldn't start review-in-herdr, so Reviewer copied the prompt.", {
        copy: "copyAgain",
      }),
    );
  });

  it("wins over an older run of the same pull request", () => {
    expect(
      runLine({
        run: run({ kind: "exited", code: 0, tail: null, ...ENDED }),
        press: { kind: "refused", code: "noWorktree" },
        onClipboard: true,
        name: HERDR,
        now: AT,
      })?.sentence,
    ).toBe(
      "The pull request's worktree is gone, so review-in-herdr didn't run. Reviewer copied the prompt instead.",
    );
  });
});

describe("elapsed", () => {
  it("counts seconds under a minute and minutes after", () => {
    expect(elapsed(9_999)).toBe("9 s");
    expect(elapsed(59_999)).toBe("59 s");
    expect(elapsed(125_000)).toBe("2 min");
  });
});
