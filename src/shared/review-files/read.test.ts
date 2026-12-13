import { describe, expect, it } from "vitest";
import { MAX_ABOUT_LENGTH, MAX_BECAUSE_LENGTH, ReviewArtifact } from "../review";
import { classifyPath, type ReviewFiles } from "./names";
import { describeReviewFileProblem, type ReviewFileProblem } from "./problems";
import { readReviewFiles, reviewFromFiles } from "./read";
import { filesOfArtifact } from "./write";

// What a folder refuses, and where it says so; and what a tolerant read drops and names instead.
// Each case starts from a folder `filesOfArtifact` wrote and changes one file, so the problem is
// the change and nothing else.

const SHA = "0123456789abcdef0123456789abcdef01234567";

const ARTIFACT = ReviewArtifact.parse({
  repo: "/r",
  base: "main",
  head: "feature",
  reviewedHead: SHA,
  overview: { title: "Title", body: "Body." },
  comments: [
    {
      file: "a.ts",
      side: "additions",
      startLine: 3,
      endLine: 4,
      body: "Claim.",
      severity: "minor",
    },
  ],
  layers: [
    {
      label: "Registry",
      ranges: [{ file: "a.ts", side: "additions", startLine: 1, endLine: 9, note: "the registry" }],
    },
  ],
});

const BASE = filesOfArtifact(ARTIFACT);
const FINDING = "findings/010-claim.md";
const LAYER = "layers/010-registry.md";

function text(files: ReviewFiles, path: string): string {
  return new TextDecoder().decode(files.get(path));
}

function withFiles(changes: Readonly<Record<string, string | Uint8Array | null>>): ReviewFiles {
  const files = new Map(BASE);
  for (const [path, content] of Object.entries(changes)) {
    if (content === null) {
      files.delete(path);
    } else {
      files.set(path, typeof content === "string" ? new TextEncoder().encode(content) : content);
    }
  }
  return files;
}

function strictProblems(files: ReviewFiles): readonly ReviewFileProblem[] {
  const read = reviewFromFiles(files, "strict");
  return read.ok ? [] : read.problems;
}

describe("the folder tools write", () => {
  it("is the files a reader expects, byte for byte", () => {
    expect([...BASE.keys()]).toEqual(["review.json", "review.md", LAYER, FINDING]);
    expect(text(BASE, "review.md")).toBe("---\ntitle: Title\n---\nBody.\n");
    expect(text(BASE, FINDING)).toBe("---\nat: a.ts:3-4\nseverity: minor\n---\nClaim.\n");
    expect(text(BASE, LAYER)).toBe(
      "---\nlabel: Registry\nranges: |\n  a.ts:1-9 | the registry\n---\n",
    );
    expect(text(BASE, "review.json")).toBe(
      `{\n  "format": 2,\n  "repo": "/r",\n  "base": "main",\n  "head": "feature",\n  "reviewedHead": "${SHA}"\n}\n`,
    );
  });
});

