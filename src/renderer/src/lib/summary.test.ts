import { describe, expect, it } from "vitest";
import type { Comment, ReviewLayer, ReviewOverview } from "../../../shared/review";
import { commentFingerprint } from "../../../shared/fingerprint";
import { NO_DISCARDS } from "../../../shared/comment-discard";
import { flattenMarkdown } from "../../../shared/markdown";
import { parseDocument } from "../../../shared/document";
import type { CommentNavEntry } from "./diff/comment-navigation";
import { NO_POSTING, type PostingState } from "./github-posting";
import {
  bodyAfterClaim,
  countPhrase,
  nextOpenFinding,
  rowToFollow,
  stepInOrder,
  summaryLead,
  summaryModel,
  summaryVerdict,
  summaryOrder,
  type SummaryInput,
} from "./summary";

let seq = 0;
function comment(overrides: Partial<Comment> = {}): Comment {
  seq += 1;
  return {
    id: `00000000-0000-4000-8000-${seq.toString(16).padStart(12, "0")}`,
    file: "src/queue/worker.ts",
    side: "additions",
    startLine: 10,
    endLine: 12,
    body: `**Finding ${seq}**\n\nMore about it.`,
    ...overrides,
  };
}

function placed(target: Comment): CommentNavEntry {
  return { comment: target, path: target.file, status: "placed", line: target.startLine };
}

const OVERVIEW: ReviewOverview = { title: "Retries", body: "What the change does.\n\n## More" };

function input(overrides: Partial<SummaryInput>): SummaryInput {
  return {
    overview: OVERVIEW,
    entries: [],
    layers: [],
    discards: NO_DISCARDS,
    posting: NO_POSTING,
    ...overrides,
  };
}

function layer(id: string, ranges: ReviewLayer["ranges"]): ReviewLayer {
  return { id, label: id, ranges };
}

