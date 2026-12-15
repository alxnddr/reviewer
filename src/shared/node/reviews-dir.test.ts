import { describe, expect, it } from "vitest";
import { reviewFileName, reviewsDir } from "./reviews-dir";

describe("reviewsDir", () => {
  it("defaults to ~/.rvw/reviews under the given home", () => {
    expect(reviewsDir({}, "/home/dev")).toBe("/home/dev/.rvw/reviews");
  });

  it("does not double a separator when home or the override carries a trailing slash", () => {
    expect(reviewsDir({}, "/home/dev/")).toBe("/home/dev/.rvw/reviews");
    expect(reviewsDir({ RVW_HOME: "/tmp/rvw/" }, "/home/dev")).toBe("/tmp/rvw/reviews");
  });

  it("honors a non-empty RVW_HOME override so a test never writes to the real home", () => {
    expect(reviewsDir({ RVW_HOME: "/tmp/rvw-store" }, "/home/dev")).toBe("/tmp/rvw-store/reviews");
  });

  it("treats an empty RVW_HOME as unset rather than resolving to `/reviews`", () => {
    expect(reviewsDir({ RVW_HOME: "" }, "/home/dev")).toBe("/home/dev/.rvw/reviews");
  });

  it("stays absolute when home is empty, rather than landing beside the caller's cwd", () => {
    expect(reviewsDir({}, "")).toBe("/.rvw/reviews");
  });
});

describe("reviewFileName", () => {
  it("names a review from repo, refs, and stamp, ending with its kind's suffix", () => {
    const name = reviewFileName(
      { repoPath: "/work/my-repo", base: "main", head: "feature" },
      1_700_000_000_000,
      "folder",
    );
    expect(name).toBe("my-repo-main-feature-1700000000000.reviewer");
    expect(
      reviewFileName({ repoPath: "/work/my-repo", base: "main", head: "feature" }, 1, "zip"),
    ).toBe("my-repo-main-feature-1.reviewer.zip");
  });

  it("slugs a branch ref's slashes so a path separator cannot escape into the name", () => {
    const name = reviewFileName(
      { repoPath: "/work/repo", base: "main", head: "feat/thing" },
      7,
      "folder",
    );
    expect(name).toBe("repo-main-feat-thing-7.reviewer");
    expect(name).not.toContain("/feat");
  });

  it("caps a long sha so it does not swamp the name, keeping the leading identity", () => {
    const sha = "0123456789abcdef0123456789abcdef01234567";
    const name = reviewFileName({ repoPath: "/work/repo", base: sha, head: "main" }, 1, "folder");
    expect(name).toContain("0123456789abcdef-main-1.reviewer");
    expect(name).not.toContain(sha);
  });

  it("falls back to `review` when the repo basename slugs to nothing", () => {
    expect(reviewFileName({ repoPath: "/", base: "main", head: "feature" }, 1, "folder")).toBe(
      "review-main-feature-1.reviewer",
    );
  });
});
