import { describe, expect, it } from "vitest";
import { githubPullRequestOf } from "../../../shared/pull-request";
import { isDescriptionOpen, setDescriptionOpen } from "./description-fold";

describe("the description fold", () => {
  it("remembers an opened description per pull request, case-folded", () => {
    const pr = githubPullRequestOf({ owner: "acme", repo: "widget" }, 482);
    const other = githubPullRequestOf({ owner: "acme", repo: "widget" }, 483);
    expect(isDescriptionOpen(pr)).toBe(false);
    setDescriptionOpen(pr, true);
    expect(isDescriptionOpen(githubPullRequestOf({ owner: "Acme", repo: "Widget" }, 482))).toBe(
      true,
    );
    expect(isDescriptionOpen(other)).toBe(false);
    setDescriptionOpen(pr, false);
    expect(isDescriptionOpen(pr)).toBe(false);
  });
});
