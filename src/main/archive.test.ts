import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { splitArchived } from "../shared/archive";
import type { LocalBranchesResponse } from "../shared/local-branches-ipc";
import { item, OTHER, PR } from "../shared/queue-fixtures";
import { storeArchive } from "./archive";
import { configureAppStore } from "./store";

// The archive as main keeps it, in the shared app store on disk: what a relaunch reads back, the
// queue rows it marks, and the one write it makes on its own, when a fresh review request brings an
// archived pull request back.

let dir = "";

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "reviewer-archive-"));
  configureAppStore({ directory: dir });
});

afterEach(() => {
  configureAppStore();
  rmSync(dir, { recursive: true, force: true });
});

/** A launch: a fresh store instance over the same file. */
function relaunch(): ReturnType<typeof storeArchive> {
  configureAppStore({ directory: dir });
  return storeArchive();
}

const AT = "2026-12-14T10:00:00.000Z";

const signedIn = (): Promise<string> => Promise.resolve("Sam");

describe("the archive", () => {
  it("survives a relaunch, marks only the archiving login's rows, and keeps other owners' keys", async () => {
    writeFileSync(join(dir, "settings.json"), JSON.stringify({ theme: "dark" }));
    const asked = item({ requested: true, request: "RR_kwDOAA" });
    const other = item({ pullRequest: OTHER, requested: true, request: "RR_kwDOCC" });
    expect(
      await relaunch().set(
        { kind: "pullRequest", pullRequest: PR, request: "RR_kwDOAA", archived: true },
        signedIn,
      ),
    ).toEqual({ ok: true });

    const archive = relaunch();
    const marked = archive.markQueue("sam", { items: [asked, other], total: 2 });
    expect(marked.items.map((row) => row.archivedAt !== undefined)).toEqual([true, false]);
    expect(archive.pullRequestArchived("SAM", asked)).toBe(true);
    expect(archive.pullRequestArchived("lee", asked)).toBe(false);
    const file = JSON.parse(readFileSync(join(dir, "settings.json"), "utf8")) as {
      theme: unknown;
    };
    expect(file.theme).toBe("dark");
  });

  it("lets a fresh review request bring an archived pull request back for good", async () => {
    await relaunch().set(
      { kind: "pullRequest", pullRequest: PR, request: "RR_kwDOAA", archived: true },
      signedIn,
    );
    const askedAgain = item({ requested: true, request: "RR_kwDOBB" });
    expect(relaunch().markQueue("sam", { items: [askedAgain], total: 1 }).items).toEqual([
      askedAgain,
    ]);
    // Reviewed since: no request is open, and the row stays back.
    const reviewed = item({ requested: false });
    expect(relaunch().pullRequestArchived("sam", reviewed)).toBe(false);
  });

  it("archives a review by its real path, so a listing through a linked RVW_HOME finds it", async () => {
    const real = join(dir, "rvw", "reviews");
    mkdirSync(join(real, "a.reviewer"), { recursive: true });
    mkdirSync(join(real, "b.reviewer"));
    symlinkSync(join(dir, "rvw"), join(dir, "linked"));
    const linked = join(dir, "linked", "reviews");
    await relaunch().set(
      { kind: "review", path: join(real, "a.reviewer"), archived: true },
      signedIn,
    );

    const row = (path: string) => ({ path, modified: AT, summary: null, progress: null });
    const listing = { dir: linked, truncated: 0, unreadable: false };
    const marked = await relaunch().markRecents({
      ...listing,
      reviews: [row(join(linked, "a.reviewer")), row(join(linked, "b.reviewer"))],
    });
    expect(marked.reviews.map((review) => review.archivedAt !== undefined)).toEqual([true, false]);
  });

  it("hides an archived branch until new commits land on it, then lets it go for good", async () => {
    const repo = "/code/app";
    const tip = "a".repeat(40);
    const moved = "b".repeat(40);
    const scan = (feature: string): LocalBranchesResponse => ({
      repos: [{ path: repo, name: "app", defaultBranch: "main", base: "main", worktrees: [repo] }],
      branches: ["feature", "other"].map((name) => ({
        repo,
        name,
        tip: name === "feature" ? feature : tip,
        committedAt: AT,
        ahead: 1,
        checkedOutAt: null,
        appWorktree: `/worktrees/${name}`,
      })),
      unreadable: [],
      scannedAt: AT,
    });
    await relaunch().set(
      { kind: "branch", repo, branch: "feature", head: tip, archived: true },
      signedIn,
    );

    const names = (response: LocalBranchesResponse) => {
      const { shown, archived } = splitArchived(response.branches);
      return { shown: shown.map((b) => b.name), archived: archived.map((b) => b.name) };
    };
    expect(names(relaunch().markBranches(scan(tip)))).toEqual({
      shown: ["other"],
      archived: ["feature"],
    });
    expect(names(relaunch().markBranches(scan(moved)))).toEqual({
      shown: ["feature", "other"],
      archived: [],
    });
    // Out of the archive, not only unmarked: the old tip back (a reset) does not hide it again.
    expect(names(relaunch().markBranches(scan(tip))).archived).toEqual([]);
  });

  it("refuses a pull request with no gh signed in to say whose archive it is", async () => {
    expect(
      await relaunch().set(
        { kind: "pullRequest", pullRequest: PR, request: null, archived: true },
        () => Promise.resolve(null),
      ),
    ).toEqual({ ok: false, failure: "notSignedIn" });
  });
});
