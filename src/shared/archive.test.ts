import { describe, expect, it } from "vitest";
import { askedAgainSince, readArchiveRecord, splitArchived } from "./archive";
import { item, OTHER, PR } from "./queue-fixtures";
import { queueRows } from "./review-queue";

const AT = "2026-12-14T10:00:00.000Z";

describe("askedAgainSince", () => {
  it("brings back a pull request archived with no request open once a request is open", () => {
    const entry = { archivedAt: AT, request: null };
    expect(askedAgainSince(entry, item({ requested: false }))).toBe(false);
    expect(askedAgainSince(entry, item({ requested: true, request: "RR_kwDOAA" }))).toBe(true);
  });

  it("keeps it archived while the request open when it was archived is still the one open", () => {
    const entry = { archivedAt: AT, request: "RR_kwDOAA" };
    expect(askedAgainSince(entry, item({ requested: true, request: "RR_kwDOAA" }))).toBe(false);
    // The reader reviewed it on GitHub since: no request, still archived.
    expect(askedAgainSince(entry, item({ requested: false }))).toBe(false);
  });

  it("brings it back on a re-request, which GitHub makes as a new request", () => {
    const entry = { archivedAt: AT, request: "RR_kwDOAA" };
    expect(askedAgainSince(entry, item({ requested: true, request: "RR_kwDOBB" }))).toBe(true);
  });
});

describe("readArchiveRecord", () => {
  it("drops a damaged entry and keeps the rest", () => {
    const raw = {
      pullRequests: {
        sam: {
          "https://github.com/acme/widget/pull/482": { archivedAt: AT, request: null },
          "https://github.com/acme/widget/pull/7": { archivedAt: "yesterday", request: null },
        },
        lee: "not a map",
      },
      reviews: { "/r/a.reviewer": { archivedAt: AT }, "/r/b.reviewer": 3 },
    };
    expect(readArchiveRecord(raw)).toEqual({
      pullRequests: {
        sam: { "https://github.com/acme/widget/pull/482": { archivedAt: AT, request: null } },
        lee: {},
      },
      reviews: { "/r/a.reviewer": { archivedAt: AT } },
      branches: {},
    });
  });

  it("reads a record written before branches could be archived, and salvages a damaged branch", () => {
    const tip = "a".repeat(40);
    expect(readArchiveRecord({ pullRequests: {}, reviews: {} }).branches).toEqual({});
    expect(
      readArchiveRecord({
        branches: {
          "branch:/code/app#feature": { archivedAt: AT, head: tip },
          "branch:/code/app#other": { archivedAt: AT, head: "main" },
        },
      }).branches,
    ).toEqual({ "branch:/code/app#feature": { archivedAt: AT, head: tip } });
  });

  it("reads anything that is not a record as nothing archived", () => {
    const none = { pullRequests: {}, reviews: {}, branches: {} };
    expect(readArchiveRecord(undefined)).toEqual(none);
    expect(readArchiveRecord([1, 2])).toEqual(none);
  });
});

describe("splitArchived", () => {
  it("takes archived pull requests out of the queue's rows and lists them apart, in order", () => {
    const archived = item({ pullRequest: OTHER, requested: true, archivedAt: AT });
    const asked = item({ pullRequest: PR, requested: true });
    const { shown, archived: put } = splitArchived([archived, asked]);
    expect(queueRows({ items: shown, total: 2 }, []).map((row) => row.item)).toEqual([asked]);
    expect(queueRows({ items: put, total: 2 }, []).map((row) => row.item)).toEqual([archived]);
  });
});
