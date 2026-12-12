import * as z from "zod";
import remarkParse from "remark-parse";
import { unified, type PluggableList, type Processor } from "unified";
import { visit } from "unist-util-visit";
import { mdxJsx } from "micromark-extension-mdx-jsx";
import {
  mdxJsxFromMarkdown,
  type MdxJsxFlowElement,
  type MdxJsxTextElement,
} from "mdast-util-mdx-jsx";
import type { Paragraph, PhrasingContent, Root, RootContent } from "mdast";
import { MARKDOWN_PLUGINS } from "./markdown";
import { errorMessage } from "./errors";
import { DOCUMENT_TAGS, isTagName, type RawTag, type TagPlacement } from "./document-components";

// The **document tier** of the artifact's prose: the overview body and a layer description.
// `shared/markdown.ts` states the two tiers; this module is the second one's grammar —
// CommonMark + GFM exactly as the comment tier reads it, plus PascalCase JSX-style tags out of
// the catalog (`shared/document-components.ts`), which the app draws in its own style.
//
// The syntax is MDX's JSX and nothing else of MDX: `micromark-extension-mdx-jsx` for the
// tokens, `mdast-util-mdx-jsx` for the tree, on the same remark pipeline the comment tier
// uses. What was deliberately left out, and why:
//
//   - **No expressions, no acorn.** `mdx-expression` would make `{…}` in prose an evaluated
//     JavaScript expression; nothing in an artifact is ever evaluated. Without acorn the JSX
//     tokenizer still *recognises* an `{…}` attribute value or spread (by brace balance) and
//     the catalog refuses it (`readTag`), so an author who wrote one is told so instead of
//     having it read as text. Braces in running prose stay text.
//   - **No indented code.** As in MDX, four leading spaces do not open a code block here,
//     because a tag's children are naturally indented and would otherwise silently become a
//     `<pre>`. A fence is the one way to write code in this tier — which is also the only way
//     to write *code-bodied* figures (a diagram's source), since `A <--> D` inside a tag is a
//     JSX parse error and inside a fence is text.
//   - **No HTML and no `<url>` autolinks.** Also as in MDX: in this tier `<` opens a tag, so
//     `<br>` or `<https://…>` is a parse error the gate locates rather than markup the
//     renderer would have dropped. The gate's hint says how to write each instead. GFM's bare
//     `https://…` autolinks are untouched.
//
// A parse can **fail**, which the comment tier cannot: an unclosed tag or a stray `<` throws in
// the tokenizer. `parseDocument` turns that into a located failure and never throws; the gate
// refuses the artifact on it (`tools/review-validator.ts`), and the renderer — reading an
// artifact it did not gate, maybe from an older or a hand-edited source — draws the field as
// plain CommonMark, exactly as it did before tags existed. Gate and renderer read through
// `DOCUMENT_PLUGINS`, so they cannot parse one field two ways.

/** The micromark constructs MDX switches off, switched off here for the same reasons (see the
 * header): indented code, raw HTML in both positions, and `<url>` autolinks. */
const DISABLED_CONSTRUCTS = ["codeIndented", "htmlFlow", "htmlText", "autolink"];

/** The tag syntax, registered the way remark-gfm registers its own: micromark gets the
 * tokenizer (and loses the constructs above), mdast-util-from-markdown gets the tree builder. */
function remarkDocumentSyntax(this: Processor): void {
  const data = this.data();
  (data.micromarkExtensions ??= []).push(mdxJsx(), {
    disable: { null: DISABLED_CONSTRUCTS },
  });
  (data.fromMarkdownExtensions ??= []).push(mdxJsxFromMarkdown());
}

/** Where a name stands, for the placement pass: the catalog's answer, or null for a name the
 * catalog does not know (which the pass leaves exactly where it was written). A parameter of
 * the pass rather than a lookup inside it so the pass can be exercised with tags this catalog
 * does not have yet. */
export type PlacementOf = (name: string) => TagPlacement | null;

const catalogPlacement: PlacementOf = (name) =>
  isTagName(name) ? DOCUMENT_TAGS[name].placement : null;

/** A tag element, in either of the two positions the parser builds one in. */
export type TagElement = MdxJsxFlowElement | MdxJsxTextElement;

/** Whether the tag at `index` begins a line of its paragraph: it is the first thing in it, or
 * the text before it ends in a line break (and nothing but spaces after that break). A line
 * break is `\n` or `\r\n`: micromark keeps the `\r` of a CRLF file in the text node, and a
 * break test that knew only `\n` refused a correctly written one-line tag in a file saved with
 * Windows endings — the gate as a placement error, the renderer as a chip. */
