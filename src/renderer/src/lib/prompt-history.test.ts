import { describe, expect, it } from "vitest";
import { SETTINGS_DEFAULTS } from "../../../shared/settings";
import { HISTORY_NOT_WRITTEN, NO_HISTORY, promptHistory } from "./prompt-history";
import { expandPrompt } from "./pull-request-prompt";

const PATH = "/Users/me/Library/Application Support/Reviewer/history/acme/widget-42.md";

describe("promptHistory", () => {
  it("hands over the path and says nothing when the file holds GitHub's conversation", () => {
    expect(promptHistory({ ok: true, path: PATH, conversation: "read" })).toEqual({
      value: PATH,
      notice: null,
    });
  });

  it("hands over the path and says nothing when GitHub could not be asked, which the file says", () => {
    expect(promptHistory({ ok: true, path: PATH, conversation: "unavailable" })).toEqual({
      value: PATH,
      notice: null,
    });
  });

  it("names no file and says the history could not be written when the disk refused it", () => {
    expect(promptHistory({ ok: false, failure: { code: "writeFailed" } })).toEqual({
      value: NO_HISTORY,
      notice: HISTORY_NOT_WRITTEN,
    });
  });

  it("names no file and says the history could not be written when main failed unexpectedly", () => {
    expect(promptHistory({ ok: false, failure: { code: "unexpected" } })).toEqual({
      value: NO_HISTORY,
      notice: HISTORY_NOT_WRITTEN,
    });
  });

  it("puts no path in place of a missing file", () => {
    expect(NO_HISTORY).not.toContain("/");
  });

  // The phrase lands inside each default template's `read "{history}" for …`. Read aloud there,
  // it has to say first that there is no file, so an agent does not go looking for one named by
  // the words in the quotes; and nothing in it may look like a file's name or an extension.
  it("reads, inside each default template, as no file to read rather than as a file's name", () => {
    for (const template of [
      SETTINGS_DEFAULTS.pullRequestPrompt,
      SETTINGS_DEFAULTS.pullRequestReReviewPrompt,
    ]) {
      const prompt = expandPrompt(template, {
        pr: "https://github.com/acme/widget/pull/42",
        worktree: "/w",
        base: "main",
        head: "h",
        since: "s",
        history: NO_HISTORY,
      });
      expect(prompt).toContain(`read "${NO_HISTORY}" for the earlier reviews`);
    }
    expect(NO_HISTORY).toMatch(/^no file to read: /u);
    expect(NO_HISTORY).not.toMatch(/[()\\]|\.[a-z]{1,4}\b/u);
  });
});
