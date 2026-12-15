import { describe, expect, it } from "vitest";
import {
  autoReviewAllowed,
  autoReviewFailed,
  autoReviewStarted,
  autoReviewStep,
  dayOf,
  EMPTY_AUTO_REVIEW,
  limitsOf,
  looser,
  type AutoReviewInput,
  type AutoReviewRecord,
} from "./auto-review";
import type { GitHubQueueItem } from "./github-ipc";
import { githubPullRequestOf, type PullRequest } from "./pull-request";
import { A, HEAD, item, review } from "./queue-fixtures";
import type { NeedsReviewReason, ToldPullRequest } from "./queue-watch";
import { SETTINGS_DEFAULTS, type AutoReviewFrom, type AutoReviewSettings } from "./settings";

// Review automatically's decision, one test per limit the reader sets, and the burst it exists for.

const NOW = new Date(2026, 11, 14, 15, 0);
const ON: AutoReviewSettings = { ...SETTINGS_DEFAULTS.autoReview, on: true };
const REQUESTED: NeedsReviewReason = { kind: "requested" };

function pr(number: number): PullRequest {
  return githubPullRequestOf({ owner: "acme", repo: "api" }, number);
}

/** A first request for `number`, small, from sam. */
function asked(number: number, overrides: Partial<GitHubQueueItem> = {}): GitHubQueueItem {
  return item({ pullRequest: pr(number), requested: true, changedLines: 120, ...overrides });
}

function toldOf(queued: GitHubQueueItem, reason: NeedsReviewReason = REQUESTED): ToldPullRequest {
  return { pullRequest: queued.pullRequest, title: queued.title, reason };
}

function input(
  items: GitHubQueueItem[],
  overrides: Partial<AutoReviewInput> = {},
): AutoReviewInput {
  return {
    record: EMPTY_AUTO_REVIEW,
    told: items.map((each) => toldOf(each)),
    queue: { items, total: items.length },
    recents: [],
    settings: ON,
    runOf: () => null,
    starting: false,
    now: NOW,
    ...overrides,
  };
}

function startedNumber(step: ReturnType<typeof autoReviewStep>): number | null {
  return step.start?.item.pullRequest.number ?? null;
}

describe("autoReviewStep", () => {
  it("starts the first of a burst of twenty and skips the rest, one at a time", () => {
    const burst = Array.from({ length: 20 }, (_, index) => asked(index + 1));
    const step = autoReviewStep(input(burst));
    expect(startedNumber(step)).toBe(1);
    expect(step.start?.action).toEqual({ kind: "review" });
    expect(step.skipped).toHaveLength(19);
    expect(step.skipped.every((skip) => skip.kind === "oneAtATime")).toBe(true);
    expect(step.next.lastSkip).toEqual({
      skip: { kind: "oneAtATime", pullRequest: pr(2) },
      more: 18,
      at: NOW.toISOString(),
    });
  });

  it("starts nothing while the last automatic review's row reads Agent working", () => {
    const first = asked(1);
    const after = autoReviewStarted(
      EMPTY_AUTO_REVIEW,
      { item: first, action: { kind: "review" }, base: "main" },
      HEAD,
      new Date(NOW.getTime() - 10 * 60_000),
    );
    const second = asked(2);
    const working = autoReviewStep(
      input([first, second], { record: after, told: [toldOf(second)] }),
    );
    expect(working.start).toBeNull();
    expect(working.skipped).toEqual([{ kind: "oneAtATime", pullRequest: pr(2) }]);
    // Its review arrived: the next request starts.
    const arrived = {
      ...review("/r/1.reviewer", HEAD, "main", pr(1)),
      modified: NOW.toISOString(),
    };
    const done = autoReviewStep(
      input([first, second], { record: after, told: [toldOf(second)], recents: [arrived] }),
    );
    expect(startedNumber(done)).toBe(2);
    // Archived while its agent works, it leaves the queue but still holds the slot.
    const archived = autoReviewStep(input([second], { record: after, told: [toldOf(second)] }));
    expect(archived.start).toBeNull();
  });

  it("holds the daily cap, counted across checks and reset on a new day", () => {
    let record: AutoReviewRecord = EMPTY_AUTO_REVIEW;
    for (const number of [1, 2, 3]) {
      record = autoReviewStarted(
        record,
        { item: asked(number), action: { kind: "review" }, base: "main" },
        HEAD,
        new Date(NOW.getTime() - 3 * 60 * 60_000),
      );
    }
    expect(record.count).toBe(3);
    const capped = autoReviewStep(input([asked(4)], { record }));
    expect(capped.start).toBeNull();
    expect(capped.skipped).toEqual([{ kind: "dailyCap", pullRequest: pr(4), perDay: 3 }]);
    const tomorrow = new Date(2026, 11, 15, 9, 0);
    const next = autoReviewStep(input([asked(4)], { record, now: tomorrow }));
    expect(startedNumber(next)).toBe(4);
    expect(next.next.day).toBe(dayOf(tomorrow));
    expect(next.next.count).toBe(0);
  });

  it("reviews only the people and teams named", () => {
    const only: AutoReviewSettings = {
      ...ON,
      from: { kind: "only", senders: ["Rin", "acme/platform"] },
    };
    const fromSam = asked(1, { author: "sam" });
    const fromRin = asked(2, { author: "rin" });
    const toTeam = asked(3, { author: "sam", teams: ["acme/Platform"] });
    expect(autoReviewStep(input([fromSam], { settings: only })).skipped).toEqual([
      { kind: "notFrom", pullRequest: pr(1), author: "sam" },
    ]);
    expect(startedNumber(autoReviewStep(input([fromSam, fromRin], { settings: only })))).toBe(2);
    expect(startedNumber(autoReviewStep(input([toTeam], { settings: only })))).toBe(3);
  });

  it("skips a pull request over the size cap, or of no known size, unless the cap is off", () => {
    const big = asked(41, { changedLines: 1240 });
    const unknown = asked(42, { changedLines: undefined });
    expect(autoReviewStep(input([big, unknown])).skipped).toEqual([
      { kind: "tooLarge", pullRequest: pr(41), lines: 1240, max: 800 },
      { kind: "sizeUnknown", pullRequest: pr(42) },
    ]);
    const uncapped = { ...ON, maxLines: "off" } as const;
    expect(startedNumber(autoReviewStep(input([big], { settings: uncapped })))).toBe(41);
  });

  it("never reviews a draft or an archived pull request", () => {
    const draft = asked(1, { draft: true });
    const archived = asked(2, { archivedAt: "2026-12-14T10:00:00.000Z" });
    const step = autoReviewStep(input([draft, archived]));
    expect(step.start).toBeNull();
    expect(step.skipped).toEqual([{ kind: "draft", pullRequest: pr(1) }]);
  });

  it("re-reviews new commits only when the reader opted in", () => {
    const mine = { state: "approved", at: "2026-12-07T10:00:00Z", commit: A } as const;
    const pushed = asked(5, { requested: false, mine });
    const told = [toldOf(pushed, { kind: "newCommits", head: HEAD })];
    expect(autoReviewStep(input([pushed], { told }))).toMatchObject({ start: null, skipped: [] });
    const optedIn = autoReviewStep(
      input([pushed], { told, settings: { ...ON, newCommits: true } }),
    );
    expect(optedIn.start?.action).toEqual({ kind: "reReview", since: A });
  });

  it("records a start that failed as the last skip, and does not count it", () => {
    const failed = autoReviewFailed(
      EMPTY_AUTO_REVIEW,
      { kind: "noCheckout", pullRequest: pr(1) },
      NOW,
    );
    expect(failed).toEqual({
      ...EMPTY_AUTO_REVIEW,
      lastSkip: {
        skip: { kind: "noCheckout", pullRequest: pr(1) },
        more: 0,
        at: NOW.toISOString(),
      },
    });
  });
});

