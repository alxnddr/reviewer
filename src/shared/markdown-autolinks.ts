import type { Parent, PhrasingContent, Root, Text } from "mdast";
import type { Plugin } from "unified";
import { GitHubRepo } from "./pull-request";

export type GitHubReference =
  | { kind: "issue"; repo: GitHubRepo | null; number: number }
  | { kind: "commit"; sha: string }
  | { kind: "user"; login: string };

export type GitHubReferenceMatch = {
  start: number;
  end: number;
  text: string;
  reference: GitHubReference;
};

const MAX_LOGIN_LENGTH = 39;

const REFERENCE =
  /(?<![\w/.@#-])(?:(?<owner>[A-Za-z0-9][\w-]*)\/(?<repo>[\w.-]+)#(?<xref>\d{1,9})|#(?<number>\d{1,9})|@(?<login>[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)|(?<sha>[0-9a-f]{7,40}))(?![\w/@#-])/gu;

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

const HEX_WORDS: ReadonlySet<string> = new Set([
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

const LEET: Readonly<Record<string, string>> = { "0": "o", "1": "li", "5": "s" };

function placeholderNumber(digits: string): boolean {
  const steps = [...digits].map(Number);
  return (
    steps.every((digit) => digit === steps[0]) ||
    steps.every((digit, index) => index === 0 || digit === (steps[index - 1] ?? -1) + 1)
  );
}

function spellsAt(text: string, at: number, word: string): boolean {
  return [...word].every((letter, index) => {
    const char = text[at + index];
    return char === letter || (char !== undefined && (LEET[char] ?? "").includes(letter));
  });
}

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

export function remarkGitHubReferences(
  href: (reference: GitHubReference) => string,
): Plugin<[], Root> {
  return () => (tree: Root) => {
    linkReferences(tree, href);
  };
}
