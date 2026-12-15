import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified, type Plugin, type PluggableList, type Processor } from "unified";
import { visit } from "unist-util-visit";
import { toString } from "mdast-util-to-string";
import type { Definition, Link, Nodes, Root } from "mdast";
import type { AnchorSpan, ReviewLayerRange, ReviewSide } from "./review";

export type ProseTier = "comment" | "document";

export const MARKDOWN_PLUGINS: PluggableList = [remarkGfm];

const processor = unified().use(remarkParse).use(MARKDOWN_PLUGINS);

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

export const INLINE_MARKDOWN_PLUGINS: PluggableList = [...MARKDOWN_PLUGINS, remarkInlineOnly];

export function parseMarkdown(text: string): Root {
  return processor.parse(text);
}

export function isExternalUrl(url: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/iu.test(url) || url.startsWith("//");
}

export type ReferenceSpan = { side: ReviewSide; startLine: number; endLine: number };

export type FileReference = {
  label: string;
  url: string;
  path: string;
  span: ReferenceSpan | null;
};

export type LinkTarget =
  | { kind: "external" }
  | { kind: "reference"; path: string; span: ReferenceSpan | null }
  | { kind: "malformed" };

const LINE_SPEC = /^(?<start>\d+)(?:-(?<end>\d+))?(?:@(?<side>additions|deletions))?$/u;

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

export function readLinkTarget(url: string): LinkTarget {
  // A link target's first colon starts the suffix, so `src/app.ts:abc` is reported as malformed rather than read as a path.
  const colon = url.indexOf(":");
  if (colon === -1) {
    return isExternalUrl(url) ? { kind: "external" } : { kind: "reference", path: url, span: null };
  }
  const path = url.slice(0, colon);
  const span = readLineSpec(url.slice(colon + 1));
  if (span !== null && path !== "" && !isExternalUrl(path)) {
    return { kind: "reference", path, span };
  }
  return isExternalUrl(url) ? { kind: "external" } : { kind: "malformed" };
}

export type Place = { file: string; span: ReferenceSpan };

export type RangeItem = { file: string; span: ReferenceSpan | null; note: string | null };

const NOTE_SEPARATOR = " | ";

// A place reads from its last colon: a path may hold ':'.
export function readPlace(text: string): Place | null {
  return placeEndingAt(text, text.length);
}

function inLineSpec(code: number): boolean {
  return (
    (code >= 0x30 && code <= 0x39) ||
    code === 0x2d ||
    code === 0x40 ||
    (code >= 0x61 && code <= 0x7a)
  );
}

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

const MISSED_LINES = /:\d/u;

function missedLines(file: string): boolean {
  return MISSED_LINES.test(file.slice(file.lastIndexOf("/") + 1));
}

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

export function placeSpelling(anchor: AnchorSpan): string {
  const lines =
    anchor.startLine === anchor.endLine
      ? `${anchor.startLine}`
      : `${anchor.startLine}-${anchor.endLine}`;
  return `${anchor.file}:${lines}${anchor.side === "deletions" ? "@deletions" : ""}`;
}

export function rangeItemSpelling(range: ReviewLayerRange): string {
  const place = placeSpelling(range);
  return range.note === undefined ? place : `${place}${NOTE_SEPARATOR}${range.note}`;
}

export type MalformedForm = "suffix" | "definition";

export type MalformedReference = { label: string; url: string; why: MalformedForm };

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

export function proseReferences(text: string): ProseReferences {
  return treeReferences(parseMarkdown(text));
}

export type ProseReferences = { references: FileReference[]; malformed: MalformedReference[] };

export function treeReferences(tree: Root): ProseReferences {
  const references: FileReference[] = [];
  const malformed: MalformedReference[] = [];
  visitTargets(tree, (node, target) => {
    if (node.type === "definition") {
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

export type PlacedReference = FileReference & {
  start: number;
  end: number;
  labelSource: string;
  title: string | null;
};

export function placedReferences(text: string): PlacedReference[] {
  const placed: PlacedReference[] = [];
  visitTargets(parseMarkdown(text), (node, target) => {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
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

export type PlainRun = { code: boolean; text: string };

const LINE_SEPARATED = new Set(["blockquote", "list", "listItem", "table", "tableRow"]);

export function flattenMarkdown(text: string): PlainRun[] {
  const runs: PlainRun[] = [];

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
      case "image":
        push(false, node.alt ?? "");
        return;
      case "break":
        push(false, " ");
        return;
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

  const last = runs.at(-1);
  if (last !== undefined && !last.code) {
    last.text = last.text.replace(/\s+$/u, "");
    if (last.text === "") {
      runs.pop();
    }
  }

  return runs;
}

export function findingClaim(body: string): PlainRun[] {
  const claim: PlainRun[] = [];
  for (const run of flattenMarkdown(body)) {
    const cut = run.text.indexOf("\n");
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
