import { assertNever } from "../../src/shared/assert";

type GraphqlToken = { readonly kind: "name" | "punctuator" | "literal"; readonly text: string };

// Comments are skipped as GitHub's lexer skips them, so "# {" is not a brace.
const IGNORED = /(?:[\uFEFF\t \n\r,]|#[^\n\r]*)+/uy;

const TOKENS: readonly (readonly [GraphqlToken["kind"], RegExp])[] = [
  ["literal", /"""(?:\\"""|(?!""")[\s\S])*"""/uy],
  ["literal", /"(?:[^"\\\n\r]|\\(?:["\\/bfnrt]|u[\dA-Fa-f]{4}))*"/uy],
  ["literal", /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[Ee][+-]?\d+)?(?![\w.])/uy],
  ["name", /[A-Z_a-z]\w*/uy],
  ["punctuator", /\.\.\.|[!$&():=@[\]{|}]/uy],
];

export class UnreadableDocument extends Error {}

function tokenAt(document: string, index: number): GraphqlToken | null {
  for (const [kind, pattern] of TOKENS) {
    pattern.lastIndex = index;
    const match = pattern.exec(document);
    if (match !== null) {
      return { kind, text: match[0] };
    }
  }
  return null;
}

function graphqlTokens(document: string): GraphqlToken[] {
  const tokens: GraphqlToken[] = [];
  let index = 0;
  while (index < document.length) {
    IGNORED.lastIndex = index;
    if (IGNORED.test(document)) {
      index = IGNORED.lastIndex;
      continue;
    }
    const token = tokenAt(document, index);
    if (token === null) {
      throw new UnreadableDocument(`the character ${JSON.stringify(document[index])}`);
    }
    tokens.push(token);
    index += token.text.length;
  }
  return tokens;
}

type GraphqlValue =
  | { readonly kind: "variable"; readonly name: string }
  | { readonly kind: "enum"; readonly name: string }
  | { readonly kind: "literal"; readonly text: string }
  | { readonly kind: "list"; readonly items: readonly GraphqlValue[] }
  | { readonly kind: "object"; readonly fields: readonly GraphqlArgument[] };
type GraphqlArgument = { readonly name: string; readonly value: GraphqlValue };
export type GraphqlField = {
  readonly kind: "field";
  readonly alias: string | null;
  readonly name: string;
  readonly arguments: readonly GraphqlArgument[];
  readonly selections: readonly GraphqlSelection[];
};
type GraphqlSelection =
  | GraphqlField
  | {
      readonly kind: "inlineFragment";
      readonly on: string;
      readonly selections: readonly GraphqlSelection[];
    }
  | { readonly kind: "fragmentSpread"; readonly name: string };
type GraphqlVariable = { readonly name: string; readonly defaultValue: GraphqlValue | null };
export type GraphqlOperation = {
  readonly operation: "query" | "mutation";
  readonly variables: readonly GraphqlVariable[];
  readonly selections: readonly GraphqlSelection[];
};
type GraphqlCursor = { readonly tokens: readonly GraphqlToken[]; at: number };

function peekToken(cursor: GraphqlCursor): GraphqlToken | undefined {
  return cursor.tokens[cursor.at];
}

function nextToken(cursor: GraphqlCursor): GraphqlToken {
  const token = peekToken(cursor);
  if (token === undefined) {
    throw new UnreadableDocument("an end before the document closes");
  }
  cursor.at += 1;
  return token;
}

function acceptPunctuator(cursor: GraphqlCursor, text: string): boolean {
  const token = peekToken(cursor);
  if (token?.kind !== "punctuator" || token.text !== text) {
    return false;
  }
  cursor.at += 1;
  return true;
}

function expectPunctuator(cursor: GraphqlCursor, text: string): void {
  if (!acceptPunctuator(cursor, text)) {
    throw new UnreadableDocument(`${JSON.stringify(peekToken(cursor)?.text)} where ${text} goes`);
  }
}

function expectName(cursor: GraphqlCursor): string {
  const token = nextToken(cursor);
  if (token.kind !== "name") {
    throw new UnreadableDocument(`${JSON.stringify(token.text)} where a name goes`);
  }
  return token.text;
}

function readDelimited<T>(
  cursor: GraphqlCursor,
  open: string,
  close: string,
  readItem: (cursor: GraphqlCursor) => T,
): T[] {
  expectPunctuator(cursor, open);
  const items: T[] = [];
  while (!acceptPunctuator(cursor, close)) {
    items.push(readItem(cursor));
  }
  return items;
}

function readValue(cursor: GraphqlCursor): GraphqlValue {
  const token = peekToken(cursor);
  if (token?.kind === "name") {
    cursor.at += 1;
    return { kind: "enum", name: token.text };
  }
  if (token?.kind === "literal") {
    cursor.at += 1;
    return { kind: "literal", text: token.text };
  }
  if (acceptPunctuator(cursor, "$")) {
    return { kind: "variable", name: expectName(cursor) };
  }
  if (token?.text === "[") {
    return { kind: "list", items: readDelimited(cursor, "[", "]", readValue) };
  }
  if (token?.text === "{") {
    return { kind: "object", fields: readDelimited(cursor, "{", "}", readArgument) };
  }
  throw new UnreadableDocument(`${JSON.stringify(token?.text)} where a value goes`);
}

function readArgument(cursor: GraphqlCursor): GraphqlArgument {
  const name = expectName(cursor);
  expectPunctuator(cursor, ":");
  return { name, value: readValue(cursor) };
}

function readType(cursor: GraphqlCursor): void {
  if (acceptPunctuator(cursor, "[")) {
    readType(cursor);
    expectPunctuator(cursor, "]");
  } else {
    expectName(cursor);
  }
  acceptPunctuator(cursor, "!");
}

function readVariable(cursor: GraphqlCursor): GraphqlVariable {
  expectPunctuator(cursor, "$");
  const name = expectName(cursor);
  expectPunctuator(cursor, ":");
  readType(cursor);
  return { name, defaultValue: acceptPunctuator(cursor, "=") ? readValue(cursor) : null };
}

function readSelection(cursor: GraphqlCursor): GraphqlSelection {
  if (acceptPunctuator(cursor, "...")) {
    const name = expectName(cursor);
    if (name !== "on") {
      return { kind: "fragmentSpread", name };
    }
    return { kind: "inlineFragment", on: expectName(cursor), selections: readSelections(cursor) };
  }
  const first = expectName(cursor);
  const name = acceptPunctuator(cursor, ":") ? expectName(cursor) : first;
  return {
    kind: "field",
    alias: name === first ? null : first,
    name,
    arguments: peekToken(cursor)?.text === "(" ? readDelimited(cursor, "(", ")", readArgument) : [],
    selections: peekToken(cursor)?.text === "{" ? readSelections(cursor) : [],
  };
}

function readSelections(cursor: GraphqlCursor): GraphqlSelection[] {
  const selections = readDelimited(cursor, "{", "}", readSelection);
  if (selections.length === 0) {
    throw new UnreadableDocument("an empty selection set");
  }
  return selections;
}

export function readOperation(document: string): GraphqlOperation {
  const cursor: GraphqlCursor = { tokens: graphqlTokens(document), at: 0 };
  const operation = expectName(cursor);
  if (operation !== "query" && operation !== "mutation") {
    throw new UnreadableDocument(`an operation ${JSON.stringify(operation)}`);
  }
  if (peekToken(cursor)?.kind === "name") {
    cursor.at += 1;
  }
  const variables =
    peekToken(cursor)?.text === "(" ? readDelimited(cursor, "(", ")", readVariable) : [];
  const selections = readSelections(cursor);
  const after = peekToken(cursor);
  if (after !== undefined) {
    throw new UnreadableDocument(`a second definition, at ${JSON.stringify(after.text)}`);
  }
  return { operation, variables, selections };
}

export function levelFields(selections: readonly GraphqlSelection[]): GraphqlField[] {
  return selections.flatMap((selection) => {
    switch (selection.kind) {
      case "field":
        return [selection];
      case "inlineFragment":
        return levelFields(selection.selections);
      case "fragmentSpread":
        return [];
      default:
        return assertNever(selection);
    }
  });
}

export function spreadsIn(selections: readonly GraphqlSelection[]): string[] {
  return selections.flatMap((selection) => {
    switch (selection.kind) {
      case "field":
      case "inlineFragment":
        return spreadsIn(selection.selections);
      case "fragmentSpread":
        return [selection.name];
      default:
        return assertNever(selection);
    }
  });
}

export function topLevelFields(document: string): { operation: string; fields: string[] } {
  const read = readOperation(document);
  return { operation: read.operation, fields: levelFields(read.selections).map((f) => f.name) };
}
