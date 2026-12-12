import { describe, expect, it } from "vitest";
import type { Root } from "mdast";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { visit } from "unist-util-visit";
import { MARKDOWN_PLUGINS, parseMarkdown } from "./markdown";
import {
  findGitHubReferences,
  remarkGitHubReferences,
  type GitHubReference,
} from "./markdown-autolinks";

function references(text: string): GitHubReference[] {
  return findGitHubReferences(text).map((match) => match.reference);
}

/** A stand-in URL builder that spells the reference back, so the test can read which reference
 * each link was made for without restating `lib/github-links.ts`. */
function spell(reference: GitHubReference): string {
  switch (reference.kind) {
    case "issue":
      return `issue:${reference.repo === null ? "" : `${reference.repo.owner}/${reference.repo.repo}`}#${reference.number}`;
    case "commit":
      return `commit:${reference.sha}`;
    case "user":
      return `user:${reference.login}`;
  }
}

/** The tree after the transform, run as the renderer runs it: the app's grammar, then this. */
function transformed(markdown: string): Root {
  return unified()
    .use(remarkParse)
    .use(MARKDOWN_PLUGINS)
    .use(remarkGitHubReferences(spell))
    .runSync(parseMarkdown(markdown));
}

/** Every link in `markdown` after the transform, as `[label, url]`. */
function linked(markdown: string): [string, string][] {
  const links: [string, string][] = [];
  visit(transformed(markdown), "link", (node) => {
    const label = node.children[0];
    links.push([label?.type === "text" ? label.value : "", node.url]);
  });
  return links;
}

describe("findGitHubReferences", () => {
  it("reads a bare number, another repository's number, a commit and a login", () => {
    expect(references("See #470, acme/widget.js#12, since a1b2c3d, ask @sam-lee.")).toEqual([
      { kind: "issue", repo: null, number: 470 },
      { kind: "issue", repo: { owner: "acme", repo: "widget.js" }, number: 12 },
      { kind: "commit", sha: "a1b2c3d" },
      { kind: "user", login: "sam-lee" },
    ]);
  });

  it("places each match where it was written", () => {
    expect(findGitHubReferences("fixes #4 now")).toEqual([
      { start: 6, end: 8, text: "#4", reference: { kind: "issue", repo: null, number: 4 } },
    ]);
  });

  it("takes a sha of 7 to 40 hex characters with a digit and a letter, and nothing else", () => {
    expect(references("1234567 deadbeef abc123 a1b2c3d4e5")).toEqual([
      { kind: "commit", sha: "a1b2c3d4e5" },
    ]);
    expect(references("a".repeat(39) + "1")).toEqual([
      { kind: "commit", sha: "a".repeat(39) + "1" },
    ]);
    expect(references("a".repeat(40) + "1")).toEqual([]);
    expect(references("A1B2C3D")).toEqual([]);
  });

  it("reads a word wearing a placeholder number, or leetspeak, as a word and not a commit", () => {
    expect(
      references(
        "cafe123 add1234 1234abc decade1 abc0000 face0ff fee1dead deadbee5 5ca1ab1e d15ab1ed",
      ),
    ).toEqual([]);
  });

  it("still reads shas that only look a little like words, and words with other numbers", () => {
    expect(references("a1b2c3d 9e2d41c cafe12f bed2024 cafe1234a 0ddf00d7")).toEqual([
      { kind: "commit", sha: "a1b2c3d" },
      { kind: "commit", sha: "9e2d41c" },
      { kind: "commit", sha: "cafe12f" },
      { kind: "commit", sha: "bed2024" },
      { kind: "commit", sha: "cafe1234a" },
      { kind: "commit", sha: "0ddf00d7" },
    ]);
  });

  it("leaves addresses, paths, colours, uuids and package scopes alone", () => {
    expect(
      references(
        "mail sam@example.com, open src/a1b2c3d/x.ts, colour #ff00aa, id 3f2a9c1b-1234-4abc-8def-0a1b2c3d4e5f, install @types/node, word#3",
      ),
    ).toEqual([]);
  });

  it("refuses a number that is not a pull request's, and a login GitHub would not issue", () => {
    expect(references("#0 @-sam @sam- @a--b @" + "a".repeat(40))).toEqual([]);
  });

  it("refuses the whole of an owner/repo#n whose repository is not a name, not half of it", () => {
    expect(references("see a/..#3")).toEqual([]);
  });
});

describe("remarkGitHubReferences", () => {
  it("links references in prose, headings and lists", () => {
    expect(linked("# About #12\n\n- by @sam\n- at a1b2c3d")).toEqual([
      ["#12", "issue:#12"],
      ["@sam", "user:sam"],
      ["a1b2c3d", "commit:a1b2c3d"],
    ]);
  });

  it("never links inside a code span, a fence, or a link already written", () => {
    expect(
      linked("`#12` and\n\n```\nfixes #13 at a1b2c3d\n```\n\n[see #14](https://example.com) #15"),
    ).toEqual([
      ["see #14", "https://example.com"],
      ["#15", "issue:#15"],
    ]);
  });

  it("keeps the words around a reference as they were", () => {
    const paragraph = transformed("before #1 after").children[0];
    expect(paragraph?.type === "paragraph" ? paragraph.children : null).toEqual([
      { type: "text", value: "before " },
      { type: "link", url: "issue:#1", children: [{ type: "text", value: "#1" }] },
      { type: "text", value: " after" },
    ]);
  });
});