function startsLine(children: readonly PhrasingContent[], index: number): boolean {
  const before = children[index - 1];
  return before === undefined || (before.type === "text" && /\r?\n[ \t]*$/u.test(before.value));
}

/** Whether the tag at `index` ends a line of its paragraph — the mirror of `startsLine`. */
function endsLine(children: readonly PhrasingContent[], index: number): boolean {
  const after = children[index + 1];
  return after === undefined || (after.type === "text" && /^[ \t]*(?:\r?\n|$)/u.test(after.value));
}

/** A paragraph with every block tag that stands on lines of its own lifted out of it: the
 * paragraph's own runs before, between and after them stay paragraphs (minus the line breaks
 * that separated them from the tag, and dropped when nothing is left), and each tag becomes a
 * flow element holding its inline content as a paragraph. Null when there is nothing to lift,
 * so the caller can leave the node — and its identity — alone. */
function liftBlockTags(
  paragraph: Paragraph,
  placementOf: PlacementOf,
): (Paragraph | MdxJsxFlowElement)[] | null {
  const { children } = paragraph;
  const lifted: (Paragraph | MdxJsxFlowElement)[] = [];
  let run: PhrasingContent[] = [];
  const flush = (): void => {
    const trimmed = trimRun(run);
    if (trimmed.length > 0) {
      lifted.push({ type: "paragraph", children: trimmed });
    }
    run = [];
  };
  for (const [index, child] of children.entries()) {
    const lift =
      child.type === "mdxJsxTextElement" &&
      child.name !== null &&
      placementOf(child.name) === "block" &&
      startsLine(children, index) &&
      endsLine(children, index);
    if (!lift) {
      run.push(child);
      continue;
    }
    flush();
    lifted.push({
      type: "mdxJsxFlowElement",
      name: child.name,
      attributes: child.attributes,
      children:
        child.children.length === 0
          ? []
          : [{ type: "paragraph", children: child.children, ...positionOf(child) }],
      ...positionOf(child),
    });
  }
  if (lifted.length === 0) {
    return null;
  }
  flush();
  return lifted;
}

/** A run of a split paragraph without the whitespace that separated it from a lifted tag: the
 * line break at either end is the paragraph's join to the tag, not part of the prose. A run
 * that was only that whitespace is empty, and is dropped by the caller. */
function trimRun(run: readonly PhrasingContent[]): PhrasingContent[] {
  const trimmed = run.map((node, index) => {
    if (node.type !== "text") {
      return node;
    }
    let value = node.value;
    if (index === 0) {
      value = value.replace(/^\s+/u, "");
    }
    if (index === run.length - 1) {
      value = value.replace(/\s+$/u, "");
    }
    return value === node.value ? node : { ...node, value };
  });
  return trimmed.filter((node) => !(node.type === "text" && node.value === ""));
}

/** An inline tag the parser built as a flow element, folded back into a paragraph — or null
 * when what it holds has no inline reading (anything but paragraphs). */
function foldInlineTag(node: MdxJsxFlowElement): Paragraph | null {
  if (!node.children.every((child) => child.type === "paragraph")) {
    return null;
  }
  const inline: MdxJsxTextElement = {
    type: "mdxJsxTextElement",
    name: node.name,
    attributes: node.attributes,
    children: node.children.flatMap((child) => (child.type === "paragraph" ? child.children : [])),
    ...positionOf(node),
  };
  return { type: "paragraph", children: [inline], ...positionOf(node) };
}

/** Puts every catalog tag where the catalog says it stands, before anyone reads the tree.
 *
 * The parser decides a tag's position from the *line*, not from the tag. A one-line
 * `<Callout>x</Callout>` has text on the same line as its opening, so it parses as an inline
 * element inside a paragraph; so does a block tag on the line straight after a list item's
 * text (`1. Events carry a number` and then `<Diff … />` below it), which CommonMark reads as
 * that paragraph's continuation. Neither is what its author meant, and a block cannot be drawn
 * inside a sentence. So a **block** tag that stands on lines of its own within a paragraph is
 * lifted out of it — the paragraph split around it, the tag made a flow element with its inline
 * content wrapped in a paragraph of its own. The converse: an **inline** tag alone on its lines
 * parses as a flow element, and is folded back into a paragraph — when what it holds is only
 * paragraphs, which is the one shape that has an inline reading. Anything else is left as
 * written and is the placement problem `readTag` reports: a block tag with words on the same
 * line, which is mid-sentence.
 *
 * A transform rather than a check, and shared, so the gate and the renderer read the same
 * corrected tree: a gate that accepted the one-line form while the renderer drew it inline
 * would be the disagreement this module exists to prevent. Names the catalog does not know
 * are never moved — their placement is exactly what is unknown. */