describe("summaryModel", () => {
  it("groups by severity in the enum's order, then the unranked, keeping diff order inside", () => {
    const minor = comment({ severity: "minor" });
    const blockingLate = comment({ severity: "blocking", startLine: 90, endLine: 90 });
    const unranked = comment();
    const important = comment({ severity: "important" });
    const blockingEarly = comment({ severity: "blocking", startLine: 5, endLine: 5 });
    // The entries arrive in diff order; the model never re-sorts inside a group.
    const entries = [minor, blockingLate, unranked, important, blockingEarly].map((finding) =>
      placed(finding),
    );

    const model = summaryModel(input({ entries }));

    expect(model.ranked).toBe(true);
    expect(
      model.groups.map((group) => [group.severity, group.rows.map((row) => row.comment)]),
    ).toEqual([
      ["blocking", [blockingLate, blockingEarly]],
      ["important", [important]],
      ["minor", [minor]],
      ["unranked", [unranked]],
    ]);
    expect(model.order).toEqual([
      blockingLate.id,
      blockingEarly.id,
      important.id,
      minor.id,
      unranked.id,
    ]);
  });

  it("counts only the groups that hold a finding", () => {
    const entries = [
      comment({ severity: "blocking" }),
      comment({ severity: "minor" }),
      comment({ severity: "minor" }),
    ].map((finding) => placed(finding));

    const model = summaryModel(input({ entries }));

    expect(model.counts).toEqual([
      { severity: "blocking", count: 1 },
      { severity: "minor", count: 2 },
    ]);
    expect(model.total).toBe(3);
  });

  it("is one flat group in diff order when no finding carries a severity", () => {
    const first = comment();
    const second = comment({ tag: "question" });

    const model = summaryModel(
      input({ entries: [first, second].map((finding) => placed(finding)) }),
    );

    expect(model.ranked).toBe(false);
    expect(model.groups).toHaveLength(1);
    expect(model.groups[0]?.severity).toBe("unranked");
    expect(model.groups[0]?.rows.map((row) => row.comment)).toEqual([first, second]);
    expect(model.counts).toEqual([{ severity: "unranked", count: 2 }]);
  });

  it("has no group at all for a review with no findings", () => {
    const model = summaryModel(input({}));

    expect(model).toEqual({
      ranked: false,
      groups: [],
      discarded: [],
      counts: [],
      total: 0,
      open: 0,
      order: [],
      verdict: null,
      lead: { kind: "opening", text: "What the change does." },
    });
  });

  it("sinks discarded findings to Discarded under the groups, by severity, keeping the counts whole", () => {
    const skippedMinor = comment({ severity: "minor" });
    const blocking = comment({ severity: "blocking" });
    const disagreedBlocking = comment({ severity: "blocking" });
    const important = comment({ severity: "important" });
    const discards = new Map([
      [commentFingerprint(skippedMinor), { note: null }],
      [commentFingerprint(disagreedBlocking), { note: "Wrong about the lock." }],
    ]);
    const entries = [skippedMinor, blocking, disagreedBlocking, important].map((finding) =>
      placed(finding),
    );

    const model = summaryModel(input({ entries, discards }));

    expect(model.open).toBe(2);
    expect(
      model.groups.map((group) => [group.severity, group.rows.map((row) => row.comment)]),
    ).toEqual([
      ["blocking", [blocking]],
      ["important", [important]],
    ]);
    expect(model.discarded.map((row) => [row.comment, row.discard])).toEqual([
      [disagreedBlocking, { note: "Wrong about the lock." }],
      [skippedMinor, { note: null }],
    ]);
    expect(model.order).toEqual([blocking.id, important.id, disagreedBlocking.id, skippedMinor.id]);
    expect(model.counts).toEqual([
      { severity: "blocking", count: 2 },
      { severity: "important", count: 1 },
      { severity: "minor", count: 1 },
    ]);
    expect(summaryOrder(entries, discards)).toEqual(model.order);
  });

  it("opens a finding in the first layer, in authored order, whose own ranges cover it", () => {
    const covered = comment({ startLine: 10, endLine: 12 });
    const uncovered = comment({ file: "README.md", startLine: 1, endLine: 1 });
    const layers = [
      layer("docs", [{ file: "docs/a.md", side: "additions", startLine: 1, endLine: 4 }]),
      layer("first", [{ file: covered.file, side: "additions", startLine: 1, endLine: 11 }]),
      layer("second", [{ file: covered.file, side: "additions", startLine: 12, endLine: 40 }]),
    ];

    const model = summaryModel(
      input({ entries: [covered, uncovered].map((finding) => placed(finding)), layers }),
    );

    expect(model.groups[0]?.rows.map((row) => row.layerId)).toEqual(["first", null]);
  });

  it("says where each finding is, short and in full, what it claims, and whether it drifted", () => {
    const target = comment({ body: "**Jitter is added after the cap**\n\nThe cap is `MAX`." });
    const drifted: CommentNavEntry = {
      comment: target,
      path: target.file,
      status: "outdated",
      line: null,
    };
    const posting: PostingState = {
      ...NO_POSTING,
      posted: {
        comments: { [target.id]: { state: "pending", url: null, postable: null } },
        unverified: null,
      },
    };

    const model = summaryModel(input({ entries: [drifted], posting }));

    expect(model.groups[0]?.rows[0]).toEqual({
      comment: target,
      claim: [{ code: false, text: "Jitter is added after the cap" }],
      place: "worker.ts:10-12",
      location: "src/queue/worker.ts:10-12",
      layerId: null,
      discard: null,
      posted: "pending",
      outdated: true,
    });
  });
});

describe("a row's words", () => {
  const claimOf = (body: string): unknown =>
    summaryModel(input({ entries: [placed(comment({ body }))] })).groups[0]?.rows[0]?.claim;

  it("is the claim the body opens with, the rail's and the card's own, when it has words", () => {
    expect(claimOf("```ts\nconst x = 1;\n```\n\nAfter the fence.")).toEqual([
      { code: true, text: "const x = 1;" },
    ]);
    expect(claimOf("![alt words](https://example.com/x.png)\n\nAfter.")).toEqual([
      { code: false, text: "alt words" },
    ]);
  });

  it("is the first words the body holds when its opening block has none", () => {
    // A link definition, an image with no alt text, a rule (`---`, or spaced asterisks such as
    // `**  **`) and an empty fence each leave the shared claim empty, which drew a row with
    // nothing in its header.
    expect(claimOf("[ref]: https://example.com\n\nSee [the docs][ref] for why.\n\nMore.")).toEqual([
      { code: false, text: "See the docs for why." },
    ]);
    expect(claimOf("![](https://example.com/x.png)\n\nAfter the image.")).toEqual([
      { code: false, text: "After the image." },
    ]);
    expect(claimOf("**  **\n\nThen `words` here.")).toEqual([
      { code: false, text: "Then " },
      { code: true, text: "words" },
      { code: false, text: " here." },
    ]);
    expect(claimOf("---\n\nAfter the rule.")).toEqual([{ code: false, text: "After the rule." }]);
    expect(claimOf("```\n```\n\nafter")).toEqual([{ code: false, text: "after" }]);
  });

  it("is the finding's place when the body holds no words at all, so no row is ever empty", () => {
    expect(claimOf("[ref]: https://example.com")).toEqual([
      { code: true, text: "src/queue/worker.ts:10-12" },
    ]);
    expect(claimOf("---")).toEqual([{ code: true, text: "src/queue/worker.ts:10-12" }]);
  });
});

