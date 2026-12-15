import { describe, expect, it, vi } from "vitest";
import { NO_PROGRESS } from "../../shared/review-progress";
import type { Session } from "../../shared/session";
import type { ReviewOpenRequest } from "./guard";
import type { ReviewArrival } from "./handlers";
import { createReviewOpenQueue, type ReviewOpenQueueDeps } from "./open-queue";

function fakeSession(id: string): Session {
  return {
    id,
    source: { kind: "local", repo: { path: "/repos/app", name: "app" } },
    base: null,
    head: null,
    commitSelection: null,
    selectedFilePath: null,
    scrollTop: 0,
    comments: [],
    layers: [],
    overview: null,
    reviewDiff: null,
    reviewSubrange: null,
    reviewOrigin: null,
    reviewPath: null,
    ...NO_PROGRESS,
  };
}

function open(path: string): ReviewOpenRequest {
  return { path, repo: null };
}

function makeDeps() {
  return {
    importSession: vi.fn<ReviewOpenQueueDeps["importSession"]>().mockResolvedValue(front("s1")),
    hasWindow: vi.fn<ReviewOpenQueueDeps["hasWindow"]>().mockReturnValue(true),
    createWindow: vi.fn(),
    focusWindow: vi.fn(),
    whenWindowReady: vi.fn<ReviewOpenQueueDeps["whenWindowReady"]>().mockResolvedValue(undefined),
    notifySessionsChanged: vi.fn(),
    announce: vi.fn(),
  };
}

function front(id: string): ReviewArrival {
  return { opened: fakeSession(id), behind: false };
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

async function flush(): Promise<void> {
  await new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

describe("createReviewOpenQueue", () => {
  it("holds a path enqueued before ready, then drains it exactly once at markReady", async () => {
    const deps = makeDeps();
    const queue = createReviewOpenQueue(deps);

    queue.enqueue(open("/abs/x.reviewer.zip"));
    await flush();
    expect(deps.importSession).not.toHaveBeenCalled();

    queue.markReady();
    await flush();

    expect(deps.importSession).toHaveBeenCalledTimes(1);
    expect(deps.importSession).toHaveBeenCalledWith(open("/abs/x.reviewer.zip"));
    expect(deps.notifySessionsChanged).toHaveBeenCalledTimes(1);
  });

  it("imports two fast-queued paths once each, in order", async () => {
    const deps = makeDeps();
    const queue = createReviewOpenQueue(deps);
    queue.markReady();

    queue.enqueue(open("/abs/a.reviewer.zip"));
    queue.enqueue(open("/abs/b.reviewer.zip"));
    await flush();

    expect(deps.importSession.mock.calls.map((call) => call[0].path)).toEqual([
      "/abs/a.reviewer.zip",
      "/abs/b.reviewer.zip",
    ]);
  });

  it("creates a window instead of pushing when none exists (its hydrate lists it)", async () => {
    const deps = makeDeps();
    deps.hasWindow.mockReturnValue(false);
    const queue = createReviewOpenQueue(deps);
    queue.markReady();

    queue.enqueue(open("/abs/x.reviewer.zip"));
    await flush();

    expect(deps.createWindow).toHaveBeenCalledTimes(1);
    expect(deps.notifySessionsChanged).not.toHaveBeenCalled();
    expect(deps.focusWindow).not.toHaveBeenCalled();
  });

  it("holds the push until the window's page has loaded (fast import, cold start)", async () => {
    const deps = makeDeps();
    const page = deferred<void>();
    deps.whenWindowReady.mockReturnValue(page.promise);
    const queue = createReviewOpenQueue(deps);

    queue.markReady();
    queue.enqueue(open("/abs/x.reviewer.zip"));
    await flush();

    expect(deps.importSession).toHaveBeenCalledTimes(1);
    expect(deps.focusWindow).toHaveBeenCalledTimes(1);
    expect(deps.notifySessionsChanged).not.toHaveBeenCalled();

    page.resolve();
    await flush();

    expect(deps.notifySessionsChanged).toHaveBeenCalledTimes(1);
  });

  it("pushes straight away for an import slower than page load", async () => {
    const deps = makeDeps();
    const slowImport = deferred<ReviewArrival | null>();
    deps.importSession.mockReturnValue(slowImport.promise);
    const queue = createReviewOpenQueue(deps);

    queue.markReady();
    queue.enqueue(open("/abs/x.reviewer.zip"));
    await flush();

    expect(deps.notifySessionsChanged).not.toHaveBeenCalled();

    slowImport.resolve(front("s1"));
    await flush();

    expect(deps.notifySessionsChanged).toHaveBeenCalledTimes(1);
  });

  it("does not wait on the page when there is nothing to push", async () => {
    const deps = makeDeps();
    deps.importSession.mockResolvedValue(null);
    const queue = createReviewOpenQueue(deps);
    queue.markReady();

    queue.enqueue(open("/abs/x.txt"));
    await flush();

    expect(deps.whenWindowReady).not.toHaveBeenCalled();
  });

  it("focuses without re-listing when the import fails (bad launch arg)", async () => {
    const deps = makeDeps();
    deps.importSession.mockResolvedValue(null);
    const queue = createReviewOpenQueue(deps);
    queue.markReady();

    queue.enqueue(open("/abs/x.txt"));
    await flush();

    expect(deps.focusWindow).toHaveBeenCalledTimes(1);
    expect(deps.notifySessionsChanged).not.toHaveBeenCalled();
  });

  it("hands the import the checkout the launch named, not just the artifact", async () => {
    const deps = makeDeps();
    const queue = createReviewOpenQueue(deps);
    queue.markReady();

    queue.enqueue({ path: "/abs/x.reviewer.zip", repo: "/src/app" });
    await flush();

    expect(deps.importSession).toHaveBeenCalledWith({
      path: "/abs/x.reviewer.zip",
      repo: "/src/app",
    });
  });

  it("re-lists a review that opened behind without taking focus, and announces it", async () => {
    const deps = makeDeps();
    const arrival = { opened: fakeSession("s1"), behind: true };
    deps.importSession.mockResolvedValue(arrival);
    const queue = createReviewOpenQueue(deps);
    queue.markReady();

    queue.enqueue(open("/abs/x.reviewer"));
    await flush();

    expect(deps.focusWindow).not.toHaveBeenCalled();
    expect(deps.notifySessionsChanged).toHaveBeenCalledTimes(1);
    expect(deps.announce).toHaveBeenCalledWith(arrival.opened);
  });
});
