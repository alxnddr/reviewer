// The app's prose is **CommonMark + GFM, parsed by remark**, read in two tiers. Markdown is a
// solved problem with a spec and a maintained implementation; a bespoke grammar only drifts
// from what an author actually types, and every gap in it (a table, a nested list, a hard
// break) reads to them as a bug in this app.
//
// The two tiers, and which prose is in each:
//
//   - The **comment tier** — a comment's `body`, its `evidence` and its `postable` — is plain
//     CommonMark + GFM, this module's `MARKDOWN_PLUGINS` and nothing else. It stays plain on
//     purpose: `postable` is posted to GitHub, which renders markdown and not this app's tags,
//     and is rewritten by byte offset on the way (`shared/postable-comment.ts`); `evidence` is
//     verbatim tool output, where a `<T>` is a type parameter, not a tag; and a comment is read
//     beside the code, where a figure that unfolds has stopped being a comment.
//   - The **document tier** — the overview `body` and a layer `description` — is the same
//     grammar plus the component tags in `shared/document-components.ts`, parsed by
//     `shared/document.ts`'s `DOCUMENT_PLUGINS`. It is the prose a reader reads *as a
//     document*, and the only place the artifact's author may ask the app to draw something.
//
// Each tier is parsed one way everywhere: the gate (`tools/review-validator.ts`) and the
// renderer (`components/Markdown.tsx`'s `tier`) take their plugin list from here or from
// `shared/document.ts`, never a list of their own, so a field cannot pass the gate in one
// grammar and render in another.
//
// What is left here is the part no library can know: the plugin set the app reads prose
// with, and the app's own reading of a *reference*, which is the one thing this markdown
// means beyond markdown — in both tiers: a schemeless link path names a file in the diff, and
// resolves to a chip that navigates there. A reference may also name a line
// (`path:12`, `path:12-20`, `path:12-20@deletions`), which is what lets a finding about a
// path through the code — a value produced here, misused there — name both ends instead of
// landing the reader on a file header to scroll from. The same spelling is the one location
// attribute every component tag takes (`TagLocation`).

import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified, type Plugin, type PluggableList, type Processor } from "unified";
import { visit } from "unist-util-visit";
import { toString } from "mdast-util-to-string";
import type { Definition, Link, Nodes, Root } from "mdast";
import type { AnchorSpan, ReviewLayerRange, ReviewSide } from "./review";

/** The two tiers the header describes, named for the surfaces that choose one. */
export type ProseTier = "comment" | "document";

/** The comment tier's grammar, and the base of the document tier's: CommonMark plus GFM —
 * tables, task lists, strikethrough, autolinks. One list, so `Markdown` (which parses inside
 * react-markdown) and the tree-walking callers below parse the same language; a plugin added
 * here reaches the renderer, the gate, the sidebar preview, and the document tier together. */
export const MARKDOWN_PLUGINS: PluggableList = [remarkGfm];

const processor = unified().use(remarkParse).use(MARKDOWN_PLUGINS);

/** The block constructs a one-line inline value reads none of: everything that would make the
 * line a heading, a list, a quote, a fence, an indented block, a rule, raw HTML block, a link or
 * footnote definition, or a table. Switched off in the tokenizer, the way `shared/document.ts`
 * switches off what MDX does, so a `# ` or a `- ` opening the line is the characters typed. */
const BLOCK_CONSTRUCTS = [
  "blockQuote",
  "codeFenced",
  "codeIndented",
  "definition",
  "gfmFootnoteDefinition",
  "headingAtx",
  "htmlFlow",
  "list",
  "setextUnderline",
  "table",
  "thematicBreak",
];

function remarkInlineOnly(this: Processor): void {
  (this.data().micromarkExtensions ??= []).push({ disable: { null: BLOCK_CONSTRUCTS } });
}

/** The comment tier restricted to inline: `MARKDOWN_PLUGINS` with the block constructs off, so a
 * text is one paragraph of code spans, emphasis and words. The overview's `about` and `because`
 * are read with it (`ReviewOverview`): one line each, drawn on the Summary inside other blocks,
 * where a heading or a list would break the page's head rather than say anything. A link is
 * still tokenized, and its renderer draws it as its words (`components/Markdown.tsx`'s
 * `InlineProse`), because the keys promise no reference for the gate to check. */
