import type { Break, Image, Parent, PhrasingContent, Root, RootContent, Text } from "mdast";
import type { Plugin } from "unified";

// The raw HTML in a pull request's description, read as the prose it shows. GitHub's editor
// writes HTML into descriptions as a matter of course — a pasted screenshot is
// `<img width="800" alt="shot" src="https://github.com/user-attachments/…" />`, a template folds
// its logs into `<details><summary>Logs</summary>…</details>`, a line break is `<br>` — and this
// renderer draws no HTML (no `rehype-raw`, ever: `components/MermaidDiagram.tsx` is the one place
// markup derived from artifact text is inserted). Left alone, react-markdown prints each tag as
// its source. So for the description only (`Markdown`'s `descriptionHtml`), every raw HTML node
// the parser found becomes markdown nodes before anything renders:
//
//   - `<img>` is an image node — which `Markdown` draws as its alt text ("Image" without one),
//     linked to its address when main would open it (https), and never loads it.
//   - `<br>` is a hard break.
//   - `<script>` and `<style>` are dropped with everything inside them, which is code, not words.
//   - every other tag is dropped and its text kept, so `<summary>Logs</summary>` reads "Logs";
//     where the HTML stands as a block of its own, a block-level tag (`<details>`, `<summary>`,
//     `<p>`, `<div>`, a heading…) ends one paragraph and starts the next.
//   - comments are dropped (`descriptionMarkdown` has already cut the ones it found).
//   - `&amp;`, `&lt;`, `&gt;`, `&quot;`, `&#39;`, `&nbsp;` and numeric references are decoded; any
//     other named one stays as written.
//
// On the tree, not the text, because only the parser knows what is HTML: a `<img>` in a code span
// or a fence is code, sits in a `code` or `inlineCode` node, and stays exactly as written. A tag
// the parser split across nodes — inline HTML is one node per tag, with the text between them in
// text nodes of their own — is read in order across the siblings of one parent: a `<script>`
// opened in one node drops the text nodes after it until its `</script>`, or until the parent
// ends when it never closes. Nothing here produces HTML or an attribute other than an image's
// `alt` and address, so the rendered result is the same React text it was, with fewer `<`.

/** A tag whose content is dropped with it. */
const DROPPED_CONTENT = new Set(["script", "style"]);

/** Tags that end a paragraph when the HTML stands as a block of its own. */
const BLOCK_TAGS = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "dd",
  "details",
  "div",
  "dl",
  "dt",
  "figcaption",
  "figure",
  "footer",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hr",
  "li",
  "ol",
  "p",
  "pre",
  "section",
  "summary",
  "table",
  "td",
  "th",
  "tr",
  "ul",
]);

/** Parents whose children are blocks: an HTML node there is a block of its own. */
const FLOW_PARENTS = new Set(["root", "blockquote", "listItem", "footnoteDefinition"]);

/** One piece of an HTML node's source. */
type HtmlToken =
  | { kind: "text"; value: string }
  | { kind: "open"; name: string; attributes: string }
  | { kind: "close"; name: string };