export function placeTags(tree: Root, placementOf: PlacementOf = catalogPlacement): void {
  visit(tree, (node, index, parent) => {
    if (parent === undefined || index === undefined) {
      return;
    }
    let replacement: RootContent[] | null = null;
    if (node.type === "paragraph") {
      replacement = liftBlockTags(node, placementOf);
    } else if (
      node.type === "mdxJsxFlowElement" &&
      node.name !== null &&
      placementOf(node.name) === "inline"
    ) {
      const folded = foldInlineTag(node);
      replacement = folded === null ? null : [folded];
    }
    if (replacement === null) {
      return;
    }
    // Every parent a paragraph or a flow tag can sit in takes flow content, which is all a
    // replacement holds; mdast's per-parent child types cannot say that generically.
    (parent.children as RootContent[]).splice(index, 1, ...replacement);
    // Resume *at* the replacement, so a lifted tag's own content is placed too. It cannot
    // loop: what is lifted is no longer inside a paragraph, and the runs left around it carry
    // no tag that now qualifies where it did not before.
    return index;
  });
}

/** A node's source position, as a spreadable fragment — absent rather than `undefined`, which
 * `exactOptionalPropertyTypes` holds the mdast types to. */
function positionOf(node: TagElement): Pick<TagElement, "position"> {
  return node.position === undefined ? {} : { position: node.position };
}

function remarkTagPlacement(): (tree: Root) => void {
  return (tree) => {
    placeTags(tree);
  };
}

/** The grammar the document tier is read with — the comment tier's (`MARKDOWN_PLUGINS`) plus
 * the tag syntax and the placement pass. One list, so `Markdown` (which parses inside
 * react-markdown) and the gate parse the same language. */
export const DOCUMENT_PLUGINS: PluggableList = [
  ...MARKDOWN_PLUGINS,
  remarkDocumentSyntax,
  remarkTagPlacement,
];

const processor = unified().use(remarkParse).use(DOCUMENT_PLUGINS);

/** Where and why a document-tier field failed to parse. `line`/`column` are 1-based within
 * the field's own text — the string in the JSON, not the JSON file — which is what an author
 * editing that string can count. `message` is the tokenizer's sentence, with MDX's own advice
 * (which recommends expressions this tier refuses) cut off. */
export type DocumentSyntaxFailure = { line: number; column: number; message: string };

export type DocumentParse =
  | { ok: true; tree: Root }
  | { ok: false; failure: DocumentSyntaxFailure };

/** The fields of the error micromark and mdast-util-mdx-jsx throw (a `VFileMessage`), read
 * through zod rather than `instanceof`: the class is a transitive dependency this module does
 * not otherwise name, and a caught value is `unknown` whatever the library promised. */
const ThrownMessage = z.object({
  reason: z.string(),
  line: z.number().int().positive().nullish(),
  column: z.number().int().positive().nullish(),
  ruleId: z.string().nullish(),
});

/** The opening tag's place, which mdast-util-mdx-jsx writes into the sentence `(1:6-1:14)` of
 * an "Expected a closing tag" message while pointing the error itself at the *container* the
 * tag failed to close inside — the paragraph's start, or nowhere at all for a tag at the end
 * of the text. The tag is what the author has to find. */