describe("summaryLead", () => {
  it("is `about` when the review has it, whatever the body opens with", () => {
    expect(
      summaryLead({
        title: "t",
        body: "The body opens here.",
        about: "Moves the count onto `the row`.",
      }),
    ).toEqual({ kind: "about", text: "Moves the count onto `the row`." });
  });

  it("is the body's first block when that block is a paragraph, as written, for a review without `about`", () => {
    expect(
      summaryLead({
        title: "t",
        body: "Moves the count onto `the row`, [see](src/a.ts:3).\n\nMore.",
      }),
    ).toEqual({ kind: "opening", text: "Moves the count onto `the row`, [see](src/a.ts:3)." });
  });

  it("is nothing when there is no `about` and the body opens with anything but a paragraph", () => {
    expect(summaryLead({ title: "t", body: "## Heading\n\nThen prose." })).toBeNull();
    expect(summaryLead({ title: "t", body: "- a list\n- of points" })).toBeNull();
    expect(summaryLead({ title: "t", body: "" })).toBeNull();
  });

  /** The links a document-tier parse of `text` draws, by kind and target — what the Guide's
   * renderer makes of it (`Markdown`, tier "document", parses with `parseDocument`). A
   * `[label][ref]` with no definition in reach parses as its brackets and is not listed. */
  function drawnLinks(text: string): string[] {
    const parsed = parseDocument(text);
    if (!parsed.ok) {
      throw new Error("does not parse");
    }
    const definitions = new Map<string, string>();
    const references: string[] = [];
    const walk = (node: { type: string; children?: unknown[] } & Record<string, unknown>): void => {
      if (node.type === "definition") {
        definitions.set(String(node["identifier"]), String(node["url"]));
      }
      if (node.type === "linkReference") {
        references.push(String(node["identifier"]));
      }
      for (const child of (node.children ?? []) as (typeof node)[]) {
        walk(child);
      }
    };
    walk(parsed.tree as never);
    return references.map((id) => `${id} -> ${definitions.get(id) ?? "nothing"}`);
  }

  it("draws a reference-style web link in the opening as the Guide does", () => {
    const body = [
      "The retry loop moves into [the queue row][q], so a restart keeps the upload.",
      "",
      "## Why",
      "",
      "More prose.",
      "",
      "[q]: https://github.com/o/r/blob/main/queue.ts",
    ].join("\n");
    const lead = summaryLead({ title: "t", body });
    expect(lead?.kind).toBe("opening");
    expect(drawnLinks(lead?.text ?? "")).toEqual([
      "q -> https://github.com/o/r/blob/main/queue.ts",
    ]);
  });

  it("draws a reference-style file reference in the opening as the Guide does", () => {
    const body = "Retries move into [the caller][c].\n\nMore.\n\n[c]: src/worker.ts:40";
    expect(drawnLinks(summaryLead({ title: "t", body })?.text ?? "")).toEqual([
      "c -> src/worker.ts:40",
    ]);
  });

  it("takes the first paragraph after a definition, which draws nothing", () => {
    const body = "[q]: https://example.com/q\n\nOpens with [the row][q].\n\nMore.";
    const lead = summaryLead({ title: "t", body });
    expect(lead?.kind).toBe("opening");
    expect(lead?.text.startsWith("Opens with [the row][q].")).toBe(true);
    expect(drawnLinks(lead?.text ?? "")).toEqual(["q -> https://example.com/q"]);
  });

  it("is exactly the paragraph when the body defines no links", () => {
    expect(
      summaryLead({ title: "t", body: "Opens [plainly](https://a.example).\n\nMore." }),
    ).toEqual({
      kind: "opening",
      text: "Opens [plainly](https://a.example).",
    });
  });

  it("still finds the paragraph in a body the document parser refuses", () => {
    // An unclosed tag is a document syntax error; the Guide draws such a body as plain prose.
    expect(summaryLead({ title: "t", body: "Opens plainly.\n\n<Chapter label='x'>" })).toEqual({
      kind: "opening",
      text: "Opens plainly.",
    });
  });
});

