import { describe, expect, it } from "vitest";
import { kinds, validArtifact } from "./fixtures";
import { parseReviewArtifact, validatePlacement } from "./review-validator";
import { DIFF_SLICE_LINE_BUDGET, reviewWarnings } from "./review-warnings";
import { describeProblem, describeWarning } from "./review-problem-text";
import type { ValidationDeps, ValidationProblem } from "./review-problems";
import type { HeadFile, HeadLookup } from "../shared/head-file";

describe("code outside the diff, read at the head", () => {
  function headWith(files: Record<string, HeadFile>): { head: HeadLookup; asked: string[] } {
    const asked: string[] = [];
    return {
      asked,
      head: {
        rev: "0123456789abcdef0123456789abcdef01234567",
        read: (path) => {
          asked.push(path);
          return files[path] ?? { kind: "absent" };
        },
      },
    };
  }

  const HEAD_FILES: Record<string, HeadFile> = {
    "src/acks.ts": { kind: "text", lines: 40 },
    "fixtures/huge.json": { kind: "tooLarge", bytes: 40_000_000, limit: 33_554_432 },
    "docs/flow.png": { kind: "binary" },
    "src/flaky.ts": { kind: "unread" },
  };

  function problemsOf(
    body: string,
    options: { postable?: string; head?: HeadLookup | null } = {},
  ): ValidationProblem[] {
    const parsed = parseReviewArtifact(
      validArtifact({
        overview: { title: "Tour", body },
        comments: [
          {
            file: "src/foo.ts",
            side: "additions",
            startLine: 11,
            endLine: 13,
            body: "note",
            ...(options.postable === undefined ? {} : { postable: options.postable }),
          },
        ],
      }),
    );
    if (!parsed.ok) {
      throw new Error("fixture must parse");
    }
    const head = options.head === undefined ? headWith(HEAD_FILES).head : options.head;
    const deps: ValidationDeps = head === null ? {} : { head };
    return validatePlacement(parsed.artifact, parsed.artifact.patch ?? "", deps);
  }

  it("passes a reference to an unchanged file whose lines are there, whole files included", () => {
    expect(
      problemsOf(
        "The [ack handler](src/acks.ts:20-34), [its end](src/acks.ts:40), [the file](src/acks.ts) and [the picture](docs/flow.png).",
      ),
    ).toEqual([]);
  });

  it("reads an outside file once per path, and never asks about a file in the diff", () => {
    const { head, asked } = headWith(HEAD_FILES);
    expect(
      problemsOf("[a](src/acks.ts:1) [b](src/acks.ts:2) [c](src/foo.ts:11) [d](src/bar.ts)", {
        head,
      }),
    ).toEqual([]);
    expect(asked).toEqual(["src/acks.ts", "src/acks.ts"]);
  });

  it("still holds a file in the diff to its hunks, with a head to read", () => {
    expect(kinds(problemsOf("[drifted](src/foo.ts:30)"))).toEqual(["referenceOutdated"]);
  });

  it("refuses an outside reference whose file or lines are not at the head, with why", () => {
    expect(
      problemsOf(
        "[past](src/acks.ts:38-41) [gone](src/gone.ts:1) [picture lines](docs/flow.png:1-2) [escape](../etc/passwd)",
      ),
    ).toEqual([
      {
        kind: "referenceNotAtHead",
        site: { at: "overview" },
        label: "past",
        url: "src/acks.ts:38-41",
        path: "src/acks.ts",
        rev: "0123456789abcdef0123456789abcdef01234567",
        miss: { why: "beyond", lines: 40 },
      },
      expect.objectContaining({ label: "gone", miss: { why: "absent" } }),
      expect.objectContaining({ label: "picture lines", miss: { why: "binary" } }),
      expect.objectContaining({ label: "escape", miss: { why: "absent" } }),
    ]);
  });

  it("refuses @deletions on an outside reference, in prose and in a postable, without a read", () => {
    const { head, asked } = headWith(HEAD_FILES);
    const problems = problemsOf("[old](src/acks.ts:20-24@deletions)", {
      head,
      postable: "See [the handler](src/acks.ts:20-34@deletions).",
    });
    expect(problems).toEqual([
      expect.objectContaining({
        kind: "referenceNotAtHead",
        site: { at: "overview" },
        url: "src/acks.ts:20-24@deletions",
        miss: { why: "oldSide" },
      }),
      expect.objectContaining({
        kind: "referenceNotAtHead",
        site: { at: "comment", anchor: expect.objectContaining({ file: "src/foo.ts" }) as unknown },
        miss: { why: "oldSide" },
      }),
    ]);
    expect(asked).toEqual([]);
    const [problem] = problems;
    expect(problem === undefined ? "" : describeProblem(problem)).toBe(
      "overview body links [old](src/acks.ts:20-24@deletions) — src/acks.ts is not in the diff, so it is read at the head (0123456789ab): an unchanged file has one side — drop the @deletions suffix",
    );
  });

  it("refuses a file too large to read, whether or not it names lines", () => {
    const problems = problemsOf("[data](fixtures/huge.json) [rows](fixtures/huge.json:1-3)");
    expect(problems).toEqual([
      expect.objectContaining({
        kind: "referenceNotAtHead",
        label: "data",
        miss: { why: "tooLarge", bytes: 40_000_000, limit: 33_554_432 },
      }),
      expect.objectContaining({
        label: "rows",
        miss: expect.objectContaining({ why: "tooLarge" }),
      }),
    ]);
    const [problem] = problems;
    expect(problem === undefined ? "" : describeProblem(problem)).toBe(
      "overview body links [data](fixtures/huge.json) — fixtures/huge.json is not in the diff, so it is read at the head (0123456789ab): the file is 40000000 bytes, more than the 33554432 Reviewer reads — name it in backticks instead",
    );
  });

  it("never asks git about a path no repository could hold", () => {
    const { head, asked } = headWith(HEAD_FILES);
    problemsOf("[escape](../etc/passwd) [root](/etc/passwd)", { head });
    expect(asked).toEqual([]);
  });

  it("leaves a read the shell could not make to the shell", () => {
    expect(problemsOf("[flaky](src/flaky.ts:1-999)")).toEqual([]);
  });

  it("refuses an outside reference as before when there is no head to read", () => {
    expect(kinds(problemsOf("[ack](src/acks.ts:20)", { head: null }))).toEqual(["unresolvedLink"]);
  });

  it("holds a postable's references to the same rule", () => {
    expect(problemsOf("Fine.", { postable: "See [the handler](src/acks.ts:20-34)." })).toEqual([]);
    expect(problemsOf("Fine.", { postable: "See [the handler](src/acks.ts:50)." })).toEqual([
      expect.objectContaining({
        kind: "referenceNotAtHead",
        site: { at: "comment", anchor: expect.objectContaining({ file: "src/foo.ts" }) as unknown },
        miss: { why: "beyond", lines: 40 },
      }),
    ]);
  });

  it("passes a <Code> whose lines are at the head, in the diff or out of it", () => {
    const { head, asked } = headWith({ ...HEAD_FILES, "src/foo.ts": { kind: "text", lines: 14 } });
    expect(
      problemsOf(
        "<Code at='src/acks.ts:20-34' title='The handler' />\n\n<Code at='src/foo.ts:1-5' />",
        {
          head,
        },
      ),
    ).toEqual([]);
    expect(asked).toEqual(["src/acks.ts", "src/foo.ts"]);
  });

  it("refuses a <Code> whose lines are not at the head, located where it opens", () => {
    expect(problemsOf("Intro.\n\n<Code at='src/acks.ts:30-45' />")).toEqual([
      {
        kind: "tagLocationNotAtHead",
        site: { at: "overview" },
        line: 3,
        column: 1,
        tag: "Code",
        attribute: "at",
        anchor: { file: "src/acks.ts", side: "additions", startLine: 30, endLine: 45 },
        rev: "0123456789abcdef0123456789abcdef01234567",
        miss: { why: "beyond", lines: 40 },
      },
    ]);
    expect(problemsOf("<Code at='src/gone.ts:1-2' />")).toEqual([
      expect.objectContaining({ kind: "tagLocationNotAtHead", miss: { why: "absent" } }),
    ]);
  });

  it("refuses a <Code> it has no head to read, rather than pass what the app cannot draw", () => {
    const problems = problemsOf("<Code at='src/acks.ts:20-34' />", { head: null });
    expect(problems).toEqual([
      expect.objectContaining({
        kind: "tagLocationNotAtHead",
        rev: null,
        miss: { why: "noCheckout" },
      }),
    ]);
    const [problem] = problems;
    expect(problem === undefined ? "" : describeProblem(problem)).toBe(
      "overview body 1:1 <Code> at is read at the head: src/acks.ts additions 20-34 — there is no checkout to read it from — check the review where its repository is",
    );
  });

  it("refuses a <Code> at @deletions, which the head does not have, through the catalog", () => {
    expect(problemsOf("<Code at='src/acks.ts:20-34@deletions' />")).toEqual([
      expect.objectContaining({
        kind: "documentTag",
        tag: "Code",
        issue: {
          kind: "badAttributes",
          issues: [expect.stringContaining("no @deletions side") as unknown],
        },
      }),
    ]);
  });

  it("warns about a <Code> excerpt longer than a figure, like a <Diff>", () => {
    const parsed = parseReviewArtifact(
      validArtifact({
        overview: {
          title: "Tour",
          body: `<Code at='src/acks.ts:1-${DIFF_SLICE_LINE_BUDGET + 1}' />`,
        },
      }),
    );
    if (!parsed.ok) {
      throw new Error("fixture must parse");
    }
    const [warning] = reviewWarnings(parsed.artifact);
    expect(warning).toMatchObject({ kind: "sliceLong", tag: "Code" });
    expect(warning === undefined ? "" : describeWarning(warning)).toContain("<Code> shows");
  });
});

