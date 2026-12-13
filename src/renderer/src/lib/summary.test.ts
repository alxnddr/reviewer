import { describe, expect, it } from "vitest";
import type { Comment, ReviewLayer, ReviewOverview } from "../../../shared/review";
import { commentFingerprint } from "../../../shared/fingerprint";
import { NO_RESOLUTIONS } from "../../../shared/comment-resolution";
import type { CommentNavEntry } from "./diff/comment-navigation";
import { NO_POSTING, type PostingState } from "./github-posting";
import { countPhrase, summaryLead, summaryModel, type SummaryInput } from "./summary";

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
    resolutions: NO_RESOLUTIONS,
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
      counts: [],
      total: 0,
      open: 0,
      order: [],
      lead: "What the change does.",
    });
  });

  it("tallies the open ones the way the rail does, and keeps a marked row in its place", () => {
    const answered = comment({ severity: "important" });
    const open = comment({ severity: "important" });
    const resolutions = new Map([[commentFingerprint(answered), "addressed" as const]]);

    const model = summaryModel(
      input({ entries: [answered, open].map((finding) => placed(finding)), resolutions }),
    );

    expect(model.open).toBe(1);
    expect(model.total).toBe(2);
    expect(model.groups[0]?.rows.map((row) => [row.comment, row.mark])).toEqual([
      [answered, "addressed"],
      [open, null],
    ]);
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
      mark: null,
      posted: "pending",
      outdated: true,
    });
  });
});

describe("summaryLead", () => {
  it("is the body's first block when that block is a paragraph, as written", () => {
    expect(
      summaryLead({
        title: "t",
        body: "Moves the count onto `the row`, [see](src/a.ts:3).\n\nMore.",
      }),
    ).toBe("Moves the count onto `the row`, [see](src/a.ts:3).");
  });

  it("is nothing when the body opens with anything but a paragraph", () => {
    expect(summaryLead({ title: "t", body: "## Heading\n\nThen prose." })).toBeNull();
    expect(summaryLead({ title: "t", body: "- a list\n- of points" })).toBeNull();
    expect(summaryLead({ title: "t", body: "" })).toBeNull();
  });

  it("still finds the paragraph in a body the document parser refuses", () => {
    // An unclosed tag is a document syntax error; the Guide draws such a body as plain prose.
    expect(summaryLead({ title: "t", body: "Opens plainly.\n\n<Chapter label='x'>" })).toBe(
      "Opens plainly.",
    );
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
