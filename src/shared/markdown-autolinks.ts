import type { Parent, PhrasingContent, Root, Text } from "mdast";
import type { Plugin } from "unified";
import { GitHubRepo } from "./pull-request";

// GitHub's own shorthand in the review's prose, read as links: `#123`, `owner/repo#123`, a
// commit sha, `@login`. An agent reviewing a pull request writes "see #470" or "since a1b2c3d"
// the way a person writing on GitHub does, and on GitHub those are links; in the app they were
// plain words the reader had to retype into a browser.
//
// Opt-in per surface (`components/Markdown.tsx`'s `github` prop, the `diagrams` pattern), and
// only for a review that names its pull request, because the repository a bare `#123` belongs
// to comes from there. Never on `postable`: that text is what gets posted, GitHub autolinks it
// itself once it is there, and what is copied has to stay exactly what is posted
// (`shared/postable-comment.ts`). Never inside code — a code span or a fence quotes text, and
// `#define` or a sha in a log line is not a reference — and never inside a link someone already
// wrote. Both fall out of walking only `text` nodes outside links: the parser has already put
// code in nodes of its own.
//
// The matcher is pure and returns what each match *names*; the URL is the caller's to build,
// because every github.com URL in the renderer is built in one place (`lib/github-links.ts`).
//
// The rules, and what each one keeps out:
//
// - A reference starts at the beginning of the text or after a character that cannot be part
//   of a word, a path, an address or another reference (`[\w/.@#-]`), and ends before one that
//   could continue it. So `a@b.co`, `src/abc1234/x`, `#ff00aa`, a uuid's segments and an npm
//   scope like `@types/node` are not read as references.
// - A sha is 7 to 40 lowercase hex characters with at least one digit and one letter: `1234567`
//   is a number and `deadbeef` is a word, and neither is a commit anyone wrote down.
// - `owner/repo#n` must be a name GitHub would issue (`GitHubRepo`, the schema a pasted pull
//   request crosses); otherwise its `#n` part is not read either, rather than half of it.

/** What one match names. `repo` null on an issue is a bare `#123`: the review's own repository. */
export type GitHubReference =
  | { kind: "issue"; repo: GitHubRepo | null; number: number }
  | { kind: "commit"; sha: string }
  | { kind: "user"; login: string };

/** A reference with where it sits: the half-open `[start, end)` of `text` in the string. */
export type GitHubReferenceMatch = {
  start: number;
  end: number;
  text: string;
  reference: GitHubReference;
};

/** GitHub's own ceiling on a login. */
const MAX_LOGIN_LENGTH = 39;

const REFERENCE =
  /(?<![\w/.@#-])(?:(?<owner>[A-Za-z0-9][\w-]*)\/(?<repo>[\w.-]+)#(?<xref>\d{1,9})|#(?<number>\d{1,9})|@(?<login>[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)|(?<sha>[0-9a-f]{7,40}))(?![\w/@#-])/gu;

/** One regex match as the reference it names, or null when its parts are not names GitHub
 * would issue. */
function referenceOf(groups: Record<string, string | undefined>): GitHubReference | null {
  const { owner, repo, xref, number, login, sha } = groups;
  if (owner !== undefined && repo !== undefined && xref !== undefined) {
    const parsed = GitHubRepo.safeParse({ owner, repo });
    return parsed.success ? issue(parsed.data, xref) : null;
  }
  if (number !== undefined) {
    return issue(null, number);
  }
  if (login !== undefined) {
    return login.length <= MAX_LOGIN_LENGTH && !login.includes("--")
      ? { kind: "user", login }
      : null;
  }
  if (sha !== undefined) {
    return /\d/u.test(sha) && /[a-f]/u.test(sha) ? { kind: "commit", sha } : null;
  }
  return null;
}

function issue(repo: GitHubRepo | null, digits: string): GitHubReference | null {
  const value = Number(digits);
  return value >= 1 ? { kind: "issue", repo, number: value } : null;
}

/** Every reference in a run of plain text, in order. */
export function findGitHubReferences(text: string): GitHubReferenceMatch[] {
  const found: GitHubReferenceMatch[] = [];
  for (const match of text.matchAll(REFERENCE)) {
    const reference = match.groups === undefined ? null : referenceOf(match.groups);
    if (reference !== null) {
      found.push({
        start: match.index,
        end: match.index + match[0].length,
        text: match[0],
        reference,
      });
    }
  }
  return found;
}

/** Nodes whose text is not prose to link: code quotes, a link already is one, raw html and
 * images are not read as words. */
const SKIPPED = new Set([
  "code",
  "inlineCode",
  "link",
  "linkReference",
  "definition",
  "html",
  "image",
  "imageReference",
]);

/** A text node split into text and links around its references; the node itself when it holds
 * none. */
function splitText(node: Text, href: (reference: GitHubReference) => string): PhrasingContent[] {
  const matches = findGitHubReferences(node.value);
  if (matches.length === 0) {
    return [node];
  }
  const parts: PhrasingContent[] = [];
  let at = 0;
  for (const match of matches) {
    if (match.start > at) {
      parts.push({ type: "text", value: node.value.slice(at, match.start) });
    }
    parts.push({
      type: "link",
      url: href(match.reference),
      children: [{ type: "text", value: match.text }],
    });
    at = match.end;
  }
  if (at < node.value.length) {
    parts.push({ type: "text", value: node.value.slice(at) });
  }
  return parts;
}

/** Walk `parent`, replacing each text child by its split. A text node only ever sits among
 * phrasing content, and a split is phrasing content, so the parent holds the kinds of node it
 * already admitted. The index steps past what was inserted, so a link just made is never
 * walked into. */
function linkReferences(parent: Parent, href: (reference: GitHubReference) => string): void {
  let index = 0;
  while (index < parent.children.length) {
    const child = parent.children[index];
    if (child === undefined) {
      return;
    }
    if (child.type === "text") {
      const parts = splitText(child, href);
      parent.children.splice(index, 1, ...parts);
      index += parts.length;
      continue;
    }
    if ("children" in child && !SKIPPED.has(child.type)) {
      linkReferences(child, href);
    }
    index += 1;
  }
}

/** The remark transform: each reference in the prose becomes a link to `href(reference)`. */
export function remarkGitHubReferences(
  href: (reference: GitHubReference) => string,
): Plugin<[], Root> {
  return () => (tree: Root) => {
    linkReferences(tree, href);
  };
}
