import { describe, expect, it } from "vitest";
import { type ReviewLayerDraft, type ReviewArtifact } from "../shared/review";
import { kinds, validArtifact, validate } from "./fixtures";
import { parseReviewArtifact, validatePlacement } from "./review-validator";
import { reviewWarnings } from "./review-warnings";
import { describeProblem, describeWarning } from "./review-problem-text";
import type { ValidationDeps, ValidationProblem } from "./review-problems";
import type { DiagramCheckers } from "../shared/diagrams";

describe("the document tier", () => {
  function problemsOf(body: string, description?: string): ValidationProblem[] {
    const artifact = validArtifact({
      overview: { title: "Tour", body },
      layers: [
        {
          label: "Leaf",
          ...(description === undefined ? {} : { description }),
          ranges: [{ file: "src/bar.ts", side: "additions", startLine: 2, endLine: 2 }],
        },
      ],
    });
    const report = validate(artifact);
    return report.ok ? [] : report.problems;
  }

  it("passes a catalog tag holding markdown and a live reference, in either field", () => {
    const callout = '<Callout tone="risk">\nResumes from [the ack](src/foo.ts:11).\n</Callout>';
    expect(problemsOf(`Intro.\n\n${callout}`, callout)).toEqual([]);
  });

  it("checks a reference inside a tag like any other", () => {
    expect(problemsOf("<Callout>\nSee [gone](src/gone.ts).\n</Callout>")).toEqual([
      {
        kind: "unresolvedLink",
        site: { at: "overview" },
        label: "gone",
        url: "src/gone.ts",
        path: "src/gone.ts",
      },
    ]);
  });

  it("locates a field that does not parse by line and column within that field", () => {
    const problems = problemsOf("One.\n\nA list of Array<string> values.", "Fine.\n\n<br>");
    expect(problems).toEqual([
      expect.objectContaining({
        kind: "documentSyntax",
        site: { at: "overview" },
        line: 3,
        column: 16,
      }),
      expect.objectContaining({
        kind: "documentSyntax",
        site: { at: "layer", layer: "1" },
        line: 3,
        column: 1,
      }),
    ]);
    const [first] = problems;
    expect(first === undefined ? "" : describeProblem(first)).toMatch(
      /^overview body 3:16 does not parse: .* — in this prose `<` opens a component tag/u,
    );
  });

  it("gives a generic type in running text the backtick hint", () => {
    const [problem] = problemsOf("Use Map<string, number> here.");
    expect(problem?.kind).toBe("documentSyntax");
    expect(problem === undefined ? "" : describeProblem(problem)).toContain(
      "in this prose `<` opens a component tag: put code in backticks",
    );
  });

  it("tells an author whose apostrophe ended a single-quoted value how to write one", () => {
    for (const body of [
      "<Diff at='src/foo.ts:11' title='the parser's fallback' />",
      "<Diff at='src/foo.ts:11' title='it\\'s' />",
    ]) {
      const [problem] = problemsOf(body);
      expect(problem?.kind).toBe("documentSyntax");
      const sentence = problem === undefined ? "" : describeProblem(problem);
      expect(sentence).toContain("write an apostrophe as &apos;");
      expect(sentence).not.toContain("put code in backticks");
    }
  });

  it("tells an author who left a catalog tag open to close it, not to backtick it", () => {
    const [problem] = problemsOf("<Callout tone='risk'>\nNever closed.");
    const sentence = problem === undefined ? "" : describeProblem(problem);
    expect(sentence).toContain("close it with </Callout>");
    expect(sentence).not.toContain("put code in backticks");
  });

  it("still checks the references of a field that does not parse, as the fallback reads them", () => {
    expect(kinds(problemsOf("A <b>stray tag and [gone](src/gone.ts)."))).toEqual([
      "documentSyntax",
      "unresolvedLink",
    ]);
  });

  it("refuses a tag the catalog would not draw, located where it opens, with its fix", () => {
    const problems = problemsOf(
      [
        "Intro.",
        "",
        "<Timeline>x</Timeline>",
        "",
        "<kbd>K</kbd> and <Callout tone={risk}>y</Callout>",
        "",
        '<Callout tone="danger" style="color: red">',
        "z",
        "</Callout>",
      ].join("\n"),
    );
    expect(problems.map((problem) => describeProblem(problem))).toEqual([
      "overview body 3:1 <Timeline> is not a component — `rvw components` lists the ones there are",
      "overview body 5:1 <kbd> is HTML, which this prose does not take — write markdown, or a component from `rvw components`; a literal < goes in backticks or as \\<",
      "overview body 5:18 <Callout> tone={…} is an expression; attribute values are quoted strings: tone=\"…\" (or '…' inside a JSON string)",
      "overview body 7:1 <Callout> takes no style — components carry no class or style; the app draws them",
    ]);
  });

  it("refuses a block tag written inside a sentence", () => {
    expect(problemsOf("Some text <Callout>aside</Callout> more.")).toEqual([
      {
        kind: "documentTag",
        site: { at: "overview" },
        line: 1,
        column: 11,
        tag: "Callout",
        issue: { kind: "placement", expected: "block" },
      },
    ]);
  });

  it("names a bad attribute value", () => {
    const [problem] = problemsOf('<Callout tone="danger">\nx\n</Callout>');
    expect(problem === undefined ? "" : describeProblem(problem)).toMatch(
      /^overview body 1:1 <Callout> tone: /u,
    );
  });

  it("passes a <Diff> whose range sits inside one hunk, in either field and inside a list", () => {
    const slice = "<Diff at='src/foo.ts:11-13' title='The three new lines' />";
    const listed = "1. The change itself\n   <Diff at='src/foo.ts:11@deletions' />";
    expect(problemsOf(`Intro.\n\n${slice}\n\n${listed}`, slice)).toEqual([]);
  });

  it("refuses a <Diff> range no hunk covers, with the hunks it could take", () => {
    const problems = problemsOf("Intro.\n\n<Diff at='src/foo.ts:2-12' />");
    expect(problems).toEqual([
      {
        kind: "tagLocationOutdated",
        site: { at: "overview" },
        line: 3,
        column: 1,
        tag: "Diff",
        attribute: "at",
        anchor: { file: "src/foo.ts", side: "additions", startLine: 2, endLine: 12 },
        nearestHunks: [{ startLine: 10, endLine: 14 }],
      },
    ]);
    const [problem] = problems;
    expect(problem === undefined ? "" : describeProblem(problem)).toBe(
      "overview body 3:1 <Diff> at does not place in the diff: src/foo.ts additions 2-12 — it must sit inside one hunk; nearest on that side: 10-14; did you mean `src/foo.ts:10-12` (its lines inside the nearest hunk)",
    );
  });

  it("refuses a <Diff> on a file the diff does not carry, as a different fix", () => {
    const [problem] = problemsOf("Text.", "<Diff at='src/gone.ts:1-3' />");
    expect(problem).toMatchObject({
      kind: "tagLocationOutdated",
      site: { at: "layer", layer: "1" },
      nearestHunks: null,
    });
    expect(problem === undefined ? "" : describeProblem(problem)).toContain(
      "— that file is not in the diff",
    );
  });

  it("does not place the location of a <Diff> the catalog already refused", () => {
    expect(kinds(problemsOf("<Diff at='src/gone.ts:1'>\nx\n</Diff>"))).toEqual(["documentTag"]);
  });

  it("leaves a comment's postable plain markdown — a tag there is not a tag", () => {
    const artifact = validArtifact({
      comments: [
        {
          file: "src/foo.ts",
          side: "additions",
          startLine: 11,
          endLine: 13,
          body: "Uses Array<string> <br> freely.",
          postable: "Returns `Array<string>`; see <Callout>x</Callout>.",
        },
      ],
    });
    expect(validate(artifact)).toEqual({ ok: true });
  });
});