/** A comment, a tag (its name and attribute text), a declaration or a processing instruction. */
const HTML_TOKEN =
  /<!--[\s\S]*?(?:-->|$)|<(?<closing>\/)?(?<name>[A-Za-z][A-Za-z0-9-]*)(?<attributes>(?:\s+[^\s"'>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*\/?>|<![^>]*>|<\?[\s\S]*?\?>/gu;

const ATTRIBUTE =
  /(?<key>[^\s"'>/=]+)(?:\s*=\s*(?:"(?<double>[^"]*)"|'(?<single>[^']*)'|(?<bare>[^\s"'=<>`]+)))?/gu;

function tokens(html: string): HtmlToken[] {
  const found: HtmlToken[] = [];
  let at = 0;
  for (const match of html.matchAll(HTML_TOKEN)) {
    if (match.index > at) {
      found.push({ kind: "text", value: html.slice(at, match.index) });
    }
    at = match.index + match[0].length;
    const name = match.groups?.["name"]?.toLowerCase();
    if (name !== undefined) {
      found.push(
        match.groups?.["closing"] === undefined
          ? { kind: "open", name, attributes: match.groups?.["attributes"] ?? "" }
          : { kind: "close", name },
      );
    }
  }
  if (at < html.length) {
    found.push({ kind: "text", value: html.slice(at) });
  }
  return found;
}

/** One attribute's value, decoded, or null when the tag does not carry it. */
function attribute(attributes: string, key: string): string | null {
  for (const match of attributes.matchAll(ATTRIBUTE)) {
    if (match.groups?.["key"]?.toLowerCase() === key) {
      const groups = match.groups;
      return decodeEntities(groups["double"] ?? groups["single"] ?? groups["bare"] ?? "");
    }
  }
  return null;
}

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

const ENTITY = /&(?:#(?<decimal>\d{1,7})|#[xX](?<hex>[0-9A-Fa-f]{1,6})|(?<named>[A-Za-z]+));/gu;

/** A numeric reference's character, or the reference as written when it names none. */
function codePoint(code: number, whole: string): string {
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
}

/** One character reference as its character, or as written when it is not one decoded here. */
function entity(whole: string, groups: Record<string, string | undefined> | undefined): string {
  const decimal = groups?.["decimal"];
  if (decimal !== undefined) {
    return codePoint(Number(decimal), whole);
  }
  const hex = groups?.["hex"];
  if (hex !== undefined) {
    return codePoint(Number.parseInt(hex, 16), whole);
  }
  const named = groups?.["named"];
  return (named === undefined ? undefined : NAMED_ENTITIES[named.toLowerCase()]) ?? whole;
}

function decodeEntities(text: string): string {
  let decoded = "";
  let at = 0;
  for (const match of text.matchAll(ENTITY)) {
    decoded += text.slice(at, match.index) + entity(match[0], match.groups);
    at = match.index + match[0].length;
  }
  return decoded + text.slice(at);
}

/** What one HTML node reads as: runs of phrasing content, a new run started at each block-level
 * tag. `dropping` is the open `<script>` or `<style>` whose content is being skipped, carried in
 * from the node before and out to the node after. */
type Reading = { runs: PhrasingContent[][]; dropping: string | null };

function read(html: string, dropping: string | null): Reading {
  const runs: PhrasingContent[][] = [[]];
  let skipping = dropping;
  const push = (node: PhrasingContent): void => {
    runs.at(-1)?.push(node);
  };
  for (const token of tokens(html)) {
    if (skipping !== null) {
      if (token.kind === "close" && token.name === skipping) {
        skipping = null;
      }
      continue;
    }
    switch (token.kind) {
      case "text":
        push({ type: "text", value: decodeEntities(token.value) } satisfies Text);
        break;
      case "open":
        if (DROPPED_CONTENT.has(token.name)) {
          skipping = token.name;
        } else if (token.name === "img") {
          push(imageOf(token.attributes));
        } else if (token.name === "br") {
          push({ type: "break" } satisfies Break);
        } else if (BLOCK_TAGS.has(token.name)) {
          runs.push([]);
        }
        break;
      case "close":
        if (BLOCK_TAGS.has(token.name)) {
          runs.push([]);
        }
        break;
    }
  }
  return { runs, dropping: skipping };
}

function imageOf(attributes: string): Image {
  const alt = attribute(attributes, "alt");
  return { type: "image", url: attribute(attributes, "src") ?? "", alt: alt === "" ? null : alt };
}

/** A run with its white space folded the way HTML folds it, or null when nothing is left. */
function tidy(run: readonly PhrasingContent[]): PhrasingContent[] | null {
  const folded = run.flatMap((node): PhrasingContent[] => {
    if (node.type !== "text") {
      return [node];
    }
    const value = node.value.replaceAll(/\s+/gu, " ");
    return value === "" ? [] : [{ type: "text", value }];
  });
  const first = folded[0];
  if (first?.type === "text") {
    first.value = first.value.trimStart();
  }
  const last = folded.at(-1);
  if (last?.type === "text") {
    last.value = last.value.trimEnd();
  }
  const kept = folded.filter((node) => node.type !== "text" || node.value !== "");
  return kept.length === 0 ? null : kept;
}

/** What replaces one HTML node: paragraphs where it stood as a block, phrasing inside a sentence —
 * where its runs join, a block-level tag there counting for a space. */
function replacement(reading: Reading, flow: boolean): RootContent[] {
  if (flow) {
    return reading.runs.flatMap((run): RootContent[] => {
      const children = tidy(run);
      return children === null ? [] : [{ type: "paragraph", children }];
    });
  }
  return reading.runs.flatMap((run, index): PhrasingContent[] =>
    index === 0 ? run : [{ type: "text", value: " " }, ...run],
  );
}

/** Replace every HTML node under `parent`, in order, carrying an open `<script>` or `<style>` from
 * one child to the next and dropping what it covers. Code nodes have no children and are never
 * HTML, so their text is never read. */
function rewrite(parent: Parent): void {
  const flow = FLOW_PARENTS.has(parent.type);
  let dropping: string | null = null;
  const children: RootContent[] = [];
  for (const child of parent.children) {
    if (child.type === "html") {
      const reading = read(child.value, dropping);
      dropping = reading.dropping;
      children.push(...replacement(reading, flow));
      continue;
    }
    if (dropping !== null) {
      continue;
    }
    if ("children" in child) {
      rewrite(child);
    }
    children.push(child);
  }
  parent.children = children;
}

/** The transform `Markdown` runs on a pull request's description (`descriptionHtml`). */
export function descriptionHtmlAsProse(tree: Root): void {
  rewrite(tree);
}

/** The remark plugin around it. */
export const remarkDescriptionHtml: Plugin<[], Root> = () => descriptionHtmlAsProse;