describe("<Compare>: two ranges, each in a hunk or at the head", () => {
  const head: HeadLookup = {
    rev: "0123456789abcdef0123456789abcdef01234567",
    read: (path) => (path === "src/acks.ts" ? { kind: "text", lines: 40 } : { kind: "absent" }),
  };

  function problemsOf(body: string, withHead = true): ValidationProblem[] {
    const parsed = parseReviewArtifact(validArtifact({ overview: { title: "Tour", body } }));
    if (!parsed.ok) {
      throw new Error("fixture must parse");
    }
    return validatePlacement(
      parsed.artifact,
      parsed.artifact.patch ?? "",
      withHead ? { head } : {},
    );
  }

  it("passes a side in a hunk on either side, and an unchanged range at the head", () => {
    expect(
      problemsOf(
        [
          "<Compare left='src/foo.ts:10-11@deletions' right='src/foo.ts:10-13' />",
          "<Compare left='src/acks.ts:20-34' right='src/bar.ts:1-3' title='Modelled on the ack handler' />",
        ].join("\n\n"),
      ),
    ).toEqual([]);
  });

  it("reads a new-side range of a changed file outside its hunks at the head, as the file now is", () => {
    const reads: string[] = [];
    const parsed = parseReviewArtifact(
      validArtifact({
        overview: {
          title: "Tour",
          body: "<Compare left='src/foo.ts:1-3' right='src/foo.ts:11-13' />",
        },
      }),
    );
    if (!parsed.ok) {
      throw new Error("fixture must parse");
    }
    expect(
      validatePlacement(parsed.artifact, parsed.artifact.patch ?? "", {
        head: {
          rev: "abc",
          read: (path) => {
            reads.push(path);
            return { kind: "text", lines: 20 };
          },
        },
      }),
    ).toEqual([]);
    expect(reads).toEqual(["src/foo.ts"]);
  });

  it("refuses an old-side range no hunk covers, with the hunks it could name", () => {
    const problems = problemsOf("<Compare left='src/foo.ts:1-3@deletions' right='src/bar.ts:2' />");
    expect(problems).toEqual([
      {
        kind: "tagLocationOutdated",
        site: { at: "overview" },
        line: 1,
        column: 1,
        tag: "Compare",
        attribute: "left",
        anchor: { file: "src/foo.ts", side: "deletions", startLine: 1, endLine: 3 },
        nearestHunks: [{ startLine: 10, endLine: 12 }],
      },
    ]);
    const [problem] = problems;
    expect(problem === undefined ? "" : describeProblem(problem)).toBe(
      "overview body 1:1 <Compare> left does not place in the diff: src/foo.ts deletions 1-3 — it must sit inside one hunk; nearest on that side: 10-12; did you mean `src/foo.ts:10-12@deletions` (hunk extent)",
    );
  });

  it("refuses an old side of a file not in the diff as not in the diff", () => {
    expect(problemsOf("<Compare left='src/acks.ts:1@deletions' right='src/bar.ts:2' />")).toEqual([
      expect.objectContaining({ kind: "tagLocationOutdated", nearestHunks: null }),
    ]);
  });

  it("refuses a new-side range outside the diff that is not at the head, or with no head", () => {
    expect(problemsOf("<Compare left='src/acks.ts:38-44' right='src/gone.ts:1' />")).toEqual([
      expect.objectContaining({
        kind: "tagLocationNotAtHead",
        attribute: "left",
        miss: { why: "beyond", lines: 40 },
      }),
      expect.objectContaining({
        kind: "tagLocationNotAtHead",
        attribute: "right",
        miss: { why: "absent" },
      }),
    ]);
    expect(problemsOf("<Compare left='src/acks.ts:1' right='src/bar.ts:2' />", false)).toEqual([
      expect.objectContaining({
        kind: "tagLocationNotAtHead",
        attribute: "left",
        rev: null,
        miss: { why: "noCheckout" },
      }),
    ]);
  });

  it("warns about a comparison whose longer side is past the figure budget", () => {
    const parsed = parseReviewArtifact(
      validArtifact({
        overview: {
          title: "Tour",
          body: `<Compare left='src/acks.ts:1-3' right='src/acks.ts:1-${DIFF_SLICE_LINE_BUDGET + 2}' />`,
        },
      }),
    );
    if (!parsed.ok) {
      throw new Error("fixture must parse");
    }
    expect(reviewWarnings(parsed.artifact)).toEqual([
      expect.objectContaining({
        kind: "sliceLong",
        tag: "Compare",
        lines: DIFF_SLICE_LINE_BUDGET + 2,
      }),
    ]);
  });
});