describe("Review automatically's consent", () => {
  const LINE = "claude -p {prompt}";
  const LIMITS = limitsOf(ON);
  const ONLY: AutoReviewFrom = { kind: "only", senders: ["sam", "dependabot[bot]"] };

  it("reads more senders, a larger or no cap, more a day and new commits as looser", () => {
    expect(looser(LIMITS, LIMITS)).toBe(false);
    expect(looser({ ...LIMITS, from: ONLY }, LIMITS)).toBe(false);
    expect(looser(LIMITS, { ...LIMITS, from: ONLY })).toBe(true);
    expect(
      looser({ ...LIMITS, from: { kind: "only", senders: ["SAM"] } }, { ...LIMITS, from: ONLY }),
    ).toBe(false);
    expect(
      looser(
        { ...LIMITS, from: { kind: "only", senders: ["sam", "ana"] } },
        { ...LIMITS, from: ONLY },
      ),
    ).toBe(true);
    expect(looser({ ...LIMITS, maxLines: 1500 }, LIMITS)).toBe(true);
    expect(looser({ ...LIMITS, maxLines: "off" }, LIMITS)).toBe(true);
    expect(looser({ ...LIMITS, maxLines: 400 }, { ...LIMITS, maxLines: "off" })).toBe(false);
    expect(looser({ ...LIMITS, perDay: LIMITS.perDay + 1 }, LIMITS)).toBe(true);
    expect(looser({ ...LIMITS, newCommits: true }, LIMITS)).toBe(true);
    expect(looser({ ...LIMITS, perDay: 1, maxLines: 200 }, LIMITS)).toBe(false);
  });

  it("allows a review on its own only when on, for the confirmed line, within the limits", () => {
    const consent = { line: LINE, limits: LIMITS };
    expect(autoReviewAllowed(ON, consent, LINE)).toBe(true);
    expect(autoReviewAllowed({ ...ON, perDay: 1 }, consent, LINE)).toBe(true);
    expect(autoReviewAllowed({ ...ON, on: false }, consent, LINE)).toBe(false);
    expect(autoReviewAllowed(ON, null, LINE)).toBe(false);
    expect(autoReviewAllowed(ON, consent, "codex {prompt}")).toBe(false);
    expect(autoReviewAllowed(ON, consent, null)).toBe(false);
    expect(autoReviewAllowed({ ...ON, perDay: LIMITS.perDay + 1 }, consent, LINE)).toBe(false);
  });
});