describe("summaryVerdict", () => {
  it("is the verdict with its reason when the review has both", () => {
    expect(
      summaryVerdict({ title: "t", body: "b", verdict: "blocked", because: "It drops `uploads`." }),
    ).toEqual({ verdict: "blocked", because: "It drops `uploads`." });
  });

  it("is the verdict alone when the review gives no reason", () => {
    expect(summaryVerdict({ title: "t", body: "b", verdict: "ready" })).toEqual({
      verdict: "ready",
      because: null,
    });
  });

  it("is nothing for a reason with no verdict: the gate refuses it, and a tolerant read draws no stray line", () => {
    expect(summaryVerdict({ title: "t", body: "b", because: "A reason for nothing." })).toBeNull();
    expect(summaryVerdict({ title: "t", body: "b" })).toBeNull();
  });
});

describe("summaryOrder", () => {
  it("is the page's own order, the rows the model draws, by severity then diff order", () => {
    const entries = [
      comment({ severity: "minor" }),
      comment(),
      comment({ severity: "blocking" }),
      comment({ severity: "minor" }),
    ].map((finding) => placed(finding));
    expect(summaryOrder(entries, NO_DISCARDS)).toEqual(summaryModel(input({ entries })).order);
  });

  it("is diff order when nothing is ranked, and empty for no findings", () => {
    const entries = [comment(), comment()].map((finding) => placed(finding));
    expect(summaryOrder(entries, NO_DISCARDS)).toEqual(entries.map((entry) => entry.comment.id));
    expect(summaryOrder([], NO_DISCARDS)).toEqual([]);
  });
});

describe("nextOpenFinding", () => {
  const order = ["a", "b", "c", "d"];

  it("goes on to the next kept finding below, else the nearest above, else none", () => {
    expect(nextOpenFinding(order, (id) => id !== "b" && id !== "c", "b")).toBe("d");
    expect(nextOpenFinding(order, (id) => id === "a", "c")).toBe("a");
    expect(nextOpenFinding(order, () => false, "a")).toBeNull();
  });
});

describe("stepInOrder", () => {
  const order = ["a", "b", "c"];

  it("starts at the first row going down and the last going up", () => {
    expect(stepInOrder(order, null, 1)).toBe("a");
    expect(stepInOrder(order, null, -1)).toBe("c");
  });

  it("steps one row and stops at both ends rather than wrapping", () => {
    expect(stepInOrder(order, "a", 1)).toBe("b");
    expect(stepInOrder(order, "b", -1)).toBe("a");
    expect(stepInOrder(order, "c", 1)).toBe("c");
    expect(stepInOrder(order, "a", -1)).toBe("a");
  });

  it("treats a focus the page does not list as none, and has nowhere to go on an empty page", () => {
    expect(stepInOrder(order, "gone", 1)).toBe("a");
    expect(stepInOrder([], null, 1)).toBeNull();
  });
});

describe("rowToFollow", () => {
  it("follows nothing on the mount: the page is drawn where its return says, focus or no focus", () => {
    // The mount's own focus is what the page last saw, so a Back to a page left at the top with
    // its focused row below the first screen stays at the top.
    expect(rowToFollow("c", "c")).toBeNull();
    expect(rowToFollow(null, null)).toBeNull();
  });

  it("follows the focus each time it moves while the page is up", () => {
    expect(rowToFollow("a", "b")).toBe("b");
    expect(rowToFollow(null, "a")).toBe("a");
  });

  it("has nothing to follow once the focus is cleared", () => {
    expect(rowToFollow("a", null)).toBeNull();
  });
});