describe("diagram fences", () => {
  const diagrams: DiagramCheckers = {
    reladraw: (source) => {
      const lines = source.split("\n");
      if (source.includes("bad!")) {
        return { ok: false, line: null, message: "no line" };
      }
      const bad = lines.findIndex((line) => line.includes("bad"));
      if (bad !== -1) {
        return { ok: false, line: bad + 1, message: "cannot draw" };
      }
      return {
        ok: true,
        findings: lines.flatMap((line, index) =>
          line.includes("#")
            ? [{ kind: "color" as const, line: index + 1, key: "fill", value: "#f0f" }]
            : [],
        ),
      };
    },
  };

  function artifactWith(body: string, description?: string): ReviewArtifact {
    const parsed = parseReviewArtifact(
      validArtifact({
        overview: { title: "Tour", body },
        layers: [
          {
            label: "Leaf",
            ...(description === undefined ? {} : { description }),
            ranges: [{ file: "src/bar.ts", side: "additions", startLine: 2, endLine: 2 }],
          },
        ],
      }),
    );
    if (!parsed.ok) {
      throw new Error("fixture must parse");
    }
    return parsed.artifact;
  }

  const problemsOf = (artifact: ReviewArtifact, deps?: ValidationDeps) =>
    validatePlacement(artifact, artifact.patch ?? "", deps ?? { diagrams });

  it("refuses a fence its drawer cannot draw, at the source line counted from the fence", () => {
    const body = "Intro.\n\n```reladraw\nnode a\nnode bad\n```";
    expect(problemsOf(artifactWith(body))).toEqual([
      {
        kind: "diagramInvalid",
        site: { at: "overview" },
        line: 5,
        column: 1,
        language: "reladraw",
        message: "cannot draw",
      },
    ]);
  });

  it("locates a failure that names no line at the fence, in a layer description too", () => {
    const [problem] = problemsOf(artifactWith("Fine.", "- item\n\n  ```reladraw\n  bad!\n  ```"));
    expect(problem).toEqual({
      kind: "diagramInvalid",
      site: { at: "layer", layer: "1" },
      line: 3,
      column: 3,
      language: "reladraw",
      message: "no line",
    });
    expect(problem === undefined ? "" : describeProblem(problem)).toBe(
      "layer 1 description 3:3 the reladraw diagram does not draw: no line",
    );
  });

  it("gates nothing it has no drawer for — mermaid, or everything when no deps are passed", () => {
    expect(problemsOf(artifactWith("```reladraw\nbad\n```"), {})).toEqual([]);
    expect(problemsOf(artifactWith("```mermaid\nbad\n```"))).toEqual([]);
    expect(problemsOf(artifactWith("```ts\nbad\n```"))).toEqual([]);
  });

  it("still checks the diagrams of a field that does not parse, as the fallback draws them", () => {
    const problems = problemsOf(artifactWith("a <b\n\n```reladraw\nbad\n```"));
    expect(kinds(problems)).toEqual(["documentSyntax", "diagramInvalid"]);
  });

  it("turns what a drawn diagram's drawer finds into located warnings, never problems", () => {
    const artifact = artifactWith("Intro.\n\n```Reladraw\nnode a\nnode b #\n```");
    expect(problemsOf(artifact)).toEqual([]);
    const warnings = reviewWarnings(artifact, { diagrams });
    expect(warnings).toEqual([
      {
        kind: "diagramFinding",
        site: { at: "overview" },
        line: 5,
        column: 1,
        language: "reladraw",
        finding: { kind: "color", line: 2, key: "fill", value: "#f0f" },
      },
    ]);
    expect(reviewWarnings(artifact)).toEqual([]);
    const [warning] = warnings;
    expect(warning === undefined ? "" : describeWarning(warning)).toContain(
      "overview body 5:1 reladraw diagram: fill: #f0f is a colour written by hand",
    );
  });
});

