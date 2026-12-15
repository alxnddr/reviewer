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

// Switched off as MDX does: indented code, raw HTML and <url> autolinks.
const DISABLED_CONSTRUCTS = ["codeIndented", "htmlFlow", "htmlText", "autolink"];

function remarkDocumentSyntax(this: Processor): void {
  const data = this.data();
  (data.micromarkExtensions ??= []).push(mdxJsx(), {
    disable: { null: DISABLED_CONSTRUCTS },
  });
  (data.fromMarkdownExtensions ??= []).push(mdxJsxFromMarkdown());
}

export type PlacementOf = (name: string) => TagPlacement | null;

const catalogPlacement: PlacementOf = (name) =>
  isTagName(name) ? DOCUMENT_TAGS[name].placement : null;

export type TagElement = MdxJsxFlowElement | MdxJsxTextElement;

function startsLine(children: readonly PhrasingContent[], index: number): boolean {
  const before = children[index - 1];
  return before === undefined || (before.type === "text" && /\r?\n[ \t]*$/u.test(before.value));
}

function endsLine(children: readonly PhrasingContent[], index: number): boolean {
  const after = children[index + 1];
  return after === undefined || (after.type === "text" && /^[ \t]*(?:\r?\n|$)/u.test(after.value));
}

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
    (parent.children as RootContent[]).splice(index, 1, ...replacement);
    // Resume at the replacement so a lifted tag's own children are placed too.
    return index;
  });
}

function positionOf(node: TagElement): Pick<TagElement, "position"> {
  return node.position === undefined ? {} : { position: node.position };
}

function remarkTagPlacement(): (tree: Root) => void {
  return (tree) => {
    placeTags(tree);
  };
}

export const DOCUMENT_PLUGINS: PluggableList = [
  ...MARKDOWN_PLUGINS,
  remarkDocumentSyntax,
  remarkTagPlacement,
];

const processor = unified().use(remarkParse).use(DOCUMENT_PLUGINS);

export type DocumentSyntaxFailure = { line: number; column: number; message: string };

export type DocumentParse =
  | { ok: true; tree: Root }
  | { ok: false; failure: DocumentSyntaxFailure };

const ThrownMessage = z.object({
  reason: z.string(),
  line: z.number().int().positive().nullish(),
  column: z.number().int().positive().nullish(),
  ruleId: z.string().nullish(),
});

const OPENING_PLACE = /\((?<line>\d+):(?<column>\d+)-/u;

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

export function parseDocument(text: string): DocumentParse {
  let tree: ReturnType<typeof processor.runSync>;
  try {
    tree = processor.runSync(processor.parse(text));
  } catch (error) {
    return { ok: false, failure: syntaxFailure(error) };
  }
  return isRoot(tree)
    ? { ok: true, tree }
    : { ok: false, failure: { line: 1, column: 1, message: "the parse produced no document" } };
}

function isRoot(node: ReturnType<typeof processor.runSync>): node is Root {
  return node.type === "root" && "children" in node;
}

export function documentTags(tree: Root): TagElement[] {
  const tags: TagElement[] = [];
  visit(tree, (node) => {
    if (node.type === "mdxJsxFlowElement" || node.type === "mdxJsxTextElement") {
      tags.push(node);
    }
  });
  return tags;
}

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

export type DocumentLinkKind = "link" | "Chapter";

export type NestedLink = {
  inner: DocumentLinkKind;
  outer: DocumentLinkKind;
  line: number;
  column: number;
};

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
