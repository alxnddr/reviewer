import { describe, expect, it, vi } from "vitest";
import type { CommandRunRequest } from "../../shared/agent-command-ipc";
import {
  EMPTY_AUTO_REVIEW,
  limitsOf,
  startedToday,
  type AutoReviewCandidate,
  type AutoReviewConsent,
  type AutoReviewRecord,
} from "../../shared/auto-review";
import type { GitHubQueueItem } from "../../shared/github-ipc";
import { githubPullRequestOf } from "../../shared/pull-request";
import { HEAD, item } from "../../shared/queue-fixtures";
import { SETTINGS_DEFAULTS, type AutoReviewSettings } from "../../shared/settings";
import {
  createAutoReviewer,
  pressAutomatically,
  type AutoPressDeps,
  type AutoPressOutcome,
} from "./auto-review";

// Review automatically's shell: a start is one press made by main, recorded and told once.

const NOW = new Date(2026, 11, 14, 15, 0);
const API = (number: number) => githubPullRequestOf({ owner: "acme", repo: "api" }, number);

function asked(number: number): GitHubQueueItem {
  return item({ pullRequest: API(number), requested: true, changedLines: 40 });
}

const LINE = "claude -p {prompt}";
const ON = { ...SETTINGS_DEFAULTS.autoReview, on: true };
const CONFIRMED: AutoReviewConsent = { line: LINE, limits: limitsOf(ON) };

function rig(
  press: (candidate: AutoReviewCandidate, stillWanted: () => boolean) => Promise<AutoPressOutcome>,
  consent: AutoReviewConsent | null = CONFIRMED,
  settings: () => AutoReviewSettings = () => ON,
) {
  let record: AutoReviewRecord = EMPTY_AUTO_REVIEW;
  const started = vi.fn();
  const changed = vi.fn();
  const reviewer = createAutoReviewer({
    settings,
    ready: () => true,
    consent: () => consent,
    line: () => LINE,
    runs: () => [],
    record: {
      read: () => record,
      write: (next) => {
        record = next;
      },
    },
    press,
    teller: { started },
    changed,
    now: () => NOW,
  });
  return { reviewer, started, changed, record: () => record };
}

const settle = (): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, 0);
  });

describe("createAutoReviewer", () => {
  it("runs nothing and counts nothing when the reader turns it off while the start is prepared", async () => {
    let settings: AutoReviewSettings = ON;
    let wanted: boolean | null = null;
    const press = vi.fn((_: AutoReviewCandidate, stillWanted: () => boolean) => {
      settings = { ...ON, on: false };
      wanted = stillWanted();
      return Promise.resolve<AutoPressOutcome>({ kind: "withdrawn" });
    });
    const { reviewer, started, record } = rig(press, CONFIRMED, () => settings);
    const one = asked(1);
    reviewer.consider(
      [{ pullRequest: one.pullRequest, title: one.title, reason: { kind: "requested" } }],
      { items: [one], total: 1 },
      [],
    );
    await settle();
    expect(wanted).toBe(false);
    expect(started).not.toHaveBeenCalled();
    expect(startedToday(record(), NOW)).toBe(0);
  });

  it("starts one review of a burst, tells the reader, and counts it", async () => {
    const press = vi.fn(() => Promise.resolve<AutoPressOutcome>({ kind: "started", head: HEAD }));
    const { reviewer, started, record } = rig(press);
    const burst = [asked(1), asked(2), asked(3)];
    const told = burst.map((each) => ({
      pullRequest: each.pullRequest,
      title: each.title,
      reason: { kind: "requested" } as const,
    }));
    reviewer.consider(told, { items: burst, total: 3 }, []);
    await settle();
    expect(press).toHaveBeenCalledTimes(1);
    expect(started).toHaveBeenCalledWith({
      title: "Reviewing acme/api #1 automatically",
      body: "Use websockets for the queue",
    });
    expect(reviewer.status()).toMatchObject({
      today: 1,
      last: { pullRequest: API(1), head: HEAD },
      lastSkip: { skip: { kind: "oneAtATime", pullRequest: API(2) }, more: 1 },
    });
    expect(record().count).toBe(1);
  });

  it("starts nothing while the reader has not confirmed this command and these limits", async () => {
    const press = vi.fn(() => Promise.resolve<AutoPressOutcome>({ kind: "started", head: HEAD }));
    const one = asked(1);
    const told = [
      { pullRequest: one.pullRequest, title: one.title, reason: { kind: "requested" } as const },
    ];
    for (const consent of [
      null,
      { ...CONFIRMED, line: "codex {prompt}" },
      { ...CONFIRMED, limits: { ...CONFIRMED.limits, perDay: 1 } },
    ]) {
      rig(press, consent).reviewer.consider(told, { items: [one], total: 1 }, []);
    }
    await settle();
    expect(press).not.toHaveBeenCalled();
  });

  it("records a start the command refused as the last skip, uncounted", async () => {
    const { reviewer, started } = rig(() =>
      Promise.resolve({ kind: "failed", skip: { kind: "commandRefused", pullRequest: API(1) } }),
    );
    const one = asked(1);
    reviewer.consider(
      [{ pullRequest: one.pullRequest, title: one.title, reason: { kind: "requested" } }],
      { items: [one], total: 1 },
      [],
    );
    await settle();
    expect(started).not.toHaveBeenCalled();
    expect(reviewer.status()).toMatchObject({
      today: 0,
      lastSkip: { skip: { kind: "commandRefused" } },
    });
  });
});

describe("pressAutomatically", () => {
  it("fetches, writes the history, and runs the command with the pull request's values", async () => {
    const run = vi.fn((_request: CommandRunRequest) =>
      Promise.resolve({ ok: false as const, code: "noCommand" as const }),
    );
    const deps: AutoPressDeps = {
      locate: () =>
        Promise.resolve({
          ok: true,
          value: {
            kind: "found",
            checkout: { repo: { path: "/code/api", name: "api" }, remote: "origin" },
            base: null,
          },
        }),
      prepare: () =>
        Promise.resolve({
          ok: true,
          value: { worktree: "/wt/acme/api-7", head: HEAD, base: "origin/main", change: "created" },
        }),
      history: () => Promise.resolve({ ok: true, path: "/h/acme/api-7.md", conversation: "read" }),
      template: () => "Review {pr} in {worktree}; read {history}",
      run,
    };
    const outcome = await pressAutomatically(
      deps,
      { item: asked(7), action: { kind: "review" }, base: "main" },
      () => true,
    );
    expect(outcome).toEqual({
      kind: "failed",
      skip: { kind: "commandRefused", pullRequest: API(7) },
    });
    expect(run).toHaveBeenCalledWith({
      kind: "review",
      target: { kind: "pullRequest", pullRequest: API(7) },
      base: "main",
      head: HEAD,
      title: "Use websockets for the queue",
      author: "sam",
      prompt: "Review https://github.com/acme/api/pull/7 in /wt/acme/api-7; read /h/acme/api-7.md",
      focus: "",
    });
  });
});