describe("<Finding>: a comment named by its place", () => {
  const comments = [
    { file: "src/foo.ts", side: "additions", startLine: 11, endLine: 13, body: "**Lost ack**" },
    { file: "src/foo.ts", side: "additions", startLine: 12, endLine: 12, body: "**Off by one**" },
    { file: "src/bar.ts", side: "additions", startLine: 2, endLine: 2, body: "**Twin A**" },
    { file: "src/bar.ts", side: "additions", startLine: 2, endLine: 2, body: "**Twin B**" },
  ] as const;

  function problemsOf(body: string): ValidationProblem[] {
    const parsed = parseReviewArtifact(
      validArtifact({ overview: { title: "Tour", body }, comments: [...comments] }),
    );
    if (!parsed.ok) {
      throw new Error("fixture must parse");
    }
    return validatePlacement(parsed.artifact, parsed.artifact.patch ?? "");
  }

  it("passes a place that is exactly one comment's anchor, though another overlaps it", () => {
    expect(problemsOf("<Finding at='src/foo.ts:12' />")).toEqual([]);
    expect(problemsOf("<Finding at='src/foo.ts:11-13' />")).toEqual([]);
  });

  it("refuses a place inside one comment's lines, handing over that comment's anchor to copy", () => {
    expect(problemsOf("<Finding at='src/foo.ts:13' />").map((p) => describeProblem(p))).toEqual([
      "overview body 1:1 <Finding> at='src/foo.ts additions 13-13' is no comment's anchor — it is inside the comment at 11-13; write at='src/foo.ts:11-13', the comment's own first and last line",
    ]);
  });

  it("says a place straddling one comment's edge overlaps it, not that it is inside", () => {
    const problems = problemsOf("<Finding at='src/foo.ts:13-14' />");
    expect(problems).toEqual([
      {
        kind: "findingUnresolved",
        site: { at: "overview" },
        line: 1,
        column: 1,
        tag: "Finding",
        attribute: "at",
        anchor: { file: "src/foo.ts", side: "additions", startLine: 13, endLine: 14 },
        matches: [],
        overlapping: [{ file: "src/foo.ts", side: "additions", startLine: 11, endLine: 13 }],
        onFile: [],
      },
    ]);
    expect(problems.map((problem) => describeProblem(problem))).toEqual([
      "overview body 1:1 <Finding> at='src/foo.ts additions 13-14' is no comment's anchor — it overlaps the comment at 11-13; write at='src/foo.ts:11-13', the comment's own first and last line",
    ]);
  });

  it("refuses a place that overlaps two comments and is neither's anchor, naming both", () => {
    const problems = problemsOf("Why it matters:\n\n<Finding at='src/foo.ts:12-14' />");
    expect(problems).toEqual([
      {
        kind: "findingUnresolved",
        site: { at: "overview" },
        line: 3,
        column: 1,
        tag: "Finding",
        attribute: "at",
        anchor: { file: "src/foo.ts", side: "additions", startLine: 12, endLine: 14 },
        matches: [],
        overlapping: [
          { file: "src/foo.ts", side: "additions", startLine: 11, endLine: 13 },
          { file: "src/foo.ts", side: "additions", startLine: 12, endLine: 12 },
        ],
        onFile: [],
      },
    ]);
    expect(problems.map((problem) => describeProblem(problem))).toEqual([
      "overview body 3:1 <Finding> at='src/foo.ts additions 12-14' is no comment's anchor — it overlaps the comments at 11-13, 12-12; write the anchor of the one you mean exactly, its first and last line",
    ]);
  });

  it("refuses two comments on the very same anchor, which no place can tell apart", () => {
    const [problem] = problemsOf("<Finding at='src/bar.ts:2' />");
    expect(problem === undefined ? "" : describeProblem(problem)).toContain(
      "matches 2 comments on that very anchor — a <Finding> cannot tell them apart",
    );
  });

  it("refuses a place no comment overlaps, listing the comments on that file and side", () => {
    const problems = problemsOf(
      "<Finding at='src/foo.ts:20' />\n\n<Finding at='src/foo.ts:12@deletions' />",
    );
    expect(problems).toEqual([
      expect.objectContaining({
        kind: "findingUnresolved",
        matches: [],
        overlapping: [],
        onFile: [
          { file: "src/foo.ts", side: "additions", startLine: 11, endLine: 13 },
          { file: "src/foo.ts", side: "additions", startLine: 12, endLine: 12 },
        ],
      }),
      expect.objectContaining({
        kind: "findingUnresolved",
        matches: [],
        overlapping: [],
        onFile: [],
      }),
    ]);
    expect(problems.map((problem) => describeProblem(problem))).toEqual([
      "overview body 1:1 <Finding> at='src/foo.ts additions 20-20' matches no comment — the comments on that file and side are at 11-13, 12-12; write one's anchor exactly, its first and last line",
      "overview body 3:1 <Finding> at='src/foo.ts deletions 12-12' matches no comment — no comment is anchored on that file and side; a <Finding> names one of this review's comments by its anchor (file, side, lines)",
    ]);
  });

  it("checks a <Finding> in a layer description and in a list item the same way", () => {
    const parsed = parseReviewArtifact(
      validArtifact({
        comments: [...comments],
        layers: [
          {
            label: "Leaf",
            description: "1. First step\n\n   <Finding at='src/foo.ts:99' />\n\n2. Next",
            ranges: [{ file: "src/bar.ts", side: "additions", startLine: 2, endLine: 2 }],
          },
        ],
      }),
    );
    if (!parsed.ok) {
      throw new Error("fixture must parse");
    }
    expect(validatePlacement(parsed.artifact, parsed.artifact.patch ?? "")).toEqual([
      expect.objectContaining({
        kind: "findingUnresolved",
        site: { at: "layer", layer: "1" },
        line: 3,
        column: 4,
      }),
    ]);
  });
});