const OPENING_PLACE = /\((?<line>\d+):(?<column>\d+)-/u;

/** A thrown parse error → where it is and what it says. Never throws itself: anything that is
 * not the library's message shape is still a failure, located at the field's start. */
function syntaxFailure(error: unknown): DocumentSyntaxFailure {
  const parsed = ThrownMessage.safeParse(error);
  if (!parsed.success) {
    return { line: 1, column: 1, message: errorMessage(error) };
  }
  const { reason, line, column, ruleId } = parsed.data;
  const message = reason.replace(/\s+\(note: .*\)$/su, "");
  const opening =
    ruleId === "end-tag-mismatch" && reason.startsWith("Expected a closing tag")
      ? OPENING_PLACE.exec(reason)?.groups
      : undefined;
  if (opening !== undefined) {
    return { line: Number(opening["line"]), column: Number(opening["column"]), message };
  }
  return { line: line ?? 1, column: column ?? 1, message };
}

/** A document-tier field → its tree (tags placed), or where it fails to parse. Never throws:
 * the input is artifact text, and both callers need the failure as a value — the gate to
 * report it, the renderer to fall back to the comment tier. */
export function parseDocument(text: string): DocumentParse {
  let tree: ReturnType<typeof processor.runSync>;
  try {
    tree = processor.runSync(processor.parse(text));
  } catch (error) {
    return { ok: false, failure: syntaxFailure(error) };
  }
  // `runSync` is typed as answering any node, since a plugin list could end in anything; this
  // one ends in an mdast transform that hands back the root it was given.
  return isRoot(tree)
    ? { ok: true, tree }
    : { ok: false, failure: { line: 1, column: 1, message: "the parse produced no document" } };
}

function isRoot(node: ReturnType<typeof processor.runSync>): node is Root {
  return node.type === "root" && "children" in node;
}

/** Every tag in a tree, in document order — nested ones included, since a tag's children are
 * document-tier prose too. */
export function documentTags(tree: Root): TagElement[] {
  const tags: TagElement[] = [];
  visit(tree, (node) => {
    if (node.type === "mdxJsxFlowElement" || node.type === "mdxJsxTextElement") {
      tags.push(node);
    }
  });
  return tags;
}

/** A tag element as the catalog reads it (`readTag`): its name, where it stands, its
 * attributes in the four shapes JSX can spell, and whether it holds anything. Whitespace-only
 * text is not holding anything — `<Diff … ></Diff>` across two lines is still empty. */
export function rawTagOf(node: TagElement): RawTag {
  return {
    name: node.name,
    placement: node.type === "mdxJsxFlowElement" ? "block" : "inline",
    attributes: node.attributes.map((attribute) => {
      if (attribute.type === "mdxJsxExpressionAttribute") {
        return { kind: "spread" };
      }
      if (attribute.value === null || attribute.value === undefined) {
        return { kind: "valueless", name: attribute.name };
      }
      if (typeof attribute.value === "string") {
        return { kind: "literal", name: attribute.name, value: attribute.value };
      }
      return { kind: "expression", name: attribute.name };
    }),
    hasChildren: node.children.some(
      (child) => !(child.type === "text" && child.value.trim() === ""),
    ),
  };
}

/** What a reader can follow in this prose: a `[label](target)` (or a bare URL GFM linked, or a
 * `[words][ref]` resolved through a definition), and a `<Chapter>` — the two things the app draws
 * as one click that goes one place. */
export type DocumentLinkKind = "link" | "Chapter";

/** A followable thing written inside another one, located where the inner one opens. */
export type NestedLink = {
  inner: DocumentLinkKind;
  outer: DocumentLinkKind;
  line: number;
  column: number;
};

/** Every link written inside a link — a reference in a `<Chapter>`'s words, a `<Chapter>` inside
 * another or inside a `[label](…)`. CommonMark already refuses a link inside a link's label, but
 * a `<Chapter>` is a tag with markdown children, so the parser accepts all three; the app would
 * then draw a button inside a button, which is invalid DOM, and a click on the inner one bubbles
 * to the outer, so one click runs two navigations — the second arriving with the document
 * already closed and ending the doc trip the first began (the failure CLAUDE.md gives as the
 * reason `openLayerFile` is one store action). The gate refuses each one found here; the
 * renderer, which reads artifacts nobody gated, draws an inner one as plain words
 * (`components/document/context.ts`'s `InLink`).
 *
 * Matched by name, not by whether the `<Chapter>` reads cleanly: one with a bad label is still
 * drawn as a link by a newer build, and its attribute problem is reported on its own. Every
 * nested one is reported, not just the first under each outer link, so one round fixes them all. */
export function nestedLinks(tree: Root): NestedLink[] {
  const found: NestedLink[] = [];
  const walk = (node: Root | RootContent, outer: DocumentLinkKind | null): void => {
    const kind = linkKindOf(node);
    if (kind !== null && outer !== null) {
      found.push({
        inner: kind,
        outer,
        line: node.position?.start.line ?? 1,
        column: node.position?.start.column ?? 1,
      });
    }
    if ("children" in node) {
      for (const child of node.children) {
        walk(child, outer ?? kind);
      }
    }
  };
  walk(tree, null);
  return found;
}

function linkKindOf(node: Root | RootContent): DocumentLinkKind | null {
  // A `linkReference` (`[words][ref]`, or `[ref]` alone) is a link too: micromark only makes one
  // when a matching `[ref]: …` definition exists, and react-markdown resolves it to the same `<a>`
  // a `[label](…)` becomes. Missing it let `[see <Chapter …/>][docs]` through the gate, after
  // which the app drew the Chapter as plain words under `InLink` and the tag silently vanished.
  if (node.type === "link" || node.type === "linkReference") {
    return "link";
  }
  if (
    (node.type === "mdxJsxFlowElement" || node.type === "mdxJsxTextElement") &&
    node.name === "Chapter"
  ) {
    return "Chapter";
  }
  return null;
}
