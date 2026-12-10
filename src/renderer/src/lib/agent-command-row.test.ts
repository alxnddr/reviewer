import { describe, expect, it } from "vitest";
import { readCommand } from "../../../shared/agent-command";
import type { AgentCommandStatus } from "../../../shared/agent-command-ipc";
import { commandRowState, insertPlaceholder, type CommandRowInput } from "./agent-command-row";

// The command row's state, one test per arm, and the chips' insertion at the caret.

const ZSH = { name: "zsh", family: "zsh" } as const;
const LINE = "review-in-herdr {worktree} {prompt_file} {title}";

const NONE: AgentCommandStatus = {
  command: null,
  check: { kind: "notChecked" },
  shell: ZSH,
  off: null,
};
const SAVED: AgentCommandStatus = {
  command: LINE,
  check: { kind: "found", program: "review-in-herdr" },
  shell: ZSH,
  off: null,
};

function input(overrides: Partial<CommandRowInput>): CommandRowInput {
  return {
    status: NONE,
    draft: null,
    busy: null,
    refusal: null,
    draftFromBefore: false,
    ...overrides,
  };
}

describe("commandRowState", () => {
  it("is loading until main answers", () => {
    expect(commandRowState(input({ status: null }))).toEqual({ kind: "loading" });
  });

  it("is off with nothing saved and an empty field", () => {
    expect(commandRowState(input({}))).toEqual({ kind: "off", shell: ZSH });
  });

  it("is editing with a draft: its reading, no problem, Save offered", () => {
    expect(commandRowState(input({ draft: LINE }))).toEqual({
      kind: "editing",
      text: LINE,
      shell: ZSH,
      reading: readCommand(LINE, "zsh"),
      refusals: [],
      notes: [],
      canSave: true,
      saved: false,
      notice: null,
    });
  });

  it("refuses Save while a problem stops it, and keeps notes apart", () => {
    const state = commandRowState(input({ draft: 'echo "{title}\nx {worktre}' }));
    expect(state.kind === "editing" && state.refusals).toEqual([
      { kind: "multiline" },
      { kind: "unclosed", opener: '"' },
    ]);
    expect(state.kind === "editing" && state.notes).toEqual([
      { kind: "unknownPlaceholder", name: "worktre" },
      { kind: "noPrompt" },
    ]);
    expect(state.kind === "editing" && state.canSave).toBe(false);
  });

  it("refuses Save for a placeholder where the reading stopped following the line", () => {
    const state = commandRowState(
      input({ draft: 'x {prompt_file} "$(case a in a) printf %s {title};; esac)"' }),
    );
    expect(state.kind === "editing" && state.refusals).toEqual([
      { kind: "unfollowed", construct: "case", name: "title" },
    ]);
    expect(state.kind === "editing" && state.canSave).toBe(false);
  });

  it("offers no Save for a line of blanks", () => {
    const state = commandRowState(input({ status: SAVED, draft: "   " }));
    expect(state.kind === "editing" && [state.canSave, state.saved]).toEqual([false, true]);
  });

  it("says why the last Save kept nothing, the reader's Cancel among them", () => {
    const state = commandRowState(input({ draft: LINE, refusal: { code: "cancelled" } }));
    expect(state.kind === "editing" && state.notice).toEqual({
      kind: "refused",
      refusal: { code: "cancelled" },
    });
  });

  it("says a draft left when Settings closed is not saved yet", () => {
    const state = commandRowState(input({ draft: LINE, draftFromBefore: true }));
    expect(state.kind === "editing" && state.notice).toEqual({ kind: "notSavedYet" });
  });

  it("is confirming while main's dialog is up", () => {
    expect(commandRowState(input({ draft: LINE, busy: "proposing" }))).toEqual({
      kind: "confirming",
      text: LINE,
      shell: ZSH,
      reading: readCommand(LINE, "zsh"),
    });
  });

  it("is saved with what the login shell said", () => {
    expect(commandRowState(input({ status: SAVED }))).toEqual({
      kind: "saved",
      text: LINE,
      shell: ZSH,
      reading: readCommand(LINE, "zsh"),
      check: { kind: "found", program: "review-in-herdr" },
    });
  });

  it("is saved and checking while the shell is asked again", () => {
    const state = commandRowState(input({ status: SAVED, busy: "checking" }));
    expect(state.kind === "saved" && state.check).toEqual({ kind: "checking" });
  });

  it("is unavailable on an exposed run, whatever the draft", () => {
    expect(
      commandRowState(input({ status: { ...SAVED, off: { kind: "exposed" } }, draft: "x" })),
    ).toEqual({ kind: "unavailable", text: LINE, shell: ZSH, off: { kind: "exposed" } });
  });

  it("is unavailable under a login shell the script is not written for", () => {
    const tcsh = { name: "tcsh", family: "unsupported" } as const;
    expect(
      commandRowState(
        input({ status: { ...NONE, shell: tcsh, off: { kind: "shellUnsupported" } } }),
      ),
    ).toEqual({ kind: "unavailable", text: null, shell: tcsh, off: { kind: "shellUnsupported" } });
  });
});

describe("insertPlaceholder", () => {
  it("adds a space after a word, and puts the caret after the placeholder", () => {
    expect(insertPlaceholder("my-review", 9, 9, "worktree")).toEqual({
      text: "my-review {worktree}",
      caret: 20,
    });
  });

  it("adds no space at the start or after a space", () => {
    expect(insertPlaceholder("", 0, 0, "title")).toEqual({ text: "{title}", caret: 7 });
    expect(insertPlaceholder("a  b", 2, 2, "label")).toEqual({ text: "a {label} b", caret: 9 });
  });

  it("replaces a selection", () => {
    expect(insertPlaceholder("run FOLDER now", 4, 10, "worktree")).toEqual({
      text: "run {worktree} now",
      caret: 14,
    });
  });
});
