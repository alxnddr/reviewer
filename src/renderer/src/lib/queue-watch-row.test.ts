import { describe, expect, it } from "vitest";
import type { GitHubStatus } from "../../../shared/github-posting";
import type { QueueWatchStatus } from "../../../shared/queue-watch-ipc";
import { QUEUE_WATCH_OFF } from "../stores/__fixtures__/bridge";
import { deliveryOf, queueWatchRowState } from "./queue-watch-row";

// One test per state of the background check's Settings row, and per way the reader is told.

const ON: QueueWatchStatus = {
  ...QUEUE_WATCH_OFF,
  every: "10m",
  lastCheck: "2026-12-10T10:00:00.000Z",
};
const GH_READY: GitHubStatus = { tokens: [], gh: { kind: "ready", login: "sam" }, exposedBy: [] };
const GH_SIGNED_OUT: GitHubStatus = {
  tokens: [],
  gh: { kind: "signedOut", why: "none" },
  exposedBy: [],
};
const EXPOSED: GitHubStatus = {
  tokens: [],
  gh: { kind: "off" },
  exposedBy: ["remote-debugging-port"],
};

describe("queueWatchRowState", () => {
  it("is off while the reader has not chosen an interval, whatever main says", () => {
    expect(queueWatchRowState({ every: "off", status: ON, github: GH_SIGNED_OUT })).toEqual({
      kind: "off",
    });
  });

  it("waits, saying nothing, until main has answered", () => {
    expect(queueWatchRowState({ every: "10m", status: null, github: GH_READY })).toEqual({
      kind: "waiting",
    });
  });

  it("is on, with how the reader is told and when a check last finished", () => {
    expect(queueWatchRowState({ every: "10m", status: ON, github: GH_READY })).toEqual({
      kind: "on",
      delivery: "dockUnsigned",
      lastCheck: "2026-12-10T10:00:00.000Z",
    });
  });

  it("is on with no check finished yet", () => {
    expect(
      queueWatchRowState({ every: "5m", status: { ...ON, lastCheck: null }, github: GH_READY }),
    ).toEqual({ kind: "on", delivery: "dockUnsigned", lastCheck: null });
  });

  it("is paused for gh as soon as the window knows gh is not connected, before main's check fails", () => {
    expect(queueWatchRowState({ every: "10m", status: ON, github: GH_SIGNED_OUT })).toEqual({
      kind: "paused",
      why: "noGh",
    });
  });

  it("is not paused for gh once the window sees gh connected, though main's last check found nobody", () => {
    expect(
      queueWatchRowState({ every: "10m", status: { ...ON, paused: "noGh" }, github: GH_READY }),
    ).toEqual({ kind: "on", delivery: "dockUnsigned", lastCheck: "2026-12-10T10:00:00.000Z" });
  });

  it("takes main's word about gh while the window has none of its own", () => {
    expect(
      queueWatchRowState({ every: "10m", status: { ...ON, paused: "noGh" }, github: null }),
    ).toEqual({ kind: "paused", why: "noGh" });
  });

  it("is paused for an exposed run, from main's word", () => {
    expect(
      queueWatchRowState({ every: "10m", status: { ...ON, paused: "exposed" }, github: null }),
    ).toEqual({ kind: "paused", why: "exposed" });
  });

  it("is paused for an exposed run, from the window's, and says exposed rather than gh", () => {
    expect(queueWatchRowState({ every: "30m", status: ON, github: EXPOSED })).toEqual({
      kind: "paused",
      why: "exposed",
    });
  });
});

describe("deliveryOf", () => {
  it("is the Dock on a build not signed by its developer, before macOS has answered", () => {
    expect(deliveryOf({ delivery: { kind: "untried" }, developerSigned: false })).toBe(
      "dockUnsigned",
    );
  });

  it("is the Dock on a build not signed by its developer, once macOS refused", () => {
    expect(deliveryOf({ delivery: { kind: "dock" }, developerSigned: false })).toBe("dockUnsigned");
  });

  it("is a notification macOS asks about first, on a signed build that has not tried", () => {
    expect(deliveryOf({ delivery: { kind: "untried" }, developerSigned: true })).toBe("askFirst");
  });

  it("is a refusal the reader can undo, on a signed build macOS refused", () => {
    expect(deliveryOf({ delivery: { kind: "dock" }, developerSigned: true })).toBe("dockRefused");
  });

  it("is a notification once macOS showed one, signed or not", () => {
    expect(deliveryOf({ delivery: { kind: "banner" }, developerSigned: true })).toBe("banner");
    expect(deliveryOf({ delivery: { kind: "banner" }, developerSigned: false })).toBe("banner");
  });
});
