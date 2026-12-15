import { describe, expect, it } from "vitest";
import { COMMAND_VALUES } from "../../../shared/agent-command";
import type { AgentCommandStatus, PassedOver } from "../../../shared/agent-command-ipc";
import {
  calloutRunHint,
  checkLine,
  commandName,
  dialogRunLine,
  queueCommandLine,
  queueRunHint,
  runTarget,
  stillRunningHint,
  valueMeaning,
} from "./agent-command-words";

const SAVED: AgentCommandStatus = {
  command: "review-in-herdr {worktree} {prompt_file} {title}",
  refused: null,
  check: { kind: "notChecked" },
  shell: { name: "zsh", family: "zsh" },
  off: null,
};
const MISSING: AgentCommandStatus = {
  ...SAVED,
  check: {
    kind: "notFound",
    program: "review-in-herdr",
    searched: true,
    shellMeaning: null,
    passedOver: null,
  },
};
const HERDR = { program: "review-in-herdr" } as const;

describe("checkLine", () => {
  const found = (path: string, shellMeaning: "alias" | "shell" | null = null) =>
    ({ kind: "found", program: "review-in-herdr", path, shellMeaning }) as const;
  const notFound = (
    program: string,
    shellMeaning: "alias" | "shell" | null,
    passedOver: PassedOver | null = null,
  ) => ({ kind: "notFound", program, searched: true, shellMeaning, passedOver }) as const;
  const notAt = (program: string, passedOver: PassedOver | null = null) =>
    ({ kind: "notFound", program, searched: false, shellMeaning: null, passedOver }) as const;

  it("says the check is out, then names the file Review will start", () => {
    expect(checkLine({ kind: "checking" }, HERDR)).toEqual({
      sentence: "Saved. Checking which file review-in-herdr is…",
      tone: "plain",
      checkAgain: false,
    });
    expect(checkLine(found("/Users/lee/.local/bin/review-in-herdr"), HERDR)).toEqual({
      sentence: "Saved. Review will start /Users/lee/.local/bin/review-in-herdr.",
      tone: "found",
      checkAgain: true,
    });
    expect(
      checkLine(
        found(
          "/Users/lee/Library/Application Support/Toolbox/versions/2.3.1/node_modules/.bin/claude",
        ),
        { program: "claude" },
      ).sentence,
    ).toBe("Saved. Review will start /Users/…/Toolbox/versions/2.3.1/node_modules/.bin/claude.");
  });

  it("says the file is what Review starts when the shell also has an alias or its own of the name", () => {
    expect(checkLine(found("/opt/bin/review-in-herdr", "alias"), HERDR)).toEqual({
      sentence:
        "Saved. Review will start /opt/bin/review-in-herdr. Your shell also has an alias named review-in-herdr, which a terminal would run instead; Review never runs an alias. To run what the alias does, put it in a script and name the script here.",
      tone: "found",
      checkAgain: true,
    });
    expect(
      checkLine({ ...found("/bin/echo", "shell"), program: "echo" }, { program: "echo" }).sentence,
    ).toBe(
      "Saved. Review will start /bin/echo. Your shell also has its own echo, a function or a command built into it, which a terminal would run instead; Review never runs it. To run that, put it in a script and name the script here.",
    );
  });

  it("says why there is no file to start: none, an alias, part of the shell, or one passed over", () => {
    expect(checkLine(notFound("review-in-herdr", null), HERDR)).toEqual({
      sentence:
        "No folder on your PATH holds a program named review-in-herdr, so Review's run would fail. Check the name, and that it is on the PATH your terminal uses.",
      tone: "missing",
      checkAgain: true,
    });
    expect(checkLine(notFound("review-in-herdr", "alias"), HERDR).sentence).toBe(
      "review-in-herdr is an alias in your shell, and no folder on your PATH holds a program of that name. Review starts only programs, never an alias, so its run would fail. Put what the alias does in a script and name the script here.",
    );
    expect(checkLine(notFound("review", "shell"), { program: "review" }).sentence).toBe(
      "review is part of your shell, a function or a command built into it, and no folder on your PATH holds a program of that name. Review starts only programs, so its run would fail. Put what it does in a script and name the script here.",
    );
    expect(
      checkLine(
        notFound("review-in-herdr", null, {
          path: "/opt/bin/review-in-herdr",
          why: "notExecutable",
        }),
        HERDR,
      ).sentence,
    ).toBe(
      "/opt/bin/review-in-herdr isn't executable, and no other folder on your PATH holds a program named review-in-herdr, so Review's run would fail. Make it executable with chmod +x.",
    );
    expect(
      checkLine(notFound("tool", "alias", { path: "/opt/bin/tool", why: "folder" }), {
        program: "tool",
      }).sentence,
    ).toBe(
      "/opt/bin/tool is a folder, not a program, and no other folder on your PATH holds a program named tool, so Review's run would fail. Check the name. tool is also an alias in your shell, which Review never runs.",
    );
    expect(
      checkLine(
        notAt("~/bin/review", {
          path: "/Users/lee/bin/review",
          why: "interpreterMissing",
        }),
        { program: "~/bin/review" },
      ).sentence,
    ).toBe(
      "/Users/lee/bin/review is a script whose #! line names a program that isn't there, so Review's run would fail. Fix its first line.",
    );
    expect(checkLine(notAt("~/bin/review"), { program: "~/bin/review" }).sentence).toBe(
      "There's no file at ~/bin/review, so Review's run would fail. Check the path.",
    );
  });

  it("says the home is a folder, not a program, for ~ and ~/, and looks a bare name up", () => {
    const home: PassedOver = { path: "/Users/lee", why: "folder" };
    expect(checkLine(notAt("~", home), { program: "~" }).sentence).toBe(
      "/Users/lee is a folder, not a program, so Review's run would fail. Check the name.",
    );
    expect(
      checkLine(notAt("~/", { path: "/Users/lee/", why: "folder" }), { program: "~/" }).sentence,
    ).toBe("/Users/lee/ is a folder, not a program, so Review's run would fail. Check the name.");
    expect(
      checkLine(notFound("tool", null, { path: "/opt/bin/tool", why: "folder" }), {
        program: "tool",
      }).sentence,
    ).toBe(
      "/opt/bin/tool is a folder, not a program, and no other folder on your PATH holds a program named tool, so Review's run would fail. Check the name.",
    );
  });

  it("names the PATH folders that stop Review, and the rest", () => {
    expect(
      checkLine(
        {
          kind: "unsafePath",
          program: "review-in-herdr",
          entries: [{ entry: ".", why: "notFull" }],
        },
        HERDR,
      ),
    ).toEqual({
      sentence:
        "Your PATH holds \".\", a folder that isn't a full path. Your command starts in the pull request's folder, where that would find the author's files, so Review copies the prompt instead of running it. Take it out of your PATH in your shell's startup files.",
      tone: "missing",
      checkAgain: true,
    });
    const entries = [".", "", "bin", "."].map((entry) => ({ entry, why: "notFull" }) as const);
    expect(checkLine({ kind: "unsafePath", program: "x", entries }, HERDR).sentence).toContain(
      'Your PATH holds ".", an empty entry and "bin", folders that aren\'t full paths.',
    );
    expect(checkLine({ kind: "noAnswer" }, HERDR)).toEqual({
      sentence: "Your login shell didn't answer in time when Reviewer asked it for its PATH.",
      tone: "plain",
      checkAgain: true,
    });
    expect(checkLine({ kind: "notChecked" }, HERDR)).toEqual({
      sentence: "Saved.",
      tone: "plain",
      checkAgain: true,
    });
  });
});

