import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  AgentCommandStatus,
  CommandProposeResponse,
  CommandRun,
} from "../../../shared/agent-command-ipc";
import { githubPullRequestOf } from "../../../shared/pull-request";
import { NO_COMMAND, stubBridge } from "./__fixtures__/bridge";
import { createAgentCommandStore, runFor, runIsOut } from "./agent-command";

// The command store under the store rules: the draft kept apart from the saved line, one ask at a
// time, an answer a newer ask replaced dropped, and runs kept by pull request.

const LINE = "review-in-herdr {worktree} {prompt_file} {title}";
const SAVED: AgentCommandStatus = {
  ...NO_COMMAND,
  refused: null,
  command: LINE,
  check: {
    kind: "found",
    program: "review-in-herdr",
    path: "/Users/lee/.local/bin/review-in-herdr",
    shellMeaning: null,
  },
};
const PR = githubPullRequestOf({ owner: "acme", repo: "api" }, 91);
const RUN: CommandRun = {
  target: { kind: "pullRequest", pullRequest: PR },
  program: "review-in-herdr",
  shell: "/bin/zsh",
  startedAt: "2026-12-10T10:00:00.000Z",
  state: { kind: "running" },
};

afterEach(() => {
  vi.unstubAllGlobals();
});

function held<Value>(): { promise: Promise<Value>; settle: (value: Value) => void } {
  let settle: (value: Value) => void = () => {};
  const promise = new Promise<Value>((resolve) => {
    settle = resolve;
  });
  return { promise, settle };
}

describe("the draft", () => {
  it("is null while the field shows the saved line", async () => {
    stubBridge({ getAgentCommandStatus: vi.fn().mockResolvedValue(SAVED) });
    const store = createAgentCommandStore();
    await store.getState().load();
    store.getState().setDraft(`${LINE} x`);
    expect(store.getState().draft).toBe(`${LINE} x`);
    store.getState().setDraft(LINE);
    expect(store.getState().draft).toBeNull();
  });
});

describe("propose", () => {
  it("keeps main's new status and clears the draft on the reader's confirm", async () => {
    const bridge = stubBridge({
      proposeAgentCommand: vi.fn().mockResolvedValue({ ok: true, status: SAVED }),
    });
    const store = createAgentCommandStore();
    store.setState({ status: NO_COMMAND });
    store.getState().setDraft(LINE);
    expect(await store.getState().propose()).toEqual({ ok: true });
    expect(bridge.proposeAgentCommand).toHaveBeenCalledWith({ text: LINE });
    expect(store.getState()).toMatchObject({
      status: SAVED,
      draft: null,
      busy: null,
      refusal: null,
    });
  });

  it("keeps the draft and says why when the reader cancels", async () => {
    stubBridge({
      proposeAgentCommand: vi.fn().mockResolvedValue({ ok: false, code: "cancelled" }),
    });
    const store = createAgentCommandStore();
    store.setState({ status: NO_COMMAND });
    store.getState().setDraft(LINE);
    expect(await store.getState().propose()).toEqual({ ok: false, refusal: { code: "cancelled" } });
    expect(store.getState()).toMatchObject({
      status: NO_COMMAND,
      draft: LINE,
      busy: null,
      refusal: { code: "cancelled" },
    });
    // Typing on clears the sentence about the line that was refused.
    store.getState().setDraft(`${LINE} y`);
    expect(store.getState().refusal).toBeNull();
  });

  it("asks one dialog at a time", async () => {
    const answer = held<CommandProposeResponse>();
    const bridge = stubBridge({ proposeAgentCommand: vi.fn().mockReturnValue(answer.promise) });
    const store = createAgentCommandStore();
    store.setState({ status: NO_COMMAND });
    store.getState().setDraft(LINE);
    const first = store.getState().propose();
    expect(store.getState().busy).toBe("proposing");
    await store.getState().propose();
    answer.settle({ ok: false, code: "cancelled" });
    await first;
    expect(bridge.proposeAgentCommand).toHaveBeenCalledTimes(1);
  });

  it("goes ahead while a check is out, and drops the check's answer about the old line", async () => {
    const checked = held<AgentCommandStatus>();
    const proposed = held<CommandProposeResponse>();
    const kept: AgentCommandStatus = { ...SAVED, command: `${LINE} {label}` };
    const bridge = stubBridge({
      checkAgentCommand: vi.fn().mockReturnValue(checked.promise),
      proposeAgentCommand: vi.fn().mockReturnValue(proposed.promise),
    });
    const store = createAgentCommandStore();
    store.setState({ status: SAVED });
    const checking = store.getState().check();
    store.getState().setDraft(`${LINE} {label}`);
    const proposing = store.getState().propose();
    expect(bridge.proposeAgentCommand).toHaveBeenCalledWith({ text: `${LINE} {label}` });
    expect(store.getState().busy).toBe("proposing");
    checked.settle({
      ...SAVED,
      check: {
        kind: "notFound",
        program: "review-in-herdr",
        searched: true,
        shellMeaning: null,
        passedOver: null,
      },
    });
    await checking;
    expect(store.getState().busy).toBe("proposing");
    proposed.settle({ ok: true, status: kept });
    expect(await proposing).toEqual({ ok: true });
    expect(store.getState()).toMatchObject({ status: kept, draft: null, busy: null });
  });

  it("settles on a failure when the call itself rejects", async () => {
    stubBridge({ proposeAgentCommand: vi.fn().mockRejectedValue(new Error("boom")) });
    vi.spyOn(console, "error").mockImplementation(() => {});
    const store = createAgentCommandStore();
    store.setState({ status: NO_COMMAND });
    store.getState().setDraft(LINE);
    expect(await store.getState().propose()).toEqual({
      ok: false,
      refusal: { code: "unexpected" },
    });
    expect(store.getState()).toMatchObject({ busy: null, refusal: { code: "unexpected" } });
  });
});