describe("a strict read refuses, located", () => {
  it.each<[string, Readonly<Record<string, string | Uint8Array | null>>, ReviewFileProblem[]]>([
    [
      "an unknown file",
      { "notes.txt": "x" },
      [{ file: "notes.txt", line: 1, column: 1, kind: "unknownFile" }],
    ],
    [
      "a file outside the name grammar in a known folder",
      { "findings/Claim.md": "x", "layers/010-x/notes.md": "x" },
      [
        { file: "findings/Claim.md", line: 1, column: 1, kind: "unknownFile" },
        { file: "layers/010-x/notes.md", line: 1, column: 1, kind: "unknownFile" },
      ],
    ],
    [
      "an unknown front-matter key",
      { [FINDING]: "---\nat: a.ts:3-4\ncolour: red\n---\nClaim.\n" },
      [{ file: FINDING, line: 3, column: 1, kind: "unknownKey", key: "colour" }],
    ],
    [
      "an evidence file with no finding beside it",
      { "findings/020-gone.evidence.md": "output\n" },
      [
        {
          file: "findings/020-gone.evidence.md",
          line: 1,
          column: 1,
          kind: "orphanSibling",
          finding: "findings/020-gone.md",
        },
      ],
    ],
    [
      "a finding with no text",
      { [FINDING]: "---\nat: a.ts:3-4\n---\n\n" },
      [{ file: FINDING, line: 4, column: 1, kind: "emptyText", field: "body" }],
    ],
    [
      "an empty postable",
      { "findings/010-claim.postable.md": "\n" },
      [
        {
          file: "findings/010-claim.postable.md",
          line: 1,
          column: 1,
          kind: "emptyText",
          field: "postable",
        },
      ],
    ],
    [
      "a carriage return",
      { [FINDING]: "---\nat: a.ts:3-4\n---\nClaim.\r\nMore.\n" },
      [{ file: FINDING, line: 4, column: 7, kind: "carriageReturn" }],
    ],
    [
      "a byte order mark",
      { [LAYER]: "﻿---\nlabel: Registry\n---\n" },
      [{ file: LAYER, line: 1, column: 1, kind: "byteOrderMark" }],
    ],
    [
      "bytes that are not UTF-8",
      { [FINDING]: new Uint8Array([0x2d, 0x2d, 0x2d, 0x0a, 0xff]) },
      [{ file: FINDING, line: 1, column: 1, kind: "notUtf8" }],
    ],
    [
      "an `at` that is not a place",
      { [FINDING]: "---\nat: a.ts:0\n---\nClaim.\n" },
      [{ file: FINDING, line: 2, column: 1, kind: "badPlace", value: "a.ts:0", lines: "required" }],
    ],
    [
      "an `at` that names no lines",
      { [FINDING]: "---\nat: a.ts\n---\nClaim.\n" },
      [{ file: FINDING, line: 2, column: 1, kind: "badPlace", value: "a.ts", lines: "required" }],
    ],
    [
      "a range that reached for lines and missed",
      { [LAYER]: "---\nlabel: Registry\nranges: |\n  a.ts:1-9\n  b.ts:12-x\n---\n" },
      [
        {
          file: LAYER,
          line: 5,
          column: 3,
          kind: "badPlace",
          value: "b.ts:12-x",
          lines: "optional",
        },
      ],
    ],
    [
      "a ranges item YAML reads as a mapping",
      { [LAYER]: "---\nlabel: Registry\nranges:\n  - a.ts:1-9 | the registry: names\n---\n" },
      [{ file: LAYER, line: 4, column: 5, kind: "rangesItemMapping" }],
    ],
    [
      "a comment in front matter, which YAML would drop",
      { [LAYER]: "---\nlabel: Registry\nranges:\n  - a.ts:1-9 | fixes #12\n---\n" },
      [{ file: LAYER, line: 4, column: 5, kind: "frontMatterComment" }],
    ],
    [
      "an alias",
      { [LAYER]: "---\nlabel: &l Registry\nsummary: *l\nranges: |\n  a.ts:1-9\n---\n" },
      [
        { file: LAYER, line: 2, column: 11, kind: "frontMatterAlias" },
        { file: LAYER, line: 3, column: 10, kind: "frontMatterAlias" },
      ],
    ],
    [
      "a note past its cap",
      { [LAYER]: `---\nlabel: Registry\nranges: |\n  a.ts:1-9 | ${"n".repeat(121)}\n---\n` },
      [
        {
          file: LAYER,
          line: 4,
          column: 3,
          kind: "fieldInvalid",
          key: "ranges",
          message: "Too big: expected string to have <=120 characters",
        },
      ],
    ],
    [
      "a severity outside its enum",
      { [FINDING]: "---\nat: a.ts:3-4\nseverity: high\n---\nClaim.\n" },
      [
        {
          file: FINDING,
          line: 3,
          column: 1,
          kind: "fieldInvalid",
          key: "severity",
          message: 'Invalid option: expected one of "blocking"|"important"|"minor"',
        },
      ],
    ],
    [
      "a layer with no label",
      { [LAYER]: "---\nranges: |\n  a.ts:1-9\n---\n" },
      [{ file: LAYER, line: 1, column: 1, kind: "missingKey", key: "label" }],
    ],
    [
      "a whole-file range in a sealed review",
      { [LAYER]: "---\nlabel: Registry\nranges: |\n  a.ts\n---\n" },
      [{ file: LAYER, line: 4, column: 3, kind: "wholeFileSealed", value: "a.ts" }],
    ],
    [
      "layers nested past the cap",
      { "layers/010-a/010-b/010-c/010-d/010-e/010-f.md": "---\nlabel: f\n---\n" },
      [
        {
          file: "layers/010-a/010-b/010-c/010-d/010-e/010-f.md",
          line: 1,
          column: 1,
          kind: "tooDeep",
          depth: 6,
        },
      ],
    ],
    [
      "a layer folder with no index.md",
      { "layers/020-group/010-child.md": "---\nlabel: child\n---\n" },
      [{ file: "layers/020-group/", line: 1, column: 1, kind: "missingIndex" }],
    ],
    [
      "a key set twice",
      { [FINDING]: "---\nat: a.ts:3-4\nat: a.ts:5\n---\nClaim.\n" },
      [{ file: FINDING, line: 3, column: 1, kind: "duplicateKey", key: "at" }],
    ],
    [
      "a `--- ` line inside front matter, which YAML reads as a second document",
      { [LAYER]: "---\nlabel: Registry\n--- \nsummary: lost\nranges: |\n  a.ts:1-9\n---\n" },
      [{ file: LAYER, line: 3, column: 1, kind: "frontMatterDocument" }],
    ],
    [
      "a `...` line inside front matter, which ends the document",
      { [LAYER]: "---\nlabel: Registry\n...\nranges: |\n  a.ts:1-9\n---\n" },
      [{ file: LAYER, line: 3, column: 1, kind: "frontMatterDocument" }],
    ],
    [
      "front matter that is never closed",
      { [FINDING]: "---\nat: a.ts:3-4\nClaim.\n" },
      [{ file: FINDING, line: 1, column: 1, kind: "frontMatterUnclosed" }],
    ],
    [
      "a finding without front matter",
      { [FINDING]: "Claim.\n" },
      [{ file: FINDING, line: 1, column: 1, kind: "frontMatterMissing" }],
    ],
    [
      "no review.json",
      { "review.json": null },
      [{ file: "review.json", line: 1, column: 1, kind: "reviewJsonMissing" }],
    ],
    [
      "a review.json from a newer Reviewer",
      {
        "review.json": `{ "format": 3, "repo": "/r", "base": "main", "head": "feature", "shape": "new" }`,
      },
      [{ file: "review.json", line: 1, column: 1, kind: "newerFormat", format: 3 }],
    ],
    [
      "an unknown key in review.json, inside pr too",
      {
        "review.json": `{ "format": 2, "repo": "/r", "base": "main", "head": "feature", "extra": 1, "pr": { "host": "github.com", "owner": "o", "repo": "r", "number": 1, "url": "x" } }`,
      },
      [{ file: "review.json", line: 1, column: 1, kind: "unknownKey", key: "extra" }],
    ],
  ])("%s", (_, changes, problems) => {
    expect(strictProblems(withFiles(changes))).toEqual(problems);
  });

  it("names a key a plain object in review.json would drop without a word", () => {
    const files = withFiles({
      "review.json": `{ "format": 2, "repo": "/r", "base": "main", "head": "feature", "pr": { "host": "github.com", "owner": "o", "repo": "r", "number": 1, "url": "x" } }`,
    });
    expect(strictProblems(files)).toEqual([
      { file: "review.json", line: 1, column: 1, kind: "unknownKey", key: "url" },
    ]);
  });

  it("refuses a draft, which only rvw emit turns into a review", () => {
    const draft = withFiles({
      "review.json": JSON.stringify({
        format: 2,
        repo: "/r",
        base: "main",
        head: "feature",
        pinned: { base: SHA, head: SHA },
      }),
    });
    expect(strictProblems(draft)).toEqual([
      { file: "review.json", line: 1, column: 1, kind: "draftNotSealed" },
    ]);
  });
});

