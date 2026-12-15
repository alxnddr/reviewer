import { describe, expect, it } from "vitest";
import type { GitHubResult } from "../../shared/github-ipc";
import { createAnswerMemo, memoKey } from "./memo";

const ANSWER: GitHubResult<string> = { ok: true, value: "answer" };
const MISSING: GitHubResult<string> = { ok: false, failure: { code: "notFound" } };

function counting(answers: GitHubResult<string>[]): {
  ask: () => Promise<GitHubResult<string>>;
  asked: () => number;
} {
  let asked = 0;
  return {
    ask: () => {
      const answer = answers[Math.min(asked, answers.length - 1)] ?? ANSWER;
      asked += 1;
      return Promise.resolve(answer);
    },
    asked: () => asked,
  };
}

describe("createAnswerMemo", () => {
  it("reuses an answer for a minute, keyed by who asked and case-folded, sharing one in flight", async () => {
    let clock = 0;
    const memo = createAnswerMemo<string>({ now: () => clock });
    const { ask, asked } = counting([ANSWER]);
    const sam = memoKey({ kind: "gh", login: "sam" }, "Octocat/Hello-World#1");
    expect(memoKey({ kind: "gh", login: "SAM" }, "octocat/hello-world#1")).toBe(sam);
    await Promise.all([memo(sam, false, ask), memo(sam, false, ask)]);
    expect(asked()).toBe(1);
    await memo(memoKey({ kind: "gh", login: "kim" }, "Octocat/Hello-World#1"), false, ask);
    expect(asked()).toBe(2);
    clock = 59_999;
    expect(await memo(sam, false, ask)).toEqual(ANSWER);
    expect(asked()).toBe(2);
    clock = 60_000;
    await memo(sam, false, ask);
    expect(asked()).toBe(3);
  });

  it("does not keep a failure", async () => {
    const memo = createAnswerMemo<string>();
    const { ask, asked } = counting([MISSING, ANSWER]);
    expect(await memo("key", false, ask)).toEqual(MISSING);
    expect(await memo("key", false, ask)).toEqual(ANSWER);
    expect(asked()).toBe(2);
  });

  it("asks again when the read must be fresh, and keeps that answer", async () => {
    const memo = createAnswerMemo<string>();
    const { ask, asked } = counting([ANSWER]);
    await memo("key", false, ask);
    await memo("key", true, ask);
    expect(asked()).toBe(2);
    await memo("key", false, ask);
    expect(asked()).toBe(2);
  });
});
