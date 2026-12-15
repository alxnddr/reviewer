import type { Break, Image, Parent, PhrasingContent, Root, RootContent, Text } from "mdast";
import type { Plugin } from "unified";

const DROPPED_CONTENT = new Set(["script", "style"]);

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

const FLOW_PARENTS = new Set(["root", "blockquote", "listItem", "footnoteDefinition"]);

type HtmlToken =
  | { kind: "text"; value: string }
  | { kind: "open"; name: string; attributes: string }
  | { kind: "close"; name: string };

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

function codePoint(code: number, whole: string): string {
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
}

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

export function descriptionHtmlAsProse(tree: Root): void {
  rewrite(tree);
}

export const remarkDescriptionHtml: Plugin<[], Root> = () => descriptionHtmlAsProse;
