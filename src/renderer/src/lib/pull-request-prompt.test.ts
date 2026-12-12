import { describe, expect, it } from "vitest";
import { githubPullRequestOf } from "../../../shared/pull-request";
import { SETTINGS_DEFAULTS } from "../../../shared/settings";
import {
  expandPrompt,
  promptFor,
  PROMPT_PLACEHOLDERS,
  reReviewPrompt,
  RE_REVIEW_PROMPT_PLACEHOLDERS,
  type PromptValues,
  type ReReviewPromptValues,
} from "./pull-request-prompt";

const VALUES: PromptValues = {
  pr: "https://github.com/acme/widget/pull/12",
  worktree: "/Users/me/Library/Application Support/Reviewer/worktrees/acme/widget-12",
  base: "origin/main",
  head: "a".repeat(40),
  history: "/Users/me/Library/Application Support/Reviewer/history/acme/widget-12.md",
};

describe("expandPrompt", () => {
  it("fills every placeholder, each as often as it appears", () => {
    expect(expandPrompt("{pr} {worktree} {base} {head} {history} {pr}", VALUES)).toBe(
      `${VALUES.pr} ${VALUES.worktree} ${VALUES.base} ${VALUES.head} ${VALUES.history} ${VALUES.pr}`,
    );
  });

  it("expands a template written before {history} existed exactly as it did then", () => {
    // The default as it stood before the history sentence, as a reader may have kept it.
    const kept =
      '/code-review PR {pr} in {worktree} against {base} — then present the findings using the rvw CLI with --pr {pr} --repo "{worktree}" --base {base}.';
    expect(expandPrompt(kept, VALUES)).toBe(
      `/code-review PR ${VALUES.pr} in ${VALUES.worktree} against ${VALUES.base} — then present the findings using the rvw CLI with --pr ${VALUES.pr} --repo "${VALUES.worktree}" --base ${VALUES.base}.`,
    );
  });

  it("expands the default template into a prompt that names the PR for rvw", () => {
    const prompt = expandPrompt(SETTINGS_DEFAULTS.pullRequestPrompt, VALUES);
    expect(prompt).toContain(`--pr ${VALUES.pr} --repo "${VALUES.worktree}" --base ${VALUES.base}`);
    expect(prompt).toContain(VALUES.worktree);
    expect(prompt).toContain(`against ${VALUES.base}`);
    expect(prompt).not.toMatch(/\{(?:pr|worktree|base|head|history)\}/u);
  });

  it("tells the agent of the default template to read the history, quoted, before it starts", () => {
    const prompt = expandPrompt(SETTINGS_DEFAULTS.pullRequestPrompt, VALUES);
    expect(prompt).toContain(
      `Before you start, read "${VALUES.history}" for the earlier reviews of this pull request and the conversation so far.`,
    );
  });

  it("leaves unknown placeholders and other braces as written", () => {
    expect(expandPrompt('{repo} {PR} { pr } {"a": 1} {pr}', VALUES)).toBe(
      `{repo} {PR} { pr } {"a": 1} ${VALUES.pr}`,
    );
  });

  it("does not expand a placeholder that arrives inside a value", () => {
    const values = { ...VALUES, worktree: "/tmp/{head}" };
    expect(expandPrompt("{worktree} {head}", values)).toBe(`/tmp/{head} ${VALUES.head}`);
  });

  it("inserts a value with $-patterns literally", () => {
    const values = { ...VALUES, worktree: "/tmp/$&-$1-$$" };
    expect(expandPrompt("at {worktree}", values)).toBe("at /tmp/$&-$1-$$");
  });

  it("lists exactly the placeholders it expands", () => {
    for (const placeholder of PROMPT_PLACEHOLDERS) {
      expect(expandPrompt(placeholder, VALUES)).not.toBe(placeholder);
    }
  });
});

describe("expandPrompt for a re-review", () => {
  const RE_REVIEW: ReReviewPromptValues = { ...VALUES, since: "c".repeat(40) };

  it("fills {since} with the commit the last review read", () => {
    expect(expandPrompt("{since}..{head}", RE_REVIEW)).toBe(`${RE_REVIEW.since}..${VALUES.head}`);
  });

  it("leaves {since} as written in a prompt that has no such commit", () => {
    expect(expandPrompt("{pr} {since}", VALUES)).toBe(`${VALUES.pr} {since}`);
  });

  it("expands the default re-review template into a review of only the new commits", () => {
    const prompt = expandPrompt(SETTINGS_DEFAULTS.pullRequestReReviewPrompt, RE_REVIEW);
    expect(prompt).toContain(
      `--pr ${VALUES.pr} --repo "${VALUES.worktree}" --base ${RE_REVIEW.since}`,
    );
    expect(prompt).toContain(`since ${RE_REVIEW.since}`);
    expect(prompt).toContain(
      `Before you start, read "${VALUES.history}" for the earlier reviews and the conversation so far, and say for each earlier finding whether it was addressed.`,
    );
    expect(prompt).not.toMatch(/\{(?:pr|worktree|base|head|history|since)\}/u);
  });

  it("lists exactly the placeholders it expands", () => {
    for (const placeholder of RE_REVIEW_PROMPT_PLACEHOLDERS) {
      expect(expandPrompt(placeholder, RE_REVIEW)).not.toBe(placeholder);
    }
  });
});

describe("promptFor", () => {
  it("writes the pull request's URL, the worktree, the base ref, the head and the history into the template", () => {
    const pr = githubPullRequestOf({ owner: "acme", repo: "widget" }, 12);
    const prompt = promptFor(
      "{pr}|{worktree}|{base}|{head}|{history}",
      pr,
      {
        worktree: "/wt/acme/widget-12",
        head: "a".repeat(40),
        base: "upstream/main",
        change: "created",
      },
      "/h/acme/widget-12.md",
    );
    expect(prompt).toBe(
      `https://github.com/acme/widget/pull/12|/wt/acme/widget-12|upstream/main|${"a".repeat(40)}|/h/acme/widget-12.md`,
    );
  });
});

describe("reReviewPrompt", () => {
  const PR = githubPullRequestOf({ owner: "Acme", repo: "Widget" }, 42);
  const REVIEWED = "1".repeat(40);
  const HEAD = "2".repeat(40);
  const WORKTREE_PATH = "/Users/me/Library/Application Support/Reviewer/worktrees/acme/widget-42";
  const HISTORY = "/Users/me/Library/Application Support/Reviewer/history/acme/widget-42.md";
  const FACTS = {
    worktree: WORKTREE_PATH,
    base: "main",
    since: REVIEWED,
    head: HEAD,
    history: HISTORY,
  };

  it("asks for the commits since the reviewed one, in the worktree, with the default template", () => {
    const prompt = reReviewPrompt(SETTINGS_DEFAULTS.pullRequestReReviewPrompt, PR, FACTS);
    expect(prompt).toContain(`since ${REVIEWED}`);
    expect(prompt).toContain(`--repo "${WORKTREE_PATH}" --base ${REVIEWED}`);
    expect(prompt).toContain(`read "${HISTORY}"`);
    expect(prompt).toContain("https://github.com/Acme/Widget/pull/42");
  });

  it("fills {head}, {base} and {history} too", () => {
    expect(reReviewPrompt("{base} {head} {history}", PR, FACTS)).toBe(`main ${HEAD} ${HISTORY}`);
  });
});
