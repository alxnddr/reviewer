import { describe, expect, it } from "vitest";
import { readCommand } from "../../../shared/agent-command";
import type { GitHubQueue } from "../../../shared/github-ipc";
import { githubPullRequestOf } from "../../../shared/pull-request";
import {
  dataFolderOf,
  previewHeading,
  previewArgument,
  previewSource,
  previewValues,
  shownValue,
} from "./agent-command-preview";

// The Settings row's preview values: the reader's first queued pull request, else the invented
// one; main's paths guessed from a worktree it made; each value cut to its box.

const PR = githubPullRequestOf({ owner: "Acme", repo: "API" }, 91);
const HEAD = "4f1c2a9b7d3e5f60718293a4b5c6d7e8f9012345";
const DATA = "/Users/sam/Library/Application Support/Reviewer";

const QUEUE: GitHubQueue = {
  items: [
    {
      pullRequest: githubPullRequestOf({ owner: "acme", repo: "web" }, 3),
      title: "No base",
      author: "kim",
      draft: false,
      updatedAt: "2026-12-10T10:00:00Z",
      base: null,
      head: HEAD,
      requested: true,
      mine: null,
    },
    {
      pullRequest: PR,
      title: "Retry uploads with backoff",
      author: "lee",
      draft: false,
      updatedAt: "2026-12-10T09:00:00Z",
      base: "main",
      head: HEAD,
      requested: true,
      mine: null,
    },
  ],
  total: 2,
};

describe("previewSource", () => {
  it("takes the queue's first pull request with a base", () => {
    const source = previewSource(QUEUE);
    expect(source).toEqual({
      kind: "queue",
      pr: PR,
      title: "Retry uploads with backoff",
      author: "lee",
      base: "main",
      head: HEAD,
    });
    expect(previewHeading(source)).toBe("For Acme/API #91, from your queue, this runs:");
  });

  it("falls back to the example with no queue, or none to take", () => {
    expect(previewSource(null)).toEqual({ kind: "example" });
    expect(previewSource({ items: [], total: 0 })).toEqual({ kind: "example" });
    expect(previewHeading({ kind: "example" })).toBe("For an example pull request, this runs:");
  });
});

describe("dataFolderOf", () => {
  it("reads main's data folder off a worktree it made", () => {
    expect(
      dataFolderOf([
        {
          path: `${DATA}/worktrees/acme/api-91`,
          pullRequest: PR,
          checkout: "/Users/sam/code/api",
          head: HEAD,
          changes: "none",
          branch: null,
          locked: null,
        },
      ]),
    ).toBe(DATA);
    expect(dataFolderOf([])).toBeNull();
  });
});

describe("previewValues", () => {
  it("fills every value for the queue's pull request, paths lower-cased as main makes them", () => {
    expect(previewValues(previewSource(QUEUE), DATA, "Review {pr} in {worktree}.")).toEqual({
      worktree: `${DATA}/worktrees/acme/api-91`,
      prompt_file: `${DATA}/runs/acme/api-91/prompt.md`,
      prompt: `Review https://github.com/Acme/API/pull/91 in ${DATA}/worktrees/acme/api-91.`,
      title: "Retry uploads with backoff",
      label: "api-91",
      pr: "https://github.com/Acme/API/pull/91",
      base: "main",
      head: HEAD,
      since: "",
      history: `${DATA}/history/acme/api-91.md`,
      author: "lee",
      kind: "review",
      focus: "",
    });
  });

  // main's runner holds the other side (`main/agent-command/runner.test.ts`).
  it("draws the title and the author as main hands them over: no control character, a lone surrogate as U+FFFD", () => {
    const [, second] = QUEUE.items;
    if (second === undefined) {
      throw new Error("the queue fixture changed");
    }
    const queue: GitHubQueue = {
      items: [{ ...second, title: "a\u0007b\uD800c", author: "l\u001Bee" }],
      total: 1,
    };
    const values = previewValues(previewSource(queue), DATA, "{pr}");
    expect(values.title).toBe("ab�c");
    expect(values.author).toBe("lee");
  });

  it("starts each path at the folder's own name when no worktree says where it is", () => {
    const values = previewValues({ kind: "example" }, null, "{pr}");
    expect(values.worktree).toBe("…/Reviewer/worktrees/octo/app-12");
    expect(values.title).toBe("Add retry to uploads");
  });
});

describe("shownValue", () => {
  it("cuts a path in the middle and keeps the whole for the tooltip", () => {
    const path = `${DATA}/worktrees/acme/api-91`;
    expect(shownValue("worktree", path)).toEqual({
      shown: "/Users/…/worktrees/acme/api-91",
      whole: path,
      empty: false,
    });
  });

  it("shows one … and the pull request's folders for a path no worktree has placed yet", () => {
    const widget = githubPullRequestOf({ owner: "acme", repo: "widget" }, 42);
    const values = previewValues(
      { kind: "queue", pr: widget, title: "Retry", author: null, base: "main", head: HEAD },
      null,
      "{pr}",
    );
    expect(shownValue("worktree", values.worktree).shown).toBe("…/worktrees/acme/widget-42");
    expect(shownValue("prompt_file", values.prompt_file).shown).toBe(
      "…/runs/acme/widget-42/prompt.md",
    );
  });

  it("cuts text at the end, on one line", () => {
    expect(
      shownValue("prompt", "Review the pull request\nhttps://github.com/acme/api/pull/91 now"),
    ).toEqual({
      shown: "Review the pull request https://git…",
      whole: "Review the pull request\nhttps://github.com/acme/api/pull/91 now",
      empty: false,
    });
    expect(shownValue("title", "Short")).toEqual({ shown: "Short", whole: "Short", empty: false });
  });

  it("shows a commit by its start, and says when a value is empty", () => {
    expect(shownValue("head", HEAD).shown).toBe("4f1c2a9…");
    expect(shownValue("since", "")).toEqual({
      shown: "empty",
      whole: "Empty for this pull request",
      empty: true,
    });
  });
});

describe("previewArgument", () => {
  it("draws an argument's text as typed, the home as ~, and each value boxed in its place", () => {
    const values = previewValues(previewSource(QUEUE), DATA, "{pr}");
    const reading = readCommand('run "Read {title} now" ~/x');
    if (reading.kind !== "accepted") {
      throw new Error("not accepted");
    }
    const [sentence, home] = reading.line.arguments;
    expect(previewArgument(sentence ?? [], values)).toEqual([
      { kind: "text", text: "Read " },
      {
        kind: "value",
        name: "title",
        value: {
          shown: "Retry uploads with backoff",
          whole: "Retry uploads with backoff",
          empty: false,
        },
      },
      { kind: "text", text: " now" },
    ]);
    expect(previewArgument(home ?? [], values)).toEqual([
      { kind: "text", text: "~" },
      { kind: "text", text: "/x" },
    ]);
  });
});
