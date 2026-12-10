import { describe, expect, it } from "vitest";
import { shortPath } from "./short-path";

describe("shortPath", () => {
  it("leaves a path that fits as it is", () => {
    expect(shortPath("/Users/you/code/widget", 44)).toBe("/Users/you/code/widget");
  });

  it("keeps the first folder and the last ones of a path under the home directory", () => {
    const worktree = "/Users/you/Library/Application Support/Reviewer/worktrees/acme/widget-482";
    expect(shortPath(worktree, 44)).toBe("/Users/…/Reviewer/worktrees/acme/widget-482");
  });

  it("does the same outside it", () => {
    const worktree = "/private/var/folders/xy/T/rvw-drive-a1b2/userData/worktrees/acme/widget-42";
    expect(shortPath(worktree, 44)).toBe("/private/…/userData/worktrees/acme/widget-42");
  });

  it("adds no second … to a path that already starts with one", () => {
    expect(shortPath("…/Reviewer/worktrees/acme/widget-42", 32)).toBe("…/worktrees/acme/widget-42");
  });

  it("cuts into the last folder only when it alone is too long", () => {
    const shown = shortPath(`/Users/you/${"very-long-name-".repeat(6)}end`, 30);
    expect(shown).toBe("…-long-name-very-long-name-end");
    expect(shown.length).toBe(30);
  });

  it("never returns more than it was given room for", () => {
    const path = "/a/bb/ccc/dddd/eeeee/ffffff/ggggggg/hhhhhhhh/iiiiiiiii/jjjjjjjjjj";
    for (let max = 12; max <= path.length; max += 1) {
      expect(shortPath(path, max).length, String(max)).toBeLessThanOrEqual(max);
    }
  });
});