describe("block tags inside list items", () => {
  function problemsOf(body: string): ValidationProblem[] {
    const parsed = parseReviewArtifact(validArtifact({ overview: { title: "Tour", body } }));
    if (!parsed.ok) {
      throw new Error("fixture must parse");
    }
    return validatePlacement(parsed.artifact, parsed.artifact.patch ?? "");
  }

  it("passes a <Diff> indented under a numbered step, on the next line or after a blank one", () => {
    expect(
      problemsOf("1. Events carry a number\n   <Diff at='src/foo.ts:11-13' />\n2. Next"),
    ).toEqual([]);
    expect(
      problemsOf("1. Events carry a number\n\n   <Diff at='src/foo.ts:11-13' />\n\n2. Next"),
    ).toEqual([]);
    expect(problemsOf("- A step\n\n  <Diff at='src/foo.ts:11-13' focus='12' />")).toEqual([]);
  });

  it("places and locates a tag in a list item like any other, at its own column", () => {
    expect(problemsOf("1. A step\n\n   <Diff at='src/foo.ts:40-41' />")).toEqual([
      expect.objectContaining({ kind: "tagLocationOutdated", line: 3, column: 4 }),
    ]);
  });
});

describe("focus on a code figure", () => {
  it("refuses a focus outside at, as an attribute problem located at the tag", () => {
    const parsed = parseReviewArtifact(
      validArtifact({
        overview: { title: "Tour", body: "<Diff at='src/foo.ts:11-13' focus='13-14' />" },
      }),
    );
    if (!parsed.ok) {
      throw new Error("fixture must parse");
    }
    const problems = validatePlacement(parsed.artifact, parsed.artifact.patch ?? "");
    expect(problems.map((problem) => describeProblem(problem))).toEqual([
      "overview body 1:1 <Diff> focus: lines 13-14 are not inside at (11-13) — focus names lines the figure shows",
    ]);
  });
});

