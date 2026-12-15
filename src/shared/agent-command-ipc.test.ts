import { describe, expect, it } from "vitest";
import {
  AgentCommandStatus,
  CommandProposeRequest,
  CommandProposeResponse,
  CommandRun,
  CommandRunRequest,
  CommandRunResponse,
  CommandRunsResponse,
  CommandStopResponse,
} from "./agent-command-ipc";
import { AGENT_COMMAND_MAX } from "./agent-command";
import type { PullRequest } from "./pull-request";

// The command's rows are validated in both directions by the registry, so each answer main gives
// must parse, and the shape beside it must not: a schema that took the neighbour would let a
// field drift without either side noticing.

const PR: PullRequest = { host: "github.com", owner: "acme", repo: "api", number: 91 };
const SHA = "a".repeat(40);
const AT = "2026-12-10T09:00:00.000Z";

const STATUS: AgentCommandStatus = {
  command: "review-in-herdr {worktree} {prompt_file} {title}",
  refused: null,
  check: {
    kind: "found",
    program: "review-in-herdr",
    path: "/Users/lee/bin/review-in-herdr",
    shellMeaning: null,
  },
  shell: { name: "zsh", family: "zsh" },
  off: null,
};

const RUN: CommandRun = {
  target: { kind: "pullRequest", pullRequest: PR },
  program: "review-in-herdr",
  shell: "/bin/zsh",
  startedAt: AT,
  state: { kind: "exited", code: 3, at: AT, tail: "herdr: no server" },
};

describe("the command's status", () => {
  it("parses every state the row draws", () => {
    for (const status of [
      STATUS,
      { ...STATUS, command: null, check: { kind: "notChecked" } },
      {
        ...STATUS,
        check: {
          kind: "notFound",
          program: "x",
          searched: true,
          shellMeaning: null,
          passedOver: null,
        },
      },
      {
        ...STATUS,
        check: {
          kind: "notFound",
          program: "rv",
          searched: true,
          shellMeaning: "alias",
          passedOver: { path: "/opt/rv", why: "notExecutable" },
        },
      },
      {
        ...STATUS,
        check: { kind: "found", program: "echo", path: "/bin/echo", shellMeaning: "shell" },
      },
      {
        ...STATUS,
        check: {
          kind: "unsafePath",
          program: "rv",
          entries: [
            { entry: ".", why: "notFull" },
            { entry: "", why: "notFull" },
          ],
        },
      },
      {
        ...STATUS,
        command: null,
        refused: {
          text: "cd {worktree} && claude",
          why: { code: "invalid", refusals: [{ kind: "special", construct: "and", text: "&&" }] },
        },
        check: { kind: "notChecked" },
      },
      {
        ...STATUS,
        command: null,
        refused: { text: "x\u200B", why: { code: "unshowable" } },
        check: { kind: "notChecked" },
      },
      { ...STATUS, check: { kind: "noAnswer" } },
      { ...STATUS, off: { kind: "exposed" } },
      {
        ...STATUS,
        shell: { name: "tcsh", family: "unsupported" },
        off: { kind: "shellUnsupported" },
      },
    ]) {
      expect(AgentCommandStatus.parse(status)).toEqual(status);
    }
  });

  it("refuses a family the reader does not know, a check without its program, a line past the cap, a line both saved and refused", () => {
    expect(
      AgentCommandStatus.safeParse({ ...STATUS, shell: { name: "csh", family: "csh" } }).success,
    ).toBe(false);
    expect(AgentCommandStatus.safeParse({ ...STATUS, check: { kind: "found" } }).success).toBe(
      false,
    );
    expect(
      AgentCommandStatus.safeParse({ ...STATUS, command: "x".repeat(AGENT_COMMAND_MAX + 1) })
        .success,
    ).toBe(false);
    expect(
      AgentCommandStatus.safeParse({
        ...STATUS,
        refused: { text: "x &", why: { code: "unshowable" } },
      }).success,
    ).toBe(false);
  });
});

