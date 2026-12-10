import { describe, expect, it } from "vitest";
import { githubPullRequestOf } from "../../shared/pull-request";
import type { NotificationText, ToldPullRequest } from "../../shared/queue-watch";
import { ANNOUNCEMENT, createTeller, type NotificationEvents, type TellSurface } from "./tell";

// How the background check tells the reader (`tell.ts`), against a fake of what Electron would do:
// each notification shown is recorded with the callbacks macOS would fire, and the test plays
// macOS by calling them. Nothing here shows a notification or touches the Dock.

const API_91: ToldPullRequest = {
  pullRequest: githubPullRequestOf({ owner: "acme", repo: "api" }, 91),
  title: "Retry uploads with backoff",
  reason: { kind: "requested" },
};

type Shown = { text: NotificationText; on: NotificationEvents };

function fakeSurface(options: { focused?: boolean } = {}) {
  const calls: string[] = [];
  const shown: Shown[] = [];
  let focused = options.focused === true;
  const surface: TellSurface = {
    focused: () => focused,
    show: (text, on) => {
      calls.push(`show ${text.title}`);
      shown.push({ text, on });
    },
    removeShown: () => calls.push("removeShown"),
    setBadge: (badge) => calls.push(`badge "${badge}"`),
    bounce: () => calls.push("bounce"),
    bringForward: () => calls.push("bringForward"),
  };
  return {
    surface,
    calls,
    shown,
    /** The callbacks of the last notification shown. */
    last: (): NotificationEvents => {
      const entry = shown.at(-1);
      if (entry === undefined) {
        throw new Error("nothing was shown");
      }
      return entry.on;
    },
    setFocused: (next: boolean) => {
      focused = next;
    },
  };
}

function teller(options: { focused?: boolean } = {}) {
  const fake = fakeSurface(options);
  let changes = 0;
  const made = createTeller(fake.surface, () => {
    changes += 1;
  });
  return { ...fake, teller: made, changes: () => changes };
}

describe("the first notification of a launch", () => {
  it("is tried as a silent banner with the core's words, and a show makes the delivery banner", () => {
    const rig = teller();
    rig.teller.tell([API_91], 1);
    expect(rig.calls).toEqual(['badge "1"', "show Review requested"]);
    expect(rig.shown[0]?.text).toEqual({
      title: "Review requested",
      body: "acme/api #91: Retry uploads with backoff",
    });
    expect(rig.teller.delivery()).toEqual({ kind: "untried" });
    rig.last().shown();
    expect(rig.teller.delivery()).toEqual({ kind: "banner" });
    expect(rig.changes()).toBe(1);
  });

  it("falls back to one bounce in the same plan when macOS refuses it, and tries no banner again", () => {
    const rig = teller();
    rig.teller.tell([API_91], 1);
    rig.last().failed();
    expect(rig.teller.delivery()).toEqual({ kind: "dock" });
    expect(rig.changes()).toBe(1);
    expect(rig.calls).toEqual(['badge "1"', "show Review requested", "bounce"]);
    rig.teller.tell([API_91], 2);
    expect(rig.calls.slice(3)).toEqual(['badge "2"', "bounce"]);
    expect(rig.shown).toHaveLength(1);
  });

  it("moves to the Dock if macOS starts refusing after it showed one", () => {
    const rig = teller();
    rig.teller.tell([API_91], 1);
    rig.last().shown();
    rig.teller.tell([API_91], 1);
    rig.last().failed();
    expect(rig.teller.delivery()).toEqual({ kind: "dock" });
    expect(rig.changes()).toBe(2);
  });
});

describe("a Reviewer window in front", () => {
  it("gets the count and nothing loud: no banner, no bounce", () => {
    const rig = teller({ focused: true });
    rig.teller.tell([API_91], 1);
    expect(rig.calls).toEqual(['badge "1"']);
  });

  it("is not bounced at even once the delivery is the Dock", () => {
    const rig = teller();
    rig.teller.tell([API_91], 1);
    rig.last().failed();
    rig.setFocused(true);
    rig.teller.tell([API_91], 1);
    expect(rig.calls).toEqual(['badge "1"', "show Review requested", "bounce", 'badge "1"']);
  });
});

describe("the rest of a plan", () => {
  it("sets the count after a quiet check too, and clears it when nothing is unseen", () => {
    const rig = teller();
    rig.teller.tell([], 3);
    rig.teller.tell([], 0);
    expect(rig.calls).toEqual(['badge "3"', 'badge ""']);
  });

  it("brings the start screen forward on a click, and does nothing else", () => {
    const rig = teller();
    rig.teller.tell([API_91], 1);
    rig.last().clicked();
    expect(rig.calls).toEqual(['badge "1"', "show Review requested", "bringForward"]);
  });

  it("clears the count and the delivered notification when the reader has seen the queue", () => {
    const rig = teller();
    rig.teller.clear();
    expect(rig.calls).toEqual(['badge ""', "removeShown"]);
  });
});

describe("the announcement when the reader turns the check on", () => {
  it("shows its own words, and learns the delivery from macOS's answer without a bounce", () => {
    const rig = teller({ focused: true });
    rig.teller.announce();
    expect(rig.shown.map((entry) => entry.text)).toEqual([ANNOUNCEMENT]);
    rig.last().failed();
    expect(rig.teller.delivery()).toEqual({ kind: "dock" });
    expect(rig.calls).toEqual(["show Review requests"]);
  });

  it("is skipped once macOS has refused this launch", () => {
    const rig = teller();
    rig.teller.announce();
    rig.last().failed();
    rig.teller.announce();
    expect(rig.shown).toHaveLength(1);
  });
});
