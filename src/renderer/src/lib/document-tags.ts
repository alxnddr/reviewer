import type { Root } from "mdast";
import { visit } from "unist-util-visit";
import { rawTagOf } from "../../../shared/document";
import {
  RawTag,
  readTag,
  type TagIssue,
  type TagReading,
} from "../../../shared/document-components";

// How a component tag gets from the parsed tree to the component that draws it, with no path
// by which an author's tag name becomes an element name.
//
// react-markdown turns mdast into hast and hast into React. An MDX JSX node is not something
// either step knows, and the two ways to teach them were both refused:
//
//   - `remark-rehype`'s `passThrough` hands the node to `hast-util-to-jsx-runtime`, which
//     creates an element *named after the tag* — a `<script>` or an `<iframe src>` in an
//     artifact would become one — and throws on an `{expression}` attribute, which would take
//     the whole overview down with it. The renderer must never throw on an artifact.
//   - Mapping each tag to a custom element name and a `components` entry would need a name
//     react-markdown's `Components` type does not have, and still put the name in the DOM.
//
// So every tag is marked instead: its mdast node is told to become a plain `div` (a block) or
// `span` (inline) — `data.hName`, which `mdast-util-to-hast` honours on any node — carrying one
// property, the tag as the parser saw it (`RawTag`), serialised. `Markdown`'s `div`/`span`
// renderers read the mark back (`readTagMark`), re-validate it through the catalog's own
// `readTag` — the reading the gate refused or passed it with — and hand it to the tag's
// component, or draw its children and a chip. The tag's attributes never reach the DOM; only
// what the component decides to draw from them does.

/** The hast property a marked element carries — `data-rvw-tag` once React writes it. */
export const TAG_MARK = "dataRvwTag";

/** Mark every tag in a document-tier tree for the renderer (see the header). Runs after
 * `DOCUMENT_PLUGINS`, so a tag is marked where the placement pass put it. */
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

/** A mark read back, through the catalog: what to draw, or null when the value is not a mark
 * at all (a `div` that is not a tag). Parsed, never trusted — the property is a string in a
 * tree the artifact's text built, and a value this function cannot read is simply not a tag. */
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

/** What a tag the app cannot draw says about itself: `newer` when the catalog does not know
 * a PascalCase name — most likely an artifact written for a newer Reviewer, which is the
 * reader's to fix by updating, not the author's — and `undrawable` for everything else, which
 * the gate would have refused. */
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
