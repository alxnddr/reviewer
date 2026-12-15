import type { Root } from "mdast";
import { visit } from "unist-util-visit";
import { rawTagOf } from "../../../shared/document";
import {
  RawTag,
  readTag,
  type TagIssue,
  type TagReading,
} from "../../../shared/document-components";

export const TAG_MARK = "dataRvwTag";

export function remarkTagMarks(): (tree: Root) => void {
  return (tree) => {
    visit(tree, (node) => {
      if (node.type !== "mdxJsxFlowElement" && node.type !== "mdxJsxTextElement") {
        return;
      }
      node.data = {
        ...node.data,
        hName: node.type === "mdxJsxFlowElement" ? "div" : "span",
        hProperties: { [TAG_MARK]: JSON.stringify(rawTagOf(node)) },
      };
    });
  };
}

export function readTagMark(value: unknown): TagReading | null {
  if (typeof value !== "string") {
    return null;
  }
  let json: unknown;
  try {
    json = JSON.parse(value);
  } catch {
    return null;
  }
  const raw = RawTag.safeParse(json);
  return raw.success ? readTag(raw.data) : null;
}

export type TagFallback = "newer" | "undrawable";

export function tagFallback(issue: TagIssue): TagFallback {
  switch (issue.kind) {
    case "unknownTag":
      return "newer";
    case "htmlTag":
    case "fragment":
    case "expressionAttribute":
    case "spreadAttribute":
    case "valuelessAttribute":
    case "duplicateAttribute":
    case "styleAttribute":
    case "badAttributes":
    case "placement":
    case "unexpectedChildren":
      return "undrawable";
  }
}