export const INLINE_MARKDOWN_PLUGINS: PluggableList = [...MARKDOWN_PLUGINS, remarkInlineOnly];

/** Comment-tier prose → mdast, for the callers that walk the tree instead of rendering it: the
 * gate's dead-reference rule and the sidebar's flattened preview. Pure and I/O-free, so the CLI
 * shares it with the app. Document-tier prose is parsed by `shared/document.ts`'s
 * `parseDocument`, which can fail where this cannot. */
export function parseMarkdown(text: string): Root {
  return processor.parse(text);
}

/** Does this link leave the app? A URL with a scheme is the web (or something the main
 * process will refuse to open); anything else is a path, which this app reads as a
 * reference to a file in the diff. Bare `www.` autolinks are GFM's, and remark hands
 * them over with the scheme already filled in. */
export function isExternalUrl(url: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/iu.test(url) || url.startsWith("//");
}

/** The line half of a reference, when its author named one. The `path:start-end` spelling
 * is the one `commentToPrompt` already emits (`lib/review-export.ts`), chosen there because
 * an editor, a shell and an agent all read it as a place in a file — so a location is
 * written the way it is read, in both directions, rather than in two spellings a line
 * apart. `additions` is the default side exactly as it is wherever else the app omits one;
 * only a reference to the pre-change lines has to say `@deletions`. */
export type ReferenceSpan = { side: ReviewSide; startLine: number; endLine: number };

/** A reference: a link whose target is a path, so it names a file rather than the web —
 * and, with a suffix, one range inside that file. `span: null` is the whole file, which is
 * what every reference was before the suffix existed. `url` is the target as its author wrote
 * it, suffix and all (`src/a.ts:12-14@deletions`): a report that refuses a reference quotes
 * what is to be fixed, and `path` alone would quote a link the author never wrote. */
export type FileReference = {
  label: string;
  url: string;
  path: string;
  span: ReferenceSpan | null;
};

/** What the app reads a link target as. Three answers, because a link can fail in a way
 * that is neither the web nor a file: `malformed` is a schemeless target that reached for
 * the line grammar and missed (`src/app.ts:abc`, `src/app.ts:20-10`, `src/app.ts:0`).
 *
 * Kept apart from a path reference rather than folded into one, even though reading `:abc`
 * as part of the filename would "work": the two are fixed differently — one names a file
 * that is not in this diff, the other is a typo in a form — and the gate can only say which
 * if the parse does. */
export type LinkTarget =
  | { kind: "external" }
  | { kind: "reference"; path: string; span: ReferenceSpan | null }
  | { kind: "malformed" };

const LINE_SPEC = /^(?<start>\d+)(?:-(?<end>\d+))?(?:@(?<side>additions|deletions))?$/u;

/** The suffix as a span, or null when it is not one. Every rule the anchor schema enforces
 * on a line range is enforced here too — positive, ascending, and a real integer — because
 * this range is placed by the same `resolveAnchor` an authored anchor is, and a range it
 * could never place is a typo to report rather than a placement to attempt. */
function readLineSpec(spec: string): ReferenceSpan | null {
  const match = LINE_SPEC.exec(spec)?.groups;
  if (match === undefined) {
    return null;
  }
  const startLine = Number(match["start"]);
  const endLine = match["end"] === undefined ? startLine : Number(match["end"]);
  const side: ReviewSide = match["side"] === "deletions" ? "deletions" : "additions";
  return startLine >= 1 && endLine >= startLine && Number.isSafeInteger(endLine)
    ? { side, startLine, endLine }
    : null;
}

/** How this app reads one link target — the single reading the renderer's chip and the
 * gate's dead-reference rule both go through, so a link that fails the gate is a link the
 * app would have drawn dead.
 *
 * The span parse runs **before** the scheme test, and that order is the whole of why a
 * top-level file works: `index.ts:12` matches `isExternalUrl`'s scheme pattern (`index.ts`
 * is a legal scheme name), so testing for the web first would read a line reference at the
 * repo root as a URL — and react-markdown's `defaultUrlTransform` would then blank the href
 * for being an unknown protocol. A reference is recognised by its *suffix*, and only what
 * is left of the target is asked whether it leaves the app (`http://host/p:12` is still a
 * URL). Past that the reading is unchanged: a scheme is the web, and a schemeless target
 * with no colon at all is a path. */