describe("the overview's because and about", () => {
  const BECAUSE = "One bug drops an upload when the worker restarts during its last retry.";
  const ABOUT = "Replaces the three-try loop with backoff: the attempt count is kept on the row.";
  const KEYED = ReviewArtifact.parse({
    ...ARTIFACT,
    overview: { title: "Title", body: "Body.", verdict: "caution", because: BECAUSE, about: ABOUT },
  });
  const REVIEW_MD = `---\ntitle: Title\nverdict: caution\nbecause: ${BECAUSE}\nabout: "${ABOUT}"\n---\nBody.\n`;

  it("are written after the verdict, in that order, quoted where YAML needs it", () => {
    expect(text(filesOfArtifact(KEYED), "review.md")).toBe(REVIEW_MD);
  });

  it.each(["strict", "tolerant"] as const)(
    "read back, located at their keys, with nothing left out (%s)",
    (mode) => {
      const read = reviewFromFiles(withFiles({ "review.md": REVIEW_MD }), mode);
      expect(read.ok && read.artifact).toEqual(KEYED);
      expect(read.ok && read.leftOut).toBeNull();
      expect(read.ok && read.locations.get("overview.because")).toEqual({
        file: "review.md",
        line: 4,
      });
      expect(read.ok && read.locations.get("overview.about")).toEqual({
        file: "review.md",
        line: 5,
      });
    },
  );

  it("read a value of exactly the cap", () => {
    const about = "a".repeat(MAX_ABOUT_LENGTH);
    const read = reviewFromFiles(
      withFiles({ "review.md": `---\ntitle: Title\nabout: ${about}\n---\nBody.\n` }),
      "strict",
    );
    expect(read.ok && read.artifact.overview?.about).toBe(about);
  });

  it("read a because with no verdict, which is the gate's to refuse and not the reader's", () => {
    const read = reviewFromFiles(
      withFiles({ "review.md": `---\ntitle: Title\nbecause: ${BECAUSE}\n---\nBody.\n` }),
      "tolerant",
    );
    expect(read.ok && read.artifact.overview).toEqual({
      title: "Title",
      body: "Body.",
      because: BECAUSE,
    });
  });

  it.each<[string, string, ReviewFileProblem]>([
    [
      "a because past the cap",
      `because: ${"b".repeat(MAX_BECAUSE_LENGTH + 1)}`,
      {
        file: "review.md",
        line: 3,
        column: 1,
        kind: "fieldInvalid",
        key: "because",
        message: `Too big: expected string to have <=${MAX_BECAUSE_LENGTH} characters`,
      },
    ],
    [
      "an about past the cap",
      `about: ${"a".repeat(MAX_ABOUT_LENGTH + 1)}`,
      {
        file: "review.md",
        line: 3,
        column: 1,
        kind: "fieldInvalid",
        key: "about",
        message: `Too big: expected string to have <=${MAX_ABOUT_LENGTH} characters`,
      },
    ],
    [
      "a line break",
      'about: "two\\nlines"',
      {
        file: "review.md",
        line: 3,
        column: 1,
        kind: "fieldInvalid",
        key: "about",
        message: "one line: it holds a line break",
      },
    ],
    [
      "an empty value",
      'because: ""',
      {
        file: "review.md",
        line: 3,
        column: 1,
        kind: "fieldInvalid",
        key: "because",
        message: "Too small: expected string to have >=1 characters",
      },
    ],
  ])("refuse %s, strict and tolerant alike, at the key", (_, line, problem) => {
    const files = withFiles({ "review.md": `---\ntitle: Title\n${line}\n---\nBody.\n` });
    expect(strictProblems(files)).toEqual([problem]);
    const tolerant = reviewFromFiles(files, "tolerant");
    expect(tolerant.ok ? [] : tolerant.problems).toEqual([problem]);
  });
});

