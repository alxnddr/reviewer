import { describe, expect, it } from "vitest";
import { githubPullRequestOf } from "../../../shared/pull-request";
import { autoReviewPatch, readSenders, skipSentence } from "./auto-review-row";

const API = githubPullRequestOf({ owner: "acme", repo: "api" }, 41);

describe("Review automatically's row", () => {
  it("says why the last pull request was skipped, and how many more were", () => {
    expect(
      skipSentence({
        skip: { kind: "tooLarge", pullRequest: API, lines: 1240, max: 800 },
        more: 0,
        at: "2026-12-14T15:00:00.000Z",
      }),
    ).toBe("Skipped acme/api #41: 1,240 lines, over your 800.");
    expect(
      skipSentence({
        skip: { kind: "noCheckout", pullRequest: API },
        more: 2,
        at: "2026-12-14T15:00:00.000Z",
      }),
    ).toBe("Couldn't start acme/api #41: no copy of acme/api on this Mac, and 2 more.");
  });

  it("reads the people and teams typed, and leaves out what is neither", () => {
    expect(readSenders("@rin, acme/Platform  Rin ; x/a/b")).toEqual({
      senders: ["rin", "acme/platform"],
      left: [";", "x/a/b"],
    });
  });

  it("stores only the knobs chosen, and no key once none is", () => {
    expect(autoReviewPatch(undefined, { on: true })).toEqual({ on: true });
    expect(autoReviewPatch({ on: true, perDay: 5 }, { on: undefined })).toEqual({ perDay: 5 });
    expect(autoReviewPatch({ on: true }, { on: undefined })).toBeUndefined();
  });
});