export function readLinkTarget(url: string): LinkTarget {
  // The *first* colon is the suffix marker. That is what makes `src/app.ts:abc` diagnosable
  // rather than a filename nobody wrote, and what keeps `http://host/p:12` the web. Its cost:
  // a path holding a `:` (legal in git, which leaves it unquoted under `core.quotepath=false`)
  // cannot be named from prose. A review folder's front matter can name one, because it reads
  // with `readPlace` below, which has no URL to tell apart.
  const colon = url.indexOf(":");
  if (colon === -1) {
    return isExternalUrl(url) ? { kind: "external" } : { kind: "reference", path: url, span: null };
  }
  const path = url.slice(0, colon);
  const span = readLineSpec(url.slice(colon + 1));
  if (span !== null && path !== "" && !isExternalUrl(path)) {
    return { kind: "reference", path, span };
  }
  // A bad suffix behind a real scheme is still the web (`mailto:a@b.co`), and the app has
  // never read those; only a schemeless target is this app's to diagnose.
  return isExternalUrl(url) ? { kind: "external" } : { kind: "malformed" };
}

/** A place with lines, as a review folder writes one: a finding's `at:`, a range item's place. */
export type Place = { file: string; span: ReferenceSpan };

/** One item of a layer's `ranges`: a place, or a whole file (`span: null`, draft sugar that
 * `rvw emit` expands), and the note after ` | `, or null when the item has none. */
export type RangeItem = { file: string; span: ReferenceSpan | null; note: string | null };

/** What sits between a range item's place and its note. */
const NOTE_SEPARATOR = " | ";

/** A place read from its **last** colon: everything before it is the file, everything after it
 * the line spec `readLinkTarget` reads. Not the first colon, as prose reads, because here the
 * file is any string the artifact schema allows, which includes `:` (`dir/a:b.ts:12` is the file
 * `dir/a:b.ts`), and there is no URL to tell apart. A line spec holds no colon, so the last one is
 * always the spec's. Null when the text does not end in a line spec or names no file. */
export function readPlace(text: string): Place | null {
  return placeEndingAt(text, text.length);
}

/** Whether a code point can stand in a line spec: a digit, `-`, `@`, or a lowercase ASCII
 * letter (`additions`, `deletions`). A superset is enough: `readLineSpec` decides. */
function inLineSpec(code: number): boolean {
  return (
    (code >= 0x30 && code <= 0x39) ||
    code === 0x2d ||
    code === 0x40 ||
    (code >= 0x61 && code <= 0x7a)
  );
}

/** `readPlace` of `text.slice(0, end)`, without the slice. The last colon is found by walking back
 * over the characters a line spec can hold, not by `lastIndexOf`: a spec holds no colon, so if the
 * walk stops on anything but a colon the text is no place, and the walk never passes a space.
 * That keeps `readRangeItem` linear: it asks at every ` | `, and each walk covers only the text
 * since the last one, where `lastIndexOf` rescanned the whole prefix each time (a million
 * characters of ` | ` took 4.7 s). */
function placeEndingAt(text: string, end: number): Place | null {
  let start = end;
  while (start > 0 && inLineSpec(text.codePointAt(start - 1) ?? 0)) {
    start -= 1;
  }
  const colon = start - 1;
  if (colon <= 0 || text[colon] !== ":") {
    return null;
  }
  const span = readLineSpec(text.slice(start, end));
  return span === null ? null : { file: text.slice(0, colon), span };
}

/** A whole-file item that reached for lines and missed (`a.ts:12-x`, `a.ts:0`): a colon, then a
 * digit, in the last path segment. Refused rather than read as a file of that name, for the
 * reason `readLinkTarget` has `malformed`: the fix is a typo, not a missing file. The segment is
 * cut out first: `/:\d[^/]*$/` over the whole path scans from every `:<digit>` to the next `/`,
 * and 200,000 characters of `:1` before a `/` took 13 s. */
const MISSED_LINES = /:\d/u;

function missedLines(file: string): boolean {
  return MISSED_LINES.test(file.slice(file.lastIndexOf("/") + 1));
}

