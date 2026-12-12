import { describe, expect, it, vi } from "vitest";
import type { FileContentsRequest, FileContentsResponse } from "../../../shared/git";
import { createHeadTexts, headSource, type HeadFetch, type HeadSource } from "./head-files";

const SHA = "0123456789abcdef0123456789abcdef01234567";
const SOURCE: HeadSource = { repoPath: "/repo", ref: SHA };

describe("headSource", () => {
  it("reads at the commit the review was written against, else its head", () => {
    expect(
      headSource({ frozen: false, repoPath: "/repo", reviewedHead: SHA, head: "feature" }),
    ).toEqual({ repoPath: "/repo", ref: SHA });
    expect(
      headSource({ frozen: false, repoPath: "/repo", reviewedHead: null, head: "feature" }),
    ).toEqual({ repoPath: "/repo", ref: "feature" });
  });

  it("reads nothing for a frozen review, or a session that is not a review", () => {
    expect(
      headSource({ frozen: true, repoPath: "/repo", reviewedHead: SHA, head: "feature" }),
    ).toBeNull();
    expect(
      headSource({ frozen: false, repoPath: "/repo", reviewedHead: null, head: null }),
    ).toBeNull();
    expect(headSource({ frozen: false, repoPath: null, reviewedHead: SHA, head: "f" })).toBeNull();
  });
});

/** A fetch whose answers the test settles by hand, recording every request. */
function controlledFetch(): {
  fetch: HeadFetch;
  requests: FileContentsRequest[];
  answer: (response: FileContentsResponse) => Promise<void>;
} {
  const requests: FileContentsRequest[] = [];
  const pending: ((response: FileContentsResponse) => void)[] = [];
  return {
    requests,
    fetch: (request) => {
      requests.push(request);
      return new Promise((resolve) => {
        pending.push(resolve);
      });
    },
    answer: async (response) => {
      pending.shift()?.(response);
      // Let the store's `then` run.
      await Promise.resolve();
      await Promise.resolve();
    },
  };
}

describe("createHeadTexts", () => {
  it("reads a file once at the ref, and holds the answer as one snapshot", async () => {
    const texts = createHeadTexts();
    const { fetch, requests, answer } = controlledFetch();
    const listener = vi.fn();
    texts.subscribe(listener);

    expect(texts.get(SOURCE, "src/a.ts")).toEqual({ kind: "loading" });
    texts.request(SOURCE, "src/a.ts", fetch);
    texts.request(SOURCE, "src/a.ts", fetch);
    expect(requests).toEqual([
      { repoPath: "/repo", source: { kind: "ref", ref: SHA }, path: "src/a.ts" },
    ]);

    await answer({ ok: true, value: { kind: "present", text: "one\ntwo\n" } });
    const read = texts.get(SOURCE, "src/a.ts");
    expect(read).toEqual({ kind: "present", text: "one\ntwo\n" });
    expect(texts.get(SOURCE, "src/a.ts")).toBe(read);
    expect(listener).toHaveBeenCalled();
    texts.request(SOURCE, "src/a.ts", fetch);
    expect(requests).toHaveLength(1);
  });

  it("settles a missing file as absent, and asks again after a failure", async () => {
    const texts = createHeadTexts();
    const { fetch, requests, answer } = controlledFetch();
    texts.request(SOURCE, "gone.ts", fetch);
    await answer({ ok: true, value: { kind: "absent" } });
    expect(texts.get(SOURCE, "gone.ts")).toEqual({ kind: "absent" });

    texts.request(SOURCE, "flaky.ts", fetch);
    await answer({ ok: false, failure: { code: "timeout" } });
    expect(texts.get(SOURCE, "flaky.ts")).toEqual({ kind: "failed" });
    texts.request(SOURCE, "flaky.ts", fetch);
    expect(requests.map((request) => request.path)).toEqual(["gone.ts", "flaky.ts", "flaky.ts"]);
  });

  it("asks nothing for a path no repository holds, and fails with no bridge to ask", () => {
    const texts = createHeadTexts();
    const { fetch, requests } = controlledFetch();
    texts.request(SOURCE, "../etc/passwd", fetch);
    expect(texts.get(SOURCE, "../etc/passwd")).toEqual({ kind: "absent" });
    texts.request(SOURCE, "src/a.ts", null);
    expect(texts.get(SOURCE, "src/a.ts")).toEqual({ kind: "failed" });
    expect(requests).toEqual([]);
  });

  it("keeps reads apart by repository and ref", async () => {
    const texts = createHeadTexts();
    const { fetch, answer } = controlledFetch();
    texts.request(SOURCE, "a.ts", fetch);
    await answer({ ok: true, value: { kind: "present", text: "x\n" } });
    expect(texts.get({ repoPath: "/other", ref: SHA }, "a.ts")).toEqual({ kind: "loading" });
    expect(texts.get({ repoPath: "/repo", ref: "main" }, "a.ts")).toEqual({ kind: "loading" });
  });

  it("lets the oldest settled read go past its limit, and reads it again when asked", async () => {
    const texts = createHeadTexts(2);
    const { fetch, requests, answer } = controlledFetch();
    for (const path of ["a.ts", "b.ts", "c.ts"]) {
      const release = texts.request(SOURCE, path, fetch);
      await answer({ ok: true, value: { kind: "present", text: path } });
      release();
    }
    expect(texts.get(SOURCE, "a.ts")).toEqual({ kind: "loading" });
    expect(texts.get(SOURCE, "c.ts")).toEqual({ kind: "present", text: "c.ts" });

    texts.request(SOURCE, "a.ts", fetch);
    expect(requests.map((request) => request.path)).toEqual(["a.ts", "b.ts", "c.ts", "a.ts"]);
    await answer({ ok: true, value: { kind: "present", text: "a.ts" } });
    expect(texts.get(SOURCE, "a.ts")).toEqual({ kind: "present", text: "a.ts" });
  });

  it("never lets go of a read a mounted figure still holds", async () => {
    const texts = createHeadTexts(2);
    const { fetch, answer } = controlledFetch();
    // Two figures hold a.ts; one unmounts, the other is still on screen.
    const first = texts.request(SOURCE, "a.ts", fetch);
    texts.request(SOURCE, "a.ts", fetch);
    await answer({ ok: true, value: { kind: "present", text: "a.ts" } });
    first();
    first();
    for (const path of ["b.ts", "c.ts", "d.ts"]) {
      const release = texts.request(SOURCE, path, fetch);
      await answer({ ok: true, value: { kind: "present", text: path } });
      release();
    }
    expect(texts.get(SOURCE, "a.ts")).toEqual({ kind: "present", text: "a.ts" });
    expect(texts.get(SOURCE, "b.ts")).toEqual({ kind: "loading" });
  });
});
