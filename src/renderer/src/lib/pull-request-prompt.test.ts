import { describe, expect, it } from "vitest";
import { githubPullRequestOf } from "../../../shared/pull-request";
import { SETTINGS_DEFAULTS } from "../../../shared/settings";
import {
  expandPrompt,
  promptFor,
  PROMPT_PLACEHOLDERS,
  type PromptValues,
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
      `Before you start, read "${VALUES.history}" for the earlier reviews of this pull request, the commit the last one read, and the conversation so far.`,
    );
  });

  it("leaves unknown placeholders and other braces as written, {since} among them", () => {
    expect(expandPrompt('{repo} {PR} { pr } {"a": 1} {since} {pr}', VALUES)).toBe(
      `{repo} {PR} { pr } {"a": 1} {since} ${VALUES.pr}`,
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
      },
      "/h/acme/widget-12.md",
    );
    expect(prompt).toBe(
      `https://github.com/acme/widget/pull/12|/wt/acme/widget-12|upstream/main|${"a".repeat(40)}|/h/acme/widget-12.md`,
    );
  });
});