describe("a draft", () => {
  it("reads a whole-file range, which rvw emit expands", () => {
    const draft = withFiles({
      "review.json": JSON.stringify({
        format: 2,
        repo: "/r",
        base: "main",
        head: "feature",
        pinned: { base: SHA, head: SHA },
      }),
      [LAYER]: "---\nlabel: Registry\nranges: |\n  docs/old.md | gone whole\n  a:b.ts:2\n---\n",
    });
    const read = readReviewFiles(draft, "strict");
    expect(read.ok && read.layers).toEqual([
      {
        label: "Registry",
        ranges: [
          { file: "docs/old.md", note: "gone whole" },
          { file: "a:b.ts", side: "additions", startLine: 2, endLine: 2 },
        ],
        children: [],
      },
    ]);
  });
});

describe("a tolerant read", () => {
  it("drops and names what it has no place for, and reads the rest", () => {
    const files = withFiles({
      "notes.txt": "x",
      "findings/020-gone.evidence.md": "output\n",
      ".DS_Store": "ignored, not named",
      [FINDING]: "---\nat: a.ts:3-4\nseverity: minor\ncolour: red\n---\nClaim.\n",
      [LAYER]:
        "---\nlabel: Registry\nfocus: x\nranges: |\n  a.ts:1-9 | the registry\n  whole.md\n---\n",
      "review.json": `{ "format": 2, "repo": "/r", "base": "main", "head": "feature", "reviewedHead": "${SHA}", "later": true }`,
    });
    const read = reviewFromFiles(files, "tolerant");
    expect(read.ok && read.artifact).toEqual(ARTIFACT);
    expect(read.ok && read.leftOut).toEqual({
      fields: ["later", "focus", "colour"],
      moreFields: 0,
      wholeFileRanges: 1,
      files: ["notes.txt", "findings/020-gone.evidence.md"],
      moreFiles: 0,
    });
  });

  it("drops and names an unknown key whatever its value, and refuses it by name when strict", () => {
    const finding = `---\nat: a.ts:3-4\nzzz: [x: 1]\nyyy: {a: [b]}\n---\nClaim.\n`;
    const files = withFiles({ [FINDING]: finding });
    const read = reviewFromFiles(files, "tolerant");
    expect(read.ok && read.leftOut?.fields).toEqual(["zzz", "yyy"]);
    const strict = reviewFromFiles(files, "strict");
    expect(strict.ok ? [] : strict.problems).toEqual([
      { file: FINDING, line: 3, column: 1, kind: "unknownKey", key: "zzz" },
      { file: FINDING, line: 4, column: 1, kind: "unknownKey", key: "yyy" },
    ]);
  });

  it("still refuses a known key whose value is not text", () => {
    const read = reviewFromFiles(
      withFiles({ [FINDING]: "---\nat: {a: b}\n---\nClaim.\n" }),
      "tolerant",
    );
    expect(read.ok ? [] : read.problems).toEqual([
      { file: FINDING, line: 2, column: 5, kind: "valueNotText", key: "at" },
    ]);
  });

  it("still refuses what it cannot read past", () => {
    const read = reviewFromFiles(
      withFiles({ [FINDING]: "---\nat: a.ts:3-4\n---\nClaim.\r\n" }),
      "tolerant",
    );
    expect(read.ok ? [] : read.problems).toEqual([
      { file: FINDING, line: 4, column: 7, kind: "carriageReturn" },
    ]);
  });

  it("still refuses a document marker, which would drop the keys after it", () => {
    const read = reviewFromFiles(
      withFiles({ [LAYER]: "---\nlabel: Registry\n--- \nranges: |\n  a.ts:1-9\n---\n" }),
      "tolerant",
    );
    expect(read.ok ? [] : read.problems).toEqual([
      { file: LAYER, line: 3, column: 1, kind: "frontMatterDocument" },
    ]);
  });

  it("leaves nothing out of a folder tools wrote", () => {
    const read = reviewFromFiles(BASE, "tolerant");
    expect(read.ok && read.leftOut).toBeNull();
  });
});