/** One range item, or null when it is neither a place nor a file.
 *
 * The place is found first: the leftmost ` | ` whose text before it is a place, else the whole
 * item. So a note may hold ` | ` and places of its own (`a.ts:1-2 | see b.ts:3-4` is `a.ts` with
 * a note), and a path may hold ` | ` when the item names lines. Only a whole-file item is split at
 * the first ` | ` with no place before it, so a path holding ` | ` must be written with lines.
 *
 * One reading is left ambiguous on purpose: a path that itself holds `:<lines> | ` (`a:1 | b.ts`)
 * reads as the shorter path with a note. Telling it apart would need quoting in the item, and git
 * paths shaped like that are not worth a second spelling for every author. */
export function readRangeItem(item: string): RangeItem | null {
  for (
    let cut = item.indexOf(NOTE_SEPARATOR);
    cut !== -1;
    cut = item.indexOf(NOTE_SEPARATOR, cut + 1)
  ) {
    const place = placeEndingAt(item, cut);
    if (place !== null) {
      return { ...place, note: item.slice(cut + NOTE_SEPARATOR.length) };
    }
  }
  const place = readPlace(item);
  if (place !== null) {
    return { ...place, note: null };
  }
  const cut = item.indexOf(NOTE_SEPARATOR);
  const file = cut === -1 ? item : item.slice(0, cut);
  if (file === "" || missedLines(file)) {
    return null;
  }
  return { file, span: null, note: cut === -1 ? null : item.slice(cut + NOTE_SEPARATOR.length) };
}

/** An anchor spelled as a place: `path:12`, `path:12-14`, `@deletions` for the old side. The one
 * writer of the spelling `readPlace`, `readLinkTarget` and every location attribute read, so what
 * a tool prints is what the readers take: the gate's hints (`tools/review-validator.ts`) and a
 * review folder's front matter (`shared/review-files/`). */
export function placeSpelling(anchor: AnchorSpan): string {
  const lines =
    anchor.startLine === anchor.endLine
      ? `${anchor.startLine}`
      : `${anchor.startLine}-${anchor.endLine}`;
  return `${anchor.file}:${lines}${anchor.side === "deletions" ? "@deletions" : ""}`;
}

/** A layer range spelled as a range item: its place, then ` | ` and its note when it has one. */
export function rangeItemSpelling(range: ReviewLayerRange): string {
  const place = placeSpelling(range);
  return range.note === undefined ? place : `${place}${NOTE_SEPARATOR}${range.note}`;
}

/** Why a link that meant to be a reference is not one:
 *
 * - `suffix` — the target reached for the line grammar and missed (`src/app.ts:abc`).
 * - `definition` — a reference-style definition (`[r]: src/app.ts:12`) whose target is a
 *   path. Only an inline `[label](path)` is a reference this app reads: the gate checks
 *   inline links, and the postable rewrite replaces them by their offsets, so a path behind
 *   `[label][r]`, `[label][]` or a bare `[label]` would slip past both and be posted as a
 *   repo-relative link that breaks on the code host. Refusing the form is cheaper than
 *   teaching two more walkers to resolve identifiers, and the fix — write it inline — is one
 *   an author makes in seconds.
 *
 * A closed pair, so the gate's sentence for each is a compile-time obligation. */
export type MalformedForm = "suffix" | "definition";

/** A link that meant to be a reference and is not one yet — reported with the target as
 * written, since the thing to fix is the text inside the parentheses (or after the colon,
 * for a definition). */
export type MalformedReference = { label: string; url: string; why: MalformedForm };

/** Every link and link definition in a body, in document order, with the one reading of its
 * target — the walk both callers below go through, so the gate's references and the ones the
 * postable text rewrites are the same links read the same way. */
function visitTargets(
  tree: Root,
  onTarget: (node: Link | Definition, target: LinkTarget) => void,
): void {
  visit(tree, ["link", "definition"], (node) => {
    if (node.type === "link" || node.type === "definition") {
      onTarget(node, readLinkTarget(node.url));
    }
  });
}

/** Every reference in a body, in document order, and every link that tried to be one and
 * missed — what `rvw check` walks to enforce that a reference names a file present in the
 * diff, and a line present in that file, since one that does not renders inert in the app.
 * External links are not references and are left alone, and so is a definition of one. One
 * walk for both answers: they are two outcomes of the same reading, and a caller that
 * reported only the first would pass a draft whose chips are dead. */
