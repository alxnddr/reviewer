import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { importReview, type ImportedReview, type ReviewStamp } from "../shared/review";
import { parseReviewArtifact } from "./review-validator";

// Artifacts the guided build of rvw wrote (branch `guided-reviews`, tag `v0.7.0-experimental.1`),
// opened by this build's importer. That build is an experiment that was not merged, but readers
// have files it wrote, and 0.6.0 refused every one that used what it added. Each file here was
// emitted by that build's own `rvw emit` from made-up drafts against a scratch repository, and
// between them they use everything it could write that this build does not read the same way:
// the overview's `lede`, `steps` and `visual` (a flow), a body-less and a bare-title overview, a
// layer's `focus` and `visual` (a skeleton), whole-file ranges with and without a note, and a
// nested layer's `focus`. `plain` uses none of it. None names a pull request (`--pr` writes the
// same `pr` 0.6.0 does), so `scripts/app-drive.mjs`'s `guided-file` can open `everything` in the
// built app without the app asking GitHub about it.
//
// Only `repo` was changed after the emit, from the scratch repository's path to one that is never
// a checkout, so every file opens on its embedded patch on any machine. The bytes are otherwise
// that build's (the formatter is told to leave them alone in `.prettierignore`).
//
// The claim is the split `shared/review-left-out.ts` makes: the app opens each file and says what
// it left out, and the gate `rvw emit` and `rvw check` run refuses each one that uses something
// this build has no place for.

const CORPUS = join(__dirname, "guided-artifacts");

function bytesOf(name: string): string {
  return readFileSync(join(CORPUS, `${name}.reviewer.json`), "utf8");
}

function stamp(): ReviewStamp {
  let next = 0;
  return { newId: () => `id-${(next += 1)}` };
}

function opened(name: string): ImportedReview {
  const result = importReview(bytesOf(name), stamp());
  if (!result.ok) {
    throw new Error(`${name} did not open: ${result.reason}`);
  }
  return result.review;
}

describe("a file the guided build wrote", () => {
  it("opens with everything this build reads, and names what it left out", () => {
    const review = opened("everything");

    expect(review.leftOut).toEqual({
      fields: ["visual", "focus"],
      moreFields: 0,
      wholeFileRanges: 2,
    });
    expect(review.overview).toEqual({
      title: "Clients hold one socket instead of polling",
      body: [
        "Clients polled every 2 s and missed events between polls; they now hold one socket and resume by sequence number.",
        "1. Events carry a per-stream sequence number from `nextSeq`\n2. The client subscribes once and resumes from the last number it saw\n3. The polling loop is deleted",
        "Checked: the counter is per stream, and nothing else calls `pollLoop`. Lands once the reconnect comment is answered.",
      ].join("\n\n"),
      verdict: "caution",
    });
    expect(review.comments.map((comment) => comment.body)).toEqual([
      "Nothing reconnects when the socket drops.",
      "A module-level map survives across tests.",
    ]);
    expect(review.comments[0]).toMatchObject({
      severity: "important",
      tag: "question",
      postable: "What happens when this socket closes? I could not find a reconnect.",
    });
    // The whole-file ranges are gone and the line ranges beside them stay; the readme's
    // chapter keeps its name and its skim mark with no range of its own.
    expect(
      review.layers.map((layer) => ({
        label: layer.label,
        files: layer.ranges.map((range) => range.file),
        skim: layer.skim,
      })),
    ).toEqual([
      { label: "Number events per stream", files: ["src/server.ts"], skim: undefined },
      { label: "Subscribe instead of polling", files: [], skim: undefined },
      { label: "Open the socket", files: ["src/client.ts", "src/client.ts"], skim: undefined },
      { label: "Say so in the readme", files: [], skim: true },
    ]);
  });

  it("opens an overview with no body, reading its lede and steps as the body", () => {
    const review = opened("lede-no-body");

    expect(review.overview).toEqual({
      title: "Number events per stream",
      body: "Events now carry a sequence number so a client can resume.\n\n1. `nextSeq` hands out the next number for a stream\n2. `publish` stamps it on the event",
    });
    expect(review.leftOut).toEqual({ fields: [], moreFields: 0, wholeFileRanges: 4 });
  });

  it("opens a bare-title overview without its overview, and names it", () => {
    const review = opened("title-only");

    expect(review.overview).toBeNull();
    expect(review.leftOut).toEqual({ fields: ["overview"], moreFields: 0, wholeFileRanges: 0 });
    expect(review.layers.map((layer) => layer.ranges.length)).toEqual([7]);
  });

  it("opens one that uses nothing this build lacks, and names nothing", () => {
    const review = opened("plain");

    expect(review.leftOut).toBeUndefined();
    expect(review.overview?.verdict).toBe("ready");
  });

  it("is still refused by the gate when it uses what this build has no place for", () => {
    for (const name of ["everything", "lede-no-body", "title-only"]) {
      expect(parseReviewArtifact(bytesOf(name)).ok, name).toBe(false);
    }
    expect(parseReviewArtifact(bytesOf("plain")).ok).toBe(true);
  });
});