describe("<Chapter>: a layer named by its label", () => {
  const layers: ReviewLayerDraft[] = [
    {
      label: "Subscription contract",
      ranges: [{ file: "src/foo.ts", side: "additions", startLine: 11, endLine: 13 }],
      children: [
        {
          label: "Wire",
          description: "Back to <Chapter label='Subscription contract'>the contract</Chapter>.",
          ranges: [{ file: "src/bar.ts", side: "additions", startLine: 2, endLine: 2 }],
        },
      ],
    },
    {
      label: "Wire",
      ranges: [{ file: "src/bar.ts", side: "additions", startLine: 2, endLine: 2 }],
    },
  ];

  function problemsOf(body: string): ValidationProblem[] {
    const parsed = parseReviewArtifact(
      validArtifact({ overview: { title: "Tour", body }, layers }),
    );
    if (!parsed.ok) {
      throw new Error("fixture must parse");
    }
    return validatePlacement(parsed.artifact, parsed.artifact.patch ?? "");
  }

  it("passes a label one layer carries, nested or not, from the overview and a description", () => {
    expect(problemsOf("Start with <Chapter label='Subscription contract' />.")).toEqual([]);
  });

  it("refuses a label no layer carries, naming the near miss when there is one", () => {
    const problems = problemsOf(
      "See <Chapter label='subscription  Contract' /> and <Chapter label='Nowhere' />.",
    );
    expect(problems).toEqual([
      {
        kind: "chapterUnresolved",
        site: { at: "overview" },
        line: 1,
        column: 5,
        tag: "Chapter",
        attribute: "label",
        label: "subscription  Contract",
        layers: [],
        nearest: "Subscription contract",
      },
      expect.objectContaining({ label: "Nowhere", layers: [], nearest: null }),
    ]);
    expect(problems.map((problem) => describeProblem(problem))).toEqual([
      "overview body 1:5 <Chapter> label='subscription  Contract' names no layer — the label is 'Subscription contract', written exactly",
      "overview body 1:52 <Chapter> label='Nowhere' names no layer — write a layer's label exactly as it is in layers[].label",
    ]);
  });

  it("refuses a label two layers carry, naming both", () => {
    const [problem] = problemsOf("See <Chapter label='Wire' />.");
    expect(problem).toMatchObject({ kind: "chapterUnresolved", layers: ["1.1", "2"] });
    expect(problem === undefined ? "" : describeProblem(problem)).toContain(
      "names 2 layers (1.1, 2) — a chapter is linked by a label one layer carries; make the labels distinct",
    );
  });

  it("refuses a link inside a <Chapter>, a <Chapter> inside one, and one inside a [label](…)", () => {
    const at = "<Chapter label='Subscription contract'>";
    const problems = problemsOf(
      [
        `${at}see [the wire](src/foo.ts:11)</Chapter>.`,
        `${at}and <Chapter label='Subscription contract' /></Chapter>.`,
        "[via <Chapter label='Subscription contract' />](src/foo.ts:11).",
      ].join("\n\n"),
    );
    expect(problems).toEqual([
      {
        kind: "linkInLink",
        site: { at: "overview" },
        line: 1,
        column: 44,
        inner: "link",
        outer: "Chapter",
      },
      {
        kind: "linkInLink",
        site: { at: "overview" },
        line: 3,
        column: 44,
        inner: "Chapter",
        outer: "Chapter",
      },
      {
        kind: "linkInLink",
        site: { at: "overview" },
        line: 5,
        column: 6,
        inner: "Chapter",
        outer: "link",
      },
    ]);
    expect(problems.map((problem) => describeProblem(problem))).toEqual([
      "overview body 1:44 a [label](…) link sits inside a <Chapter> — one click goes one place: a link's words are plain text, so move it out beside the other",
      "overview body 3:44 a <Chapter> sits inside a <Chapter> — one click goes one place: a link's words are plain text, so move it out beside the other",
      "overview body 5:6 a <Chapter> sits inside a [label](…) link — one click goes one place: a link's words are plain text, so move it out beside the other",
    ]);
  });

  it("refuses a reference-style link inside a <Chapter>, and a <Chapter> inside one", () => {
    const definition = "\n\n[docs]: https://example.com";
    const problems = problemsOf(
      [
        `[via <Chapter label='Subscription contract' />][docs].${definition}`,
        `<Chapter label='Subscription contract'>see [the docs][docs]</Chapter>.${definition}`,
      ].join("\n\n"),
    );
    expect(problems).toEqual([
      {
        kind: "linkInLink",
        site: { at: "overview" },
        line: 1,
        column: 6,
        inner: "Chapter",
        outer: "link",
      },
      {
        kind: "linkInLink",
        site: { at: "overview" },
        line: 5,
        column: 44,
        inner: "link",
        outer: "Chapter",
      },
    ]);
  });

  it("passes a <Chapter> beside a link, and inline markup in its words", () => {
    expect(
      problemsOf(
        "<Chapter label='Subscription contract'>the **contract**</Chapter>, as [the wire](src/foo.ts:11) shows.",
      ),
    ).toEqual([]);
  });
});