describe("the location map", () => {
  it("names the file and line each field's text starts on", () => {
    const read = reviewFromFiles(BASE, "strict");
    expect(read.ok && Object.fromEntries(read.locations)).toEqual({
      repo: { file: "review.json", line: 1 },
      base: { file: "review.json", line: 1 },
      head: { file: "review.json", line: 1 },
      reviewedHead: { file: "review.json", line: 1 },
      pr: { file: "review.json", line: 1 },
      overview: { file: "review.md", line: 1 },
      "overview.title": { file: "review.md", line: 2 },
      "overview.body": { file: "review.md", line: 4 },
      "layers[0]": { file: LAYER, line: 1 },
      "layers[0].label": { file: LAYER, line: 2 },
      "layers[0].ranges": { file: LAYER, line: 3 },
      "layers[0].ranges[0]": { file: LAYER, line: 4 },
      "comments[0]": { file: FINDING, line: 2 },
      "comments[0].severity": { file: FINDING, line: 3 },
      "comments[0].body": { file: FINDING, line: 5 },
    });
  });
});

describe("many layer files in one folder", () => {
  // A folder arrives from an untrusted zip, read in the app's main process. 80,000 layer files in
  // one folder took 6 s when each file copied its folder's list; a linear read takes about 50 ms.
  // A timing test, because the cost was array copies no counter here can see, and the gap is two
  // orders of magnitude. The files are empty so the budget times the outline, not 80,000
  // front-matter parses: each is refused, after the outline is built.
  //
  // The budget is relative to classifying each path once — work every read of the folder does,
  // timed just before on the same machine under the same load — and each side is its fastest of
  // `RUNS`, so one pause does not decide it: a fixed 1 s budget failed at 1.1 s under a loaded full
  // run. The linear read takes 3 to 6 classifications there; the copying one took over a hundred.
  const BASELINE_MULTIPLE = 20;
  const SLACK_MS = 250;
  const RUNS = 3;

  function fastest(run: () => void): number {
    let best = Number.POSITIVE_INFINITY;
    for (let index = 0; index < RUNS; index += 1) {
      const start = performance.now();
      run();
      best = Math.min(best, performance.now() - start);
    }
    return best;
  }

  it(
    "are grouped in linear time",
    () => {
      const count = 80_000;
      const files = new Map(BASE);
      for (let index = 0; index < count; index += 1) {
        files.set(`layers/${String(index).padStart(6, "0")}-a.md`, new Uint8Array());
      }
      const baseline = fastest(() => {
        for (const path of files.keys()) {
          classifyPath(path);
        }
      });
      let read = readReviewFiles(files, "strict");
      const readMs = fastest(() => {
        read = readReviewFiles(files, "strict");
      });
      expect(readMs).toBeLessThan(BASELINE_MULTIPLE * baseline + SLACK_MS);
      expect(
        read.ok ? 0 : read.problems.filter((p) => p.kind === "frontMatterMissing").length,
      ).toBe(count);
    },
    LINEAR_READ_MS,
  );
});

