import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Comment } from "../../../shared/review";
import { CommentsPanel } from "@/components/CommentsPanel";
import { commentMetaLabel } from "@/components/CommentMeta";
import { createSessionSlice, type ReviewState, type SessionSlice } from "@/stores/review";
import { MULTI_STATUS_PATCH } from "../../../shared/diff/fixtures";
import { parsePatch } from "../../../shared/diff/patch";

const seeded = vi.hoisted(() => ({
  id: "11111111-1111-4111-8111-111111111111",
  slice: null as SessionSlice | null,
}));

vi.mock("@/stores/review", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/stores/review")>();
  const base = actual.useReviewStore.getState();
  return {
    ...actual,
    useReviewStore: <T>(selector: (state: ReviewState) => T): T =>
      selector(
        seeded.slice === null
          ? base
          : { ...base, sessions: { [seeded.id]: seeded.slice }, activeSessionId: seeded.id },
      ),
  };
});

const FILES = parsePatch(MULTI_STATUS_PATCH, "comments-panel-test");

let seq = 0;
function comment(overrides: Partial<Comment> = {}): Comment {
  seq += 1;
  return {
    file: "greet.ts",
    side: "additions",
    startLine: 4,
    endLine: 4,
    body: "look here",
    id: `aaaaaaaa-aaaa-4aaa-8aaa-${seq.toString(16).padStart(12, "0")}`,
    ...overrides,
  };
}

function render(comments: Comment[], activeCommentId: string | null = null): string {
  seeded.slice = createSessionSlice(
    { id: seeded.id, repo: { path: "/repo", name: "repo" } },
    { diff: { phase: "loaded", loadId: 1, files: FILES }, comments, activeCommentId },
  );
  return renderToStaticMarkup(
    createElement(CommentsPanel, { expanded: true, onToggleExpanded: () => {}, fill: false }),
  );
}

describe("CommentsPanel", () => {
  it("previews a body as its words, with code runs kept mono", () => {
    const html = render([comment({ body: "**[BUG]** call `resolveAnchor` here" })]);
    expect(html).toContain(
      '<span>[BUG] call </span><code class="font-mono">resolveAnchor</code><span> here</span>',
    );
  });

  it("previews every row the same whichever comment is active", () => {
    const first = comment({ body: "**first** thing" });
    const second = comment({ body: "`second` thing", startLine: 5, endLine: 5 });
    const previews = (html: string): string[] =>
      [
        ...html.matchAll(
          /<span class="min-w-0 flex-1 truncate text-sm"[^>]*>(?<run>.*?)<\/span><span class="shrink-0/gu,
        ),
      ].map((match) => match.groups?.run ?? "");

    expect(previews(render([first, second], first.id))).toEqual([
      "<span>first thing</span>",
      '<code class="font-mono">second</code><span> thing</span>',
    ]);
    expect(previews(render([first, second], second.id))).toEqual(
      previews(render([first, second], first.id)),
    );
    expect(render([first, second], second.id)).toContain(
      `id="comment-row-${second.id}" aria-current="true"`,
    );
  });

  it("draws no pill for a comment that carries neither severity nor tag", () => {
    const html = render([comment({ body: "plain" })]);
    expect(html).not.toContain("blocking");
    expect(html).not.toContain("text-destructive");
  });

  it("draws the severity ahead of the preview, and leaves the tag to the card", () => {
    const html = render([comment({ body: "plain", severity: "blocking", tag: "perf" })]);
    const severity = html.indexOf(">Blocking<");
    expect(severity).toBeGreaterThan(-1);
    expect(html.indexOf("plain")).toBeGreaterThan(severity);
    expect(html.indexOf(">perf<")).toBe(-1);
    expect(commentMetaLabel({ severity: "blocking", tag: "perf" })).toBe("blocking, perf");
    expect(commentMetaLabel({ severity: undefined, tag: undefined })).toBeNull();
  });

  it("keeps diff order: a blocking comment does not jump its file's list", () => {
    const early = comment({ body: "early", startLine: 4, endLine: 4 });
    const late = comment({ body: "late", startLine: 5, endLine: 5, severity: "blocking" });
    const html = render([late, early]);
    expect(html.indexOf("early")).toBeLessThan(html.indexOf("late"));
  });
});