describe("bodyAfterClaim", () => {
  it("leaves nothing for a body that is one paragraph, the claim itself", () => {
    expect(bodyAfterClaim("The retry loop drops the last attempt.")).toBeNull();
    expect(bodyAfterClaim("**[BUG]** the header is written `first`.\n")).toBeNull();
  });

  it("drops a one-line opening paragraph and keeps the rest as written", () => {
    expect(
      bodyAfterClaim("**Jitter is added after the cap**\n\nThe cap is `MAX`.\n\n- one\n- two"),
    ).toBe("The cap is `MAX`.\n\n- one\n- two");
  });

  it("keeps the body whole when the claim is only the first line of a longer paragraph", () => {
    const body = "The retry loop drops the last attempt,\nbecause the counter starts at one.";
    expect(bodyAfterClaim(body)).toBe(body);
  });

  it("drops an opening heading that is the claim", () => {
    expect(bodyAfterClaim("## Off by one in the loader\n\nIt stops at the fifth line.")).toBe(
      "It stops at the fifth line.",
    );
  });

  it("keeps a list or a fence whose first line is all the claim holds", () => {
    const list = "- move the write under the open\n- drop the partial";
    expect(bodyAfterClaim(list)).toBe(list);
    const fence = "```\n$ bun test\n1 failed\n```\n\nThe writer test fails.";
    expect(bodyAfterClaim(fence)).toBe(fence);
  });

  it("keeps the link definitions the rest still needs, wherever they stand", () => {
    expect(
      bodyAfterClaim("The loader stops early.\n\nSee [the loop][loop].\n\n[loop]: src/load.ts:4"),
    ).toBe("See [the loop][loop].\n\n[loop]: src/load.ts:4");
    // A body whose only other content is a definition has nothing left to draw.
    expect(bodyAfterClaim("The loader [stops][s] early.\n\n[s]: src/load.ts:4")).toBeNull();
  });

  it("drops the block a header with no claim of its own took its words from", () => {
    // A body opening with a link definition has no claim; the header says the first words
    // instead, and those are said once too, the definition kept for the link that needs it.
    expect(bodyAfterClaim("[ref]: https://example.com\n\nSee [the docs][ref].\n\nMore.")).toBe(
      "[ref]: https://example.com\n\nMore.",
    );
  });
});

describe("a row whose body opens with a block of no words", () => {
  // The header falls back to the first block that holds words; the open row must then draw the
  // body less that block when the header is all of it, and keep the wordless block where it
  // stands. Before, the cut judged only the first block, so these rows said their header twice.
  const WORDLESS_OPENINGS = {
    "a rule": "---",
    "an empty fence": "```\n```",
    "an image with no alt text": "![](https://example.com/x.png)",
    "a rule of spaced asterisks": "** **",
    "an empty link": "[](https://example.com)",
  };
  const PLACE = "src/queue/worker.ts:10-12";
  const headerOf = (body: string): string =>
    (summaryModel(input({ entries: [placed(comment({ body }))] })).groups[0]?.rows[0]?.claim ?? [])
      .map((run) => run.text)
      .join("");
  const wordsOf = (text: string): string[] =>
    flattenMarkdown(text)
      .map((run) => run.text)
      .join("")
      .split(/\s+/u)
      .filter((word) => word !== "");

  for (const [name, opening] of Object.entries(WORDLESS_OPENINGS)) {
    describe(`${name} first`, () => {
      it("then a one-line paragraph: headed by the paragraph, opening to the wordless block alone", () => {
        const body = `${opening}\n\nAfter the opening.`;
        expect(headerOf(body)).toBe("After the opening.");
        expect(bodyAfterClaim(body)).toBe(opening);
      });

      it("then a paragraph of two lines: headed by its first line, the body kept whole", () => {
        const body = `${opening}\n\nThe first line,\nand the second.`;
        expect(headerOf(body)).toBe("The first line,");
        expect(bodyAfterClaim(body)).toBe(body);
      });

      it("then words further on: the blocks before and after the header's block stay", () => {
        const body = `${opening}\n\nAfter the opening.\n\nThen more.`;
        expect(bodyAfterClaim(body)).toBe(`${opening}\n\nThen more.`);
      });

      it("then nothing: headed by the place, the body drawn as it is", () => {
        expect(headerOf(opening)).toBe(PLACE);
        expect(bodyAfterClaim(opening)).toBe(opening);
      });
    });
  }

  it("says every word once between the header and the open row when the header is a whole block", () => {
    const bodies = [
      ...Object.values(WORDLESS_OPENINGS).map((opening) => `${opening}\n\nAfter it, \`code\`.`),
      "[ref]: https://example.com\n\n---\n\nSee [the docs][ref].\n\nMore words.",
      "**The claim.**\n\nThe rest.",
    ];
    for (const body of bodies) {
      const rest = bodyAfterClaim(body);
      expect([...wordsOf(headerOf(body)), ...wordsOf(rest ?? "")].toSorted()).toEqual(
        wordsOf(body).toSorted(),
      );
    }
  });
});

describe("countPhrase", () => {
  it("says each group's count in the pills' own lower-case words", () => {
    expect(
      [
        { severity: "blocking" as const, count: 1 },
        { severity: "important" as const, count: 3 },
        { severity: "minor" as const, count: 2 },
        { severity: "unranked" as const, count: 1 },
      ].map((count) => countPhrase(count)),
    ).toEqual(["1 blocking", "3 important", "2 minor", "1 not ranked"]);
  });
});