describe("propose", () => {
  it("takes a line up to the field's cap and no longer", () => {
    expect(CommandProposeRequest.safeParse({ text: "x".repeat(AGENT_COMMAND_MAX) }).success).toBe(
      true,
    );
    expect(
      CommandProposeRequest.safeParse({ text: "x".repeat(AGENT_COMMAND_MAX + 1) }).success,
    ).toBe(false);
  });

  it("answers the status, or one refusal with what it needs", () => {
    for (const response of [
      { ok: true, status: STATUS },
      { ok: false, code: "cancelled" },
      { ok: false, code: "exposed" },
      { ok: false, code: "shellUnsupported" },
      { ok: false, code: "invalid", refusals: [{ kind: "unclosed", quote: '"' }] },
      { ok: false, code: "empty" },
      { ok: false, code: "unshowable" },
    ]) {
      expect(CommandProposeResponse.parse(response)).toEqual(response);
    }
  });

  it("refuses a refusal that claims success, an invalid without its refusals, an unknown code", () => {
    expect(CommandProposeResponse.safeParse({ ok: true, code: "cancelled" }).success).toBe(false);
    expect(CommandProposeResponse.safeParse({ ok: false, code: "invalid" }).success).toBe(false);
    expect(
      CommandProposeResponse.safeParse({ ok: false, code: "invalid", refusals: [] }).success,
    ).toBe(false);
    expect(CommandProposeResponse.safeParse({ ok: false, code: "denied" }).success).toBe(false);
    expect(
      CommandProposeResponse.safeParse({
        ok: false,
        code: "invalid",
        refusals: [{ kind: "valueInProgram", name: "worktre" }],
      }).success,
    ).toBe(false);
  });
});

describe("run", () => {
  const request = {
    target: { kind: "pullRequest", pullRequest: PR },
    base: "main",
    head: SHA,
    title: "Retry uploads with backoff",
    author: "lee",
    prompt: "Review the pull request.",
    focus: "",
  };

  it("takes a first review, and a re-review only with the commit it is since", () => {
    expect(CommandRunRequest.parse({ ...request, kind: "review" })).toEqual({
      ...request,
      kind: "review",
    });
    expect(CommandRunRequest.parse({ ...request, kind: "reReview", since: SHA })).toEqual({
      ...request,
      kind: "reReview",
      since: SHA,
    });
    expect(CommandRunRequest.safeParse({ ...request, kind: "reReview" }).success).toBe(false);
  });

  it("refuses a path or a program, which a run never names, and a prompt that holds NUL", () => {
    // Unknown keys are stripped, so a path the window adds never reaches main as a value.
    expect(
      CommandRunRequest.parse({ ...request, kind: "review", worktree: "/tmp/x", program: "sh" }),
    ).toEqual({ ...request, kind: "review" });
    expect(
      CommandRunRequest.safeParse({ ...request, kind: "review", prompt: "a\0b" }).success,
    ).toBe(false);
    expect(CommandRunRequest.safeParse({ ...request, kind: "review", head: "HEAD" }).success).toBe(
      false,
    );
  });

  it("answers a run in every state, or a refusal code", () => {
    for (const state of [
      { kind: "running" },
      { kind: "stopping" },
      { kind: "exited", code: 0, at: AT, tail: null },
      { kind: "signalled", signal: "SIGTERM", byReader: true, at: AT },
      { kind: "didNotStart" },
      { kind: "unsafePath", at: AT, entries: [{ entry: "/w/acme/api-91/bin", why: "inWorktree" }] },
      { kind: "unsafePath", at: AT, entries: [] },
    ]) {
      const response = { ok: true, run: { ...RUN, state } };
      expect(CommandRunResponse.parse(response)).toEqual(response);
    }
    for (const code of [
      "noCommand",
      "exposed",
      "shellUnsupported",
      "running",
      "noWorktree",
      "promptNotWritten",
    ]) {
      expect(CommandRunResponse.parse({ ok: false, code })).toEqual({ ok: false, code });
    }
    expect(CommandRunsResponse.parse([RUN])).toEqual([RUN]);
  });

  it("refuses an exit without its code, a refusal it does not know, a run without its shell", () => {
    expect(
      CommandRunResponse.safeParse({ ok: true, run: { ...RUN, state: { kind: "exited", at: AT } } })
        .success,
    ).toBe(false);
    expect(CommandRunResponse.safeParse({ ok: false, code: "cancelled" }).success).toBe(false);
    const { shell: _shell, ...withoutShell } = RUN;
    expect(CommandRunsResponse.safeParse([withoutShell]).success).toBe(false);
  });
});

describe("stop", () => {
  it("answers done, or that nothing was running", () => {
    expect(CommandStopResponse.parse({ ok: true })).toEqual({ ok: true });
    expect(CommandStopResponse.parse({ ok: false, code: "notRunning" })).toEqual({
      ok: false,
      code: "notRunning",
    });
    expect(CommandStopResponse.safeParse({ ok: false, code: "running" }).success).toBe(false);
  });
});
