import { describe, expect, it } from "vitest";
import { lookUp, type ExecAnswer } from "./program-lookup";

/** An `answer` over a table, every other candidate absent; records what was asked, in order. */
function disk(table: Record<string, ExecAnswer>): {
  answer: (candidate: string) => Promise<ExecAnswer>;
  asked: string[];
} {
  const asked: string[] = [];
  return {
    asked,
    answer: (candidate) => {
      asked.push(candidate);
      return Promise.resolve(table[candidate] ?? { kind: "absent" });
    },
  };
}

const STARTS: ExecAnswer = { kind: "starts" };

describe("lookUp, execvp's walk", () => {
  it("starts the first file that starts, in PATH order, and asks no further", async () => {
    const { answer, asked } = disk({ "/b/rv": STARTS, "/c/rv": STARTS });
    expect(await lookUp("rv", "/a:/b:/c", answer)).toEqual({ kind: "found", path: "/b/rv" });
    expect(asked).toEqual(["/a/rv", "/b/rv"]);
  });

  it("passes over a folder or a file it cannot start, and remembers the first", async () => {
    const { answer } = disk({
      "/a/rv": { kind: "cannotStart", why: "folder" },
      "/b/rv": { kind: "cannotStart", why: "notExecutable" },
      "/c/rv": STARTS,
    });
    expect(await lookUp("rv", "/a:/b:/c", answer)).toEqual({ kind: "found", path: "/c/rv" });
    expect(await lookUp("rv", "/a:/b", answer)).toEqual({
      kind: "notFound",
      passedOver: { path: "/a/rv", why: "folder" },
    });
  });

  it("reads an empty entry as the folder it starts in", async () => {
    const { answer, asked } = disk({});
    expect(await lookUp("rv", ":/a:", answer)).toEqual({ kind: "notFound", passedOver: null });
    expect(asked).toEqual(["./rv", "/a/rv", "./rv"]);
  });

  it("tries a name holding / as it is, with no walk", async () => {
    const { answer, asked } = disk({ "/h/bin/rv": { kind: "cannotStart", why: "notExecutable" } });
    expect(await lookUp("/h/bin/rv", "/a", answer)).toEqual({
      kind: "notFound",
      passedOver: { path: "/h/bin/rv", why: "notExecutable" },
    });
    expect(await lookUp("/h/none", "/a", answer)).toEqual({ kind: "notFound", passedOver: null });
    expect(asked).toEqual(["/h/bin/rv", "/h/none"]);
  });

  it("skips an entry too long for a path, and finds nothing for an empty name", async () => {
    const long = `/${"x".repeat(1100)}`;
    const { answer, asked } = disk({ [`${long}/rv`]: STARTS, "/a/rv": STARTS });
    expect(await lookUp("rv", `${long}:/a`, answer)).toEqual({ kind: "found", path: "/a/rv" });
    expect(asked).toEqual(["/a/rv"]);
    expect(await lookUp("", "/a", answer)).toEqual({ kind: "notFound", passedOver: null });
  });
});
