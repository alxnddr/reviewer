import { describe, expect, it } from "vitest";
import { GITHUB_SETTINGS_PLACE, settingsLinkParts } from "./github-failure-message";
import {
  deliverySentence,
  everyPhrase,
  lastCheckSentence,
  NOTIFY_ME_HINT,
  pausedSentence,
  turnedOnSentence,
} from "./queue-watch-words";

// The background check's sentences, one test per line the reader can meet.

const NOW = new Date("2026-12-10T12:00:00.000Z");
const ago = (ms: number): string => new Date(NOW.getTime() - ms).toISOString();

describe("deliverySentence", () => {
  it("says the Dock and the mark on a build not signed by its developer, and why not a notification", () => {
    expect(deliverySentence("dockUnsigned")).toBe(
      "When a pull request needs your review, Reviewer's Dock icon bounces once and the start page marks it New. macOS doesn't show notifications from this copy of Reviewer, because it isn't signed by its developer.",
    );
  });

  it("says a silent notification once macOS showed one", () => {
    expect(deliverySentence("banner")).toBe(
      "When a pull request needs your review, macOS shows a notification, without a sound.",
    );
  });

  it("says macOS will ask, on a signed build that has not tried", () => {
    expect(deliverySentence("askFirst")).toBe(
      "When a pull request needs your review, macOS shows a notification, without a sound. The first time, macOS asks you to allow them.",
    );
  });

  it("says where to allow them, and what happens until then, on a signed build macOS refused", () => {
    expect(deliverySentence("dockRefused")).toBe(
      "macOS isn't showing Reviewer's notifications. Allow them in System Settings ▸ Notifications ▸ Reviewer. Until then, Reviewer's Dock icon bounces once and the start page marks the pull request New.",
    );
  });
});

describe("pausedSentence", () => {
  it("says gh is not connected, with the place that says how, which the row draws as a link", () => {
    const sentence = pausedSentence("noGh");
    expect(sentence).toBe(
      "Not checking, because gh isn't connected. Settings ▸ GitHub says how to connect it.",
    );
    expect(settingsLinkParts(sentence)).toEqual({
      before: "Not checking, because gh isn't connected. ",
      after: " says how to connect it.",
    });
  });

  it("says checks are off for an exposed run, with the place that says why", () => {
    const sentence = pausedSentence("exposed");
    expect(sentence).toBe("Checks are off for this run of Reviewer. Settings ▸ GitHub says why.");
    expect(sentence).toContain(GITHUB_SETTINGS_PLACE);
  });
});

describe("lastCheckSentence", () => {
  it("says no answer yet, promising nothing about when", () => {
    expect(lastCheckSentence(null, NOW)).toBe("Reviewer hasn't heard back from GitHub yet.");
  });

  it("says just now under a minute", () => {
    expect(lastCheckSentence(ago(59_000), NOW)).toBe("Last checked just now.");
  });

  it("counts minutes, one in the singular", () => {
    expect(lastCheckSentence(ago(60_000), NOW)).toBe("Last checked 1 minute ago.");
    expect(lastCheckSentence(ago(9 * 60_000 + 30_000), NOW)).toBe("Last checked 9 minutes ago.");
  });

  it("counts hours past an hour, which a Mac asleep or a failing network reaches", () => {
    expect(lastCheckSentence(ago(3 * 3_600_000), NOW)).toBe("Last checked 3 hours ago.");
  });

  it("counts days past a day", () => {
    expect(lastCheckSentence(ago(2 * 86_400_000), NOW)).toBe("Last checked 2 days ago.");
  });

  it("says just now for a time a moment ahead of the window's clock", () => {
    expect(lastCheckSentence(ago(-5_000), NOW)).toBe("Last checked just now.");
  });
});

describe("the start page's words", () => {
  it("names each interval", () => {
    expect([everyPhrase("5m"), everyPhrase("10m"), everyPhrase("30m")]).toEqual([
      "every 5 minutes",
      "every 10 minutes",
      "every 30 minutes",
    ]);
  });

  it("says what Notify me will do before it is pressed", () => {
    expect(NOTIFY_ME_HINT).toBe(
      "Checks GitHub every 10 minutes while Reviewer is running, and tells you when a pull request needs your review.",
    );
  });

  it("says what Notify me did, the Dock's way on this build", () => {
    expect(turnedOnSentence("10m", "dockUnsigned")).toBe(
      "Reviewer now checks every 10 minutes. When a pull request needs your review, the Dock icon bounces and its row is marked New here.",
    );
    expect(turnedOnSentence("10m", "dockRefused")).toBe(turnedOnSentence("10m", "dockUnsigned"));
  });

  it("says what Notify me did, with a notification where macOS shows one", () => {
    expect(turnedOnSentence("5m", "banner")).toBe(
      "Reviewer now checks every 5 minutes and shows a notification when a pull request needs your review.",
    );
    expect(turnedOnSentence("5m", "askFirst")).toBe(turnedOnSentence("5m", "banner"));
  });
});