export function proseReferences(text: string): ProseReferences {
  return treeReferences(parseMarkdown(text));
}

/** What `proseReferences` answers: the references, and the links that missed being one. */
export type ProseReferences = { references: FileReference[]; malformed: MalformedReference[] };

/** `proseReferences` over a tree already parsed — the document tier's, which only
 * `shared/document.ts` can build, and whose references sit inside tags as well as between
 * them. The reading of each link is the same in both tiers. */
export function treeReferences(tree: Root): ProseReferences {
  const references: FileReference[] = [];
  const malformed: MalformedReference[] = [];
  visitTargets(tree, (node, target) => {
    if (node.type === "definition") {
      // A path behind a definition, readable or not, is refused as a form (`MalformedForm`).
      if (target.kind !== "external") {
        malformed.push({ label: node.label ?? node.identifier, url: node.url, why: "definition" });
      }
    } else if (target.kind === "reference") {
      references.push({
        label: toString(node),
        url: node.url,
        path: target.path,
        span: target.span,
      });
    } else if (target.kind === "malformed") {
      malformed.push({ label: toString(node), url: node.url, why: "suffix" });
    }
  });
  return { references, malformed };
}

/** A reference together with where its link sits in the source: the half-open
 * `[start, end)` of the whole `[label](target)`, and the label as its author wrote it —
 * markup included, so `` [`retry()`](src/a.ts:12) `` keeps its code span when the link
 * around it is rewritten. `title` is the link's optional `"title"`, null when it has none. */
export type PlacedReference = FileReference & {
  start: number;
  end: number;
  labelSource: string;
  title: string | null;
};

/** Every reference in a body with its place in the source, for a caller that rewrites the
 * text rather than reading it — the postable comment, whose repo-relative links would break
 * once posted (`shared/postable-comment.ts`). Offsets rather than a re-serialized tree: the
 * rewrite has to leave every other byte the author wrote alone, and remark-stringify would
 * re-spell the whole document (list markers, emphasis, escapes) on the way back out.
 *
 * Positions come from the parse, so a link-shaped run inside a code span or a fence is never
 * here — it was never a link. Malformed targets and reference-style definitions are left
 * out: there is no location to rewrite them to, and the gate has already refused both in an
 * authored draft. */
export function placedReferences(text: string): PlacedReference[] {
  const placed: PlacedReference[] = [];
  visitTargets(parseMarkdown(text), (node, target) => {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    // A definition is never placed: the form is refused (`MalformedForm`), so there is no
    // second spelling of a reference for the rewrite to know about.
    if (
      node.type !== "link" ||
      target.kind !== "reference" ||
      start === undefined ||
      end === undefined
    ) {
      return;
    }
    const first = node.children.at(0)?.position?.start.offset;
    const last = node.children.at(-1)?.position?.end.offset;
    placed.push({
      label: toString(node),
      url: node.url,
      path: target.path,
      span: target.span,
      start,
      end,
      labelSource: first === undefined || last === undefined ? "" : text.slice(first, last),
      title: node.title ?? null,
    });
  });
  return placed;
}

/** Promote a `` `code` `` span that names a file in the diff to a real link, so the one
 * rule "a path is a reference" is decided once, in the tree, and every renderer just
 * draws links. Prose names files both ways — `` `src/app.ts` `` in a sentence and
 * `[the entry point](src/app.ts)` — and only the author's phrasing differs.
 *
 * A transform rather than a check in the renderer: the span *becomes* a link before
 * anything looks at it, which is also why an inline code span that names nothing keeps
 * its own meaning untouched.
 *
 * The line suffix comes along for the ride — `` `src/app.ts:12` `` promotes exactly as
 * `[label](src/app.ts:12)` does — because `path:12` is the form the fix prompt hands an
 * agent, so it is the form an author pastes back into prose. Only a span whose *path* is in
 * the diff is promoted, so a quoted tool line (`Error: nope`, `a.ts:12:5: warning`) is left
 * as the code it is. */
