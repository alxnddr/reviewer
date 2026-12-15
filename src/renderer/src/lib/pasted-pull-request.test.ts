import { describe, expect, it } from "vitest";
import type { GitHubPullRequestInfo } from "../../../shared/github-ipc";
import { githubPullRequestOf } from "../../../shared/pull-request";
import { A, HEAD, OTHER, PR, item, review, rowOf } from "../../../shared/queue-fixtures";
import type { QueueRow } from "../../../shared/review-queue";
import {
  pastedLine,
  pastedPullRequest,
  readStartField,
  type PastedInputs,
} from "./pasted-pull-request";

const STRANGER = githubPullRequestOf({ owner: "elsewhere", repo: "tool" }, 31);

const INFO: GitHubPullRequestInfo = {
  title: "Speed up the parser",
  state: "open",
  draft: false,
  base: "main",
  baseIsDefault: true,
  head: HEAD,
  author: "kim",
  headRef: "fast-parser",
  headOwner: null,
  closedAt: null,
  mergedAt: null,
  additions: 10,
  deletions: 2,
  changedFiles: 1,
  body: "",
};

function inputs(overrides: Partial<PastedInputs> = {}): PastedInputs {
  return {
    connected: true,
    rows: [],
    info: null,
    recents: [],
    press: null,
    run: null,
    now: 0,
    ...overrides,
  };
}

describe("readStartField", () => {
  it("reads a pull request's URL, with a tab after it, as that pull request", () => {
    expect(readStartField(" https://github.com/elsewhere/tool/pull/31/files ")).toEqual({
      kind: "pullRequest",
      pr: STRANGER,
    });
  });

  it("reads GitHub's owner/repo#n reference as that pull request", () => {
    expect(readStartField("elsewhere/tool#31")).toEqual({ kind: "pullRequest", pr: STRANGER });
  });

  it("keeps plain words, a bare number and a GitHub address that is no pull request as a search", () => {
    for (const text of ["websockets kim", "#31", "https://github.com/elsewhere/tool/issues/31"]) {
      expect(readStartField(text)).toEqual({ kind: "query", text });
    }
  });
});

describe("pastedPullRequest", () => {
  it("shows the queue's own row for a pull request the queue lists", () => {
    const queued = rowOf(item({ requested: true }));
    const other = rowOf(item({ pullRequest: OTHER, requested: true }));
    const rows = [other, queued].filter((row): row is QueueRow => row !== null);
    expect(pastedPullRequest(PR, inputs({ rows }))).toEqual({ kind: "queued", rows: [queued] });
  });

  it("holds the address while GitHub is asked, and says why when it does not answer", () => {
    expect(pastedPullRequest(STRANGER, inputs({ info: { phase: "loading" } }))).toEqual({
      kind: "reading",
      pr: STRANGER,
    });
    const failure = { code: "notFound" } as const;
    expect(pastedPullRequest(STRANGER, inputs({ info: { phase: "failed", failure } }))).toEqual({
      kind: "failed",
      pr: STRANGER,
      failure,
    });
  });

  it("offers Review Pull Request… instead while gh is not connected", () => {
    expect(pastedPullRequest(STRANGER, inputs({ connected: false }))).toEqual({
      kind: "unconnected",
      pr: STRANGER,
    });
  });

  it("builds a row offering Review for a pull request outside the queue, worded by its state", () => {
    const pasted = pastedPullRequest(
      STRANGER,
      inputs({ info: { phase: "loaded", value: { ...INFO, state: "merged" }, fetchedAt: 0 } }),
    );
    if (pasted.kind !== "row") {
      throw new Error(`expected a row, got ${pasted.kind}`);
    }
    expect(pasted.row.stage).toEqual({ kind: "requested", again: false });
    expect(pastedLine(pasted.row.stage, pasted.state, 0).text).toBe("Merged");
  });

  it("shows the agent working once Review was pressed at the head, and a re-review after a review", () => {
    const loaded = { phase: "loaded", value: INFO, fetchedAt: 0 } as const;
    const pressed = pastedPullRequest(
      STRANGER,
      inputs({
        info: loaded,
        press: { head: HEAD, at: 1000, action: { kind: "review" } },
        now: 2000,
      }),
    );
    expect(pressed.kind === "row" && pressed.row.stage.kind).toBe("agentWorking");

    const reviewed = pastedPullRequest(
      STRANGER,
      inputs({ info: loaded, recents: [review("/r/1", A, undefined, STRANGER)] }),
    );
    expect(reviewed.kind === "row" && reviewed.row.stage).toEqual({ kind: "newCommits", since: A });
  });
});