describe("status answers", () => {
  it("drops an answer a newer ask replaced", async () => {
    const check = held<AgentCommandStatus>();
    stubBridge({
      checkAgentCommand: vi.fn().mockReturnValue(check.promise),
      getAgentCommandStatus: vi.fn().mockResolvedValue(NO_COMMAND),
    });
    const store = createAgentCommandStore();
    store.setState({ status: SAVED });
    const checking = store.getState().check();
    // The line was removed meanwhile (the status asked after the check says so): the check's
    // answer about the old line must not put it back.
    await store.getState().load();
    check.settle({
      ...SAVED,
      check: {
        kind: "notFound",
        program: "review-in-herdr",
        searched: true,
        shellMeaning: null,
        passedOver: null,
      },
    });
    await checking;
    expect(store.getState().status).toEqual(NO_COMMAND);
  });

  it("asks the login shell again on check, and says so while it does", async () => {
    const answer = held<AgentCommandStatus>();
    const bridge = stubBridge({ checkAgentCommand: vi.fn().mockReturnValue(answer.promise) });
    const store = createAgentCommandStore();
    store.setState({ status: SAVED });
    const checking = store.getState().check();
    expect(store.getState().busy).toBe("checking");
    answer.settle(SAVED);
    await checking;
    expect(bridge.checkAgentCommand).toHaveBeenCalledTimes(1);
    expect(store.getState().busy).toBeNull();
  });
});

describe("runs", () => {
  it("keeps a started run at once, by pull request", async () => {
    stubBridge({ runAgentCommand: vi.fn().mockResolvedValue({ ok: true, run: RUN }) });
    const store = createAgentCommandStore();
    const answer = await store.getState().run({
      kind: "review",
      target: { kind: "pullRequest", pullRequest: PR },
      base: "main",
      head: "a".repeat(40),
      title: "Retry uploads",
      author: null,
      prompt: "Review it.",
      focus: "",
    });
    expect(answer).toEqual({ ok: true, run: RUN });
    expect(runFor(store.getState().runs, PR)).toEqual(RUN);
    expect(runIsOut(RUN)).toBe(true);
    expect(runIsOut({ ...RUN, state: { kind: "didNotStart" } })).toBe(false);
  });

  it("answers unexpected when the call itself rejects, so the press falls back to the copy", async () => {
    stubBridge({ runAgentCommand: vi.fn().mockRejectedValue(new Error("boom")) });
    vi.spyOn(console, "error").mockImplementation(() => {});
    const store = createAgentCommandStore();
    expect(
      await store.getState().run({
        kind: "review",
        target: { kind: "pullRequest", pullRequest: PR },
        base: "main",
        head: "a".repeat(40),
        title: "",
        author: null,
        prompt: "Review it.",
        focus: "",
      }),
    ).toEqual({ ok: false, code: "unexpected" });
  });

  it("asks once more for every change announced while an ask is out", async () => {
    const first = held<readonly CommandRun[]>();
    const ended: CommandRun = {
      ...RUN,
      state: { kind: "exited", code: 0, at: "2026-12-10T10:00:05.000Z", tail: null },
    };
    const bridge = stubBridge({
      listAgentCommandRuns: vi
        .fn()
        .mockReturnValueOnce(first.promise)
        .mockResolvedValueOnce([ended]),
    });
    const store = createAgentCommandStore();
    const asking = store.getState().loadRuns();
    const again = store.getState().loadRuns();
    const andAgain = store.getState().loadRuns();
    first.settle([RUN]);
    await Promise.all([asking, again, andAgain]);
    expect(bridge.listAgentCommandRuns).toHaveBeenCalledTimes(2);
    expect(runFor(store.getState().runs, PR)).toEqual(ended);
  });

  it("asks for the runs again after Stop", async () => {
    const bridge = stubBridge({
      stopAgentCommand: vi.fn().mockResolvedValue({ ok: true }),
      listAgentCommandRuns: vi.fn().mockResolvedValue([{ ...RUN, state: { kind: "stopping" } }]),
    });
    const store = createAgentCommandStore();
    await store.getState().stop({ kind: "pullRequest", pullRequest: PR });
    expect(bridge.stopAgentCommand).toHaveBeenCalledWith({
      target: { kind: "pullRequest", pullRequest: PR },
    });
    expect(runFor(store.getState().runs, PR)?.state).toEqual({ kind: "stopping" });
  });
});