describe("the queue's words", () => {
  it("names the program the saved line starts, or says 'your command'", () => {
    expect(commandName(SAVED)).toEqual(HERDR);
    expect(commandName({ ...SAVED, command: null })).toEqual({ program: null });
    expect(commandName({ ...SAVED, command: '"my tool" {prompt}' })).toEqual({
      program: "my tool",
    });
    expect(queueCommandLine(SAVED)).toEqual({
      sentence: "Review and Re-review run review-in-herdr.",
      warning: false,
    });
    expect(
      queueCommandLine({
        ...SAVED,
        check: {
          kind: "found",
          program: "review-in-herdr",
          path: "/Users/lee/.local/bin/review-in-herdr",
          shellMeaning: null,
        },
      }),
    ).toEqual({ sentence: "Review and Re-review run review-in-herdr.", warning: false });
  });

  it("warns when the last check found no program file to start, whatever the shell makes of it", () => {
    const warning = {
      sentence:
        "Review and Re-review run review-in-herdr, but when Reviewer last checked, there was no program of that name to start.",
      warning: true,
    };
    expect(queueCommandLine(MISSING)).toEqual(warning);
    for (const shellMeaning of ["alias", "shell"] as const) {
      expect(
        queueCommandLine({
          ...SAVED,
          check: {
            kind: "notFound",
            program: "review-in-herdr",
            searched: true,
            shellMeaning,
            passedOver: null,
          },
        }),
      ).toEqual(warning);
    }
    expect(
      queueCommandLine({
        ...SAVED,
        check: { kind: "found", program: "x", path: "/opt/x", shellMeaning: "alias" },
      }),
    ).toEqual({ sentence: "Review and Re-review run review-in-herdr.", warning: false });
  });

  it("says Review copies while the PATH holds a folder that is not a full path", () => {
    const check: AgentCommandStatus["check"] = {
      kind: "unsafePath",
      program: "review-in-herdr",
      entries: [{ entry: ".", why: "notFull" }],
    };
    expect(queueCommandLine({ ...SAVED, check })).toEqual({
      sentence:
        "Review and Re-review run review-in-herdr, but not while your PATH holds a folder that isn't a full path: they copy the prompt instead.",
      warning: true,
    });
    expect(dialogRunLine(runTarget({ ...SAVED, check }))).toBe(
      "Then Reviewer runs review-in-herdr. While your PATH holds a folder that isn't a full path, Review copies the prompt instead.",
    );
  });

  it("warns that Review copies when the saved line no longer runs", () => {
    expect(
      queueCommandLine({
        ...SAVED,
        command: null,
        refused: { text: "a && b", why: { code: "unshowable" } },
      }),
    ).toEqual({
      sentence: "Review copies the prompt: Reviewer no longer runs your saved command.",
      warning: true,
    });
  });

  it("stays as it is while no check has answered, or the shell did not answer", () => {
    for (const check of [{ kind: "notChecked" }, { kind: "noAnswer" }] as const) {
      expect(queueCommandLine({ ...SAVED, check })).toEqual({
        sentence: "Review and Re-review run review-in-herdr.",
        warning: false,
      });
    }
  });

  it("says nothing with no line saved, and why Review copies on a run that will not run it", () => {
    expect(queueCommandLine(null)).toBeNull();
    expect(queueCommandLine({ ...SAVED, command: null })).toBeNull();
    expect(queueCommandLine({ ...SAVED, off: { kind: "exposed" } })).toEqual({
      sentence: "Commands are off for this run of Reviewer, so Review copies the prompt.",
      warning: false,
    });
    expect(
      queueCommandLine({
        ...SAVED,
        shell: { name: "tcsh", family: "unsupported" },
        off: { kind: "shellUnsupported" },
      }),
    ).toEqual({
      sentence: "Reviewer can't run commands in tcsh, so Review copies the prompt.",
      warning: false,
    });
  });

  it("says what a press does in the row's tooltip", () => {
    expect(queueRunHint("review", runTarget(SAVED))).toBe(
      "Fetches the pull request into its worktree, then runs review-in-herdr.",
    );
    expect(queueRunHint("reReview", runTarget(SAVED))).toBe(
      "Fetches the new commits into the pull request's worktree, then runs review-in-herdr with a prompt to review what changed since your review.",
    );
    expect(stillRunningHint({ program: null })).toBe(
      "Your command from your last press is still running.",
    );
  });

  it("ends every press's words with the shell's last answer when it can't find the program", () => {
    const missing = runTarget(MISSING);
    const note =
      " When Reviewer last checked, there was no program named review-in-herdr to start.";
    expect(missing).toEqual({ name: HERDR, trouble: "notFound" });
    expect(queueRunHint("review", missing)).toBe(
      `Fetches the pull request into its worktree, then runs review-in-herdr.${note}`,
    );
    expect(queueRunHint("reReview", missing)).toBe(
      `Fetches the new commits into the pull request's worktree, then runs review-in-herdr with a prompt to review what changed since your review.${note}`,
    );
    expect(dialogRunLine(missing)).toBe(`Then Reviewer runs review-in-herdr.${note}`);
    expect(calloutRunHint(missing)).toBe(
      `Runs review-in-herdr with a prompt asking your agent to review what changed since this review.${note}`,
    );
    expect(dialogRunLine(runTarget(SAVED))).toBe("Then Reviewer runs review-in-herdr.");
  });
});

describe("valueMeaning", () => {
  it("explains every value a line can name", () => {
    for (const name of COMMAND_VALUES) {
      expect(valueMeaning(name).length, name).toBeGreaterThan(10);
    }
  });
});
