import { describe, expect, it, vi } from "vitest";
import type { AgentCommandStatus, CommandRunRequest } from "../../../shared/agent-command-ipc";
import { githubPullRequestOf } from "../../../shared/pull-request";
import { PullRequestBase } from "../../../shared/pull-request-ipc";
import type { RunAnswer } from "../stores/agent-command";
import { copiesPrompt, pressCommand, pressPlan, runRequest } from "./agent-command-press";

// The one rule every surface that offers Review asks: run the saved command instead of copying
// when there is one and this run of the app runs it, and fall back to exactly the copy when main
// refuses.

const ZSH = { name: "zsh", family: "zsh" } as const;
const SAVED: AgentCommandStatus = {
  command: "review-in-herdr {worktree} {prompt_file} {title}",
  refused: null,
  check: {
    kind: "found",
    program: "review-in-herdr",
    path: "/Users/lee/.local/bin/review-in-herdr",
    shellMeaning: null,
  },
  shell: ZSH,
  off: null,
};
const PR = githubPullRequestOf({ owner: "acme", repo: "api" }, 91);
const HEAD = "a".repeat(40);
const SINCE = "b".repeat(40);
const BASE = PullRequestBase.parse("main");

const REQUEST: CommandRunRequest = runRequest({
  pr: PR,
  action: { kind: "review" },
  base: BASE,
  head: HEAD,
  title: "Retry uploads",
  author: "lee",
  prompt: "Review it.",
  focus: "",
});

describe("pressPlan", () => {
  it("copies with no status yet, no line saved, or a run that will not run one", () => {
    expect(pressPlan(null)).toEqual({ kind: "copy" });
    expect(pressPlan({ ...SAVED, command: null })).toEqual({ kind: "copy" });
    expect(pressPlan({ ...SAVED, off: { kind: "exposed" } })).toEqual({ kind: "copy" });
    expect(pressPlan({ ...SAVED, off: { kind: "shellUnsupported" } })).toEqual({ kind: "copy" });
  });

  it("runs a saved line, named by its program", () => {
    expect(pressPlan(SAVED)).toEqual({
      kind: "run",
      name: { program: "review-in-herdr" },
      trouble: null,
    });
  });

  it("still runs a line whose program the shell last said it can't find, and says so", () => {
    expect(
      pressPlan({
        ...SAVED,
        check: {
          kind: "notFound",
          program: "review-in-herdr",
          searched: true,
          shellMeaning: null,
          passedOver: null,
        },
      }),
    ).toEqual({ kind: "run", name: { program: "review-in-herdr" }, trouble: "notFound" });
  });
});

describe("pressCommand", () => {
  it("runs nothing on a copy, and copies", async () => {
    const run = vi.fn<(request: CommandRunRequest) => Promise<RunAnswer>>();
    const command = await pressCommand({ kind: "copy" }, REQUEST, run);
    expect(command).toEqual({ kind: "none" });
    expect(run).not.toHaveBeenCalled();
    expect(copiesPrompt(command)).toBe(true);
  });

  it("starts the run and copies nothing", async () => {
    const run = vi.fn<(request: CommandRunRequest) => Promise<RunAnswer>>().mockResolvedValue({
      ok: true,
      run: {
        target: { kind: "pullRequest", pullRequest: PR },
        program: "review-in-herdr",
        shell: "/bin/zsh",
        startedAt: "2026-12-10T10:00:00.000Z",
        state: { kind: "running" },
      },
    });
    const command = await pressCommand(pressPlan(SAVED), REQUEST, run);
    expect(run).toHaveBeenCalledWith(REQUEST);
    expect(command).toEqual({ kind: "started" });
    expect(copiesPrompt(command)).toBe(false);
  });

  it("falls back to the copy when main refuses", async () => {
    const run = vi
      .fn<(request: CommandRunRequest) => Promise<RunAnswer>>()
      .mockResolvedValue({ ok: false, code: "noWorktree" });
    const command = await pressCommand(pressPlan(SAVED), REQUEST, run);
    expect(command).toEqual({ kind: "refused", code: "noWorktree" });
    expect(copiesPrompt(command)).toBe(true);
  });
});

describe("runRequest", () => {
  it("carries values only: a first review", () => {
    expect(REQUEST).toEqual({
      kind: "review",
      target: { kind: "pullRequest", pullRequest: PR },
      base: "main",
      head: HEAD,
      title: "Retry uploads",
      author: "lee",
      prompt: "Review it.",
      focus: "",
    });
  });

  it("carries the commit a re-review is since, and no author for an empty one", () => {
    expect(
      runRequest({
        pr: PR,
        action: { kind: "reReview", since: SINCE },
        base: BASE,
        head: HEAD,
        title: "x".repeat(2000),
        author: "",
        prompt: "Review what changed.",
        focus: "",
      }),
    ).toEqual({
      kind: "reReview",
      since: SINCE,
      target: { kind: "pullRequest", pullRequest: PR },
      base: "main",
      head: HEAD,
      title: "x".repeat(1024),
      author: null,
      prompt: "Review what changed.",
      focus: "",
    });
  });
});