describe("a lone surrogate", () => {
  it("is refused on the way back rather than read as U+FFFD", () => {
    const [comment] = ARTIFACT.comments;
    if (comment === undefined) {
      throw new Error("the artifact has a comment");
    }
    const files = filesOfArtifact({ ...ARTIFACT, comments: [{ ...comment, body: "half \uD800" }] });
    expect(strictProblems(files)).toEqual([
      { file: "findings/010-half.md", line: 1, column: 1, kind: "notUtf8" },
    ]);
  });
});

describe("a problem's sentence", () => {
  it("tells the author what to write, in the spelling they write it", () => {
    expect(describeReviewFileProblem({ kind: "rangesItemMapping" })).toBe(
      "this ranges item reads as a YAML mapping (a note holding ': ' does that); write ranges as a block, `ranges: |`, one item per line",
    );
    expect(describeReviewFileProblem({ kind: "newerFormat", format: 3 })).toBe(
      "is format 3, made by a newer Reviewer; update Reviewer to read it",
    );
    expect(
      describeReviewFileProblem({ kind: "badPlace", value: "a.ts:0", lines: "required" }),
    ).toBe(
      '"a.ts:0" is not a place; it reads path:12-30, or path:12-30@deletions for the old side',
    );
  });
});

/** The vitest timeout for the linear-time test, a backstop and not the check: four reads and three
 * passes over 80,000 paths take under a second alone. */
const LINEAR_READ_MS = 30_000;