export function remarkFileReferences(files: ReadonlySet<string>): Plugin<[], Root> {
  return () => (tree: Root) => {
    visit(tree, "inlineCode", (node, index, parent) => {
      const target = readLinkTarget(node.value);
      if (
        parent === undefined ||
        index === undefined ||
        target.kind !== "reference" ||
        !files.has(target.path)
      ) {
        return;
      }
      parent.children[index] = {
        type: "link",
        url: node.value,
        children: [{ type: "text", value: node.value }],
      };
    });
  };
}

/** A run of flattened prose: the words, and whether they were written as code. */
export type PlainRun = { code: boolean; text: string };

/** Block containers whose children are read as separate lines rather than run together. */
const LINE_SEPARATED = new Set(["blockquote", "list", "listItem", "table", "tableRow"]);

/** Markdown flattened to the words it renders: every marker dropped (`**[BUG]**` becomes
 * `[BUG]`), blocks separated by a blank line. This is what a one-line preview shows —
 * markup that is quiet on a card is loud in a 14px rail row, where a body opening
 * `**[BUG]**` reads as punctuation before it reads as a word.
 *
 * Code keeps its flag rather than its backticks: a caller sets those runs mono, which is
 * most of what makes a preview recognisable as the comment it stands for, and costs the
 * line no characters. Runs rather than a string for exactly that reason — `toString`
 * already covers the case where the split does not matter.
 *
 * Flattening the parsed tree, not the source text, is what keeps a preview from ever
 * disagreeing with the card about what a body says. */
export function flattenMarkdown(text: string): PlainRun[] {
  const runs: PlainRun[] = [];

  // Adjacent same-kind runs merge, so a separator lands inside a run rather than
  // fragmenting the line into pieces the caller would have to stitch back together.
  const push = (code: boolean, value: string): void => {
    const last = runs.at(-1);
    if (last !== undefined && last.code === code) {
      last.text += value;
    } else if (value !== "") {
      runs.push({ code, text: value });
    }
  };

  const collect = (node: Nodes): void => {
    switch (node.type) {
      case "text":
      case "html":
        push(false, node.value);
        return;
      case "inlineCode":
      case "code":
        push(true, node.value);
        return;
      // An image reads as its alt text, which is the only part of it that is words.
      case "image":
        push(false, node.alt ?? "");
        return;
      case "break":
        push(false, " ");
        return;
      // Pure structure: no words to contribute.
      case "thematicBreak":
        return;
      default: {
        if (!("children" in node)) {
          return;
        }
        const separator = LINE_SEPARATED.has(node.type) ? "\n" : "";
        for (const [index, child] of node.children.entries()) {
          if (index > 0) {
            push(false, separator);
          }
          collect(child);
        }
      }
    }
  };

  for (const [index, block] of parseMarkdown(text).children.entries()) {
    if (index > 0) {
      push(false, "\n\n");
    }
    collect(block);
  }

  // A block that carried no words (an empty fence, a rule) leaves its separator behind;
  // drop it so a flattened body never ends in blank lines a hint would render as rows.
  const last = runs.at(-1);
  if (last !== undefined && !last.code) {
    last.text = last.text.replace(/\s+$/u, "");
    if (last.text === "") {
      runs.pop();
    }
  }

  return runs;
}

/** The claim a comment's body opens with — its first block, flattened to the words it renders
 * (`flattenMarkdown`, the rail's own reading, so a `<Finding>` card, the rail row and `rvw show`
 * cannot disagree about what a body says), up to the first line break. The authoring skill asks every body to open
 * with a bold claim on a line of its own, and that line is the one a card in the prose has room
 * for; a body that opens with a paragraph shows that paragraph's first line, which the card
 * clamps. Code runs keep their flag, so the card sets them mono as the rail does. */
export function findingClaim(body: string): PlainRun[] {
  const claim: PlainRun[] = [];
  for (const run of flattenMarkdown(body)) {
    const cut = run.text.indexOf("\n");
    // Only the cut is trimmed: a run that ends in a space before a code run is the sentence's
    // own spacing ("uses `foo`"), and trimming every run would glue the words together.
    const text = cut === -1 ? run.text : run.text.slice(0, cut).trimEnd();
    if (text !== "") {
      claim.push({ code: run.code, text });
    }
    if (cut !== -1) {
      break;
    }
  }
  return claim;
}
