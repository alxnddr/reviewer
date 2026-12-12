import type { Parent, PhrasingContent, Root, Text } from "mdast";
import type { Plugin } from "unified";
import { GitHubRepo } from "./pull-request";

// GitHub's own shorthand in the review's prose, read as links: `#123`, `owner/repo#123`, a
// commit sha, `@login`. An agent reviewing a pull request writes "see #470" or "since a1b2c3d"
// the way a person writing on GitHub does, and on GitHub those are links; in the app they were
// plain words the reader had to retype into a browser.
//
// Opt-in per surface (`components/Markdown.tsx`'s `github` prop, read on either prose tier), and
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
// - And it is not a word wearing digits (`hexWord`), the two ways prose makes one:
//   - an English word of hex letters with a placeholder number on one side — one digit, a digit
//     repeated, or digits counting up by one: `cafe123`, `add1234`, `1234abc`, `decade1`,
//     `abc0000`.
//   - leetspeak: every digit a 0, 1 or 5, and the whole reads as words once 0 is o, 1 is l or i
//     and 5 is s: `face0ff`, `fee1dead`, `deadbee5`, `5ca1ab1e`.
//   The cost is the real shas that happen to take one of those shapes: about 1 in 90,000 random
//   7-character ones (22 of 1.9 million, measured), fewer the longer the sha. The list
//   (`HEX_WORDS`) is short and the numbers beside a word are a handful of runs for that reason.
//   What is left is accepted and not guessed at: a word with a number that is not a placeholder
//   (`bed2024`), a word not in the list, a word spelled some other way. Nothing short of asking
//   GitHub whether the commit exists can tell those from a sha, and the reference is only a link:
//   the worst it does is open GitHub's 404.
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
    return /\d/u.test(sha) && /[a-f]/u.test(sha) && !hexWord(sha) ? { kind: "commit", sha } : null;
  }
  return null;
}

/** English words prose spells with hex letters, plus the ones leetspeak reaches with o, l, i and
 * s, and `abc`, the placeholder a document writes for a sha. Lowercase. A word added here stops
 * being read as a commit with a number on it, and costs the real shas that spell it — which is why
 * the list is short and the numbers it accepts beside a word are shorter still. */
const HEX_WORDS: ReadonlySet<string> = new Set([
  // a-f only
  "abc",
  "ace",
  "aced",
  "add",
  "added",
  "babe",
  "bad",
  "bead",
  "bed",
  "bee",
  "beef",
  "cab",
  "cafe",
  "dab",
  "dad",
  "dead",
  "deaf",
  "decade",
  "decaf",
  "deed",
  "deface",
  "defaced",
  "ebb",
  "efface",
  "face",
  "faced",
  "facade",
  "fad",
  "fade",
  "faded",
  "fed",
  "fee",
  "feed",
  // with o, l, i or s, which only leetspeak spells in a sha
  "all",
  "ball",
  "bees",
  "bell",
  "bid",
  "bold",
  "boldface",
  "boss",
  "call",
  "cell",
  "code",
  "coded",
  "coffee",
  "cold",
  "cool",
  "dial",
  "dice",
  "disable",
  "disabled",
  "do",
  "else",
  "fail",
  "fall",
  "false",
  "feel",
  "fell",
  "file",
  "fill",
  "flee",
  "fold",
  "food",
  "fool",
  "idle",
  "ill",
  "lab",
  "lead",
  "leaf",
  "led",
  "lid",
  "load",
  "loaf",
  "lose",
  "loss",
  "odd",
  "of",
  "off",
  "oil",
  "old",
  "safe",
  "sale",
  "scalable",
  "scale",
  "sea",
  "seal",
  "seed",
  "sell",
  "side",
  "solid",
]);

/** The letters each leetspeak digit stands for. */
const LEET: Readonly<Record<string, string>> = { "0": "o", "1": "li", "5": "s" };

/** Whether `digits` is a number someone types as a placeholder: one digit, one digit repeated, or
 * digits counting up by one (`123`, `0123`, `4567`). */
function placeholderNumber(digits: string): boolean {
  const steps = [...digits].map(Number);
  return (
    steps.every((digit) => digit === steps[0]) ||
    steps.every((digit, index) => index === 0 || digit === (steps[index - 1] ?? -1) + 1)
  );
}

/** Whether `word` can be read at `at` in `text`, a leetspeak digit standing for its letters. */
function spellsAt(text: string, at: number, word: string): boolean {
  return [...word].every((letter, index) => {
    const char = text[at + index];
    return char === letter || (char !== undefined && (LEET[char] ?? "").includes(letter));
  });
}

/** Whether all of `text` reads as words from `HEX_WORDS`, end to end. */
function readsAsWords(text: string): boolean {
  const reached = [true, ...Array.from({ length: text.length }, () => false)];
  for (let at = 0; at < text.length; at += 1) {
    if (reached[at] === true) {
      for (const word of HEX_WORDS) {
        if (at + word.length <= text.length && spellsAt(text, at, word)) {
          reached[at + word.length] = true;
        }
      }
    }
  }
  return reached[text.length] === true;
}

/** Whether a sha-shaped run is a word wearing digits rather than a commit (the header's rule). */
function hexWord(candidate: string): boolean {
  const split = /^(?:(?<before>[a-f]+)(?<after>\d+)|(?<digits>\d+)(?<letters>[a-f]+))$/u.exec(
    candidate,
  )?.groups;
  const letters = split?.["before"] ?? split?.["letters"];
  const digits = split?.["after"] ?? split?.["digits"];
  if (letters !== undefined && digits !== undefined && HEX_WORDS.has(letters)) {
    return placeholderNumber(digits);
  }
  return /^[a-f015]+$/u.test(candidate) && readsAsWords(candidate);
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
