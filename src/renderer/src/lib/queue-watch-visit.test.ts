import { describe, expect, it } from "vitest";
import { asksSeen, startStopFor, type SeenMoment } from "./queue-watch-visit";

// When the window says the reader has seen the queue, and where a click on the notification goes.

const LOOKING: SeenMoment = {
  watching: true,
  queueShown: true,
  windowLooked: true,
  fetchedAt: 1000,
  unseen: "",
};

describe("asksSeen", () => {
  it("asks when the reader starts looking at the queue", () => {
    expect(asksSeen(null, LOOKING)).toBe(true);
    expect(asksSeen({ ...LOOKING, windowLooked: false }, LOOKING)).toBe(true);
  });

  it("never asks for a window in the background: the news waits for the reader", () => {
    expect(asksSeen(null, { ...LOOKING, windowLooked: false, unseen: "a" })).toBe(false);
  });

  it("never asks while a search hides the queue, or before its answer is drawn", () => {
    expect(asksSeen(null, { ...LOOKING, queueShown: false })).toBe(false);
  });

  it("never asks while the check is off, when seen means nothing to main", () => {
    expect(asksSeen(null, { ...LOOKING, watching: false })).toBe(false);
  });

  it("asks again when a new answer of the queue is drawn in front of the reader", () => {
    expect(asksSeen(LOOKING, { ...LOOKING, fetchedAt: 2000 })).toBe(true);
  });

  it("asks again when main tells of pull requests while the reader looks", () => {
    expect(asksSeen(LOOKING, { ...LOOKING, unseen: "a" })).toBe(true);
    expect(asksSeen({ ...LOOKING, unseen: "a" }, { ...LOOKING, unseen: "a b" })).toBe(true);
  });

  it("does not ask again when main's answer empties what was unseen, or nothing changed", () => {
    expect(asksSeen({ ...LOOKING, unseen: "a" }, LOOKING)).toBe(false);
    expect(asksSeen(LOOKING, LOOKING)).toBe(false);
  });
});

describe("startStopFor", () => {
  const SESSION = { kind: "session", id: "s1" } as const;

  it("stays where it is when the start page is in front", () => {
    expect(startStopFor([SESSION, { kind: "start", id: "t1" }], "s1", "t1")).toEqual({
      kind: "here",
    });
    expect(startStopFor([], null, null)).toEqual({ kind: "here" });
  });

  it("focuses the start tab opened last when a review is in front", () => {
    expect(
      startStopFor([{ kind: "start", id: "t1" }, SESSION, { kind: "start", id: "t2" }], "s1", null),
    ).toEqual({ kind: "startTab", id: "t2" });
  });

  it("opens a start tab when there is none, leaving the review where it was", () => {
    expect(startStopFor([SESSION], "s1", null)).toEqual({ kind: "newStartTab" });
  });
});
