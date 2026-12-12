import { describe, expect, it } from "vitest";
import { createCancellation } from "./cancellation";

const DIALOG = "6f1c1d6e-3b0a-4f43-9d1e-2a51c7d0a001";
const OVERVIEW = "6f1c1d6e-3b0a-4f43-9d1e-2a51c7d0a002";

/** An operation that runs until the test lets it finish, exposing the signal it was handed. */
function heldOperation(): {
  signal: Promise<AbortSignal>;
  finish: () => void;
  task: (signal: AbortSignal) => Promise<string>;
} {
  let handOver: (signal: AbortSignal) => void = () => {};
  let finish: () => void = () => {};
  const signal = new Promise<AbortSignal>((resolve) => {
    handOver = resolve;
  });
  const done = new Promise<void>((resolve) => {
    finish = resolve;
  });
  return {
    signal,
    finish: () => {
      finish();
    },
    task: async (given) => {
      handOver(given);
      await done;
      return given.aborted ? "cancelled" : "fetched";
    },
  };
}

describe("createCancellation", () => {
  it("a cancel stops the operation it names, and the other one runs on", async () => {
    const { track, cancel } = createCancellation();
    const dialog = heldOperation();
    const overview = heldOperation();
    const dialogResult = track(DIALOG, dialog.task);
    const overviewResult = track(OVERVIEW, overview.task);

    cancel(DIALOG);

    expect((await dialog.signal).aborted).toBe(true);
    expect((await overview.signal).aborted).toBe(false);
    dialog.finish();
    overview.finish();
    expect(await dialogResult).toBe("cancelled");
    expect(await overviewResult).toBe("fetched");
  });

  it("a cancel that arrives after its operation finished stops nothing started later", async () => {
    const { track, cancel } = createCancellation();
    const first = heldOperation();
    const firstResult = track(DIALOG, first.task);
    first.finish();
    expect(await firstResult).toBe("fetched");

    cancel(DIALOG);
    const second = heldOperation();
    const secondResult = track(DIALOG, second.task);
    second.finish();
    expect(await secondResult).toBe("fetched");
  });

  it("two operations under one id are both stopped by its cancel", async () => {
    const { track, cancel } = createCancellation();
    const one = heldOperation();
    const two = heldOperation();
    const results = [track(DIALOG, one.task), track(DIALOG, two.task)];

    cancel(DIALOG);
    one.finish();
    two.finish();
    expect(await Promise.all(results)).toEqual(["cancelled", "cancelled"]);
  });
});
